import { createHmac } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import Fastify, { type FastifyInstance } from 'fastify'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { PACK_FORMAT, PACK_VERSION } from '@hzc/core'
import { AccountStore, PackStore, SecretBox, SkillStore, Workspaces } from '@hzc/server'
import { buildCommercialApp } from './app'
import { PlatformStore } from './platform'

const BUILTIN_SKILLS = fileURLToPath(new URL('../../server/skills', import.meta.url))
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAAABJRU5ErkJggg==', 'base64')
const WEBHOOK_SECRET = 'whsec_test_commercial_secret_2026'

let upstream: FastifyInstance
let upstreamUrl = ''
let failNextImage = false
let upstreamCalls = 0

beforeAll(async () => {
  upstream = Fastify()
  upstream.post('/v1/images/generations', async (_req, reply) => {
    upstreamCalls++
    if (failNextImage) {
      failNextImage = false
      return reply.code(500).send({ error: { message: 'upstream GPU overloaded' } })
    }
    return { data: [{ b64_json: PNG.toString('base64') }] }
  })
  await upstream.listen({ port: 0, host: '127.0.0.1' })
  upstreamUrl = `http://127.0.0.1:${(upstream.server.address() as { port: number }).port}/v1`
})

afterAll(async () => {
  await upstream.close()
})

let dir: string
let accounts: AccountStore
let platform: PlatformStore
let workspaces: Workspaces
let app: FastifyInstance

function sessionCookie(setCookieHeader: string | string[] | undefined): string {
  const first = Array.isArray(setCookieHeader) ? setCookieHeader[0] : setCookieHeader
  return String(first ?? '').split(';')[0]!
}

beforeEach(async () => {
  failNextImage = false
  upstreamCalls = 0
  dir = mkdtempSync(join(tmpdir(), 'hzc-commercial-'))
  const secrets = new SecretBox(join(dir, 'master.key'))
  accounts = new AccountStore(join(dir, 'accounts.sqlite'))
  platform = new PlatformStore(join(dir, 'platform.sqlite'), secrets)
  platform.setSignupBonusCredits(50)

  const platformDir = join(dir, 'platform')
  const platformSkillsDir = join(platformDir, 'skills')
  const platformPacksDir = join(platformDir, 'packs')
  const platformPacks = new PackStore(join(platformDir, '_unused'), { platformDir: platformPacksDir })
  const platformSkills = new SkillStore(BUILTIN_SKILLS, join(platformDir, '_unused'), platformSkillsDir)

  workspaces = new Workspaces(dir, {
    secrets,
    builtinSkills: BUILTIN_SKILLS,
    platformSkillsDir,
    platformPacksDir,
    profileCatalog: platform,
    billingForUser: (uid) => platform.billingHooksForUser(uid),
    onStorage: (uid, b) => accounts.recordStorage(uid, b),
    onRun: (uid) => accounts.recordRun(uid),
  })

  app = await buildCommercialApp({
    accounts: {
      accounts,
      workspaces,
      signup: 'open',
      adminEmails: ['admin@haizhu.ai'],
      defaultQuotaMb: 1024,
    },
    platform,
    platformPacks,
    platformSkills,
    paymentWebhookSecret: WEBHOOK_SECRET,
    pollDelays: [5],
  })
})

