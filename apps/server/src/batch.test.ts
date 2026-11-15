import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import Fastify, { type FastifyInstance } from 'fastify'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MAX_BATCH_RUNS, resultKey, type GraphEdge, type GraphNode, type ProjectGraph, type RunEvent } from '@hzc/core'
import { buildApp } from './app'
import { AssetStore } from './assets'
import { Store } from './db'
import { Engine } from './engine'
import { SecretBox } from './secrets'
import { SkillStore } from './skills'
import { fileURLToPath } from 'node:url'

const BUILTIN_SKILLS = fileURLToPath(new URL('../skills', import.meta.url))

// rc.22 批量: nodes downstream of a batch run once per entry, each entry cached and priced on its own.

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const DELAY = 60
let mock: FastifyInstance
let M = ''
let calls: string[] = []
let inFlight = 0, peak = 0
let failOn = ''
beforeAll(async () => {
  mock = Fastify({ forceCloseConnections: true })
  mock.post('/v1/chat/completions', async (req, reply) => {
    const b = req.body as { model: string; messages: { content: string }[] }
    const text = String(b.messages.at(-1)!.content)
    calls.push(text)
    inFlight++; peak = Math.max(peak, inFlight)
    await new Promise((r) => setTimeout(r, DELAY))
    inFlight--
    if (failOn && text.includes(failOn)) return reply.code(400).send({ error: { message: `refused: ${failOn}` } })
    return { choices: [{ message: { content: `OUT:${text}` } }] }
  })
  await mock.listen({ port: 0, host: '127.0.0.1' })
  M = `http://127.0.0.1:${(mock.server.address() as { port: number }).port}`
})
afterAll(async () => { await mock.close() })

let dir: string, store: Store, assets: AssetStore, engine: Engine, app: FastifyInstance
beforeEach(async () => {
  calls = []; inFlight = 0; peak = 0; failOn = ''
  dir = mkdtempSync(join(tmpdir(), 'hzc-batch-'))
  store = new Store(':memory:', new SecretBox(join(dir, 'master.key')))
  assets = new AssetStore(dir, store)
  const skills = new SkillStore(BUILTIN_SKILLS, dir)
  engine = new Engine(store, assets, { skills })
  app = await buildApp({ store, assets, engine, skills })
})
afterEach(async () => { await app.close(); store.close(); rmSync(dir, { recursive: true, force: true }) })

const llm = (name = 'm', cost?: number) =>
  store.createProfile({ name, kind: 'llm', adapter: 'openai-compat', endpoint: `${M}/v1`, model: name, defaults: {}, apiKey: 'k', ...(cost ? { cost: { amount: cost, currency: 'CNY' } } : {}) })
const node = (id: string, type: string, data: GraphNode['data'] = {}, y = 0): GraphNode => ({ id, type, position: { x: 0, y }, data })
const edge = (source: string, target: string, targetHandle = 'in', sourceHandle = 'out'): GraphEdge => ({ id: `${source}>${target}:${targetHandle}`, source, sourceHandle, target, targetHandle })
const graph = (nodes: GraphNode[], edges: GraphEdge[]): ProjectGraph => ({ version: 1, nodes, edges })

async function run(projectId: string, g: ProjectGraph) {
  store.saveProject(projectId, { graph: g })
  const events = await engine.wait(engine.start(projectId, g))
  const last = new Map<string, any>()
  for (const e of events) if (e.kind === 'node') last.set(e.nodeId, e.state)
  return { last, end: (events.at(-1) as Extract<RunEvent, { kind: 'run-end' }>).status, events }
}
const texts = (state: any, port = 'out') => (state.outputs?.[port] ?? []).map((v: any) => v.text)

