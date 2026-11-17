import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import Fastify, { type FastifyInstance } from 'fastify'
import { deflateSync } from 'node:zlib'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildApp } from './app'
import { AssetStore } from './assets'
import { Store } from './db'
import { Engine } from './engine'
import { SecretBox } from './secrets'
import { SkillStore } from './skills'
import { AccountStore } from './accounts'
import { Workspaces } from './workspaces'
import { AgentAccess, hubFor, type ChangeEvent } from './agent'
import { ffmpegInfo } from './media'

/* rc.16: agents on the canvas over MCP (Claude Code etc.) */

const BUILTIN = fileURLToPath(new URL('../skills', import.meta.url))
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAAABJRU5ErkJggg==', 'base64')

function makeSolidPng(width: number, height: number): Buffer {
  const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
    for (let i = 8; i; i--) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    return value
  })
  const chunk = (type: string, body: Buffer) => {
    const buf = Buffer.alloc(body.length + 12)
    buf.writeUInt32BE(body.length, 0)
    buf.write(type, 4, 4, 'ascii')
    body.copy(buf, 8)
    let crc = 0xffffffff
    for (let i = 4; i < buf.length - 4; i++) crc = crcTable[(crc ^ buf[i]!) & 255]! ^ (crc >>> 8)
    buf.writeUInt32BE((crc ^ 0xffffffff) >>> 0, buf.length - 4)
    return buf
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // RGB
  const scanlines = Buffer.alloc(height * (1 + width * 3), 0x80)
  for (let y = 0; y < height; y++) scanlines[y * (1 + width * 3)] = 0
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(scanlines)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

const WIDE_PNG = makeSolidPng(6, 4)

let mock: FastifyInstance
let M = ''
let images = 0
const prompts: string[] = []
beforeAll(async () => {
  mock = Fastify({ bodyLimit: 50 * 1024 * 1024 })
  mock.post('/v1/images/generations', async (req) => {
    images++
    prompts.push((req.body as { prompt: string }).prompt)
    return { data: [{ b64_json: WIDE_PNG.toString('base64') }] }
  })
  await mock.listen({ port: 0, host: '127.0.0.1' })
  M = `http://127.0.0.1:${(mock.server.address() as { port: number }).port}/v1`
})
afterAll(async () => { await mock.close() })

let dir: string, store: Store, assets: AssetStore, engine: Engine, app: FastifyInstance, access: AgentAccess
beforeEach(async () => {
  images = 0; prompts.length = 0
  dir = mkdtempSync(join(tmpdir(), 'hzc-mcp-'))
  store = new Store(':memory:', new SecretBox(join(dir, 'master.key')))
  assets = new AssetStore(dir, store)
  const skills = new SkillStore(BUILTIN, dir)
  engine = new Engine(store, assets, { pollDelays: [5], skills })
  access = new AgentAccess(dir)
  app = await buildApp({ store, assets, engine, skills, agentAccess: access, localFiles: true })
})
afterEach(async () => { await app.close(); store.close(); rmSync(dir, { recursive: true, force: true }) })

let seq = 0
const rpc = async (method: string, params: unknown, key = access.token(), headers: Record<string, string> = {}) =>
  app.inject({ method: 'POST', url: '/mcp', headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}), ...headers }, payload: { jsonrpc: '2.0', id: ++seq, method, params } })
/** call a tool; returns its parsed JSON answer (or the raw result for errors / images) */
async function tool(name: string, args: Record<string, unknown> = {}) {
  const res = await rpc('tools/call', { name, arguments: args })
  expect(res.statusCode, res.body).toBe(200)
  const r = res.json().result as { content: { type: string; text?: string }[]; isError?: boolean }
  if (r.isError) return { error: r.content[0]!.text! } as Record<string, any>
  return r.content.length === 1 && r.content[0]!.type === 'text' ? JSON.parse(r.content[0]!.text!) : r
}

