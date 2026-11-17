import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { ADAPTERS, AssetPackError, type AdapterId } from '@hzc/core'
import {
  fetchGitHubSkill,
  isSkillKind,
  PackStore,
  SkillError,
  skillFilesFromZip,
  SkillStore,
  testConnection,
  ZipError,
  type AccountStore,
  type SignupMode,
  type Workspaces,
} from '@hzc/server'
import { PlatformError, type PlatformStore } from './platform'

export interface CommercialAdminConfig {
  accounts: AccountStore
  workspaces: Workspaces
  platform: PlatformStore
  platformPacks: PackStore
  platformSkills: SkillStore
  signupMode: () => SignupMode
  defaultQuotaMb?: number
  skillFetch?: typeof fetch
  paymentWebhookConfigured?: boolean
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export function installCommercialAdminRoutes(app: FastifyInstance, cfg: CommercialAdminConfig) {
  const { accounts, workspaces, platform, platformPacks, platformSkills } = cfg

  const guard = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.user?.isAdmin) return reply.code(403).send({ error: '只有管理员可以使用企业管理后台' })
  }

  app.register(async (admin) => {
    admin.addHook('preHandler', guard)

    admin.get('/api/admin/commercial/overview', async () => ({
      edition: 'commercial' as const,
      ...accounts.overview(),
      ...platform.overviewStats(),
      signupMode: cfg.signupMode(),
      defaultQuotaMb: cfg.defaultQuotaMb,
      openWorkspaces: workspaces.openCount,
      presetPacks: platformPacks.list().filter((p) => p.source === 'platform').length,
      presetSkills: platformSkills.list().filter((s) => s.source === 'platform').length,
      paymentWebhookConfigured: !!cfg.paymentWebhookConfigured,
    }))

    admin.put<{ Body: { signupBonusCredits?: unknown; allowAgentAccess?: unknown } }>('/api/admin/commercial/settings', async (req, reply) => {
      try {
        if (req.body?.signupBonusCredits !== undefined) {
          platform.setSignupBonusCredits(Number(req.body.signupBonusCredits))
        }
        if (typeof req.body?.allowAgentAccess === 'boolean') {
          platform.setAgentAccessAllowed(req.body.allowAgentAccess)
        }
        return {
          signupBonusCredits: platform.signupBonusCredits(),
          allowAgentAccess: platform.agentAccessAllowed(),
        }
      } catch (e) {
        if (e instanceof PlatformError) return reply.code(e.status).send({ error: e.message })
        throw e
      }
    })

    // ---- platform models & encrypted API keys
    admin.get('/api/admin/models', async () => ({ models: platform.listAdminModels() }))

    admin.post('/api/admin/models', async (req, reply) => {
      try {
        return reply.code(201).send(platform.createModel(req.body))
      } catch (e) {
        if (e instanceof PlatformError) return reply.code(e.status).send({ error: e.message })
        throw e
      }
    })

    admin.post<{ Body: { models?: unknown } }>('/api/admin/models/import', async (req, reply) => {
      try {
        const list = Array.isArray(req.body) ? req.body : req.body?.models
        return reply.code(201).send(platform.importModelsBatch(list))
      } catch (e) {
        if (e instanceof PlatformError) return reply.code(e.status).send({ error: e.message })
        throw e
      }
    })

    admin.put<{ Params: { id: string } }>('/api/admin/models/:id', async (req, reply) => {
      try {
        const updated = platform.updateModel(req.params.id, req.body)
        return updated ?? reply.code(404).send({ error: '找不到该平台模型' })
      } catch (e) {
        if (e instanceof PlatformError) return reply.code(e.status).send({ error: e.message })
        throw e
      }
    })

    admin.post<{ Body: { adapter?: unknown; endpoint?: unknown; apiKey?: unknown; modelId?: unknown } }>('/api/admin/models/test', async (req, reply) => {
      const b = req.body ?? {}
      if (typeof b.adapter !== 'string' || !(ADAPTERS as readonly string[]).includes(b.adapter)) {
        return reply.code(400).send({ error: '不支持的适配器类型' })
      }
      let key = typeof b.apiKey === 'string' && b.apiKey ? b.apiKey : undefined
      if (!key && typeof b.modelId === 'string') {
        try {
          key = platform.getApiKey(b.modelId, true)
        } catch (e) {
          return { status: 'error', message: (e as Error).message }
        }
      }
      return testConnection(b.adapter as AdapterId, typeof b.endpoint === 'string' ? b.endpoint : '', key)
    })

    admin.delete<{ Params: { id: string } }>('/api/admin/models/:id', async (req, reply) =>
      platform.deleteModel(req.params.id) ? reply.code(204).send() : reply.code(404).send({ error: '找不到该平台模型' }))

    // ---- user credit wallets & manual admin adjustments
    admin.get<{ Querystring: { userIds?: string } }>('/api/admin/wallets', async (req) => {
      const ids = String(req.query.userIds ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter((s) => UUID.test(s))
        .slice(0, 500)
      return { balances: platform.balancesByUserIds(ids) }
    })

    admin.get<{ Params: { id: string } }>('/api/admin/users/:id/wallet', async (req, reply) => {
      if (!UUID.test(req.params.id) || !accounts.getUser(req.params.id)) {
        return reply.code(404).send({ error: '没有这个账号' })
      }
      return {
        ...platform.walletSummary(req.params.id),
        ledger: platform.listLedger(req.params.id, 50),
      }
    })

    admin.post<{ Params: { id: string }; Body: { delta?: unknown; note?: unknown } }>('/api/admin/users/:id/credits', async (req, reply) => {
      if (!UUID.test(req.params.id) || !accounts.getUser(req.params.id)) {
        return reply.code(404).send({ error: '没有这个账号' })
      }
      const delta = Number(req.body?.delta)
      if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 10_000_000) {
        return reply.code(400).send({ error: '请填写非 0 整数积分变动（正数为充值，负数为扣减）' })
      }
      const note = typeof req.body?.note === 'string' && req.body.note.trim()
        ? req.body.note.trim().slice(0, 120)
        : `管理员 ${req.user!.email} 手动${delta > 0 ? '充值' : '扣减'}`
      try {
        const entry = platform.adjustCredits(req.params.id, delta, 'admin_adjust', { note, allowInsufficient: true })
        return { balance: entry.balanceAfter, entry }
      } catch (e) {
        if (e instanceof PlatformError) return reply.code(e.status).send({ error: e.message })
        throw e
      }
    })

    // ---- recharge / redeem codes (卡密)
    admin.get('/api/admin/redeem-codes', async () => ({ codes: platform.listRedeemCodes(200) }))

    admin.post<{ Body: { count?: unknown; credits?: unknown; maxUses?: unknown; days?: unknown; note?: unknown } }>('/api/admin/redeem-codes', async (req, reply) => {
      try {
        const b = req.body ?? {}
        const created = platform.createRedeemCodes({
          count: b.count !== undefined ? Number(b.count) : 1,
          credits: Number(b.credits),
          maxUses: b.maxUses !== undefined ? Number(b.maxUses) : 1,
          days: b.days !== undefined ? Number(b.days) : 90,
          note: typeof b.note === 'string' ? b.note : undefined,
          createdBy: req.user!.id,
        })
        return reply.code(201).send(created)
      } catch (e) {
        if (e instanceof PlatformError) return reply.code(e.status).send({ error: e.message })
        throw e
      }
    })

    admin.delete<{ Params: { id: string } }>('/api/admin/redeem-codes/:id', async (req, reply) =>
      platform.revokeRedeemCode(req.params.id) ? reply.code(204).send() : reply.code(404).send({ error: '找不到或已作废该兑换码' }))

    // ---- platform preset asset packs (.hzpack)
    admin.get('/api/admin/packs', async () => ({ packs: platformPacks.list() }))

    admin.post('/api/admin/packs', { bodyLimit: 256 * 1024 * 1024 }, async (req, reply) => {
      let buf: Buffer
      if (Buffer.isBuffer(req.body)) buf = req.body
      else if (req.body && typeof req.body === 'object') buf = Buffer.from(JSON.stringify(req.body), 'utf8')
      else return reply.code(400).send({ error: '请上传 .hzpack / .zip 素材包或 JSON 清单' })
      try {
        return reply.code(201).send(platformPacks.importBuffer(buf, 'platform'))
      } catch (e) {
        if (e instanceof AssetPackError || e instanceof ZipError) return reply.code(400).send({ error: e.message })
        throw e
      }
    })

    admin.delete<{ Params: { id: string } }>('/api/admin/packs/:id', async (req, reply) => {
      try {
        return platformPacks.remove(req.params.id, 'platform')
          ? reply.code(204).send()
          : reply.code(404).send({ error: '找不到该平台预置素材包' })
      } catch (e) {
        if (e instanceof AssetPackError) return reply.code(400).send({ error: e.message })
        throw e
      }
    })

    // ---- platform preset skills (SKILL.md)
    const kindOf = (v: unknown) => (isSkillKind(v) ? v : undefined)

    admin.get('/api/admin/skills', async () => ({ skills: platformSkills.list() }))

    admin.post<{ Body: { content?: unknown; kind?: unknown } }>('/api/admin/skills', async (req, reply) => {
      if (typeof req.body?.content !== 'string') return reply.code(400).send({ error: '请提供 SKILL.md 内容' })
      try {
        const { body: _b, ...meta } = platformSkills.import(req.body.content, { kind: kindOf(req.body.kind), target: 'platform' })
        return reply.code(201).send(meta)
      } catch (e) {
        if (e instanceof SkillError) return reply.code(400).send({ error: e.message })
        throw e
      }
    })

    admin.post<{ Body: { url?: unknown; kind?: unknown } }>('/api/admin/skills/import-url', async (req, reply) => {
      if (typeof req.body?.url !== 'string' || !req.body.url.trim()) return reply.code(400).send({ error: '请填写 GitHub 链接' })
      try {
        const { files, sourceUrl } = await fetchGitHubSkill(req.body.url, { fetch: cfg.skillFetch })
        const { body: _b, ...meta } = platformSkills.importFiles(files, { kind: kindOf(req.body.kind), sourceUrl, target: 'platform' })
        return reply.code(201).send(meta)
      } catch (e) {
        if (e instanceof SkillError) return reply.code(400).send({ error: e.message })
        throw e
      }
    })

    admin.post<{ Querystring: { kind?: string }; Body: Buffer }>('/api/admin/skills/import-zip', { bodyLimit: 20 * 1024 * 1024 }, async (req, reply) => {
      if (!Buffer.isBuffer(req.body)) return reply.code(415).send({ error: '请上传 zip 压缩包' })
      try {
        const { body: _b, ...meta } = platformSkills.importFiles(skillFilesFromZip(req.body), { kind: kindOf(req.query.kind), target: 'platform' })
        return reply.code(201).send(meta)
      } catch (e) {
        if (e instanceof SkillError) return reply.code(400).send({ error: e.message })
        throw e
      }
    })

    admin.put<{ Params: { name: string }; Body: { kind?: unknown } }>('/api/admin/skills/:name/kind', async (req, reply) => {
      const kind = kindOf(req.body?.kind)
      if (!kind) return reply.code(400).send({ error: 'kind 必须是 director、image-reverse 或 prompt' })
      try {
        const s = platformSkills.setKind(req.params.name, kind, 'platform')
        if (!s) return reply.code(404).send({ error: '找不到该平台预置 Skill' })
        const { body: _b, ...meta } = s
        return meta
      } catch (e) {
        if (e instanceof SkillError) return reply.code(400).send({ error: e.message })
        throw e
      }
    })

    admin.delete<{ Params: { name: string } }>('/api/admin/skills/:name', async (req, reply) => {
      try {
        return platformSkills.remove(req.params.name, 'platform')
          ? reply.code(204).send()
          : reply.code(404).send({ error: '找不到该平台预置 Skill' })
      } catch (e) {
        if (e instanceof SkillError) return reply.code(400).send({ error: e.message })
        throw e
      }
    })
  })
}