describe('batch runs', () => {
  it('runs a node once per line, in parallel within the model limit, tags each result, and gathers them in a preview', async () => {
    const m = llm()
    const g = graph(
      [node('b', 'batch', { text: '猫\n狗\n\n鸟\n鱼', params: { limit: 3 } }), node('m', 'llm', { profileId: m.id }), node('p', 'preview')],
      [edge('b', 'm'), edge('m', 'p')],
    )
    const p = store.createProject('t', g)
    const r = await run(p.id, g)
    expect(r.end).toBe('done')
    expect(calls.sort()).toEqual(['狗', '猫', '鸟'])                   // the limit: 3 of 4 lines
    expect(peak).toBe(3)                                                // all at once (3 per model)
    expect(texts(r.last.get('m'))).toEqual(['OUT:猫', 'OUT:狗', 'OUT:鸟']) // in line order
    expect(r.last.get('m').outputs.out.map((v: any) => v.batch)).toEqual([{ i: 0, label: '猫' }, { i: 1, label: '狗' }, { i: 2, label: '鸟' }])
    expect(r.last.get('m').batch).toEqual({ total: 3, done: 3, cached: 0, failed: [] })
    expect(texts(r.last.get('p'), 'in')).toEqual(['OUT:猫', 'OUT:狗', 'OUT:鸟']) // the preview runs once, with all of them

    // the same again: nothing is called, the whole node is reused
    calls = []
    const again = await run(p.id, g)
    expect(calls).toEqual([])
    expect(again.last.get('m').status).toBe('cached')

    // new and reordered lines: only the new one is called; the others are reused entry by entry
    const g2 = graph([{ ...g.nodes[0]!, data: { text: '鸟\n猫\n蛇', params: { limit: 3 } } }, ...g.nodes.slice(1)], g.edges)
    calls = []
    const r2 = await run(p.id, g2)
    expect(calls).toEqual(['蛇'])
    expect(texts(r2.last.get('m'))).toEqual(['OUT:鸟', 'OUT:猫', 'OUT:蛇'])
    expect(r2.last.get('m').batch).toMatchObject({ total: 3, done: 3, cached: 2 })
    expect(store.listNodeVersions(p.id, 'm')).toHaveLength(2)
  })

  it('a chain follows the batch entry by entry; a failed entry is reported, skipped downstream, and retried alone', async () => {
    const m = llm()
    failOn = '坏'
    const g = graph(
      [node('b', 'batch', { text: '好的\n坏的\n也好' }), node('m1', 'llm', { profileId: m.id }), node('m2', 'llm', { profileId: m.id }, 200)],
      [edge('b', 'm1'), edge('m1', 'm2')],
    )
    const p = store.createProject('t', g)
    const r = await run(p.id, g)
    expect(r.end).toBe('error')                                   // not everything worked: the run says so
    const m1 = r.last.get('m1')
    expect(m1.status).toBe('done')                                // …but what worked is kept and flows on
    expect(texts(m1)).toEqual(['OUT:好的', 'OUT:也好'])
    expect(m1.batch.failed).toEqual([{ label: '坏的', error: expect.stringContaining('refused') }])
    const m2 = r.last.get('m2')
    expect(texts(m2)).toEqual(['OUT:OUT:好的', 'OUT:OUT:也好'])
    expect(m2.batch.failed).toEqual([{ label: '坏的', error: '上游这一条没有成功' }])
    expect(m2.outputs.out.map((v: any) => v.batch.i)).toEqual([0, 2])

    failOn = ''
    calls = []
    const retry = await run(p.id, g)
    expect(retry.end).toBe('done')
    expect(calls).toEqual(['坏的', 'OUT:坏的'])                    // only the failed entry, down the chain
    expect(texts(retry.last.get('m2'))).toEqual(['OUT:OUT:好的', 'OUT:OUT:坏的', 'OUT:OUT:也好'])
  })

  it('every entry failing is an error; an empty batch is an error before anything is called', async () => {
    const m = llm()
    failOn = 'x'
    const g = graph([node('b', 'batch', { text: 'x1\nx2' }), node('m', 'llm', { profileId: m.id })], [edge('b', 'm')])
    const p = store.createProject('t', g)
    const r = await run(p.id, g)
    expect(r.last.get('m').status).toBe('error')
    expect(r.last.get('m').error).toMatch(/^2 条都没有成功。「x1」：/)

    calls = []
    const empty = graph([node('b', 'batch', { text: '  \n' }), node('m', 'llm', { profileId: m.id })], [edge('b', 'm')])
    const r2 = await run(p.id, empty)
    expect(r2.last.get('b').status).toBe('error')
    expect(r2.last.get('m').status).toBe('skipped')
    expect(calls).toEqual([])
  })

  it('two batches cross (every combination) or pair (in order); too many runs are refused', async () => {
    const m = llm()
    const g = (join?: string) => graph(
      [node('a', 'batch', { text: '猫\n狗' }, 0), node('s', 'batch', { text: '水彩\n油画\n像素' }, 300), node('m', 'llm', { profileId: m.id, params: join ? { batchJoin: join } : {} }, 100)],
      [edge('a', 'm'), edge('s', 'm')],
    )
    const p = store.createProject('t', g())
    const cross = await run(p.id, g())
    expect(texts(cross.last.get('m'))).toEqual(['OUT:猫\n\n水彩', 'OUT:猫\n\n油画', 'OUT:猫\n\n像素', 'OUT:狗\n\n水彩', 'OUT:狗\n\n油画', 'OUT:狗\n\n像素'])
    expect(cross.last.get('m').outputs.out[4].batch.label).toBe('狗 × 油画')
    calls = []
    const zip = await run(p.id, g('zip'))
    expect(calls).toEqual([])                                     // both pairs were already made by the cross
    expect(texts(zip.last.get('m'))).toEqual(['OUT:猫\n\n水彩', 'OUT:狗\n\n油画'])

    const many = Array.from({ length: 20 }, (_, i) => `l${i}`).join('\n')
    const big = graph(
      [node('a', 'batch', { text: many }, 0), node('s', 'batch', { text: many }, 300), node('m', 'llm', { profileId: m.id }, 100)],
      [edge('a', 'm'), edge('s', 'm')],
    )
    calls = []
    const over = await run(p.id, big)
    expect(over.last.get('m').status).toBe('error')
    expect(over.last.get('m').error).toContain(`要运行 400 次，超过单次上限 ${MAX_BATCH_RUNS} 次`)
    expect(calls).toEqual([])
    const est = engine.estimate(p.id, big)
    expect(est.items.find((i) => i.nodeId === 'm')!.batch).toEqual({ items: 0, cached: 0, over: true })
  })

  it('the estimate prices each entry and counts the ones it will reuse', async () => {
    const m = llm('priced', 0.5)
    const g = graph([node('b', 'batch', { text: 'a\nb\nc\nd' }), node('m', 'llm', { profileId: m.id })], [edge('b', 'm')])
    const p = store.createProject('t', g)
    const first = engine.estimate(p.id, g)
    expect(first.items).toEqual([expect.objectContaining({ nodeId: 'm', cached: false, cost: { amount: 2, currency: 'CNY' }, batch: { items: 4, cached: 0 } })])
    expect(first.totals).toEqual({ CNY: 2 })
    await run(p.id, graph([node('b', 'batch', { text: 'a\nb' }), g.nodes[1]!], g.edges))
    const later = engine.estimate(p.id, g)
    expect(later.items[0]).toMatchObject({ cached: false, cost: { amount: 1, currency: 'CNY' }, batch: { items: 4, cached: 2 } })
    await run(p.id, g)
    expect(engine.estimate(p.id, g).items[0]).toMatchObject({ cached: true, batch: { items: 4, cached: 4 } })
    expect(engine.estimate(p.id, g).totals).toEqual({})
  })

  it('a batch of files feeds media ports one file at a time; the API refuses to keep just one batched result', async () => {
    const m = llm()
    const a1 = assets.put(PNG, 'image/png', 'a.png'), a2 = assets.put(PNG, 'image/png', 'b.png')
    const files = [{ assetId: a1.id, mime: 'image/png', name: 'a.png' }, { assetId: a2.id, mime: 'image/png', name: 'b.png' }]
    const g = graph(
      [node('f', 'batch', { params: { source: 'files', files } }), node('t', 'text', { text: '描述这张图' }, 200), node('v', 'vlm', { profileId: store.createProfile({ name: 'v', kind: 'vlm', adapter: 'openai-compat', endpoint: `${M}/v1`, model: 'v', defaults: {}, apiKey: 'k' }).id })],
      [edge('f', 'v', 'image', 'image'), edge('t', 'v', 'prompt')],
    )
    const p = store.createProject('t', g)
    const r = await run(p.id, g)
    expect(r.end).toBe('done')
    expect(r.last.get('v').outputs.out.map((v: any) => v.batch.label)).toEqual(['a.png', 'b.png'])
    expect(calls).toHaveLength(2)                                 // one call per file
    void m
    const pick = await app.inject({ method: 'POST', url: `/api/projects/${p.id}/nodes/v/pick`, payload: { index: 0 } })
    expect(pick.statusCode).toBe(400)
    expect(pick.json().error).toContain('批量结果')
  })
})