describe('MCP access', () => {
  it('is off until allowed in the settings; then needs the key', async () => {
    let res = await rpc('initialize', {}, 'hzc_whatever_key_that_is_long_enough')
    expect(res.statusCode).toBe(401)
    expect(res.json().error.message).toMatch(/Agent access is off/)
    const on = await app.inject({ method: 'POST', url: '/api/agent-access', payload: { action: 'enable' } })
    expect(on.json()).toMatchObject({ mode: 'local', enabled: true, localFiles: true })
    const key = on.json().token as string
    expect(key).toMatch(/^hzc_/)
    expect((await rpc('initialize', {}, 'hzc_wrong_wrong_wrong_wrong_wrong')).statusCode).toBe(401)
    res = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '1' } }, key)
    expect(res.statusCode).toBe(200)
    expect(res.json().result).toMatchObject({ protocolVersion: '2025-06-18', serverInfo: { name: 'haizhu-infinity-canvas' }, capabilities: { tools: {} } })
    expect(res.json().result.instructions).toMatch(/confirm_cost/)
    // an unknown protocol version gets ours; a notification gets 202 and no body
    expect((await rpc('initialize', { protocolVersion: '1999-01-01' }, key)).json().result.protocolVersion).toBe('2025-11-25')
    const note = await app.inject({ method: 'POST', url: '/mcp', headers: { authorization: `Bearer ${key}` }, payload: { jsonrpc: '2.0', method: 'notifications/initialized' } })
    expect(note.statusCode).toBe(202)
    expect(note.body).toBe('')
    // a new key replaces the old one; turning it off locks agents out again
    const rotated = (await app.inject({ method: 'POST', url: '/api/agent-access', payload: { action: 'rotate' } })).json().token
    expect(rotated).not.toBe(key)
    expect((await rpc('ping', {}, key)).statusCode).toBe(401)
    expect((await rpc('ping', {}, rotated)).statusCode).toBe(200)
    expect((await app.inject({ method: 'DELETE', url: '/api/agent-access' })).statusCode).toBe(204)
    expect((await rpc('ping', {}, rotated)).statusCode).toBe(401)
  })

  it('refuses web pages from other sites, unknown protocol versions; GET has no stream', async () => {
    access.enable()
    expect((await rpc('ping', {}, access.token(), { origin: 'https://evil.example' })).statusCode).toBe(403)
    expect((await rpc('ping', {}, access.token(), { 'mcp-protocol-version': '2099-01-01' })).statusCode).toBe(400)
    expect((await app.inject({ method: 'GET', url: '/mcp' })).statusCode).toBe(405)
    expect((await app.inject({ method: 'GET', url: '/.well-known/oauth-protected-resource' })).statusCode).toBe(404)
    const list = await rpc('tools/list', {})
    const names = list.json().result.tools.map((t: { name: string }) => t.name)
    expect(names).toEqual(expect.arrayContaining(['list_projects', 'get_canvas', 'add_nodes', 'group_nodes', 'character_studio', 'split_character_grid', 'run', 'wait_for_run', 'get_results', 'view_asset', 'prompt_guide']))
    expect((await rpc('nope', {})).json().error.code).toBe(-32601)
  })
})

