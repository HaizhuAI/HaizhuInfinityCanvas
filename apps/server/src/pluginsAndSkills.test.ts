import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import Fastify, { type FastifyInstance } from 'fastify'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ProjectGraph, RunEvent } from '@hzc/core'
import { AgentAccess } from './agent'
import { buildApp } from './app'
import { AssetStore } from './assets'
import { Store } from './db'
import { Engine } from './engine'
import { SecretBox } from './secrets'
import { SkillStore } from './skills'
import { readZip, zipBuffer } from './zip'

const BUILTIN_SKILLS = fileURLToPath(new URL('../skills', import.meta.url))
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const MP4 = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex')

describe('rc.28: Plugin Ecosystem, ComfyUI / Vidu / Gemini / WaveSpeed Runtime & Tolerant Third-Party Skills', () => {
  let mock: FastifyInstance
  let base = ''
  const seenComfyPrompts: Record<string, unknown>[] = []
  const seenUploads: string[] = []
  const seenViduAuth: string[] = []
  const seenGeminiParts: unknown[] = []

  beforeAll(async () => {
    mock = Fastify({ bodyLimit: 20 * 1024 * 1024 })
    mock.addContentTypeParser(/^multipart\/form-data/, { parseAs: 'buffer' }, (_req, body, done) => done(null, body))

    // ---- ComfyUI mock endpoints
    mock.get('/comfy/system_stats', async () => ({
      system: { comfyui_version: '0.3.28' },
      devices: [{ name: 'NVIDIA RTX 4090' }],
    }))
    mock.get('/comfy/object_info/:loader', async (req) => {
      const loader = (req.params as { loader: string }).loader
      if (loader === 'CheckpointLoaderSimple') {
        return { CheckpointLoaderSimple: { input: { required: { ckpt_name: [['animagine-xl-4.0.safetensors', 'juggernaut-xl.safetensors']] } } } }
      }
      return {}
    })
    mock.post('/comfy/upload/image', async () => {
      const name = `uploaded_${seenUploads.length + 1}.png`
      seenUploads.push(name)
      return { name, subfolder: '', type: 'input' }
    })
    mock.post('/comfy/prompt', async (req) => {
      const body = req.body as { prompt: Record<string, unknown> }
      seenComfyPrompts.push(body.prompt)
      return { prompt_id: `comfy_job_${seenComfyPrompts.length}` }
    })
    mock.get('/comfy/queue', async () => ({ queue_running: [], queue_pending: [] }))
    mock.get('/comfy/history/:id', async (req) => {
      const id = (req.params as { id: string }).id
      return {
        [id]: {
          status: { status_str: 'success', completed: true },
          outputs: {
            '9': { images: [{ filename: 'comfy_out.png', subfolder: '', type: 'output' }] },
          },
        },
      }
    })
    mock.get('/comfy/view', async (_req, reply) => {
      reply.header('content-type', 'image/png')
      return PNG
    })

    // ---- Vidu declarative plugin mock endpoints
    mock.post('/vidu/img2video', async (req) => {
      seenViduAuth.push(String(req.headers.authorization ?? ''))
      return { task_id: 'vidu_task_42', state: 'created' }
    })
    mock.get('/vidu/tasks/:id/creations', async () => ({
      state: 'success',
      creations: [{ id: 'c1', url: `${base}/media/out.mp4` }],
    }))

    // ---- Gemini Native generateContent image plugin mock endpoint
    mock.post('/gemini/models/:modelAndAction', async (req, reply) => {
      const key = (req.query as { key?: string }).key
      if (key !== 'gemini-secret-key') return reply.code(401).send({ error: 'bad key' })
      const body = req.body as { contents?: { parts?: unknown[] }[] }
      seenGeminiParts.push(body.contents?.[0]?.parts ?? [])
      return {
        candidates: [
          {
            content: {
              parts: [{ inlineData: { mimeType: 'image/png', data: PNG.toString('base64') } }],
            },
          },
        ],
      }
    })

    // ---- WaveSpeed AI mock endpoints
    mock.post('/wavespeed/wavespeed-ai/flux-dev', async (req, reply) => {
      if (req.headers.authorization !== 'Bearer ws-key') return reply.code(401).send({ error: 'unauthorized' })
      return { code: 200, data: { id: 'ws_pred_99', status: 'created' } }
    })
    mock.get('/wavespeed/predictions/:id/result', async (req, reply) => {
      if (req.headers.authorization !== 'Bearer ws-key') return reply.code(401).send({ error: 'unauthorized' })
      const id = (req.params as { id: string }).id
      if (id === '00000000000000000000000000000000') return reply.code(404).send({ message: 'not found' })
      return { code: 200, data: { id, status: 'completed', outputs: [`${base}/media/out.png`] } }
    })

    mock.get('/media/out.png', async (_req, reply) => reply.type('image/png').send(PNG))
    mock.get('/media/out.mp4', async (_req, reply) => reply.type('video/mp4').send(MP4))

    await mock.listen({ port: 0, host: '127.0.0.1' })
    base = `http://127.0.0.1:${(mock.server.address() as { port: number }).port}`
  })

  afterAll(async () => {
    await mock.close()
  })

  let dir: string
  let localRoot: string
  let store: Store
  let assets: AssetStore
  let skills: SkillStore
  let engine: Engine
  let access: AgentAccess
  let app: FastifyInstance
  let ghArchive: Buffer

  beforeEach(async () => {
    seenComfyPrompts.length = 0
    seenUploads.length = 0
    seenViduAuth.length = 0
    seenGeminiParts.length = 0

    dir = mkdtempSync(join(tmpdir(), 'hzc-rc28-'))
    localRoot = mkdtempSync(join(tmpdir(), 'hzc-local-skills-'))
    const localSkillDir = join(localRoot, 'ClaudeSkill_Demo')
    mkdirSync(localSkillDir, { recursive: true })
    writeFileSync(
      join(localSkillDir, 'SKILL.md'),
      '---\nname: ClaudeSkill_Demo\ndescription: Use when: user wants local manga storyboard: fast\n---\n\n# Local Manga Director\n\n输出紧凑分镜。',
      'utf8',
    )

    ghArchive = zipBuffer([
      {
        name: 'cowart-pack-main/LICENSE',
        data: Buffer.from('MIT License\n\nCopyright (c) 2026 Demo'),
      },
      {
        name: 'cowart-pack-main/__MACOSX/._SKILL.md',
        data: Buffer.from('junk'),
      },
      {
        name: 'cowart-pack-main/skills/Seedance_Pro/SKILL.md',
        data: Buffer.from('---\nname: Seedance_Pro\ndescription: Use when: user asks for Seedance 2.0: multi-shot drama\n---\n\n# Seedance Pro\n\n先阅读 STANDARDS.md 与 docs/camera.md。'),
      },
      {
        name: 'cowart-pack-main/skills/Seedance_Pro/STANDARDS.md',
        data: Buffer.from('RULE_TIMECODE_STRICT'),
      },
      {
        name: 'cowart-pack-main/skills/Seedance_Pro/docs/camera.md',
        data: Buffer.from('RULE_CAMERA_PUSH'),
      },
      {
        name: 'cowart-pack-main/skills/aid-reverse/aid-skill.json',
        data: Buffer.from(JSON.stringify({
          id: 'aid-visual-reverse',
          name: 'AID 视觉反推专家',
          description: '从参考图反推生图提示词',
          systemPrompt: '# AID 反推\n\n提取构图、光影与材质。',
        })),
      },
    ])

    store = new Store(':memory:', new SecretBox(join(dir, 'master.key')))
    assets = new AssetStore(dir, store)
    skills = new SkillStore(BUILTIN_SKILLS, dir)
    engine = new Engine(store, assets, { pollDelays: [10], skills })
    access = new AgentAccess(dir)

    const skillFetch = (async () => new Response(new Uint8Array(ghArchive))) as typeof fetch
    app = await buildApp({
      store,
      assets,
      engine,
      skills,
      agentAccess: access,
      localFiles: true,
      localSkillRoots: [{ tool: 'Claude Code', dir: localRoot }],
      skillFetch,
    })
  })

  afterEach(async () => {
    await app.close()
    store.close()
    rmSync(dir, { recursive: true, force: true })
    rmSync(localRoot, { recursive: true, force: true })
  })

  async function runGraph(graph: ProjectGraph) {
    const p = store.createProject('rc28-test', graph)
    const res = await app.inject({ method: 'POST', url: `/api/projects/${p.id}/run`, payload: {} })
    const events = await engine.wait(res.json().runId)
    const states = new Map<string, any>()
    for (const e of events) if (e.kind === 'node') states.set(e.nodeId, e.state)
    const end = events.at(-1) as Extract<RunEvent, { kind: 'run-end' }>
    return { states, end }
  }

  it('ships 7 built-in plugins and 8 built-in skills across director, image-reverse, and prompt kinds', async () => {
    const pluginsRes = await app.inject({ url: '/api/plugins' })
    expect(pluginsRes.statusCode).toBe(200)
    const pluginIds = pluginsRes.json().plugins.map((p: { id: string }) => p.id)
    expect(pluginIds).toEqual(expect.arrayContaining([
      'vidu-video',
      'gemini-native-image',
      'veo-gemini-video',
      'suno-music-bgm',
      'fish-audio-tts',
      'comfyui-sdxl-flux-image',
      'comfyui-ltx-wan-video',
    ]))

    const skillsRes = await app.inject({ url: '/api/skills' })
    const skillNames = skillsRes.json().map((s: { name: string }) => s.name)
    expect(skillNames).toEqual(expect.arrayContaining([
      'director-short-film',
      'director-product-ad',
      'storyboard-from-script',
      'short-drama-storyboard',
      'ecommerce-marketing-director',
      'motion-comic-storyboard',
      'annotation-visual-reverse',
      'cinematic-continuity-prompt',
    ]))
  })

  it('tests ComfyUI connection, imports a raw ComfyUI API workflow JSON, uploads reference images, and executes on canvas', async () => {
    const conn = await app.inject({
      method: 'POST',
      url: '/api/profiles/test',
      payload: { adapter: 'comfyui', endpoint: `${base}/comfy` },
    })
    expect(conn.json()).toMatchObject({
      status: 'ok',
      models: ['animagine-xl-4.0.safetensors', 'juggernaut-xl.safetensors'],
    })

    const rawComfyWorkflow = {
      '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'animagine-xl-4.0.safetensors' } },
      '2': { class_type: 'CLIPTextEncode', inputs: { text: 'placeholder', clip: ['1', 1] }, _meta: { title: 'Positive Prompt' } },
      '3': { class_type: 'LoadImage', inputs: { image: 'placeholder.png' }, _meta: { title: 'Reference Image' } },
      '5': { class_type: 'KSampler', inputs: { seed: 1, steps: 12, model: ['1', 0], positive: ['2', 0] } },
      '9': { class_type: 'SaveImage', inputs: { filename_prefix: 'Test', images: ['5', 0] } },
    }
    const imp = await app.inject({
      method: 'POST',
      url: '/api/plugins/import',
      headers: { 'content-type': 'application/json', 'x-file-name': encodeURIComponent('anime-ref-workflow.json') },
      payload: rawComfyWorkflow,
    })
    expect(imp.statusCode).toBe(201)
    const pluginId = imp.json().plugin.id as string
    expect(imp.json().plugin.pluginKind).toBe('comfy-workflow')

    const profRes = await app.inject({
      method: 'POST',
      url: `/api/plugins/${pluginId}/create-profile`,
      payload: { endpoint: `${base}/comfy` },
    })
    expect(profRes.statusCode).toBe(201)
    const profId = profRes.json().id as string

    const refAsset = assets.put(PNG, 'image/png', 'ref.png')
    const { states, end } = await runGraph({
      version: 1,
      nodes: [
        { id: 'img', type: 'image', position: { x: 0, y: 0 }, data: { assetId: refAsset.id, mime: 'image/png' } },
        { id: 'gen', type: 'image-gen', position: { x: 320, y: 0 }, data: { profileId: profId, text: '赛博少女站在霓虹天桥' } },
      ],
      edges: [{ id: 'e1', source: 'img', sourceHandle: 'out', target: 'gen', targetHandle: 'ref' }],
    })
    expect(end.status).toBe('done')
    expect(seenUploads).toHaveLength(1)
    expect((seenComfyPrompts[0]!['2'] as any).inputs.text).toContain('赛博少女站在霓虹天桥')
    expect((seenComfyPrompts[0]!['3'] as any).inputs.image).toBe('uploaded_1.png')
    expect(states.get('gen').outputs.out[0]).toMatchObject({ type: 'image', mime: 'image/png' })
  })

  it('executes Vidu async video plugin, Gemini Native sync image plugin (with inlineData), and WaveSpeed AI adapter', async () => {
    const viduProf = (await app.inject({
      method: 'POST',
      url: '/api/plugins/vidu-video/create-profile',
      payload: { endpoint: `${base}/vidu`, model: 'viduq1', apiKey: 'vidu-tok-123' },
    })).json()

    const geminiProf = (await app.inject({
      method: 'POST',
      url: '/api/plugins/gemini-native-image/create-profile',
      payload: { endpoint: `${base}/gemini`, model: 'gemini-2.5-flash-image-preview', apiKey: 'gemini-secret-key' },
    })).json()

    const wsTest = await app.inject({
      method: 'POST',
      url: '/api/profiles/test',
      payload: { adapter: 'wavespeed', endpoint: `${base}/wavespeed`, apiKey: 'ws-key' },
    })
    expect(wsTest.json().status).toBe('ok')

    const wsProf = store.createProfile({
      name: 'WaveSpeed Flux',
      kind: 'image',
      adapter: 'wavespeed',
      endpoint: `${base}/wavespeed`,
      model: 'wavespeed-ai/flux-dev',
      defaults: {},
      apiKey: 'ws-key',
    })

    const refAsset = assets.put(PNG, 'image/png', 'sketch.png')
    const { states, end } = await runGraph({
      version: 1,
      nodes: [
        { id: 'ref', type: 'image', position: { x: 0, y: 0 }, data: { assetId: refAsset.id, mime: 'image/png' } },
        { id: 'gimg', type: 'image-gen', position: { x: 300, y: 0 }, data: { profileId: geminiProf.id, text: '把草图细化为赛博街景' } },
        { id: 'wimg', type: 'image-gen', position: { x: 300, y: 260 }, data: { profileId: wsProf.id, text: '未来城市全景' } },
        { id: 'vvid', type: 'video-gen', position: { x: 640, y: 0 }, data: { profileId: viduProf.id, text: '镜头缓缓推进', params: { duration: 4, aspect_ratio: '16:9' } } },
      ],
      edges: [
        { id: 'e1', source: 'ref', sourceHandle: 'out', target: 'gimg', targetHandle: 'ref' },
        { id: 'e2', source: 'gimg', sourceHandle: 'out', target: 'vvid', targetHandle: 'first' },
      ],
    })
    expect(end.status).toBe('done')
    expect(seenViduAuth).toEqual(['Token vidu-tok-123'])
    expect(JSON.stringify(seenGeminiParts[0])).toContain('inlineData')
    expect(states.get('gimg').outputs.out[0]).toMatchObject({ type: 'image', mime: 'image/png' })
    expect(states.get('wimg').outputs.out[0]).toMatchObject({ type: 'image', mime: 'image/png' })
    expect(states.get('vvid').outputs.out[0]).toMatchObject({ type: 'video', mime: 'video/mp4' })
  })

  it('batch-imports multi-skill repos via DSH github: specifier (fixing YAML colons + aid-skill.json + sibling docs), discovers local skills, and exports Agent Plugin .zip', async () => {
    const imp = await app.inject({
      method: 'POST',
      url: '/api/skills/import-url',
      payload: { url: 'github:demo-org/cowart-pack@main#path:/skills' },
    })
    expect(imp.statusCode).toBe(201)
    expect(imp.json().count).toBe(2)
    expect(imp.json().imported.map((s: { name: string }) => s.name).sort()).toEqual(['aid-visual-reverse', 'seedance-pro'])

    const inst = skills.instructions('seedance-pro')!
    expect(inst).toContain('RULE_TIMECODE_STRICT')
    expect(inst).toContain('RULE_CAMERA_PUSH')
    expect(skills.instructions('aid-visual-reverse')).toContain('提取构图、光影与材质')

    // Local skill discovery & confined import
    const disc = await app.inject({ url: '/api/skills/discover-local' })
    expect(disc.json()).toMatchObject({
      available: true,
      skills: [expect.objectContaining({ name: 'claudeskill-demo', sourceTool: 'Claude Code', installed: false })],
    })

    const badLocal = await app.inject({
      method: 'POST',
      url: '/api/skills/import-local',
      payload: { dir },
    })
    expect(badLocal.statusCode).toBe(400)

    const okLocal = await app.inject({
      method: 'POST',
      url: '/api/skills/import-local',
      payload: { dir: disc.json().skills[0].dir },
    })
    expect(okLocal.statusCode).toBe(201)
    expect(okLocal.json().name).toBe('claudeskill-demo')

    // Portable Agent Plugin v1.0.0 .zip bundle + MCP `plugins` tool
    access.enable()
    const zipRes = await app.inject({ url: '/api/agent-access/plugin.zip' })
    expect(zipRes.statusCode).toBe(200)
    const zipEntries = readZip(zipRes.rawPayload).map((e) => e.name)
    expect(zipEntries).toEqual(expect.arrayContaining([
      'plugin.json',
      '.claude-plugin/plugin.json',
      '.codex-plugin/plugin.json',
      '.mcp.json',
      'skills/haizhu-canvas/SKILL.md',
    ]))

    const mcpList = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${access.token()}` },
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'plugins', arguments: { action: 'list' } } },
    })
    expect(mcpList.statusCode).toBe(200)
    const parsedMcp = JSON.parse(mcpList.json().result.content[0].text)
    expect(parsedMcp.plugins.length).toBeGreaterThanOrEqual(7)
  })
})