describe('review tags', () => {
  it('tags a result as good / maybe / reject, clears it, and refuses junk', async () => {
    const p = store.createProject('t', graph([node('m', 'llm')], []))
    const key = resultKey({ type: 'image', assetId: 'abc-123', mime: 'image/png' })
    expect(key).toBe('a:abc-123')
    const put = (body: object, nodeId = 'm') => app.inject({ method: 'PUT', url: `/api/projects/${p.id}/nodes/${nodeId}/tags`, payload: body })
    expect((await put({ key, tag: 'good' })).json()).toEqual({ tags: { [key]: 'good' } })
    const t = resultKey({ type: 'text', text: '一段文字' })
    await put({ key: t, tag: 'reject' })
    expect((await app.inject({ method: 'GET', url: `/api/projects/${p.id}/nodes/m/tags` })).json()).toEqual({ tags: { [key]: 'good', [t]: 'reject' } })
    expect((await put({ key, tag: null })).json()).toEqual({ tags: { [t]: 'reject' } })
    expect((await put({ key, tag: 'great' })).statusCode).toBe(400)
    expect((await put({ key: '../etc', tag: 'good' })).statusCode).toBe(400)
    expect((await put({ key, tag: 'good' }, 'nope')).statusCode).toBe(404)
    // a copy of the canvas keeps them; deleting the canvas removes them
    const copy = store.duplicateProject(p.id)!
    expect(store.listResultTags(copy.id, 'm')).toEqual({ [t]: 'reject' })
    store.deleteProject(p.id)
    expect(store.listResultTags(p.id, 'm')).toEqual({})
  })
})