describe('MCP tools', () => {
  beforeEach(() => { access.enable() })

  it('builds a workflow, asks before paid generation, runs it and reads the result', async () => {
    const img = store.createProfile({ name: '画图', kind: 'image', adapter: 'openai-compat', endpoint: M, model: 'gpt-image-1', apiKey: 'k', cost: { amount: 0.3, currency: 'CNY' } })
    const events: ChangeEvent[] = []
    hubFor(store).on((e) => events.push(e))
    const { project_id } = await tool('create_project', { name: 'Agent 画布' })
    const models = await tool('list_models')
    expect(models.models).toEqual([expect.objectContaining({ name: '画图', kind: 'image', price_per_call: { amount: 0.3, currency: 'CNY' } })])
    expect(JSON.stringify(models)).not.toContain('"k"')

    // a wrong wire is refused with the reason, and nothing is saved
    const bad = await tool('add_nodes', { project_id, nodes: [{ key: 'p', type: 'text', text: 'x' }, { key: 'g', type: 'image-gen' }], edges: [{ from: 'p', to: 'g', to_port: 'ref' }] })
    expect(bad.error).toMatch(/类型不兼容/)
    expect(store.getProject(project_id)!.graph.nodes).toHaveLength(0)

    const added = await tool('add_nodes', {
      project_id,
      nodes: [{ key: 'idea', type: 'text', text: '一只橘猫坐在礁石上看日落' }, { key: 'pic', type: 'image-gen', params: { aspect_ratio: '16:9', count: 1, bogus: 1 } }],
      edges: [{ from: 'idea', to: 'pic', to_port: 'prompt' }],
    })
    expect(Object.keys(added.created)).toEqual(['idea', 'pic'])
    expect(added.warnings).toEqual([expect.stringMatching(/bogus/)])
    const pic = added.created.pic
    const canvas = await tool('get_canvas', { project_id })
    expect(canvas.nodes.find((n: any) => n.id === pic)).toMatchObject({ type: 'image-gen', params: { aspect_ratio: '16:9', count: 1 }, model: { id: img.id, name: '画图' } })
    expect(canvas.edges).toEqual([{ from: added.created.idea, from_port: 'out', to: pic, to_port: 'prompt' }])
    expect(events.some((e) => e.kind === 'project' && e.projectId === project_id && e.source === 'agent')).toBe(true)

    // paid work waits for the person's go-ahead
    const ask = await tool('run', { project_id })
    expect(ask).toMatchObject({ started: false, needs_confirmation: true, totals: { CNY: 0.3 } })
    expect(images).toBe(0)
    const done = await tool('run', { project_id, confirm_cost: true, wait_seconds: 30 })
    expect(done).toMatchObject({ started: true, status: 'done' })
    expect(prompts).toEqual(['一只橘猫坐在礁石上看日落'])
    expect(events.some((e) => e.kind === 'run')).toBe(true)

    const results = await tool('get_results', { project_id, node_ids: [pic] })
    const out = results.results[0].outputs.out[0]
    expect(out).toMatchObject({ type: 'image', mime: 'image/png' })
    expect(out.path).toContain(dir)
    const view = await tool('view_asset', { asset_id: out.asset_id })
    expect(view.content.map((c: { type: string }) => c.type)).toEqual(['text', 'image'])

    // change the prompt: only that node runs again
    await tool('update_node', { project_id, node_id: added.created.idea, text: '一只橘猫在雨中奔跑' })
    expect((await tool('estimate', { project_id })).calls).toHaveLength(1)
    const again = await tool('run', { project_id, confirm_cost: true })
    expect((await tool('wait_for_run', { run_id: again.run_id, timeout_seconds: 30 })).status).toBe('done')
    expect(prompts).toEqual(['一只橘猫坐在礁石上看日落', '一只橘猫在雨中奔跑'])

    // a group frame: listed with its members, never run
    const grp = await tool('group_nodes', { project_id, node_ids: [added.created.idea, pic], name: '第一场' })
    const withGroup = await tool('get_canvas', { project_id })
    expect(withGroup.nodes[0]).toEqual({ id: grp.group_id, type: 'group', label: '第一场', members: [added.created.idea, pic] })
    expect((await tool('estimate', { project_id })).calls).toHaveLength(0)
    const removed = await tool('remove', { project_id, node_ids: [added.created.idea] })
    expect(removed).toEqual({ removed_nodes: 1, removed_edges: 1 })
  })

  it('rc.22: an agent builds a batch, sees the entries in the estimate, runs it and tags the results', async () => {
    store.createProfile({ name: '画图', kind: 'image', adapter: 'openai-compat', endpoint: M, model: 'gpt-image-1', apiKey: 'k', cost: { amount: 0.3, currency: 'CNY' } })
    const { project_id } = await tool('create_project', { name: '批量' })
    const added = await tool('add_nodes', {
      project_id,
      nodes: [{ key: 'list', type: 'batch', text: '橘猫\n黑猫\n白猫', params: { source: 'lines', limit: 2, files: [] } }, { key: 'pic', type: 'image-gen' }],
      edges: [{ from: 'list', to: 'pic', to_port: 'prompt' }],
    })
    expect(added.warnings ?? []).toEqual([])
    const est = await tool('estimate', { project_id })
    expect(est.calls).toEqual([expect.objectContaining({ node_id: added.created.pic, entries: 2, reused_entries: 0, cost: { amount: 0.6, currency: 'CNY' } })])
    const done = await tool('run', { project_id, confirm_cost: true, wait_seconds: 30 })
    expect(done.status).toBe('done')
    expect(done.nodes.find((n: any) => n.node_id === added.created.pic).entries).toEqual({ total: 2, done: 2, reused: 0 })
    expect(prompts.sort()).toEqual(['橘猫', '黑猫'])
    const res = await tool('get_results', { project_id, node_ids: [added.created.pic] })
    const outs = res.results[0].outputs.out
    expect(outs.map((o: any) => o.entry)).toEqual(['橘猫', '黑猫'])
    expect((await tool('pick_result', { project_id, node_id: added.created.pic, index: 0 })).error).toMatch(/批量结果/)
    const tagged = await tool('tag_results', { project_id, node_id: added.created.pic, tags: [{ result_key: outs[0].result_key, tag: 'good' }, { result_key: outs[1].result_key, tag: 'reject' }] })
    expect(tagged.tags).toEqual({ [outs[0].result_key]: 'good', [outs[1].result_key]: 'reject' })
    const again = await tool('get_results', { project_id, node_ids: [added.created.pic] })
    expect(again.results[0].outputs.out.map((o: any) => o.tag)).toEqual(['good', 'reject'])
    expect((await tool('tag_results', { project_id, node_id: added.created.pic, tags: [{ result_key: 'nope', tag: 'good' }] })).error).toMatch(/result_key/)
    // a file batch from asset ids: all of one kind
    const up = await tool('upload_asset', { data_base64: PNG.toString('base64'), mime: 'image/png', name: 'a.png' })
    const files = await tool('update_node', { project_id, node_id: added.created.list, params: { source: 'files', files: [up.asset_id, up.asset_id] } })
    expect(files.warnings ?? []).toEqual([])
    expect(store.getProject(project_id)!.graph.nodes.find((n) => n.id === added.created.list)!.data.params!.files).toEqual([
      { assetId: up.asset_id, mime: 'image/png', name: 'a.png' }, { assetId: up.asset_id, mime: 'image/png', name: 'a.png' },
    ])
  })

  it('rc.23: each agent edit is recorded with who made it and what changed; undo keeps later edits', async () => {
    await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '3.0' } })
    const events: ChangeEvent[] = []
    hubFor(store).on((e) => events.push(e))
    const { project_id } = await tool('create_project', { name: '改动记录' })
    const added = await tool('add_nodes', { project_id, nodes: [{ key: 'a', type: 'text', text: '甲' }, { key: 'b', type: 'text', text: '乙' }] })
    const ev = events.find((e) => e.kind === 'project' && e.change) as Extract<ChangeEvent, { kind: 'project' }>
    expect(ev.change).toMatchObject({ client: 'Claude Code', summary: '添加了 2 个节点', nodeIds: [added.created.a, added.created.b] })
    const list = (await app.inject({ method: 'GET', url: `/api/projects/${project_id}/agent-changes` })).json().changes
    expect(list).toEqual([expect.objectContaining({ id: ev.change!.id, client: 'Claude Code', tool: 'add_nodes', summary: '添加了 2 个节点', undone: false })])

    // you then edit one of the nodes it added
    const p = store.getProject(project_id)!
    store.saveProject(project_id, { graph: { ...p.graph, nodes: p.graph.nodes.map((n) => (n.id === added.created.a ? { ...n, data: { ...n.data, text: '我改过' } } : n)) } })
    const undo = await app.inject({ method: 'POST', url: `/api/projects/${project_id}/agent-changes/${ev.change!.id}/undo` })
    expect(undo.statusCode).toBe(200)
    expect(undo.json()).toMatchObject({ restored: 1, kept: 1, client: 'Claude Code' })
    expect(store.getProject(project_id)!.graph.nodes.map((n) => n.data.text)).toEqual(['我改过'])
    expect(store.listSnapshots(project_id).some((s) => s.label === '撤销 Claude Code 的改动前')).toBe(true)
    expect((await app.inject({ method: 'POST', url: `/api/projects/${project_id}/agent-changes/${ev.change!.id}/undo` })).statusCode).toBe(409)
    // an edit that changes nothing is not recorded
    await tool('update_node', { project_id, node_id: added.created.a, text: '我改过' })
    expect((await app.inject({ method: 'GET', url: `/api/projects/${project_id}/agent-changes` })).json().changes).toHaveLength(1)
  })

  it('uploads local files as input nodes and subjects; prompt_guide follows the target model', async () => {
    store.createProfile({ name: 'Seedance', kind: 'video', adapter: 'ark', endpoint: 'http://127.0.0.1:9/ark', model: 'doubao-seedance-2-5', apiKey: 'k' })
    const { project_id } = await tool('create_project', { name: 'x' })
    const file = join(dir, 'cat.png')
    writeFileSync(file, PNG)
    const up = await tool('upload_asset', { path: file, project_id })
    expect(up).toMatchObject({ mime: 'image/png', node_id: expect.stringMatching(/^n_/) })
    expect((await tool('upload_asset', { path: 'relative.png' })).error).toMatch(/绝对路径/)
    const s = await tool('add_nodes', { project_id, nodes: [{ key: 's', type: 'subject', text: '橘色短毛猫', params: { name: '小橘', kind: 'character', images: [up.asset_id] } }, { key: 'v', type: 'video-gen', text: '@小橘 跑向镜头', params: { duration: 5 } }] })
    const canvas = await tool('get_canvas', { project_id })
    expect(canvas.nodes.find((n: any) => n.id === s.created.s)).toMatchObject({ label: '@小橘', text: '橘色短毛猫', params: { name: '小橘', images: [{ assetId: up.asset_id, mime: 'image/png' }] } })
    const guide = await tool('prompt_guide', { project_id, node_id: s.created.v })
    expect(guide).toMatchObject({ family: 'seedance' })
    expect(guide.rules.length).toBeGreaterThan(2)
    expect((await tool('update_node', { project_id, node_id: s.created.v, model: 'nope' })).error).toMatch(/找不到模型/)
  })

  it('rc.26: imports a character card via character_studio, syncs its anchor, expands the character, and slices a turnaround grid', async () => {
    store.createProfile({ name: '画图', kind: 'image', adapter: 'openai-compat', endpoint: M, model: 'nano-banana-2', defaults: { _imageRefs: 'json' }, apiKey: 'k', cost: { amount: 0.2, currency: 'CNY' } })
    const { project_id } = await tool('create_project', { name: '角色工坊 MCP' })
    const created = await tool('character_studio', {
      project_id,
      card_json: {
        spec: 'chara_card_v2',
        data: { name: '林 星澜', description: '雾银长发与冰蓝夹克', creator_notes: 'SECRET_NOTE', first_mes: 'SECRET_CHAT' },
      },
      template: 'sci-fi',
      outputs: ['turnaround'],
    })
    expect(created).toMatchObject({
      handle: '@林_星澜',
      updated_existing: false,
      reference_count: 0,
      anchor_node_id: expect.stringMatching(/^n_/),
    })
    expect(created.initial_run_node_ids).toEqual([created.anchor_node_id])
    expect(images).toBe(0)

    // Run the identity anchor first; waitRun syncs it into @林_星澜 headlessly
    const anchorRun = await tool('run', { project_id, node_ids: created.initial_run_node_ids, confirm_cost: true, wait_seconds: 30 })
    expect(anchorRun.status).toBe('done')
    expect(prompts[0]).not.toMatch(/SECRET_NOTE|SECRET_CHAT/)
    const afterAnchor = store.getProject(project_id)!.graph.nodes.find((n) => n.id === created.subject_node_id)!
    expect(afterAnchor.data.params?.images).toHaveLength(1)

    // Run the turnaround node, then expand the existing @林_星澜 subject with expressions
    const turnaroundId = created.output_nodes[0].node_id as string
    const turnaroundRun = await tool('run', { project_id, node_ids: [turnaroundId], confirm_cost: true, wait_seconds: 30 })
    expect(turnaroundRun.status).toBe('done')

    const expanded = await tool('character_studio', {
      project_id,
      subject_node_id: created.subject_node_id,
      description: '雾银长发与冰蓝夹克，新增星轨耳扣',
      outputs: ['expressions'],
    })
    expect(expanded).toMatchObject({
      subject_node_id: created.subject_node_id,
      handle: '@林_星澜',
      updated_existing: true,
      reference_count: 1,
    })
    expect(expanded.anchor_node_id).toBeUndefined()

    const ff = await ffmpegInfo()
    if (ff.ok) {
      const split = await tool('split_character_grid', { project_id, node_id: turnaroundId })
      expect(split).toMatchObject({
        preset: 'turnaround',
        rows: 1,
        cols: 3,
        synced_subject_references: 3,
      })
      expect(split.created_nodes.map((n: any) => n.label)).toEqual([
        '@林_星澜 · 正面全身',
        '@林_星澜 · 侧面全身',
        '@林_星澜 · 背面全身',
      ])
      const finalSubject = store.getProject(project_id)!.graph.nodes.find((n) => n.id === created.subject_node_id)!
      expect(finalSubject.data.params?.images).toHaveLength(4)
    }
  })
})

