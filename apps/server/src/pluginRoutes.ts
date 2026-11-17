import type { FastifyInstance, FastifyRequest } from 'fastify'
import { PluginManifestError, profileInputFromPlugin, validateProfileInput } from '@hzc/core'
import { hubFor } from './agent'
import type { Store } from './db'
import type { PluginStore } from './plugins'

export interface PluginRoutesWorkspace {
  store: Store
  plugins: PluginStore
}

export interface PluginRoutesOptions {
  ws: (req: FastifyRequest) => PluginRoutesWorkspace
  allowUserWrite: boolean
  skillFetch?: typeof fetch
}

function publicProfile<T extends { secretRef: string }>(p: T): Omit<T, 'secretRef'> {
  const { secretRef: _omit, ...rest } = p
  return rest
}

export function installPluginRoutes(app: FastifyInstance, opts: PluginRoutesOptions) {
  app.get('/api/plugins', async (req) => ({
    plugins: opts.ws(req).plugins.list(),
    canManage: opts.allowUserWrite,
  }))

  app.get<{ Params: { id: string } }>('/api/plugins/:id', async (req, reply) => {
    const detail = opts.ws(req).plugins.get(req.params.id)
    return detail ?? reply.code(404).send({ error: '找不到该插件' })
  })

  app.post('/api/plugins/import', { bodyLimit: 20 * 1024 * 1024 }, async (req, reply) => {
    if (!opts.allowUserWrite) {
      return reply.code(403).send({ error: '商业封闭式平台插件由管理员在 /admin 后台统一导入与配置' })
    }
    const w = opts.ws(req)
    let buf: Buffer
    if (Buffer.isBuffer(req.body)) {
      buf = req.body
    } else if (req.body && typeof req.body === 'object') {
      buf = Buffer.from(JSON.stringify(req.body), 'utf8')
    } else if (typeof req.body === 'string' && req.body.trim()) {
      buf = Buffer.from(req.body, 'utf8')
    } else {
      return reply.code(400).send({ error: '请上传插件 .json、ComfyUI API 格式工作流 .json 或 .zip 压缩包' })
    }
    let fallbackName: string | undefined
    try {
      const rawHeader = req.headers['x-file-name']
      if (typeof rawHeader === 'string' && rawHeader) fallbackName = decodeURIComponent(rawHeader)
    } catch { /* ignore */ }
    try {
      const imported = w.plugins.importBuffer(buf, 'user', fallbackName)
      hubFor(w.store).emit({ kind: 'plugins' })
      return reply.code(201).send({ plugin: imported[0]!, plugins: imported, count: imported.length })
    } catch (e) {
      if (e instanceof PluginManifestError) return reply.code(400).send({ error: e.message })
      throw e
    }
  })

  app.post<{ Body: { url?: unknown } }>('/api/plugins/import-url', async (req, reply) => {
    if (!opts.allowUserWrite) {
      return reply.code(403).send({ error: '商业封闭式平台插件由管理员在 /admin 后台统一导入' })
    }
    const url = typeof req.body?.url === 'string' ? req.body.url.trim() : ''
    if (!url) return reply.code(400).send({ error: '请填写 GitHub 仓库链接或 github:owner/repo#path:/... 地址' })
    const w = opts.ws(req)
    try {
      const imported = await w.plugins.importGitHub(url, { target: 'user', fetch: opts.skillFetch })
      hubFor(w.store).emit({ kind: 'plugins' })
      return reply.code(201).send({ plugin: imported[0]!, plugins: imported, count: imported.length })
    } catch (e) {
      if (e instanceof PluginManifestError) return reply.code(400).send({ error: e.message })
      throw e
    }
  })

  app.post<{
    Params: { id: string }
    Body: { name?: unknown; endpoint?: unknown; model?: unknown; apiKey?: unknown; cost?: unknown }
  }>('/api/plugins/:id/create-profile', async (req, reply) => {
    if (!opts.allowUserWrite) {
      return reply.code(403).send({ error: '商业封闭式平台模型由管理员在 /admin 后台统一配置' })
    }
    const w = opts.ws(req)
    const plugin = w.plugins.get(req.params.id)
    if (!plugin) return reply.code(404).send({ error: '找不到该插件' })
    const base = profileInputFromPlugin(plugin)
    const b = req.body ?? {}
    const merged = {
      ...base,
      ...(typeof b.name === 'string' && b.name.trim() ? { name: b.name.trim() } : {}),
      ...(typeof b.endpoint === 'string' && b.endpoint.trim() ? { endpoint: b.endpoint.trim() } : {}),
      ...(typeof b.model === 'string' && b.model.trim() ? { model: b.model.trim() } : {}),
      ...(typeof b.apiKey === 'string' && b.apiKey.trim() ? { apiKey: b.apiKey.trim() } : {}),
      ...(b.cost !== undefined ? { cost: b.cost } : {}),
    }
    const validated = validateProfileInput(merged)
    if (!validated.ok) return reply.code(400).send({ error: validated.error })
    const created = w.store.createProfile(validated.value)
    return reply.code(201).send(publicProfile(created))
  })

  app.delete<{ Params: { id: string } }>('/api/plugins/:id', async (req, reply) => {
    if (!opts.allowUserWrite) {
      return reply.code(403).send({ error: '平台插件只能由管理员在 /admin 后台移除' })
    }
    const w = opts.ws(req)
    try {
      if (!w.plugins.remove(req.params.id, 'user')) return reply.code(404).send({ error: '找不到该自定义插件' })
      hubFor(w.store).emit({ kind: 'plugins' })
      return reply.code(204).send()
    } catch (e) {
      if (e instanceof PluginManifestError) return reply.code(400).send({ error: e.message })
      throw e
    }
  })
}
