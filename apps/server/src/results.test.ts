import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resultKey, type GraphNode, type ProjectGraph } from '@hzc/core'
import { buildApp } from './app'
import { AssetStore } from './assets'
import { Store } from './db'
import { Engine } from './engine'
import { readingOrder, safeName } from './results'
import { SecretBox } from './secrets'
import { SkillStore } from './skills'
import { readZip, zipBuffer } from './zip'

// rc.23 下载所选结果: one ZIP, numbered in reading order, entries named, filtered by review tags.

const BUILTIN = fileURLToPath(new URL('../skills', import.meta.url))
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

let dir: string, store: Store, assets: AssetStore, app: FastifyInstance
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'hzc-zip-'))
  store = new Store(':memory:', new SecretBox(join(dir, 'master.key')))
  assets = new AssetStore(dir, store)
  const skills = new SkillStore(BUILTIN, dir)
  app = await buildApp({ store, assets, engine: new Engine(store, assets, { skills }), skills, accessToken: 'tok-0123456789abcdef' })
})
afterEach(async () => { await app.close(); store.close(); rmSync(dir, { recursive: true, force: true }) })

const node = (id: string, type: string, x: number, y: number, data: GraphNode['data'] = {}): GraphNode => ({ id, type, position: { x, y }, data })
const png = (n: number) => assets.put(Buffer.concat([PNG, Buffer.from(String(n))]), 'image/png', `p${n}.png`)
const get = (url: string) => app.inject({ method: 'GET', url, headers: { 'x-hzc-token': 'tok-0123456789abcdef' } })

describe('results ZIP', () => {
  it('orders nodes in reading order (rows within 48 px), names files safely', () => {
    const nodes = [node('c', 'x', 0, 300), node('b', 'x', 500, 30), node('a', 'x', 0, 0), node('d', 'x', 10, 340)]
    expect(readingOrder(nodes).map((n) => n.id)).toEqual(['a', 'b', 'c', 'd'])
    expect(safeName('a/b:c*?"<>|  d', 'x')).toBe('a_b_c_ d')
    expect(safeName('CON', 'x')).toBe('_CON')
    expect(safeName('...', '结果')).toBe('结果')
  })

  it('packs the selected results with a manifest; tags filter; groups take their members', async () => {
    const [a1, a2, a3, up] = [png(1), png(2), png(3), png(4)]
    const g: ProjectGraph = {
      version: 1,
      nodes: [
        node('grp', 'group', -50, -50, { label: '第一场', size: { w: 1400, h: 600 } }),
        node('img', 'image-gen', 400, 0, { label: '出图' }),
        node('up', 'image', 0, 10, { label: '参考.png', assetId: up.id, mime: 'image/png' }),
        node('txt', 'llm', 0, 400, { label: '文案' }),
      ],
      edges: [],
    }
    const p = store.createProject('t', g)
    const tagged = (id: string, i: number, label: string) => ({ type: 'image', assetId: id, mime: 'image/png', batch: { i, label } })
    store.setNodeOutput(p.id, 'img', 'k', { out: [tagged(a1.id, 0, '海边/灯塔'), tagged(a2.id, 1, '雨夜'), tagged(a3.id, 1, '雨夜')] })
    store.setNodeOutput(p.id, 'txt', 'k', { out: [{ type: 'text', text: '一段文案' }] })
    store.setResultTag(p.id, 'img', resultKey({ type: 'image', assetId: a2.id, mime: 'image/png' }), 'good')

    const all = await get(`/api/projects/${p.id}/results.zip?nodes=grp`)
    expect(all.statusCode).toBe(200)
    expect(all.headers['content-type']).toBe('application/zip')
    const files = readZip(all.rawPayload)
    expect(files.map((f) => f.name)).toEqual(['01_参考.png', '02_出图_海边_灯塔.png', '03_出图_雨夜.png', '04_出图_雨夜_2.png', '05_文案.txt', '清单.csv'])
    expect(files[0]!.data.equals(Buffer.concat([PNG, Buffer.from('4')]))).toBe(true)
    expect(files[4]!.data.toString('utf8')).toBe('一段文案')
    const csv = files.at(-1)!.data.toString('utf8')
    expect(csv.startsWith('﻿文件,节点,条目,标签\r\n')).toBe(true)
    expect(csv).toContain('03_出图_雨夜.png,出图,雨夜,好')

    const good = readZip((await get(`/api/projects/${p.id}/results.zip?nodes=img,up&tags=good`)).rawPayload)
    expect(good.map((f) => f.name)).toEqual(['01_出图_雨夜.png', '清单.csv'])

    expect((await get(`/api/projects/${p.id}/results.zip?nodes=txt&tags=reject`)).statusCode).toBe(404)
    expect((await get(`/api/projects/${p.id}/results.zip?tags=great`)).statusCode).toBe(400)
    expect((await get('/api/projects/nope/results.zip')).statusCode).toBe(404)
    // a plain link can't send headers: the token may come in ?t=, and nothing is served without it
    expect((await app.inject({ method: 'GET', url: `/api/projects/${p.id}/results.zip?nodes=up&t=tok-0123456789abcdef` })).statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: `/api/projects/${p.id}/results.zip?nodes=up` })).statusCode).toBe(401)
  })
})