describe('the page saving a canvas an agent changed', () => {
  it('a save based on an old revision is refused with the current canvas', async () => {
    const p = store.createProject('x')
    const first = await app.inject({ method: 'PUT', url: `/api/projects/${p.id}`, payload: { graph: p.graph, baseRev: p.updatedAt } })
    expect(first.statusCode).toBe(200)
    const stale = await app.inject({ method: 'PUT', url: `/api/projects/${p.id}`, payload: { graph: p.graph, baseRev: p.updatedAt } })
    expect(stale.statusCode).toBe(409)
    expect(stale.json().project.updatedAt).toBe(first.json().updatedAt)
    expect(first.json().updatedAt > p.updatedAt).toBe(true)
  })
})

describe('MCP in accounts mode', () => {
  it('each account has its own key and only ever sees its own canvases', async () => {
    const adir = mkdtempSync(join(tmpdir(), 'hzc-mcp-acct-'))
    const accounts = new AccountStore(join(adir, 'accounts.sqlite'))
    const workspaces = new Workspaces(adir, { secrets: new SecretBox(join(adir, 'master.key')) })
    const a = await buildApp({ accounts: { accounts, workspaces, signup: true } })
    try {
      const keyFor = async (email: string) => {
        const res = await a.inject({ method: 'POST', url: '/api/auth/signup', headers: { origin: 'http://localhost' }, payload: { email, password: 'teal-lantern-42' } })
        const cookie = String(res.headers['set-cookie']).split(';')[0]!
        await a.inject({ method: 'POST', url: '/api/projects', headers: { cookie, origin: 'http://localhost' }, payload: { name: `${email} 的画布` } })
        const on = await a.inject({ method: 'POST', url: '/api/agent-access', headers: { cookie, origin: 'http://localhost' }, payload: {} })
        expect(on.json()).toMatchObject({ mode: 'account', enabled: true })
        return on.json().token as string
      }
      const ka = await keyFor('ann@example.com'), kb = await keyFor('bob@example.com')
      const list = async (key: string) => {
        const res = await a.inject({ method: 'POST', url: '/mcp', headers: { authorization: `Bearer ${key}` }, payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_projects', arguments: {} } } })
        return JSON.parse(res.json().result.content[0].text).projects.map((p: { name: string }) => p.name)
      }
      expect(await list(ka)).toEqual(['ann@example.com 的画布'])
      expect(await list(kb)).toEqual(['bob@example.com 的画布'])
      // a wrong key gets nobody's canvases
      const res = await a.inject({ method: 'POST', url: '/mcp', headers: { authorization: 'Bearer hzc_not_a_real_key_at_all_0000' }, payload: { jsonrpc: '2.0', id: 1, method: 'ping' } })
      expect(res.statusCode).toBe(401)
    } finally { await a.close(); workspaces.closeAll(); accounts.close(); rmSync(adir, { recursive: true, force: true }) }
  })
})