afterEach(async () => {
  await app.close()
  workspaces.closeAll()
  platform.close()
  accounts.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('@hzc/server-commercial enterprise closed edition', () => {
  it('enforces closed profiles/skills/packs for regular users, masks upstream endpoints, deducts credits, auto-refunds failures, and handles redeem codes + webhooks', async () => {
    const health = await app.inject({ method: 'GET', url: '/api/health' })
    expect(health.statusCode).toBe(200)
    expect(health.json().edition).toBe('commercial')

    // Unauthenticated requests are blocked
    expect((await app.inject({ method: 'GET', url: '/api/profiles' })).statusCode).toBe(401)

    // Sign up admin & regular user
    const adminSignup = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: { email: 'admin@haizhu.ai', password: 'AdminStrongPassword1!' },
    })
    expect(adminSignup.statusCode).toBe(201)
    expect(adminSignup.json().isAdmin).toBe(true)
    const adminCookie = sessionCookie(adminSignup.headers['set-cookie'])

    const userSignup = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: { email: 'creator@example.com', password: 'CreatorPassword99!' },
    })
    expect(userSignup.statusCode).toBe(201)
    expect(userSignup.json().isAdmin).toBe(false)
    const userCookie = sessionCookie(userSignup.headers['set-cookie'])

    // Verify signup bonus = 50 credits
    const meRes = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: userCookie } })
    expect(meRes.json().credits).toBe(50)
    expect(meRes.json().edition).toBe('commercial')

    // Admin adds a platform image model (15 credits/call)
    const addModelRes = await app.inject({
      method: 'POST',
      url: '/api/admin/models',
      headers: { cookie: adminCookie },
      payload: {
        name: '官方旗舰生图 Pro',
        kind: 'image',
        adapter: 'openai-compat',
        endpoint: upstreamUrl,
        model: 'seedream-pro',
        apiKey: 'sk-platform-upstream-secret',
        creditCost: 15,
        defaults: { _internalSecretHint: 'hidden', quality: 'hd' },
      },
    })
    expect(addModelRes.statusCode).toBe(201)
    const modelId = addModelRes.json().id as string

    // Regular user sees masked public profile (endpoint === '', _internalSecretHint stripped, cost in CREDITS)
    const userProfilesRes = await app.inject({ method: 'GET', url: '/api/profiles', headers: { cookie: userCookie } })
    expect(userProfilesRes.statusCode).toBe(200)
    const pubProfiles = userProfilesRes.json()
    expect(pubProfiles).toHaveLength(1)
    expect(pubProfiles[0].endpoint).toBe('')
    expect(pubProfiles[0].defaults._internalSecretHint).toBeUndefined()
    expect(pubProfiles[0].cost).toMatchObject({ amount: 15, currency: 'CREDITS', billingMode: 'per_call' })

    // Regular user CANNOT create/modify profiles, skills, or upload packs
    expect((await app.inject({
      method: 'POST',
      url: '/api/profiles',
      headers: { cookie: userCookie },
      payload: { name: 'Hack', kind: 'llm', adapter: 'openai-compat', endpoint: upstreamUrl, model: 'gpt-4o' },
    })).statusCode).toBe(403)
    expect((await app.inject({
      method: 'POST',
      url: '/api/skills',
      headers: { cookie: userCookie },
      payload: { content: '---\nname: hack\ndescription: x\n---\nbody' },
    })).statusCode).toBe(403)
    expect((await app.inject({
      method: 'POST',
      url: '/api/packs/import',
      headers: { cookie: userCookie },
      payload: { format: PACK_FORMAT, version: PACK_VERSION, name: 'Hack Pack', subjects: [], assets: [], prompts: [{ id: '1', title: 't', text: 'p' }] },
    })).statusCode).toBe(403)

    // Admin uploads a Platform Preset Asset Pack & Platform Preset Skill
    const adminPackRes = await app.inject({
      method: 'POST',
      url: '/api/admin/packs',
      headers: { cookie: adminCookie },
      payload: {
        format: PACK_FORMAT,
        version: PACK_VERSION,
        id: 'official-cyberpunk',
        name: '官方赛博都市素材包',
        description: '企业后台预置下发',
        subjects: [{ id: 's1', name: '零号特工', kind: 'character', description: '银白短发机能风女特工' }],
        assets: [],
        prompts: [{ id: 'p1', title: '赛博街景', text: '@零号特工 站在全息广告牌下', target: 'image' }],
      },
    })
    expect(adminPackRes.statusCode).toBe(201)

    const adminSkillRes = await app.inject({
      method: 'POST',
      url: '/api/admin/skills',
      headers: { cookie: adminCookie },
      payload: {
        kind: 'prompt',
        content: '---\nname: enterprise-cinema-style\ndescription: 企业电影级提示词规范\n---\n请严格输出胶片级光影提示词。',
      },
    })
    expect(adminSkillRes.statusCode).toBe(201)

    // Regular user immediately sees both platform preset pack and platform preset skill
    const userPacks = (await app.inject({ method: 'GET', url: '/api/packs', headers: { cookie: userCookie } })).json()
    expect(userPacks.canManage).toBe(false)
    expect(userPacks.packs.some((p: any) => p.id === 'official-cyberpunk' && p.source === 'platform')).toBe(true)

    const userSkills = (await app.inject({ method: 'GET', url: '/api/skills', headers: { cookie: userCookie } })).json()
    expect(userSkills.some((s: any) => s.name === 'enterprise-cinema-style' && s.source === 'platform')).toBe(true)

    // Regular user can list built-in plugins (canManage: false) but CANNOT import plugins; Admin can create a priced model from a plugin
    const userPlugins = (await app.inject({ method: 'GET', url: '/api/plugins', headers: { cookie: userCookie } })).json()
    expect(userPlugins.canManage).toBe(false)
    expect(userPlugins.plugins.length).toBeGreaterThanOrEqual(7)
    expect((await app.inject({ method: 'POST', url: '/api/plugins/import', headers: { cookie: userCookie }, payload: {} })).statusCode).toBe(403)
    const pluginModelRes = await app.inject({
      method: 'POST',
      url: '/api/admin/plugins/vidu-video/create-model',
      headers: { cookie: adminCookie },
      payload: { name: '平台托管 Vidu 视频', creditCost: 25, apiKey: 'sealed-vidu-key' },
    })
    expect(pluginModelRes.statusCode).toBe(201)
    expect(pluginModelRes.json()).toMatchObject({ name: '平台托管 Vidu 视频', adapter: 'custom-http', creditCost: 25, hasKey: true })

    // 1) User generates in Image Workbench (costs 15 credits -> 50 - 15 = 35)
    const genOk = await app.inject({
      method: 'POST',
      url: '/api/workbench/generate',
      headers: { cookie: userCookie },
      payload: { kind: 'image', profileId: modelId, prompt: '@零号特工 拔刀特写', params: { count: 1 } },
    })
    expect(genOk.statusCode).toBe(202)
    const okItemId = genOk.json().item.id as string
    for (let i = 0; i < 40; i++) {
      const poll = await app.inject({ method: 'GET', url: `/api/workbench/items/${okItemId}`, headers: { cookie: userCookie } })
      if (poll.json().status !== 'running') break
      await new Promise((r) => setTimeout(r, 20))
    }
    expect((await app.inject({ method: 'GET', url: '/api/billing/wallet', headers: { cookie: userCookie } })).json().balance).toBe(35)

    // 2) Upstream provider fails -> held 15 credits are AUTOMATICALLY REFUNDED (balance stays 35!)
    failNextImage = true
    const genFail = await app.inject({
      method: 'POST',
      url: '/api/workbench/generate',
      headers: { cookie: userCookie },
      payload: { kind: 'image', profileId: modelId, prompt: '触发上游报错退费测试', params: { count: 1 } },
    })
    expect(genFail.statusCode).toBe(202)
    const failItemId = genFail.json().item.id as string
    for (let i = 0; i < 40; i++) {
      const poll = await app.inject({ method: 'GET', url: `/api/workbench/items/${failItemId}`, headers: { cookie: userCookie } })
      if (poll.json().status !== 'running') break
      await new Promise((r) => setTimeout(r, 20))
    }
    const walletAfterFail = (await app.inject({ method: 'GET', url: '/api/billing/wallet', headers: { cookie: userCookie } })).json()
    expect(walletAfterFail.balance).toBe(35)
    expect(walletAfterFail.ledger.some((l: any) => l.kind === 'run_refund' && l.delta === 15)).toBe(true)

    // 3) Requesting 4 variants (4 * 15 = 60 > 35) is rejected upfront with 402 before calling upstream
    const callsBefore = upstreamCalls
    const genInsufficient = await app.inject({
      method: 'POST',
      url: '/api/workbench/generate',
      headers: { cookie: userCookie },
      payload: { kind: 'image', profileId: modelId, prompt: '超额拦截测试', params: { count: 4 } },
    })
    expect(genInsufficient.statusCode).toBe(402)
    expect(upstreamCalls).toBe(callsBefore)

    // 4) Admin creates a Redeem Code (100 credits) -> User redeems it (35 + 100 = 135)
    const codeCreate = await app.inject({
      method: 'POST',
      url: '/api/admin/redeem-codes',
      headers: { cookie: adminCookie },
      payload: { count: 2, credits: 100, maxUses: 1, days: 30, note: '首批内测充值卡' },
    })
    expect(codeCreate.statusCode).toBe(201)
    const firstCode = codeCreate.json().codes[0] as string

    const redeemRes = await app.inject({
      method: 'POST',
      url: '/api/billing/redeem',
      headers: { cookie: userCookie },
      payload: { code: firstCode },
    })
    expect(redeemRes.statusCode).toBe(200)
    expect(redeemRes.json().balance).toBe(135)

    // Re-using a single-use code is rejected
    expect((await app.inject({
      method: 'POST',
      url: '/api/billing/redeem',
      headers: { cookie: userCookie },
      payload: { code: firstCode },
    })).statusCode).toBe(400)

    // 5) Signed Payment Gateway Webhook credits user idempotently (+200 -> 335)
    const whBody = JSON.stringify({
      orderId: 'ORD_20261118_0001',
      email: 'creator@example.com',
      credits: 200,
      amountCents: 1990,
      currency: 'CNY',
      provider: 'wechat_pay',
    })
    const validSig = createHmac('sha256', WEBHOOK_SECRET).update(whBody).digest('hex')

    // Invalid signature refused
    expect((await app.inject({
      method: 'POST',
      url: '/api/webhooks/payment',
      headers: { 'content-type': 'application/json', 'x-hzc-signature': 'deadbeef' },
      payload: whBody,
    })).statusCode).toBe(401)

    // Valid signature credits 200
    const whOk = await app.inject({
      method: 'POST',
      url: '/api/webhooks/payment',
      headers: { 'content-type': 'application/json', 'x-hzc-signature': validSig },
      payload: whBody,
    })
    expect(whOk.statusCode).toBe(200)
    expect(whOk.json()).toEqual({ ok: true, duplicate: false, balance: 335 })

    // Duplicate webhook replay is idempotent (balance remains 335)
    const whDup = await app.inject({
      method: 'POST',
      url: '/api/webhooks/payment',
      headers: { 'content-type': 'application/json', 'x-hzc-signature': validSig },
      payload: whBody,
    })
    expect(whDup.statusCode).toBe(200)
    expect(whDup.json()).toEqual({ ok: true, duplicate: true, balance: 335 })
  })
})