describe('documents dropped on the canvas', () => {
  it('reads the text of a .docx; refuses what is not one', async () => {
    const xml = '<w:document><w:body><w:p><w:r><w:t>第一场 雨夜</w:t></w:r></w:p><w:p><w:r><w:t>旁白：</w:t><w:tab/><w:t>你好</w:t></w:r></w:p></w:body></w:document>'
    const docx = zipBuffer([{ name: '[Content_Types].xml', data: Buffer.from('<Types/>') }, { name: 'word/document.xml', data: Buffer.from(xml) }])
    const ok = await app.inject({ method: 'POST', url: '/api/documents/docx-text', headers: { 'x-hzc-token': 'tok-0123456789abcdef', 'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }, payload: docx })
    expect(ok.statusCode).toBe(200)
    expect(ok.json()).toEqual({ text: '第一场 雨夜\n旁白：\t你好' })
    const bad = await app.inject({ method: 'POST', url: '/api/documents/docx-text', headers: { 'x-hzc-token': 'tok-0123456789abcdef', 'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }, payload: Buffer.from('not a zip') })
    expect(bad.statusCode).toBe(400)
    expect(bad.json().error).toContain('.docx')
  })
})

describe('diagnostics bundle', () => {
  it('has versions, checks and profiles, and no keys, prompts or tokens', async () => {
    const prof = store.createProfile({ name: '画图', kind: 'image', adapter: 'openai-compat', endpoint: 'https://api.example.com/v1/secret-path?key=abc123', model: 'gpt-image-1', defaults: { _fields: { prompt: 'p' } }, apiKey: 'sk-live-0123456789abcdefghij' })
    store.createProject('t', { version: 1, nodes: [node('a', 'text', 0, 0, { text: '我的秘密提示词' })], edges: [] })
    store.insertJob({ id: 'j1', projectId: 'p', nodeId: 'n', cacheKey: 'k', adapter: 'fal', remoteId: 'r', status: 'submitted' })
    store.updateJob('j1', { status: 'failed', error: 'HTTP 401 for https://x.example/run?token=tok-SECRETSECRET Authorization: Bearer abcdefghijkl sk-proj-ABCDEFGHIJKLMNOP' })
    const res = await get('/api/diagnostics.zip')
    expect(res.statusCode).toBe(200)
    const files = new Map(readZip(res.rawPayload).map((f) => [f.name, f.data.toString('utf8')]))
    expect([...files.keys()]).toEqual(['README.txt', 'manifest.json', 'profiles.json', 'jobs.jsonl'])
    const manifest = JSON.parse(files.get('manifest.json')!)
    expect(manifest).toMatchObject({ format: 'haizhu-diagnostics', app: expect.stringMatching(/^1\.0\.0/), database: { check: 'ok' }, counts: { projects: 1, profiles: 1, jobs: { failed: 1 } } })
    expect(JSON.parse(files.get('profiles.json')!)).toEqual([{ id: prof.id, kind: 'image', adapter: 'openai-compat', model: 'gpt-image-1', endpoint: 'https://api.example.com', hasKey: true, priced: false, defaults: ['_fields'] }])
    const all = [...files.values()].join('\n')
    for (const secret of ['sk-live-0123456789abcdefghij', 'abc123', 'secret-path', '我的秘密提示词', 'tok-SECRETSECRET', 'abcdefghijkl', 'sk-proj-ABCDEFGHIJKLMNOP']) expect(all).not.toContain(secret)
    expect(files.get('jobs.jsonl')).toContain('"status":"failed"')
  })
})
