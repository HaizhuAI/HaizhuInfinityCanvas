import type { FastifyInstance, FastifyRequest } from 'fastify'
import { AssetPackError } from '@hzc/core'
import { QuotaError, type AssetStore } from './assets'
import type { ExportPackInput, PackStore } from './assetPacks'
import type { Store } from './db'
import { hubFor } from './agent'
import { ZipError } from './zip'

export interface PackRoutesWorkspace {
  store: Store
  assets: AssetStore
  packs: PackStore
}

export interface PackRoutesOptions {
  ws: (req: FastifyRequest) => PackRoutesWorkspace
  /** true in Desktop & Open Server; false in Commercial Closed Server (only admins manage platform packs) */
  allowUserWrite: boolean
}

export function installPackRoutes(app: FastifyInstance, opts: PackRoutesOptions) {
  app.get('/api/packs', async (req) => ({
    packs: opts.ws(req).packs.list(),
    canManage: opts.allowUserWrite,
  }))

  app.get<{ Params: { id: string } }>('/api/packs/:id', async (req, reply) => {
    const detail = opts.ws(req).packs.get(req.params.id)
    return detail ?? reply.code(404).send({ error: '找不到该素材包' })
  })

  app.get<{ Params: { id: string; file: string } }>('/api/packs/:id/files/:file', async (req, reply) => {
    const file = opts.ws(req).packs.readFile(req.params.id, `files/${req.params.file}`)
    if (!file) return reply.code(404).send({ error: 'not found' })
    reply.header('content-type', file.mime)
    reply.header('cache-control', 'private, max-age=3600')
    reply.header('x-content-type-options', 'nosniff')
    return reply.send(file.data)
  })

  app.get<{ Params: { id: string } }>('/api/packs/:id/export', async (req, reply) => {
    if (!opts.allowUserWrite) return reply.code(403).send({ error: '商业版预置素材包不支持导出源文件' })
    const out = opts.ws(req).packs.exportInstalledPack(req.params.id)
    if (!out) return reply.code(404).send({ error: '找不到该素材包' })
    reply.header('content-type', 'application/zip')
    reply.header('content-disposition', 'attachment')
    reply.header('x-content-type-options', 'nosniff')
    reply.header('cache-control', 'no-store')
    return reply.send(out.zip)
  })

  app.post('/api/packs/import', { bodyLimit: 256 * 1024 * 1024 }, async (req, reply) => {
    if (!opts.allowUserWrite) return reply.code(403).send({ error: '当前版本仅支持使用平台预置素材包；如需上传预置素材包请前往管理员后台' })
    const w = opts.ws(req)
    let buf: Buffer
    if (Buffer.isBuffer(req.body)) {
      buf = req.body
    } else if (req.body && typeof req.body === 'object') {
      buf = Buffer.from(JSON.stringify(req.body), 'utf8')
    } else {
      return reply.code(400).send({ error: '请上传 .hzpack / .zip 素材包或 JSON 清单' })
    }
    try {
      const detail = w.packs.importBuffer(buf, 'user')
      hubFor(w.store).emit({ kind: 'packs' })
      return reply.code(201).send(detail)
    } catch (e) {
      if (e instanceof AssetPackError || e instanceof ZipError) return reply.code(400).send({ error: e.message })
      throw e
    }
  })

  app.post<{ Body: ExportPackInput }>('/api/packs/export', async (req, reply) => {
    if (!opts.allowUserWrite) return reply.code(403).send({ error: '当前商业版不支持用户自行打包导出素材包' })
    const w = opts.ws(req)
    try {
      const out = w.packs.exportWorkspacePack(w.store, w.assets, req.body ?? ({} as ExportPackInput))
      reply.header('content-type', 'application/zip')
      reply.header('content-disposition', 'attachment')
      reply.header('x-hzc-pack-filename', encodeURIComponent(out.filename))
      reply.header('x-content-type-options', 'nosniff')
      reply.header('cache-control', 'no-store')
      return reply.send(out.zip)
    } catch (e) {
      if (e instanceof AssetPackError) return reply.code(400).send({ error: e.message })
      throw e
    }
  })

  app.post<{
    Params: { id: string }
    Body: { projectId?: unknown; itemKind?: unknown; itemId?: unknown; at?: unknown }
  }>('/api/packs/:id/install', async (req, reply) => {
    const w = opts.ws(req)
    const b = req.body ?? {}
    const itemKind = b.itemKind === 'subject' || b.itemKind === 'asset' || b.itemKind === 'prompt' ? b.itemKind : 'all'
    const rawAt = b.at as { x?: unknown; y?: unknown } | undefined
    const at = rawAt && typeof rawAt.x === 'number' && typeof rawAt.y === 'number' && Number.isFinite(rawAt.x) && Number.isFinite(rawAt.y)
      ? { x: rawAt.x, y: rawAt.y }
      : undefined
    try {
      const res = w.packs.installToWorkspace(req.params.id, w.store, w.assets, {
        projectId: typeof b.projectId === 'string' && b.projectId.trim() ? b.projectId.trim() : undefined,
        itemKind,
        itemId: typeof b.itemId === 'string' ? b.itemId : undefined,
        at,
      })
      if (res.rev && typeof b.projectId === 'string') {
        const client = req.headers['x-hzc-client']
        hubFor(w.store).emit({
          kind: 'project',
          projectId: b.projectId.trim(),
          rev: res.rev,
          source: typeof client === 'string' ? client.slice(0, 64) : 'pack',
        })
      }
      return reply.code(200).send(res)
    } catch (e) {
      if (e instanceof AssetPackError) return reply.code(400).send({ error: e.message })
      if (e instanceof QuotaError) return reply.code(413).send({ error: e.message })
      throw e
    }
  })

  app.delete<{ Params: { id: string } }>('/api/packs/:id', async (req, reply) => {
    if (!opts.allowUserWrite) return reply.code(403).send({ error: '平台预置素材包只能由管理员在管理后台移除' })
    const w = opts.ws(req)
    try {
      if (!w.packs.remove(req.params.id, 'user')) return reply.code(404).send({ error: '找不到该素材包' })
      hubFor(w.store).emit({ kind: 'packs' })
      return reply.code(204).send()
    } catch (e) {
      if (e instanceof AssetPackError) return reply.code(400).send({ error: e.message })
      throw e
    }
  })
}
