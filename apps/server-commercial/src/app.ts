import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify'
import fastifyStatic from '@fastify/static'
import { createReadStream, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import {
  cleanOptimizedPrompt,
  DOCX_MIME,
  isOptimizeLang,
  isResultKey,
  isResultTag,
  MAX_DOCUMENT_BYTES,
  optimizePromptRequest,
  PROMPT_FAMILY_LABEL,
  promptFamily,
  roundCredits,
  sanitizeEditedStoryboard,
  shotsPromptText,
  StoryboardParseError,
  undoGraphChange,
  wordXmlToText,
  type ModelKind,
  type ProjectGraph,
  type ResultTag,
  type Shot,
} from '@hzc/core'
import {
  AGENT_SKILL,
  APP_VERSION,
  buildAgentPluginZip,
  BUNDLE_LIMIT,
  BundleError,
  CanvasEditError,
  chatAdapterFor,
  diagnosticsEntries,
  extractFrame,
  extractLastFrame,
  FailureThrottle,
  ffmpegInfo,
  handleMcpMessage,
  hubFor,
  importBundle,
  importDrama,
  InFlightGate,
  installAuth,
  installPackRoutes,
  installPluginRoutes,
  installSecurity,
  installWorkbenchRoutes,
  isGraph,
  isSignupMode,
  LOOPBACK,
  MCP_PROTOCOLS,
  MediaError,
  NodeError,
  PackStore,
  PluginStore,
  planBundle,
  planResultsZip,
  ProviderError,
  QuotaError,
  readZip,
  realClientIp,
  runAssistant,
  sameOrigin,
  SecretError,
  shotsToGraph,
  SkillStore,
  SlidingRateLimiter,
  splitShots,
  TRUSTED_LOOPBACK_PROXIES,
  videoOfNode,
  withTemp,
  ZIP_MAX,
  zipBuffer,
  zipChunks,
  ZipError,
  type AuthConfig,
  type Backups,
  type CanvasSummary,
  type ChatTokenUsage,
  type ChatTurn,
  type HandlerCtx,
  type SignupMode,
  type Workspace,
} from '@hzc/server'
import { installCommercialAdminRoutes } from './adminCommercialRoutes'
import { PlatformError, type PlatformStore } from './platform'

export interface CommercialAppOptions {
  accounts: AuthConfig
  platform: PlatformStore
  platformPacks: PackStore
  platformPlugins?: PluginStore
  platformSkills: SkillStore
  webDir?: string
  allowedHosts?: string[]
  hsts?: boolean
  trustProxy?: boolean
  maxUploadMb?: number
  maxBundleMb?: number
  maxConcurrentUploads?: number
  skillFetch?: typeof fetch
  paymentWebhookSecret?: string
  chatAdapter?: HandlerCtx['chatAdapter']
  pollDelays?: number[]
}

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

export async function buildCommercialApp(opts: CommercialAppOptions): Promise<FastifyInstance> {
  const { platform, platformPacks, platformSkills } = opts
  const platformPlugins = opts.platformPlugins ?? new PluginStore(join(tmpdir(), 'hzc-commercial-plugins-fallback'), { platformDir: join(tmpdir(), 'hzc-commercial-platform-plugins-fallback') })
  const maxUploadBytes = Math.min(512, Math.max(1, Number(opts.maxUploadMb ?? process.env.HZC_MAX_UPLOAD_MB ?? 64))) * 1024 * 1024
  const maxBundleBytes = Math.min(512, Math.max(1, Number(opts.maxBundleMb ?? process.env.HZC_MAX_BUNDLE_MB ?? 64))) * 1024 * 1024
  const maxConcurrentUploads = Math.min(32, Math.max(1, Math.round(Number(opts.maxConcurrentUploads ?? process.env.HZC_MAX_CONCURRENT_UPLOADS ?? 3))))
  const uploadGate = new InFlightGate(maxConcurrentUploads)
  const ipWriteLimiter = new SlidingRateLimiter(180, 60_000)
  const userUploadLimiter = new SlidingRateLimiter(30, 60_000)
  const userHeavyLimiter = new SlidingRateLimiter(24, 60_000)
  const sseByUser = new Map<string, number>()

  const app = Fastify({ logger: false, bodyLimit: 16 * 1024 * 1024, trustProxy: opts.trustProxy ? [...TRUSTED_LOOPBACK_PROXIES] : false })

  // Preserve raw JSON body on /api/webhooks/payment for exact HMAC-SHA256 verification
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req, body, done) => {
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8')
    ;(req as FastifyRequest & { rawBody?: Buffer }).rawBody = buf
    if (!buf.length) return done(null, {})
    try {
      done(null, JSON.parse(buf.toString('utf8')))
    } catch (e) {
      const err = Object.assign(new Error(`Invalid JSON: ${(e as Error).message}`), { statusCode: 400 })
      done(err, undefined)
    }
  })

  installSecurity(app, { allowedHosts: opts.allowedHosts, hsts: opts.hsts, trustProxy: !!opts.trustProxy })

  const fallbackSignup: SignupMode =
    opts.accounts.signup === true ? 'open' : opts.accounts.signup === false ? 'closed' : opts.accounts.signup
  const signupMode = (): SignupMode => {
    const v = opts.accounts.accounts.getSetting('signup')
    return isSignupMode(v) ? v : fallbackSignup
  }

  installAuth(app, {
    ...opts.accounts,
    trustProxy: !!opts.trustProxy,
    publicRoutes: ['/api/webhooks/payment'],
    onSignup: (u) => platform.grantSignupBonus(u.id),
    onDeleteUser: (uid) => platform.removeUserBilling(uid),
    extraMe: (u) => ({
      credits: platform.getBalance(u.id),
      edition: 'commercial' as const,
    }),
  })

  // Anti-DoS & anti-OOM request guards (runs after auth attaches req.user, before body buffering in preParsing)
  app.addHook('preParsing', async (req, reply, payload) => {
    const path = req.url.split('?')[0]!
    if (!path.startsWith('/api/')) return payload

    if (MUTATING.has(req.method)) {
      const ip = realClientIp(req, !!opts.trustProxy)
      const ipCheck = ipWriteLimiter.consume(ip)
      if (!ipCheck.ok) {
        return reply.code(429).header('retry-after', String(ipCheck.retryAfterSec)).send({ error: `请求过于频繁，请 ${ipCheck.retryAfterSec} 秒后再试` })
      }
    }

    const isBinaryUpload =
      req.method === 'POST' && (path === '/api/assets' || path === '/api/projects/import' || path === '/api/documents/docx-text')
    if (isBinaryUpload) {
      const limitBytes = path === '/api/projects/import' ? maxBundleBytes : path === '/api/documents/docx-text' ? MAX_DOCUMENT_BYTES : maxUploadBytes
      const declared = Number(req.headers['content-length'] ?? 0)
      if (declared > limitBytes) {
        return reply.code(413).send({ error: `上传文件超过上限（最大 ${Math.round(limitBytes / 1024 / 1024)} MB）` })
      }
      if (req.user && !req.user.isAdmin) {
        const upCheck = userUploadLimiter.consume(req.user.id)
        if (!upCheck.ok) {
          return reply.code(429).header('retry-after', String(upCheck.retryAfterSec)).send({ error: `上传过于频繁，请 ${upCheck.retryAfterSec} 秒后再试` })
        }
      }
      const release = uploadGate.tryAcquire()
      if (!release) {
        return reply.code(429).header('retry-after', '3').send({ error: '当前服务器上传通道繁忙，请几秒后重试' })
      }
      ;(req as FastifyRequest & { _releaseUpload?: () => void })._releaseUpload = release
      req.raw.once('close', release)
    }

    const routeUrl = req.routeOptions?.url ?? ''
    const isHeavy =
      req.method === 'POST' &&
      (routeUrl === '/api/workbench/generate' ||
        routeUrl === '/api/projects/:id/run' ||
        routeUrl === '/api/assistant' ||
        routeUrl === '/api/prompt/optimize' ||
        routeUrl === '/api/assets/:id/frame' ||
        routeUrl === '/api/projects/:id/split-shots')
    if (isHeavy && req.user && !req.user.isAdmin) {
      const hvCheck = userHeavyLimiter.consume(req.user.id)
      if (!hvCheck.ok) {
        return reply.code(429).header('retry-after', String(hvCheck.retryAfterSec)).send({ error: `创作或处理提交过快，请 ${hvCheck.retryAfterSec} 秒后再试` })
      }
    }
    return payload
  })

  app.addHook('onResponse', async (req) => {
    ;(req as FastifyRequest & { _releaseUpload?: () => void })._releaseUpload?.()
  })
  app.addHook('onError', async (req) => {
    ;(req as FastifyRequest & { _releaseUpload?: () => void })._releaseUpload?.()
  })

  installCommercialAdminRoutes(app, {
    accounts: opts.accounts.accounts,
    workspaces: opts.accounts.workspaces,
    platform,
    platformPacks,
    platformPlugins,
    platformSkills,
    signupMode,
    defaultQuotaMb: opts.accounts.defaultQuotaMb,
    skillFetch: opts.skillFetch,
    paymentWebhookConfigured: !!opts.paymentWebhookSecret,
  })

  const ws = (req: FastifyRequest): Workspace => {
    if (!req.workspace) throw Object.assign(new Error('请先登录'), { statusCode: 401 })
    return req.workspace
  }

  app.get('/api/health', async () => ({
    ok: true,
    name: 'haizhu-infinity-canvas-commercial',
    version: APP_VERSION,
    edition: 'commercial' as const,
    accounts: true,
  }))

  app.get<{ Querystring: { refresh?: string } }>('/api/system', async (req) => {
    const w = ws(req)
    const f = await ffmpegInfo(req.query.refresh === '1')
    const latest = w.backups?.list()[0]
    const usage = w.assets.usage()
    const wallet = platform.walletSummary(req.user!.id)
    return {
      version: APP_VERSION,
      edition: 'commercial' as const,
      maxParallel: w.engine.maxParallel,
      ffmpeg: { ok: f.ok, h264: f.h264, aac: f.aac },
      backups: w.backups
        ? { count: w.backups.list().length, latest: latest?.createdAt, keep: w.backups.keep, everyHours: w.backups.intervalMs / 3600_000 }
        : undefined,
      recovery: w.recovery,
      storage: { used: usage.used, quota: usage.quota },
      accounts: true,
      billing: {
        ...wallet,
        allowAgentAccess: platform.agentAccessAllowed(),
      },
    }
  })

  // ---- commercial credit wallet, redeem code & HMAC payment webhook
  app.get('/api/billing/wallet', async (req) => ({
    ...platform.walletSummary(req.user!.id),
    ledger: platform.listLedger(req.user!.id, 50),
  }))

  const redeemThrottle = new FailureThrottle(12, 10 * 60_000)
  app.post<{ Body: { code?: unknown } }>('/api/billing/redeem', async (req, reply) => {
    const wait = redeemThrottle.lockedFor(req.user!.id)
    if (wait) return reply.code(429).header('retry-after', String(wait)).send({ error: `兑换尝试过于频繁，请 ${Math.ceil(wait / 60)} 分钟后再试` })
    const code = typeof req.body?.code === 'string' ? req.body.code : ''
    try {
      const res = platform.redeemCode(req.user!.id, code)
      redeemThrottle.ok(req.user!.id)
      return res
    } catch (e) {
      redeemThrottle.fail(req.user!.id)
      if (e instanceof PlatformError) return reply.code(e.status).send({ error: e.message })
      throw e
    }
  })

  app.post<{
    Body: {
      orderId?: unknown
      userId?: unknown
      email?: unknown
      credits?: unknown
      amountCents?: unknown
      currency?: unknown
      provider?: unknown
    }
  }>('/api/webhooks/payment', async (req, reply) => {
    if (!opts.paymentWebhookSecret) {
      return reply.code(503).send({ error: 'payment webhook secret is not configured' })
    }
    const rawBody = (req as FastifyRequest & { rawBody?: Buffer }).rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}), 'utf8')
    const sig = typeof req.headers['x-hzc-signature'] === 'string' ? req.headers['x-hzc-signature'] : undefined
    if (!platform.verifyWebhookSignature(rawBody, sig, opts.paymentWebhookSecret)) {
      return reply.code(401).send({ error: 'invalid webhook signature' })
    }
    const b = req.body ?? {}
    const orderId = typeof b.orderId === 'string' ? b.orderId.trim() : ''
    let targetUserId = typeof b.userId === 'string' ? b.userId.trim() : ''
    if (!targetUserId && typeof b.email === 'string' && b.email.trim()) {
      targetUserId = opts.accounts.accounts.findByEmail(b.email.trim())?.id ?? ''
    }
    if (!targetUserId || !opts.accounts.accounts.getUser(targetUserId)) {
      return reply.code(404).send({ error: 'target user not found' })
    }
    try {
      const credited = platform.creditPaymentWebhook({
        orderId,
        userId: targetUserId,
        credits: Number(b.credits),
        amountCents: typeof b.amountCents === 'number' ? b.amountCents : undefined,
        currency: typeof b.currency === 'string' ? b.currency : undefined,
        provider: typeof b.provider === 'string' ? b.provider : undefined,
      })
      return { ok: true, ...credited }
    } catch (e) {
      if (e instanceof PlatformError) return reply.code(e.status).send({ error: e.message })
      throw e
    }
  })

  // ---- closed platform model profiles (read-only public catalog; write blocked for non-admin endpoints)
  app.get('/api/profiles', async () => platform.listPublicProfiles())
  const closedProfilesError = async (_req: FastifyRequest, reply: FastifyReply) =>
    reply.code(403).send({ error: '商业封闭式平台由管理员统一管理模型与上游 API 密钥；如需配置请使用管理员账号访问 /admin' })
  app.post('/api/profiles', closedProfilesError)
  app.put('/api/profiles/:id', closedProfilesError)
  app.post('/api/profiles/test', closedProfilesError)
  app.delete('/api/profiles/:id', closedProfilesError)

  // ---- closed preset skills (read-only for users; managed via /api/admin/skills)
  app.get('/api/skills', async (req) => ws(req).skills.list())
  app.get<{ Params: { name: string } }>('/api/skills/:name', async (req, reply) =>
    ws(req).skills.get(req.params.name) ?? reply.code(404).send({ error: 'not found' }))
  const closedSkillsError = async (_req: FastifyRequest, reply: any) =>
    reply.code(403).send({ error: '商业封闭式平台预置 Skill 由管理员统一管理；如需导入请使用管理员账号访问 /admin' })
  app.post('/api/skills', closedSkillsError)
  app.post('/api/skills/import-url', closedSkillsError)
  app.post('/api/skills/import-zip', closedSkillsError)
  app.put('/api/skills/:name/kind', closedSkillsError)
  app.delete('/api/skills/:name', closedSkillsError)
  app.get('/api/skills/discover-local', async () => ({ available: false, skills: [] }))
  app.post('/api/skills/import-local', closedSkillsError)

  // ---- preset asset packs & plugins (read allowed; upload/delete locked to /admin)
  installPackRoutes(app, { ws, allowUserWrite: false })
  installPluginRoutes(app, { ws, allowUserWrite: false })

  // ---- standalone image & video creation workbenches (with automatic credit hold & refund)
  installWorkbenchRoutes(app, {
    ws,
    profileCatalog: () => platform,
    billing: (req) => platform.billingHooksForUser(req.user!.id),
    chatAdapter: opts.chatAdapter,
    pollDelays: opts.pollDelays,
    onRun: (req) => { if (req.user) opts.accounts.accounts.recordRun(req.user.id) },
  })

  // ---- workspace backups
  const manualBackups = new WeakMap<Backups, number>()
  app.get('/api/backups', async (req, reply) => {
    const b = ws(req).backups
    return b ? b.list() : reply.code(404).send({ error: '未启用备份' })
  })
  app.post('/api/backups', async (req, reply) => {
    const w = ws(req)
    if (!w.backups) return reply.code(404).send({ error: '未启用备份' })
    const last = manualBackups.get(w.backups) ?? 0
    if (Date.now() - last < 60_000) return reply.code(429).header('retry-after', '60').send({ error: '刚刚已经备份过，请一分钟后再试' })
    manualBackups.set(w.backups, Date.now())
    return reply.code(201).send(w.backups.create(w.store))
  })

  // ---- projects & canvas history
  app.get('/api/projects', async (req) => ws(req).store.listProjects())
  app.post<{ Body: { name?: string; graph?: unknown } }>('/api/projects', async (req, reply) => {
    const name = req.body?.name?.trim() || '未命名画布'
    if (req.body?.graph !== undefined && !isGraph(req.body.graph)) return reply.code(400).send({ error: 'invalid graph' })
    return reply.code(201).send(ws(req).store.createProject(name, req.body?.graph as ProjectGraph | undefined))
  })
  app.get<{ Params: { id: string } }>('/api/projects/:id', async (req, reply) =>
    ws(req).store.getProject(req.params.id) ?? reply.code(404).send({ error: 'not found' }))
  app.put<{ Params: { id: string }; Body: { name?: string; graph?: unknown; baseRev?: unknown } }>('/api/projects/:id', async (req, reply) => {
    if (req.body?.graph !== undefined && !isGraph(req.body.graph)) return reply.code(400).send({ error: 'invalid graph' })
    const { store } = ws(req)
    const cur = store.getProject(req.params.id)
    if (!cur) return reply.code(404).send({ error: 'not found' })
    if (typeof req.body?.baseRev === 'string' && req.body.baseRev !== cur.updatedAt) return reply.code(409).send({ error: '画布在别处被修改了', project: cur })
    const p = store.saveProject(req.params.id, { name: req.body?.name, graph: req.body?.graph as ProjectGraph | undefined })!
    const client = req.headers['x-hzc-client']
    hubFor(store).emit({ kind: 'project', projectId: p.id, rev: p.updatedAt, source: typeof client === 'string' ? client.slice(0, 64) : undefined })
    return p
  })
  app.get<{ Params: { id: string } }>('/api/projects/:id/history', async (req, reply) =>
    ws(req).store.getProject(req.params.id) ? ws(req).store.listSnapshots(req.params.id) : reply.code(404).send({ error: 'not found' }))
  app.get<{ Params: { id: string; sid: string } }>('/api/projects/:id/history/:sid', async (req, reply) =>
    ws(req).store.getSnapshot(req.params.id, req.params.sid) ?? reply.code(404).send({ error: 'not found' }))
  app.post<{ Params: { id: string }; Body: { label?: unknown } }>('/api/projects/:id/history', async (req, reply) => {
    const { store } = ws(req)
    const p = store.getProject(req.params.id)
    if (!p) return reply.code(404).send({ error: 'not found' })
    const label = typeof req.body?.label === 'string' && req.body.label.trim() ? req.body.label.trim() : undefined
    return reply.code(201).send(store.addSnapshot(p.id, p.graph, 'manual', label))
  })
  app.post<{ Params: { id: string; sid: string } }>('/api/projects/:id/history/:sid/restore', async (req, reply) => {
    const w = ws(req)
    const p = w.store.getProject(req.params.id)
    const snap = p && w.store.getSnapshot(p.id, req.params.sid)
    if (!p || !snap) return reply.code(404).send({ error: 'not found' })
    if (w.engine.isRunning(p.id)) return reply.code(409).send({ error: '画布正在运行，等运行结束后再恢复' })
    const backup = w.store.addSnapshot(p.id, p.graph, 'before-restore')
    const saved = w.store.saveProject(p.id, { graph: snap.graph }, { snapshot: false })!
    const client = req.headers['x-hzc-client']
    hubFor(w.store).emit({ kind: 'project', projectId: p.id, rev: saved.updatedAt, source: typeof client === 'string' ? client.slice(0, 64) : undefined })
    return { rev: saved.updatedAt, backupId: backup.id, restored: { id: snap.id, createdAt: snap.createdAt } }
  })
  app.post<{ Params: { id: string }; Body: { name?: unknown } }>('/api/projects/:id/duplicate', async (req, reply) => {
    const name = typeof req.body?.name === 'string' && req.body.name.trim() ? req.body.name.trim().slice(0, 100) : undefined
    const p = ws(req).store.duplicateProject(req.params.id, name)
    return p ? reply.code(201).send(p) : reply.code(404).send({ error: 'not found' })
  })
  app.delete<{ Params: { id: string } }>('/api/projects/:id', async (req, reply) => {
    if (ws(req).engine.isRunning(req.params.id)) return reply.code(409).send({ error: '这个画布正在运行，停止后再删除' })
    return ws(req).store.deleteProject(req.params.id) ? reply.code(204).send() : reply.code(404).send({ error: 'not found' })
  })

  // ---- bundles, diagnostics, docx, results.zip
  app.get<{ Params: { id: string } }>('/api/projects/:id/bundle', async (req, reply) => {
    const b = planBundle(ws(req).store, ws(req).assets, req.params.id, APP_VERSION)
    if (!b) return reply.code(404).send({ error: 'not found' })
    if (b.size > ZIP_MAX - 64 * 1024 * 1024) return reply.code(413).send({ error: '这个画布引用的素材超过 4 GB，无法打包成一个文件' })
    reply.header('content-type', 'application/zip').header('content-disposition', 'attachment').header('x-content-type-options', 'nosniff').header('cache-control', 'no-store')
    return reply.send(Readable.from(zipChunks(b.entries())))
  })
  app.get('/api/diagnostics.zip', async (req, reply) => {
    if (!req.user?.isAdmin) return reply.code(403).send({ error: '诊断包仅限平台管理员导出' })
    const w = ws(req)
    const usage = w.assets.usage()
    const latest = w.backups?.list()[0]
    const entries = diagnosticsEntries({
      store: w.store, version: APP_VERSION, ffmpeg: await ffmpegInfo(), storage: { used: usage.used, quota: usage.quota },
      backups: w.backups ? { count: w.backups.list().length, latest: latest?.createdAt } : undefined,
      recovery: w.recovery, maxParallel: w.engine.maxParallel, accounts: true,
    })
    reply.header('content-type', 'application/zip').header('content-disposition', 'attachment').header('x-content-type-options', 'nosniff').header('cache-control', 'no-store')
    return reply.send(zipBuffer(entries))
  })

  app.get<{ Params: { id: string } }>('/api/projects/:id/agent-changes', async (req, reply) =>
    ws(req).store.getProject(req.params.id) ? { changes: ws(req).store.listAgentChanges(req.params.id) } : reply.code(404).send({ error: 'not found' }))
  app.post<{ Params: { id: string; cid: string } }>('/api/projects/:id/agent-changes/:cid/undo', async (req, reply) => {
    const { store, engine } = ws(req)
    const p = store.getProject(req.params.id)
    const c = p && store.getAgentChange(p.id, req.params.cid)
    if (!p || !c) return reply.code(404).send({ error: 'not found' })
    if (c.undone) return reply.code(409).send({ error: '这次改动已经撤销过了' })
    if (engine.isRunning(p.id)) return reply.code(409).send({ error: '画布正在运行，等运行结束后再撤销' })
    const r = undoGraphChange(p.graph, c.before, c.after)
    store.addSnapshot(p.id, p.graph, 'before-restore', `撤销 ${c.client} 的改动前`)
    const saved = store.saveProject(p.id, { graph: r.graph }, { snapshot: false })!
    store.markAgentChangeUndone(p.id, req.params.cid)
    hubFor(store).emit({ kind: 'project', projectId: p.id, rev: saved.updatedAt, source: 'undo' })
    return { rev: saved.updatedAt, restored: r.restored, kept: r.kept.length, client: c.client }
  })

  app.addContentTypeParser(DOCX_MIME, { parseAs: 'buffer', bodyLimit: MAX_DOCUMENT_BYTES }, (_req, body, done) => done(null, body))
  app.post('/api/documents/docx-text', { bodyLimit: MAX_DOCUMENT_BYTES }, async (req, reply) => {
    if (!Buffer.isBuffer(req.body)) return reply.code(415).send({ error: `send the .docx as ${DOCX_MIME}` })
    let xml: Buffer | undefined
    try { xml = readZip(req.body, { maxEntries: 5000, maxTotal: 200 * 1024 * 1024 }).find((e) => e.name === 'word/document.xml')?.data } catch { /* fallthrough */ }
    if (!xml) return reply.code(400).send({ error: '这不是有效的 Word 文档（.docx）' })
    return { text: wordXmlToText(xml.toString('utf8')) }
  })

  app.get<{ Params: { id: string }; Querystring: { nodes?: string; tags?: string; check?: string } }>('/api/projects/:id/results.zip', async (req, reply) => {
    const list = (v?: string) => (typeof v === 'string' && v ? v.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 2000) : undefined)
    const tags = list(req.query.tags)
    if (tags?.some((t) => !isResultTag(t))) return reply.code(400).send({ error: 'tags must be good, maybe or reject' })
    const plan = planResultsZip(ws(req).store, ws(req).assets, req.params.id, { nodeIds: list(req.query.nodes), tags: tags as ResultTag[] | undefined })
    if (!plan) return reply.code(404).send({ error: 'not found' })
    if (!plan.files) return reply.code(404).send({ error: tags ? '所选节点里没有这样标记的结果' : '所选节点还没有可下载的结果' })
    if (plan.size > ZIP_MAX - 64 * 1024 * 1024) return reply.code(413).send({ error: '所选结果超过 4 GB' })
    if (req.query.check) return { files: plan.files, size: plan.size }
    reply.header('content-type', 'application/zip').header('content-disposition', 'attachment').header('x-content-type-options', 'nosniff').header('cache-control', 'no-store').header('x-hzc-files', String(plan.files))
    return reply.send(Readable.from(zipChunks(plan.entries())))
  })

  app.addContentTypeParser(['application/zip', 'application/x-zip-compressed'], { parseAs: 'buffer', bodyLimit: maxBundleBytes }, (_req, body, done) => done(null, body))
  app.post('/api/projects/import', { bodyLimit: maxBundleBytes }, async (req, reply) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) return reply.code(400).send({ error: '请上传 .hzc 项目包' })
    try {
      return reply.code(201).send(importBundle(ws(req).store, ws(req).assets, req.body))
    } catch (e) {
      if (e instanceof ZipError) return reply.code(400).send({ error: `项目包无法读取：${e.message}` })
      if (e instanceof BundleError) return reply.code(400).send({ error: e.message })
      if (e instanceof QuotaError) return reply.code(413).send({ error: e.message })
      throw e
    }
  })

  // ---- media assets (bounded to maxUploadBytes, default 64 MB, to prevent container OOM)
  app.addContentTypeParser(/^(image|video|audio)\//, { parseAs: 'buffer', bodyLimit: maxUploadBytes }, (_req, body, done) => done(null, body))
  app.post('/api/assets', { bodyLimit: maxUploadBytes }, async (req, reply) => {
    const mime = String(req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase()
    if (!/^(image|video|audio)\//.test(mime)) return reply.code(415).send({ error: `unsupported media type: ${mime}` })
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) return reply.code(400).send({ error: 'empty upload' })
    let name = 'upload'
    try { name = decodeURIComponent(String(req.headers['x-file-name'] ?? 'upload')) } catch { /* default */ }
    try {
      return reply.code(201).send(ws(req).assets.put(req.body, mime, name))
    } catch (e) {
      if (e instanceof QuotaError) return reply.code(413).send({ error: e.message })
      return reply.code(415).send({ error: (e as Error).message })
    }
  })
  app.get<{ Querystring: { kind?: string; limit?: string } }>('/api/assets', async (req) => {
    const k = req.query.kind
    const kind = k === 'image' || k === 'video' || k === 'audio' ? k : undefined
    return ws(req).store.listAssets(kind, Number(req.query.limit ?? 200) || 200)
  })
  app.get<{ Params: { id: string } }>('/api/assets/:id', async (req, reply) => {
    const a = ws(req).assets.get(req.params.id)
    if (!a) return reply.code(404).send({ error: 'not found' })
    reply.header('content-type', a.mime).header('cache-control', 'private, max-age=31536000, immutable').header('x-content-type-options', 'nosniff')
    reply.header('content-disposition', /^(image|video|audio)\//.test(a.mime) ? 'inline' : `attachment; filename="${a.id}.${a.mime === 'application/zip' ? 'zip' : 'bin'}"`)
    return reply.send(createReadStream(a.file))
  })
  app.post<{ Params: { id: string }; Body: { at?: unknown } }>('/api/assets/:id/frame', async (req, reply) => {
    const { assets } = ws(req)
    const asset = assets.get(req.params.id)
    if (!asset) return reply.code(404).send({ error: 'not found' })
    if (!asset.mime.startsWith('video/')) return reply.code(400).send({ error: '只能从视频里取帧' })
    const at = req.body?.at
    const t = at === 'last' || at === undefined ? 'last' : Number(at)
    if (t !== 'last' && (!Number.isFinite(t) || t < 0 || t > 24 * 3600)) return reply.code(400).send({ error: 'at must be "last" or seconds' })
    try {
      const meta = await withTemp(assets.dataDir, async (dir) => {
        const out = join(dir, 'frame.jpg')
        if (t === 'last') await extractLastFrame(asset.file, out)
        else await extractFrame(asset.file, t, out, 1920)
        return assets.put(readFileSync(out), 'image/jpeg', t === 'last' ? '尾帧.jpg' : `帧-${t.toFixed(1)}s.jpg`)
      })
      return reply.code(201).send(meta)
    } catch (e) {
      if (e instanceof MediaError) return reply.code(422).send({ error: e.message })
      throw e
    }
  })
  app.delete<{ Params: { id: string } }>('/api/assets/:id', async (req, reply) =>
    ws(req).assets.remove(req.params.id) ? reply.code(204).send() : reply.code(404).send({ error: 'not found' }))

  // ---- prompt library
  app.get('/api/prompts', async (req) => ws(req).store.listPrompts())
  app.post<{ Body: { text?: unknown; title?: unknown } }>('/api/prompts', async (req, reply) => {
    const text = typeof req.body?.text === 'string' ? req.body.text.trim().slice(0, 4000) : ''
    if (!text) return reply.code(400).send({ error: '提示词不能为空' })
    const title = (typeof req.body?.title === 'string' && req.body.title.trim() ? req.body.title.trim() : text.replace(/\s+/g, ' ')).slice(0, 40)
    return reply.code(201).send(ws(req).store.addPrompt(text, title))
  })
  app.delete<{ Params: { id: string } }>('/api/prompts/:id', async (req, reply) =>
    ws(req).store.deletePrompt(req.params.id) ? reply.code(204).send() : reply.code(404).send({ error: 'not found' }))

  // ---- assistant & prompt optimizer (billed against user wallet, using sealed platform models)
  app.post<{ Body: { profileId?: unknown; message?: unknown; history?: unknown; canvas?: unknown } }>('/api/assistant', async (req, reply) => {
    const b = req.body ?? {}
    const profile = typeof b.profileId === 'string' ? platform.getProfile(b.profileId) : undefined
    if (!profile) return reply.code(400).send({ error: '请先选择一个平台文本模型' })
    if (profile.kind !== 'llm' && profile.kind !== 'vlm') return reply.code(400).send({ error: '画布助手需要文本模型' })
    const message = typeof b.message === 'string' ? b.message.trim().slice(0, 4000) : ''
    if (!message) return reply.code(400).send({ error: '请输入想做的内容' })
    const history: ChatTurn[] = Array.isArray(b.history)
      ? b.history.filter((t): t is ChatTurn => !!t && typeof t === 'object' && ((t as ChatTurn).role === 'user' || (t as ChatTurn).role === 'assistant') && typeof (t as ChatTurn).content === 'string').slice(-12)
      : []
    const c = b.canvas as Partial<CanvasSummary> | undefined
    const canvas: CanvasSummary | undefined = c && Array.isArray(c.nodes) && Array.isArray(c.edges)
      ? {
          nodes: c.nodes.filter((n) => n && typeof n.id === 'string' && typeof n.type === 'string').slice(0, 200).map((n) => ({ id: n.id, type: n.type, label: typeof n.label === 'string' ? n.label : undefined, text: typeof n.text === 'string' ? n.text : undefined })),
          edges: c.edges.filter((e) => e && typeof e.source === 'string' && typeof e.target === 'string').slice(0, 400),
        }
      : undefined

    const billing = platform.billingHooksForUser(req.user!.id)
    const billCtx = { runId: 'assistant', projectId: '_assistant', nodeId: 'assistant', nodeType: 'llm', profile, count: 1 }
    let hold: unknown
    try { hold = billing.beforeCall?.(billCtx) } catch (e) { return reply.code(402).send({ error: (e as Error).message }) }

    const ctrl = new AbortController()
    reply.raw.on('close', () => { if (!reply.raw.writableEnded) ctrl.abort() })
    let usage: ChatTokenUsage | undefined
    const onUsage = (u: ChatTokenUsage) => {
      usage = {
        promptTokens: (usage?.promptTokens ?? 0) + u.promptTokens,
        completionTokens: (usage?.completionTokens ?? 0) + u.completionTokens,
        totalTokens: (usage?.totalTokens ?? 0) + u.totalTokens,
        ...(u.estimated ? { estimated: true } : {}),
      }
    }
    try {
      const apiKey = platform.getApiKey(profile.id)
      const res = await runAssistant({
        profile,
        apiKey,
        adapter: (opts.chatAdapter ?? ((p) => chatAdapterFor(p.adapter, ws(req).plugins)))(profile),
        message,
        history,
        canvas,
        signal: ctrl.signal,
        onUsage,
        skills: ws(req).skills.list().filter((x) => x.kind === 'director').map((x) => x.name),
        kinds: [...new Set(platform.listPublicProfiles().map((p) => p.kind))],
      })
      billing.afterCall?.({ ...billCtx, ok: true, hold, usage })
      return res
    } catch (e) {
      try { billing.afterCall?.({ ...billCtx, ok: false, hold, usage }) } catch { /* ignore */ }
      if (e instanceof SecretError) return reply.code(400).send({ error: e.message })
      if (e instanceof ProviderError) return reply.code(502).send({ error: e.message })
      throw e
    }
  })

  app.post<{ Body: { profileId?: unknown; prompt?: unknown; target?: unknown; fromImage?: unknown; imageIds?: unknown; lang?: unknown; skill?: unknown } }>('/api/prompt/optimize', async (req, reply) => {
    const { skills, assets } = ws(req)
    const b = req.body ?? {}
    const profile = typeof b.profileId === 'string' ? platform.getProfile(b.profileId) : undefined
    if (!profile) return reply.code(400).send({ error: '请先选择一个平台文本模型来优化提示词' })
    if (profile.kind !== 'llm' && profile.kind !== 'vlm') return reply.code(400).send({ error: '优化提示词需要文本或视觉模型' })
    const prompt = typeof b.prompt === 'string' ? b.prompt.trim() : ''
    if (!prompt) return reply.code(400).send({ error: '先写一句提示词，再优化' })
    if (prompt.length > 8000) return reply.code(400).send({ error: '提示词太长（最多 8000 字）' })
    const t = (b.target ?? {}) as { profileId?: unknown; kind?: unknown; adapter?: unknown; model?: unknown }
    const targetProfile = typeof t.profileId === 'string' ? platform.getProfile(t.profileId) : undefined
    const kind = (targetProfile?.kind ?? t.kind) as ModelKind
    if (kind !== 'image' && kind !== 'video') return reply.code(400).send({ error: 'target.kind must be image or video' })
    const family = promptFamily({ kind, adapter: targetProfile?.adapter ?? (typeof t.adapter === 'string' ? t.adapter : undefined), model: targetProfile?.model ?? (typeof t.model === 'string' ? t.model : undefined) })
    let skill: { name: string; instructions: string } | undefined
    if (typeof b.skill === 'string' && b.skill) {
      const instructions = skills.instructions(b.skill)
      if (!instructions) return reply.code(404).send({ error: `找不到 Skill「${b.skill}」` })
      skill = { name: skills.get(b.skill)?.label ?? b.skill, instructions }
    }
    const imageIds = profile.kind === 'vlm' && Array.isArray(b.imageIds) ? b.imageIds.filter((x): x is string => typeof x === 'string').slice(0, 4) : []
    const images = imageIds.flatMap((id) => { try { return [assets.readBase64(id)] } catch { return [] } })
    const { system, user } = optimizePromptRequest({
      family, kind, prompt, skill, fromImage: b.fromImage === true, seesImages: images.length > 0,
      lang: isOptimizeLang(b.lang) ? b.lang : 'auto',
    })

    const billing = platform.billingHooksForUser(req.user!.id)
    const billCtx = { runId: 'optimize', projectId: '_optimize', nodeId: 'optimize', nodeType: 'llm', profile, count: 1 }
    let hold: unknown
    try { hold = billing.beforeCall?.(billCtx) } catch (e) { return reply.code(402).send({ error: (e as Error).message }) }

    const ctrl = new AbortController()
    reply.raw.on('close', () => { if (!reply.raw.writableEnded) ctrl.abort() })
    let usage: ChatTokenUsage | undefined
    try {
      const apiKey = platform.getApiKey(profile.id)
      const adapter = (opts.chatAdapter ?? ((p) => chatAdapterFor(p.adapter, ws(req).plugins)))(profile)
      const text = cleanOptimizedPrompt(await adapter.chat(profile, apiKey, {
        system,
        prompt: user,
        images,
        signal: ctrl.signal,
        onUsage: (u) => { usage = u },
      }))
      if (!text) throw new NodeError('文本模型没有给出改写结果，请重试')
      billing.afterCall?.({ ...billCtx, ok: true, hold, usage })
      return { prompt: text, family, familyLabel: PROMPT_FAMILY_LABEL[family], skill: skill?.name }
    } catch (e) {
      try { billing.afterCall?.({ ...billCtx, ok: false, hold, usage }) } catch { /* ignore */ }
      if (e instanceof NodeError || e instanceof ProviderError) return reply.code(502).send({ error: e.message })
      throw e
    }
  })

  // ---- canvas runs (pre-checked against credit balance + atomic per-call deduction & failure refund)
  app.post<{ Params: { id: string }; Body: { nodeIds?: unknown; force?: unknown } }>('/api/projects/:id/run', async (req, reply) => {
    const w = ws(req)
    const p = w.store.getProject(req.params.id)
    if (!p) return reply.code(404).send({ error: 'not found' })
    const nodeIds = Array.isArray(req.body?.nodeIds) ? req.body.nodeIds.filter((x): x is string => typeof x === 'string') : undefined
    if (nodeIds?.some((id) => !p.graph.nodes.find((n) => n.id === id))) return reply.code(400).send({ error: 'unknown node id' })

    const est = w.engine.estimate(p.id, p.graph, { nodeIds, force: req.body?.force === true })
    const neededCredits = roundCredits(est.totals.CREDITS ?? 0)
    const curBalance = platform.getBalance(req.user!.id)
    if (neededCredits > 0 && (curBalance <= 0 || neededCredits > curBalance)) {
      return reply.code(402).send({
        error: `算力积分不足：本次预计消耗 ${neededCredits} 积分，当前可用余额 ${curBalance} 积分。请点击顶部积分按钮兑换充值码或联系管理员充值。`,
        neededCredits,
        balance: curBalance,
      })
    }

    const runId = w.engine.start(p.id, p.graph, { nodeIds, force: req.body?.force === true })
    return reply.code(202).send({ runId })
  })

  app.get<{ Params: { id: string } }>('/api/projects/:id/run', async (req, reply) =>
    ws(req).store.getProject(req.params.id) ? { runId: ws(req).engine.activeRun(req.params.id) ?? null } : reply.code(404).send({ error: 'not found' }))

  app.post<{ Params: { id: string }; Body: { nodeIds?: unknown; force?: unknown } }>('/api/projects/:id/estimate', async (req, reply) => {
    const p = ws(req).store.getProject(req.params.id)
    if (!p) return reply.code(404).send({ error: 'not found' })
    const nodeIds = Array.isArray(req.body?.nodeIds) ? req.body.nodeIds.filter((x): x is string => typeof x === 'string') : undefined
    try {
      return ws(req).engine.estimate(p.id, p.graph, { nodeIds, force: req.body?.force === true })
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message })
    }
  })

  app.post<{ Params: { id: string } }>('/api/runs/:id/cancel', async (req, reply) =>
    ws(req).engine.cancel(req.params.id) ? reply.code(202).send({ ok: true }) : reply.code(404).send({ error: 'no active run' }))

  const acquireSseSlot = (uid: string): (() => void) | undefined => {
    const cur = sseByUser.get(uid) ?? 0
    if (cur >= 8) return undefined
    sseByUser.set(uid, cur + 1)
    let closed = false
    return () => {
      if (closed) return
      closed = true
      const next = (sseByUser.get(uid) ?? 1) - 1
      if (next <= 0) sseByUser.delete(uid)
      else sseByUser.set(uid, next)
    }
  }

  app.get<{ Params: { id: string } }>('/api/runs/:id/events', (req, reply) => {
    const releaseSse = acquireSseSlot(req.user!.id)
    if (!releaseSse) {
      void reply.code(429).send({ error: '同时打开的实时连接过多，请关闭多余标签页后再试' })
      return
    }
    reply.hijack()
    const res = reply.raw
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' })
    const send = (e: unknown) => res.write(`data: ${JSON.stringify(e)}\n\n`)
    let unsubscribe: (() => void) | undefined
    let ended = false
    unsubscribe = ws(req).engine.subscribe(req.params.id, (e) => {
      send(e)
      if (e.kind === 'run-end') { ended = true; releaseSse(); res.end(); unsubscribe?.() }
    })
    if (!unsubscribe) { send({ kind: 'run-end', runId: req.params.id, status: 'error' }); releaseSse(); res.end(); return }
    if (ended) return
    const ping = setInterval(() => res.write(': ping\n\n'), 15_000)
    res.on('close', () => { clearInterval(ping); unsubscribe?.(); releaseSse() })
  })

  app.post<{ Params: { id: string }; Body: { files?: unknown; protocol?: unknown } }>('/api/projects/:id/import-drama', async (req, reply) => {
    const w = ws(req)
    const p = w.store.getProject(req.params.id)
    if (!p) return reply.code(404).send({ error: 'not found' })
    try {
      const r = importDrama(w, p.graph, req.body?.files, req.body?.protocol)
      const saved = w.store.saveProject(p.id, { graph: r.graph })!
      hubFor(w.store).emit({ kind: 'project', projectId: p.id, rev: saved.updatedAt })
      return { counts: r.counts, warnings: r.warnings, protocol: r.protocol, files: r.kinds, rev: saved.updatedAt }
    } catch (e) {
      if (e instanceof CanvasEditError) return reply.code(400).send({ error: e.message })
      throw e
    }
  })

  app.post<{ Params: { id: string }; Body: { nodeId?: unknown; threshold?: unknown; maxShots?: unknown; clips?: unknown; audio?: unknown } }>('/api/projects/:id/split-shots', async (req, reply) => {
    const w = ws(req)
    const p = w.store.getProject(req.params.id)
    if (!p) return reply.code(404).send({ error: 'not found' })
    const node = p.graph.nodes.find((n) => n.id === String(req.body?.nodeId ?? ''))
    const video = videoOfNode(node, w.store.listNodeOutputs(p.id))
    const asset = video && w.assets.get(video.assetId)
    if (!node || !asset) return reply.code(400).send({ error: '这个节点上没有视频：先上传或生成一段视频' })
    try {
      const split = await splitShots(w.assets, asset.file, { threshold: req.body?.threshold as number, maxShots: req.body?.maxShots as number, clips: req.body?.clips !== false, audio: req.body?.audio !== false })
      const latest = w.store.getProject(p.id)!
      const r = shotsToGraph(latest.graph, node.id, split, String(node.data.label ?? '视频'))
      const saved = w.store.saveProject(p.id, { graph: r.graph })!
      hubFor(w.store).emit({ kind: 'project', projectId: p.id, rev: saved.updatedAt })
      return { shots: split.shots.length, clips: split.shots.filter((s) => s.clip).length, audio: !!split.audio, duration: split.duration, warnings: split.warnings, added: r.added, rev: saved.updatedAt }
    } catch (e) {
      if (e instanceof MediaError || e instanceof CanvasEditError) return reply.code(400).send({ error: e.message })
      throw e
    }
  })

  app.get('/api/events', (req, reply) => {
    const releaseSse = acquireSseSlot(req.user!.id)
    if (!releaseSse) {
      void reply.code(429).send({ error: '同时打开的实时连接过多，请关闭多余标签页后再试' })
      return
    }
    const { store } = ws(req)
    reply.hijack()
    const res = reply.raw
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' })
    res.write(': ok\n\n')
    const off = hubFor(store).on((e) => res.write(`data: ${JSON.stringify(e)}\n\n`))
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000)
    res.on('close', () => { clearInterval(ping); off(); releaseSse() })
  })

  app.get<{ Params: { id: string } }>('/api/projects/:id/outputs', async (req, reply) =>
    ws(req).store.getProject(req.params.id) ? ws(req).store.listNodeOutputs(req.params.id) : reply.code(404).send({ error: 'not found' }))
  app.get<{ Params: { id: string; nodeId: string } }>('/api/projects/:id/nodes/:nodeId/versions', async (req, reply) =>
    ws(req).store.getProject(req.params.id) ? ws(req).store.listNodeVersions(req.params.id, req.params.nodeId) : reply.code(404).send({ error: 'not found' }))
  app.post<{ Params: { id: string; nodeId: string; seq: string } }>('/api/projects/:id/nodes/:nodeId/versions/:seq/use', async (req, reply) => {
    if (!ws(req).store.getProject(req.params.id)) return reply.code(404).send({ error: 'not found' })
    if (ws(req).engine.isRunning(req.params.id)) return reply.code(409).send({ error: '运行中不能切换版本，请等运行结束' })
    const cur = ws(req).store.useNodeVersion(req.params.id, req.params.nodeId, Number(req.params.seq))
    return cur ? { outputs: cur.outputs, finishedAt: cur.finishedAt, versions: ws(req).store.countNodeVersions(req.params.id, req.params.nodeId) } : reply.code(404).send({ error: 'no such version' })
  })
  app.put<{ Params: { id: string; nodeId: string }; Body: { title?: unknown; shots?: unknown } }>('/api/projects/:id/nodes/:nodeId/storyboard', async (req, reply) => {
    const { store, engine } = ws(req)
    const p = store.getProject(req.params.id)
    if (!p) return reply.code(404).send({ error: 'not found' })
    const node = p.graph.nodes.find((n) => n.id === req.params.nodeId)
    if (!node || (node.type !== 'director' && node.type !== 'video-reverse')) return reply.code(400).send({ error: '只有导演和视频反推节点有分镜' })
    if (engine.isRunning(req.params.id)) return reply.code(409).send({ error: '运行中不能保存分镜，请等运行结束' })
    const cur = store.getNodeOutput(req.params.id, req.params.nodeId)
    const outputs = (cur?.outputs ?? {}) as Record<string, { type: string; shots?: Shot[] }[]>
    const before = outputs.out?.find((v) => v.type === 'storyboard')
    if (!cur || !before) return reply.code(409).send({ error: '先运行一次，得到分镜后再编辑' })
    let sb
    try { sb = sanitizeEditedStoryboard(req.body, before.shots ?? []) } catch (e) {
      if (e instanceof StoryboardParseError) return reply.code(400).send({ error: e.message })
      throw e
    }
    const next: Record<string, unknown> = { ...outputs, out: [{ type: 'storyboard', ...sb }] }
    if (node.type === 'video-reverse') next.text = [{ type: 'text', text: shotsPromptText(sb.shots) }]
    store.setNodeOutput(req.params.id, req.params.nodeId, cur.cacheKey, next)
    const versions = store.addNodeVersion(req.params.id, req.params.nodeId, cur.cacheKey, next)
    const now = store.getNodeOutput(req.params.id, req.params.nodeId)!
    return { outputs: now.outputs, finishedAt: now.finishedAt, versions }
  })
  app.post<{ Params: { id: string; nodeId: string }; Body: { index?: unknown; port?: unknown } }>('/api/projects/:id/nodes/:nodeId/pick', async (req, reply) => {
    const { store, engine } = ws(req)
    if (!store.getProject(req.params.id)) return reply.code(404).send({ error: 'not found' })
    if (engine.isRunning(req.params.id)) return reply.code(409).send({ error: '运行中不能选用，请等运行结束' })
    const cur = store.getNodeOutput(req.params.id, req.params.nodeId)
    const port = typeof req.body?.port === 'string' ? req.body.port : 'out'
    const list = (cur?.outputs as Record<string, unknown[]> | undefined)?.[port]
    const index = Number(req.body?.index)
    if (!cur || !Array.isArray(list) || !Number.isInteger(index) || index < 0 || index >= list.length) return reply.code(400).send({ error: 'no such result' })
    if (list.some((v) => !!(v as { batch?: unknown })?.batch)) return reply.code(400).send({ error: '批量结果不能单选' })
    const outputs = { ...(cur.outputs as Record<string, unknown[]>), [port]: [list[index]] }
    store.setNodeOutput(req.params.id, req.params.nodeId, cur.cacheKey, outputs)
    const versions = store.addNodeVersion(req.params.id, req.params.nodeId, cur.cacheKey, outputs)
    const now = store.getNodeOutput(req.params.id, req.params.nodeId)!
    return { outputs: now.outputs, finishedAt: now.finishedAt, versions }
  })
  app.get<{ Params: { id: string; nodeId: string } }>('/api/projects/:id/nodes/:nodeId/tags', async (req, reply) =>
    ws(req).store.getProject(req.params.id) ? { tags: ws(req).store.listResultTags(req.params.id, req.params.nodeId) } : reply.code(404).send({ error: 'not found' }))
  app.put<{ Params: { id: string; nodeId: string }; Body: { key?: unknown; tag?: unknown } }>('/api/projects/:id/nodes/:nodeId/tags', async (req, reply) => {
    const { store } = ws(req)
    const p = store.getProject(req.params.id)
    if (!p || !p.graph.nodes.some((n) => n.id === req.params.nodeId)) return reply.code(404).send({ error: 'not found' })
    const key = req.body?.key, tag = req.body?.tag ?? null
    if (!isResultKey(key) || (tag !== null && !isResultTag(tag))) return reply.code(400).send({ error: 'tag must be good, maybe, reject or null' })
    store.setResultTag(req.params.id, req.params.nodeId, key, tag)
    return { tags: store.listResultTags(req.params.id, req.params.nodeId) }
  })

  // ---- optional MCP policy (off by default in closed commercial mode unless enabled by Admin)
  const allowedHosts = new Set([...LOOPBACK, ...(opts.allowedHosts ?? []).map((h) => h.trim().toLowerCase()).filter(Boolean)])
  const mcpFailures = new FailureThrottle(20, 10 * 60_000)
  const mcpError = (code: number, message: string) => ({ jsonrpc: '2.0', id: null, error: { code, message } })

  app.post('/mcp', async (req, reply) => {
    if (!platform.agentAccessAllowed()) {
      return reply.code(403).send(mcpError(-32003, '当前商业平台未开放外部 Agent MCP 直连（管理员可在 /admin 开启）'))
    }
    const origin = req.headers.origin
    if (origin !== undefined && !sameOrigin(origin, req.headers.host, allowedHosts)) return reply.code(403).send(mcpError(-32000, 'cross-site request refused'))
    const mcpIp = realClientIp(req, !!opts.trustProxy)
    const wait = mcpFailures.lockedFor(mcpIp)
    if (wait) return reply.code(429).header('retry-after', String(wait)).send(mcpError(-32000, 'too many wrong keys; try again later'))
    const token = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization ?? ''))?.[1]
    const user = opts.accounts.accounts.agentTokenUser(token)
    if (!user) {
      if (token) mcpFailures.fail(mcpIp)
      return reply.code(401).send(mcpError(-32001, 'Missing or wrong access key'))
    }
    mcpFailures.ok(mcpIp)
    const version = req.headers['mcp-protocol-version']
    if (typeof version === 'string' && !(MCP_PROTOCOLS as readonly string[]).includes(version)) return reply.code(400).send(mcpError(-32600, `Unsupported MCP-Protocol-Version ${version}`))
    const w = opts.accounts.workspaces.get(user.id)
    const ctx = { store: w.store, assets: w.assets, engine: w.engine, skills: w.skills, packs: w.packs, plugins: w.plugins, version: APP_VERSION, localFiles: false }
    const body = req.body
    if (Array.isArray(body)) {
      const answers = (await Promise.all(body.slice(0, 50).map((m) => handleMcpMessage(m, ctx)))).filter((x) => x !== null)
      return answers.length ? reply.send(answers) : reply.code(202).send()
    }
    if (!body || typeof body !== 'object') return reply.code(400).send(mcpError(-32700, 'Parse error'))
    const answer = await handleMcpMessage(body, ctx)
    return answer === null ? reply.code(202).send() : reply.send(answer)
  })
  app.get('/mcp', async (_req, reply) => reply.code(405).header('allow', 'POST').send(mcpError(-32000, 'Method not allowed')))
  app.delete('/mcp', async (_req, reply) => reply.code(405).header('allow', 'POST').send(mcpError(-32000, 'Method not allowed')))
  app.get('/.well-known/*', async (_req, reply) => reply.code(404).send({ error: 'not found' }))

  app.get<{ Querystring: { download?: string } }>('/api/agent/skill', async (req, reply) => {
    if (!platform.agentAccessAllowed()) return reply.code(403).send({ error: '当前商业平台未开放外部 Agent 接入' })
    reply.header('content-type', 'text/markdown; charset=utf-8').header('cache-control', 'no-store')
    if (req.query.download) reply.header('content-disposition', 'attachment; filename="SKILL.md"')
    return AGENT_SKILL
  })
  app.get('/api/agent-access/plugin.zip', async (req, reply) => {
    if (!platform.agentAccessAllowed()) return reply.code(403).send({ error: '当前商业平台未开放外部 Agent 接入' })
    const proto = req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http'
    const hostHeader = typeof req.headers.host === 'string' && req.headers.host ? req.headers.host : '127.0.0.1:8788'
    const zip = buildAgentPluginZip({ version: APP_VERSION, origin: `${proto}://${hostHeader}` })
    reply.header('content-type', 'application/zip').header('content-disposition', 'attachment').header('x-content-type-options', 'nosniff').header('cache-control', 'no-store')
    return reply.send(zip)
  })
  app.get('/api/agent-access', async (req, reply) => {
    if (!platform.agentAccessAllowed()) return reply.code(404).send({ error: '当前商业平台未开放外部 Agent 接入' })
    const info = opts.accounts.accounts.agentTokenInfo(req.user!.id)
    return { mode: 'account', enabled: !!info, createdAt: info?.createdAt, lastUsed: info?.lastUsed }
  })
  app.post('/api/agent-access', async (req, reply) => {
    if (!platform.agentAccessAllowed()) return reply.code(403).send({ error: '当前商业平台未开放外部 Agent 接入' })
    const token = opts.accounts.accounts.createAgentToken(req.user!.id)
    const info = opts.accounts.accounts.agentTokenInfo(req.user!.id)
    return { mode: 'account', enabled: true, createdAt: info?.createdAt, lastUsed: info?.lastUsed, token }
  })
  app.delete('/api/agent-access', async (req, reply) => {
    opts.accounts.accounts.revokeAgentToken(req.user!.id)
    return reply.code(204).send()
  })

  if (opts.webDir && existsSync(opts.webDir)) {
    await app.register(fastifyStatic, {
      root: opts.webDir,
      preCompressed: true,
      cacheControl: false,
      setHeaders(reply, path) {
        reply.header('cache-control', /[\\/]assets[\\/]/.test(path) ? 'public, max-age=31536000, immutable' : 'no-cache')
        reply.header('vary', 'accept-encoding')
      },
    })
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'not found' })
      return reply.sendFile('index.html')
    })
  }

  return app
}
