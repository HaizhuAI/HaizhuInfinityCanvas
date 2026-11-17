import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import Fastify, { type FastifyInstance } from 'fastify'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildApp } from './app'
import { AssetStore } from './assets'
import { PackStore } from './assetPacks'
import { Store } from './db'
import { Engine } from './engine'
import { SecretBox } from './secrets'
import { SkillStore } from './skills'
import { AgentAccess } from './agent'

const BUILTIN = fileURLToPath(new URL('../skills', import.meta.url))
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAAABJRU5ErkJggg==', 'base64')

let mock: FastifyInstance
let mockEndpoint = ''
const seenPrompts: string[] = []

beforeAll(async () => {
  mock = Fastify()
  mock.post('/v1/images/generations', async (req) => {
    const body = req.body as { prompt?: string }
    seenPrompts.push(String(body?.prompt ?? ''))
    return { data: [{ b64_json: PNG.toString('base64') }] }
  })
  await mock.listen({ port: 0, host: '127.0.0.1' })
  mockEndpoint = `http://127.0.0.1:${(mock.server.address() as { port: number }).port}/v1`
})

afterAll(async () => {
  await mock.close()
})

let dir: string
let store: Store
let assets: AssetStore
let skills: SkillStore
let packs: PackStore
let engine: Engine
let agentAccess: AgentAccess
let app: FastifyInstance

beforeEach(async () => {
  seenPrompts.length = 0
  dir = mkdtempSync(join(tmpdir(), 'hzc-packs-wb-'))
  store = new Store(':memory:', new SecretBox(join(dir, 'master.key')))
  assets = new AssetStore(dir, store)
  skills = new SkillStore(BUILTIN, dir)
  packs = new PackStore(dir)
  engine = new Engine(store, assets, { pollDelays: [5], skills })
  agentAccess = new AgentAccess(dir)
  app = await buildApp({ store, assets, engine, skills, packs, agentAccess, localFiles: true })
})

afterEach(async () => {
  await app.close()
  store.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('Asset Packs (.hzpack) & Standalone Creation Workbench', () => {
  it('lists starter packs, installs a subject onto canvas, exports a .hzpack zip and re-imports it', async () => {
    const listRes = await app.inject({ method: 'GET', url: '/api/packs' })
    expect(listRes.statusCode).toBe(200)
    const listed = listRes.json() as { packs: { id: string }[]; canManage: boolean }
    expect(listed.canManage).toBe(true)
    expect(listed.packs.some((p) => p.id === 'starter-short-drama')).toBe(true)

    const proj = store.createProject('测试漫剧画布')
    const uploaded = assets.put(PNG, 'image/png', 'ref-1.png')

    const installRes = await app.inject({
      method: 'POST',
      url: '/api/packs/starter-short-drama/install',
      payload: { projectId: proj.id, itemKind: 'subject', itemId: 'char-linxi' },
    })
    expect(installRes.statusCode).toBe(200)
    expect(installRes.json().subject.handle).toBe('林夕')

    // attach our uploaded PNG onto @林夕 and export as a custom .hzpack archive
    const g = store.getProject(proj.id)!.graph
    const subNode = g.nodes.find((n) => n.type === 'subject')!
    store.saveProject(proj.id, {
      graph: {
        ...g,
        nodes: g.nodes.map((n) => (n.id === subNode.id ? { ...n, data: { ...n.data, params: { ...n.data.params, images: [{ assetId: uploaded.id, mime: uploaded.mime }] } } } : n)),
      },
    })
    const savedPrompt = store.addPrompt('电影感雨夜追逐特写', '雨夜特写')

    const exportRes = await app.inject({
      method: 'POST',
      url: '/api/packs/export',
      payload: {
        name: 'My Custom Drama Pack',
        description: '导出分享测试包',
        projectId: proj.id,
        assetIds: [uploaded.id],
        promptIds: [savedPrompt.id],
      },
    })
    expect(exportRes.statusCode).toBe(200)
    expect(exportRes.headers['content-type']).toBe('application/zip')
    const zipBytes = exportRes.rawPayload

    // re-import into a clean second PackStore via API
    const importRes = await app.inject({
      method: 'POST',
      url: '/api/packs/import',
      headers: { 'content-type': 'application/zip' },
      payload: zipBytes,
    })
    expect(importRes.statusCode).toBe(201)
    const imported = importRes.json()
    expect(imported.id).toBe('my-custom-drama-pack')
    expect(imported.counts).toEqual({ subjects: 1, assets: 1, prompts: 1 })
  })

  it('generates in the Image Workbench with @subject from an Asset Pack and sends result to Infinite Canvas', async () => {
    const imgProfile = store.createProfile({
      name: 'Nano Banana',
      kind: 'image',
      adapter: 'openai-compat',
      endpoint: mockEndpoint,
      model: 'nano-banana-2',
      apiKey: 'sk-test',
      defaults: { _imageRefs: 'json' },
      cost: { amount: 0.2, currency: 'CNY' },
    })

    const genRes = await app.inject({
      method: 'POST',
      url: '/api/workbench/generate',
      payload: {
        kind: 'image',
        mode: 'text',
        profileId: imgProfile.id,
        prompt: '@林夕 在雨夜街头回眸',
        params: { aspect_ratio: '16:9', count: 1 },
      },
    })
    expect(genRes.statusCode).toBe(202)
    const itemId = genRes.json().item.id as string

    // wait for async workbench completion
    let finalItem: any
    for (let i = 0; i < 40; i++) {
      const r = await app.inject({ method: 'GET', url: `/api/workbench/items/${itemId}` })
      finalItem = r.json()
      if (finalItem.status !== 'running') break
      await new Promise((res) => setTimeout(res, 25))
    }
    expect(finalItem.status).toBe('done')
    expect(finalItem.outputs).toHaveLength(1)
    // verify @林夕 from starter-short-drama pack was expanded into the prompt
    expect(seenPrompts[0]).toContain('女调查记者')

    // send to a brand new Infinite Canvas
    const sendRes = await app.inject({
      method: 'POST',
      url: `/api/workbench/items/${itemId}/to-canvas`,
      payload: { newProjectName: '从工作台转入画布' },
    })
    expect(sendRes.statusCode).toBe(201)
    const sent = sendRes.json()
    expect(sent.projectId).toBeTruthy()
    expect(sent.outputNodeIds).toHaveLength(1)

    // verify generator node already has cached output seeded so canvas shows it immediately
    const outputsRes = await app.inject({ method: 'GET', url: `/api/projects/${sent.projectId}/outputs` })
    expect(outputsRes.statusCode).toBe(200)
    const outList = outputsRes.json() as { nodeId: string; outputs: { out?: unknown[] } }[]
    expect(outList.find((x) => x.nodeId === sent.generatorNodeId)?.outputs?.out).toHaveLength(1)
  })

  it('exposes asset_packs over MCP', async () => {
    const key = agentAccess.enable()
    const proj = store.createProject('MCP 素材包画布')
    const mcpRes = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      payload: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'asset_packs',
          arguments: { action: 'install', pack_id: 'starter-commercial-product', project_id: proj.id, item_kind: 'subject', item_id: 'prod-perfume' },
        },
      },
    })
    expect(mcpRes.statusCode).toBe(200)
    const data = JSON.parse(mcpRes.json().result.content[0].text)
    expect(data.result.subject.handle).toBe('琥珀香水瓶')
  })
})
