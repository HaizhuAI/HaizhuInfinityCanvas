import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { GraphNode, ProjectGraph } from '@hzc/core'
import { buildApp } from './app'
import { AssetStore } from './assets'
import { SNAPSHOT_KEEP, Store } from './db'
import { Engine } from './engine'
import { SecretBox } from './secrets'
import { SkillStore } from './skills'
import { AgentAccess } from './agent'

/* rc.21 canvas version history: kept before saves replace the canvas, restorable, undoable */

const text = (id: string, t = id): GraphNode => ({ id, type: 'text', position: { x: 0, y: 0 }, data: { text: t } })
const graph = (...nodes: GraphNode[]): ProjectGraph => ({ version: 1, nodes, edges: [] })
const MIN = 60_000

let dir: string, store: Store, app: FastifyInstance, access: AgentAccess
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-15T10:00:00Z'))
  dir = mkdtempSync(join(tmpdir(), 'hzc-history-'))
  store = new Store(':memory:', new SecretBox(join(dir, 'master.key')))
  const assets = new AssetStore(dir, store)
  const skills = new SkillStore(join(dir, 'none'), dir)
  access = new AgentAccess(dir)
  app = await buildApp({ store, assets, engine: new Engine(store, assets, { skills }), skills, agentAccess: access })
})
afterEach(async () => { vi.useRealTimers(); await app.close(); store.close(); rmSync(dir, { recursive: true, force: true }) })

const put = (id: string, g: ProjectGraph) => app.inject({ method: 'PUT', url: `/api/projects/${id}`, payload: { graph: g } })
const history = async (id: string) => (await app.inject({ method: 'GET', url: `/api/projects/${id}/history` })).json() as { id: string; reason: string; nodes: number; label?: string }[]

describe('canvas version history', () => {
  it('keeps the state a save replaces: the first time, then at most every 5 minutes', async () => {
    const p = store.createProject('h', graph(text('a')))
    await put(p.id, graph(text('a'), text('b')))
    expect((await history(p.id)).map((v) => [v.reason, v.nodes])).toEqual([['auto', 1]])
    vi.setSystemTime(Date.now() + 2 * MIN)
    await put(p.id, graph(text('a'), text('b'), text('c')))
    expect(await history(p.id)).toHaveLength(1)
    vi.setSystemTime(Date.now() + 4 * MIN)
    await put(p.id, graph(text('a'), text('b'), text('c'), text('d')))
    expect((await history(p.id)).map((v) => v.nodes)).toEqual([3, 1])
    // saving the same thing again keeps nothing new
    vi.setSystemTime(Date.now() + 10 * MIN)
    await put(p.id, graph(text('a'), text('b'), text('c'), text('d')))
    expect(await history(p.id)).toHaveLength(2)
  })

  it('always keeps one before a save that removes many nodes', async () => {
    const six = graph(...['a', 'b', 'c', 'd', 'e', 'f'].map((x) => text(x)))
    const p = store.createProject('h', graph())
    await put(p.id, six) // an empty canvas is not worth a version
    expect(await history(p.id)).toHaveLength(0)
    await put(p.id, graph(text('a'))) // within 5 minutes, but 5 of 6 nodes go
    expect((await history(p.id)).map((v) => [v.reason, v.nodes])).toEqual([['before-delete', 6]])
  })

  it('a version by hand, a read-only copy, and a restore that can be undone', async () => {
    const p = store.createProject('h', graph(text('a', '第一版')))
    const manual = await app.inject({ method: 'POST', url: `/api/projects/${p.id}/history`, payload: { label: '定稿前' } })
    expect(manual.statusCode).toBe(201)
    vi.setSystemTime(Date.now() + MIN)
    await put(p.id, graph(text('a', '第二版'), text('b')))
    const v = (await history(p.id)).find((x) => x.label === '定稿前')!
    const copy = (await app.inject({ method: 'GET', url: `/api/projects/${p.id}/history/${v.id}` })).json()
    expect(copy.graph.nodes[0].data.text).toBe('第一版')
    const res = await app.inject({ method: 'POST', url: `/api/projects/${p.id}/history/${v.id}/restore` })
    expect(res.statusCode).toBe(200)
    expect(store.getProject(p.id)!.graph.nodes.map((n) => n.data.text)).toEqual(['第一版'])
    // what was there is kept first; restoring it undoes the restore
    const { backupId } = res.json()
    expect((await history(p.id)).find((x) => x.id === backupId)).toMatchObject({ reason: 'before-restore', nodes: 2 })
    await app.inject({ method: 'POST', url: `/api/projects/${p.id}/history/${backupId}/restore` })
    expect(store.getProject(p.id)!.graph.nodes.map((n) => n.data.text)).toEqual(['第二版', 'b'])
    expect((await app.inject({ method: 'GET', url: `/api/projects/${p.id}/history/nope` })).statusCode).toBe(404)
  })

  it(`keeps the newest ${SNAPSHOT_KEEP} automatic versions; deleting the canvas deletes its history`, async () => {
    const p = store.createProject('h', graph(text('x0')))
    for (let i = 1; i <= SNAPSHOT_KEEP + 5; i++) {
      vi.setSystemTime(Date.now() + 6 * MIN)
      await put(p.id, graph(text(`x${i}`)))
    }
    const list = await history(p.id)
    expect(list).toHaveLength(SNAPSHOT_KEEP)
    store.deleteProject(p.id)
    expect(store.listSnapshots(p.id)).toEqual([])
  })

  it('over MCP: list_versions and restore_version', async () => {
    access.enable()
    const p = store.createProject('h', graph(text('a'), text('b')))
    await put(p.id, graph(text('a')))
    const call = async (name: string, args: Record<string, unknown>) => JSON.parse((await app.inject({ method: 'POST', url: '/mcp', headers: { authorization: `Bearer ${access.token()}` }, payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).json().result.content[0].text)
    const { versions } = await call('list_versions', { project_id: p.id })
    expect(versions[0]).toMatchObject({ reason: 'auto', nodes: 2 })
    const r = await call('restore_version', { project_id: p.id, version_id: versions[0].version_id })
    expect(r).toMatchObject({ nodes: 2, backup_version_id: expect.any(String) })
    expect(store.getProject(p.id)!.graph.nodes).toHaveLength(2)
  })
})
