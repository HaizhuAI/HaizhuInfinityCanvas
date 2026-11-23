import { createRequire } from 'node:module'
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { DatabaseSync as DatabaseSyncType } from 'node:sqlite'
import {
  BUILTIN_GATEWAYS,
  BUILTIN_MODEL_CATALOG,
  computeTokenCredits,
  formatCreditAmount,
  isPreferredTextModel,
  OFFICIAL_PRICE_MULTIPLIER,
  roundCredits,
  validateProfileInput,
  type AdapterId,
  type BillingMode,
  type ModelKind,
  type ModelProfile,
  type ModelProfileInput,
  type ModelProfilePublic,
} from '@hzc/core'
import { NodeError, type ChatTokenUsage, type EngineBillingHooks, type EngineCallBillingContext, type ProfileCatalog, type SecretBox } from '@hzc/server'

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite')

export class PlatformError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message)
  }
}

export interface PlatformModelAdminView {
  id: string
  name: string
  kind: ModelKind
  adapter: AdapterId
  endpoint: string
  model: string
  defaults: Record<string, unknown>
  billingMode: BillingMode
  creditCost: number
  inputCreditPerM: number
  outputCreditPerM: number
  enabled: boolean
  hasKey: boolean
  createdAt: string
  updatedAt: string
}

export interface PlatformModelInput {
  name: string
  kind: ModelKind
  adapter: AdapterId
  endpoint: string
  model: string
  defaults?: Record<string, unknown>
  billingMode?: BillingMode
  creditCost?: number
  inputCreditPerM?: number
  outputCreditPerM?: number
  enabled?: boolean
  apiKey?: string
}

export type LedgerKind =
  | 'signup_bonus'
  | 'admin_adjust'
  | 'redeem_code'
  | 'run_hold'
  | 'run_refund'
  | 'payment_webhook'

export interface CreditLedgerEntry {
  id: string
  userId: string
  delta: number
  balanceAfter: number
  kind: LedgerKind
  refId?: string
  note?: string
  createdAt: string
}

export interface RedeemCodeSummary {
  id: string
  label: string
  credits: number
  maxUses: number
  uses: number
  note?: string
  createdAt: string
  expiresAt: string
  revoked: boolean
  active: boolean
}

export const PLATFORM_TABLES = ['platform_profiles', 'wallets', 'credit_ledger', 'redeem_codes']

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const sha256Hex = (s: string) => createHash('sha256').update(s).digest('hex')
const normalizeCode = (raw: string) => raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '')

function makeHumanRedeemCode(): { raw: string; formatted: string; label: string } {
  const bytes = randomBytes(12)
  let chars = ''
  for (let i = 0; i < 12; i++) {
    chars += CODE_ALPHABET[bytes[i]! % CODE_ALPHABET.length]
  }
  const formatted = `HZC-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`
  return { raw: `HZC${chars}`, formatted, label: `HZC-${chars.slice(0, 4)}-****` }
}

export class PlatformStore implements ProfileCatalog {
  private readonly db: DatabaseSyncType

  constructor(readonly file: string, private readonly secrets: SecretBox) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true })
    this.db = new DatabaseSync(file)
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS platform_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS platform_profiles (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        adapter TEXT NOT NULL,
        endpoint TEXT NOT NULL,
        model TEXT NOT NULL,
        defaults TEXT NOT NULL,
        billing_mode TEXT NOT NULL DEFAULT 'per_call',
        credit_cost REAL NOT NULL DEFAULT 1,
        input_credit_per_m REAL NOT NULL DEFAULT 0,
        output_credit_per_m REAL NOT NULL DEFAULT 0,
        enabled INTEGER NOT NULL DEFAULT 1,
        secret TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS wallets (
        user_id TEXT PRIMARY KEY,
        balance REAL NOT NULL DEFAULT 0,
        total_recharged REAL NOT NULL DEFAULT 0,
        total_spent REAL NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS credit_ledger (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        delta REAL NOT NULL,
        balance_after REAL NOT NULL,
        kind TEXT NOT NULL,
        ref_id TEXT,
        note TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS credit_ledger_by_user ON credit_ledger (user_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS redeem_codes (
        id TEXT PRIMARY KEY,
        hash TEXT NOT NULL UNIQUE,
        label TEXT NOT NULL,
        credits INTEGER NOT NULL,
        max_uses INTEGER NOT NULL DEFAULT 1,
        uses INTEGER NOT NULL DEFAULT 0,
        note TEXT,
        created_by TEXT,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        revoked INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS redeem_uses (
        code_id TEXT NOT NULL REFERENCES redeem_codes(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL,
        used_at TEXT NOT NULL,
        PRIMARY KEY (code_id, user_id)
      );

      CREATE TABLE IF NOT EXISTS payment_orders (
        order_id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        credits REAL NOT NULL,
        amount_cents INTEGER,
        currency TEXT,
        provider TEXT,
        created_at TEXT NOT NULL
      );
    `)
    const pCols = (this.db.prepare('PRAGMA table_info(platform_profiles)').all() as { name: string }[]).map((c) => c.name)
    if (!pCols.includes('billing_mode')) this.db.exec("ALTER TABLE platform_profiles ADD COLUMN billing_mode TEXT NOT NULL DEFAULT 'per_call'")
    if (!pCols.includes('input_credit_per_m')) this.db.exec('ALTER TABLE platform_profiles ADD COLUMN input_credit_per_m REAL NOT NULL DEFAULT 0')
    if (!pCols.includes('output_credit_per_m')) this.db.exec('ALTER TABLE platform_profiles ADD COLUMN output_credit_per_m REAL NOT NULL DEFAULT 0')
  }

  // ---------- platform settings
  getSetting(key: string): string | undefined {
    const r = this.db.prepare('SELECT value FROM platform_settings WHERE key = ?').get(key) as { value: string } | undefined
    return r?.value
  }

  setSetting(key: string, value: string) {
    this.db.prepare('INSERT INTO platform_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value)
  }

  signupBonusCredits(fallback = 50): number {
    const raw = this.getSetting('signup_bonus_credits')
    if (raw === undefined) return fallback
    const n = Number(raw)
    return Number.isInteger(n) && n >= 0 ? n : fallback
  }

  setSignupBonusCredits(credits: number) {
    if (!Number.isInteger(credits) || credits < 0 || credits > 1_000_000) {
      throw new PlatformError('新用户赠送积分请填写 0 到 1,000,000 之间的整数')
    }
    this.setSetting('signup_bonus_credits', String(credits))
  }

  agentAccessAllowed(fallback = false): boolean {
    const raw = this.getSetting('allow_agent_access')
    return raw === undefined ? fallback : raw === '1'
  }

  setAgentAccessAllowed(allow: boolean) {
    this.setSetting('allow_agent_access', allow ? '1' : '0')
  }

  // ---------- platform models & upstream API keys (admin-managed, sealed from ordinary users)
  private rowToProfile(r: Record<string, unknown>): ModelProfile & { enabled: boolean; billingMode: BillingMode; creditCost: number; inputCreditPerM: number; outputCreditPerM: number } {
    const billingMode: BillingMode = r.billing_mode === 'per_token' ? 'per_token' : 'per_call'
    const creditCost = roundCredits(Math.max(0, Number(r.credit_cost ?? 0)))
    const inputCreditPerM = roundCredits(Math.max(0, Number(r.input_credit_per_m ?? 0)))
    const outputCreditPerM = roundCredits(Math.max(0, Number(r.output_credit_per_m ?? 0)))
    return {
      id: String(r.id),
      name: String(r.name),
      kind: r.kind as ModelKind,
      adapter: r.adapter as AdapterId,
      endpoint: String(r.endpoint),
      secretRef: r.secret ? 'sealed' : '',
      model: String(r.model),
      defaults: JSON.parse(String(r.defaults ?? '{}')) as Record<string, unknown>,
      cost: {
        amount: creditCost,
        currency: 'CREDITS',
        billingMode,
        ...(billingMode === 'per_token' ? { inputPerM: inputCreditPerM, outputPerM: outputCreditPerM } : {}),
        multiplier: OFFICIAL_PRICE_MULTIPLIER,
      },
      enabled: !!r.enabled,
      billingMode,
      creditCost,
      inputCreditPerM,
      outputCreditPerM,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }
  }

  private rowToAdminView(r: Record<string, unknown>): PlatformModelAdminView {
    const billingMode: BillingMode = r.billing_mode === 'per_token' ? 'per_token' : 'per_call'
    return {
      id: String(r.id),
      name: String(r.name),
      kind: r.kind as ModelKind,
      adapter: r.adapter as AdapterId,
      endpoint: String(r.endpoint),
      model: String(r.model),
      defaults: JSON.parse(String(r.defaults ?? '{}')) as Record<string, unknown>,
      billingMode,
      creditCost: roundCredits(Math.max(0, Number(r.credit_cost ?? 0))),
      inputCreditPerM: roundCredits(Math.max(0, Number(r.input_credit_per_m ?? 0))),
      outputCreditPerM: roundCredits(Math.max(0, Number(r.output_credit_per_m ?? 0))),
      enabled: !!r.enabled,
      hasKey: !!r.secret,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }
  }

  /** Public catalog shown to signed-in commercial users: upstream endpoints and keys are NEVER exposed. */
  listPublicProfiles(): ModelProfilePublic[] {
    const rows = this.db.prepare('SELECT * FROM platform_profiles WHERE enabled = 1 ORDER BY created_at ASC').all() as Record<string, unknown>[]
    const full = rows.map((r) => this.rowToProfile(r)).sort((a, b) => {
      const pa = isPreferredTextModel(a) ? 0 : 1
      const pb = isPreferredTextModel(b) ? 0 : 1
      if (pa !== pb && a.kind === b.kind) return pa - pb
      return 0
    })
    return full.map((p) => ({
      id: p.id,
      name: p.name,
      kind: p.kind,
      adapter: p.adapter,
      endpoint: '', // masked in commercial closed mode
      model: p.model,
      defaults: Object.fromEntries(Object.entries(p.defaults).filter(([k]) => !k.startsWith('_'))),
      cost: p.cost,
      hasKey: true,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
    }))
  }

  listAdminModels(): PlatformModelAdminView[] {
    const rows = this.db.prepare('SELECT * FROM platform_profiles ORDER BY created_at ASC').all() as Record<string, unknown>[]
    return rows.map((r) => this.rowToAdminView(r)).sort((a, b) => {
      const pa = isPreferredTextModel(a) ? 0 : 1
      const pb = isPreferredTextModel(b) ? 0 : 1
      if (pa !== pb && a.kind === b.kind) return pa - pb
      return 0
    })
  }

  getAdminModel(id: string): PlatformModelAdminView | undefined {
    const r = this.db.prepare('SELECT * FROM platform_profiles WHERE id = ?').get(id) as Record<string, unknown> | undefined
    return r ? this.rowToAdminView(r) : undefined
  }

  getProfile(id: string): ModelProfile | undefined {
    const r = this.db.prepare('SELECT * FROM platform_profiles WHERE id = ? AND enabled = 1').get(id) as Record<string, unknown> | undefined
    if (!r) return undefined
    const { enabled: _e, billingMode: _bm, creditCost: _c, inputCreditPerM: _im, outputCreditPerM: _om, ...prof } = this.rowToProfile(r)
    return prof
  }

  getApiKey(id: string, includeDisabled = false): string | undefined {
    const sql = includeDisabled
      ? 'SELECT secret FROM platform_profiles WHERE id = ?'
      : 'SELECT secret FROM platform_profiles WHERE id = ? AND enabled = 1'
    const r = this.db.prepare(sql).get(id) as { secret: string | null } | undefined
    if (!r?.secret) return undefined
    return this.secrets.decrypt(r.secret)
  }

  createModel(raw: unknown): PlatformModelAdminView {
    const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    const kind = o.kind as ModelKind
    const billingMode: BillingMode = o.billingMode === 'per_token'
      ? 'per_token'
      : o.billingMode === 'per_call'
        ? 'per_call'
        : (kind === 'llm' || kind === 'vlm') && (Number(o.inputCreditPerM ?? 0) > 0 || Number(o.outputCreditPerM ?? 0) > 0)
          ? 'per_token'
          : 'per_call'
    const creditCost = o.creditCost === undefined ? 1 : roundCredits(Number(o.creditCost))
    if (!Number.isFinite(creditCost) || creditCost < 0 || creditCost > 100_000) {
      throw new PlatformError('单次调用算力积分（creditCost）必须是 0 到 100,000 之间的数值')
    }
    const inputCreditPerM = o.inputCreditPerM === undefined ? 0 : roundCredits(Number(o.inputCreditPerM))
    const outputCreditPerM = o.outputCreditPerM === undefined ? 0 : roundCredits(Number(o.outputCreditPerM))
    if (!Number.isFinite(inputCreditPerM) || inputCreditPerM < 0 || inputCreditPerM > 1_000_000 || !Number.isFinite(outputCreditPerM) || outputCreditPerM < 0 || outputCreditPerM > 1_000_000) {
      throw new PlatformError('百万 Token 算力单价必须是 0 到 1,000,000 之间的数值')
    }
    const baseInput: ModelProfileInput = {
      name: String(o.name ?? ''),
      kind,
      adapter: o.adapter as AdapterId,
      endpoint: String(o.endpoint ?? ''),
      model: String(o.model ?? ''),
      defaults: (o.defaults as Record<string, unknown>) ?? {},
      cost: {
        amount: creditCost,
        currency: 'CREDITS',
        billingMode,
        ...(billingMode === 'per_token' ? { inputPerM: inputCreditPerM, outputPerM: outputCreditPerM } : {}),
      },
      ...(typeof o.apiKey === 'string' && o.apiKey ? { apiKey: o.apiKey } : {}),
    }
    const v = validateProfileInput(baseInput)
    if (!v.ok) throw new PlatformError(v.error)

    const id = randomUUID()
    const now = new Date().toISOString()
    const sealed = v.value.apiKey ? this.secrets.encrypt(v.value.apiKey) : null
    const enabled = o.enabled === false ? 0 : 1
    this.db.prepare(
      'INSERT INTO platform_profiles (id, name, kind, adapter, endpoint, model, defaults, billing_mode, credit_cost, input_credit_per_m, output_credit_per_m, enabled, secret, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    ).run(
      id,
      v.value.name,
      v.value.kind,
      v.value.adapter,
      v.value.endpoint,
      v.value.model,
      JSON.stringify(v.value.defaults ?? {}),
      billingMode,
      creditCost,
      inputCreditPerM,
      outputCreditPerM,
      enabled,
      sealed,
      now,
      now,
    )
    return this.getAdminModel(id)!
  }

  updateModel(id: string, raw: unknown): PlatformModelAdminView | undefined {
    const existing = this.db.prepare('SELECT * FROM platform_profiles WHERE id = ?').get(id) as Record<string, unknown> | undefined
    if (!existing) return undefined
    const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    const billingMode: BillingMode = o.billingMode === 'per_token'
      ? 'per_token'
      : o.billingMode === 'per_call'
        ? 'per_call'
        : existing.billing_mode === 'per_token'
          ? 'per_token'
          : 'per_call'
    const creditCost = o.creditCost === undefined ? roundCredits(Number(existing.credit_cost)) : roundCredits(Number(o.creditCost))
    if (!Number.isFinite(creditCost) || creditCost < 0 || creditCost > 100_000) {
      throw new PlatformError('单次调用算力积分（creditCost）必须是 0 到 100,000 之间的数值')
    }
    const inputCreditPerM = o.inputCreditPerM === undefined ? roundCredits(Number(existing.input_credit_per_m ?? 0)) : roundCredits(Number(o.inputCreditPerM))
    const outputCreditPerM = o.outputCreditPerM === undefined ? roundCredits(Number(existing.output_credit_per_m ?? 0)) : roundCredits(Number(o.outputCreditPerM))
    if (!Number.isFinite(inputCreditPerM) || inputCreditPerM < 0 || inputCreditPerM > 1_000_000 || !Number.isFinite(outputCreditPerM) || outputCreditPerM < 0 || outputCreditPerM > 1_000_000) {
      throw new PlatformError('百万 Token 算力单价必须是 0 到 1,000,000 之间的数值')
    }
    const baseInput: ModelProfileInput = {
      name: typeof o.name === 'string' ? o.name : String(existing.name),
      kind: (o.kind ?? existing.kind) as ModelKind,
      adapter: (o.adapter ?? existing.adapter) as AdapterId,
      endpoint: typeof o.endpoint === 'string' ? o.endpoint : String(existing.endpoint),
      model: typeof o.model === 'string' ? o.model : String(existing.model),
      defaults: o.defaults !== undefined ? (o.defaults as Record<string, unknown>) : (JSON.parse(String(existing.defaults ?? '{}')) as Record<string, unknown>),
      cost: {
        amount: creditCost,
        currency: 'CREDITS',
        billingMode,
        ...(billingMode === 'per_token' ? { inputPerM: inputCreditPerM, outputPerM: outputCreditPerM } : {}),
      },
      ...(typeof o.apiKey === 'string' ? { apiKey: o.apiKey } : {}),
    }
    const v = validateProfileInput(baseInput)
    if (!v.ok) throw new PlatformError(v.error)

    const sealed = typeof o.apiKey === 'string'
      ? (o.apiKey ? this.secrets.encrypt(o.apiKey) : null)
      : (existing.secret as string | null)
    const enabled = o.enabled === undefined ? Number(existing.enabled) : (o.enabled ? 1 : 0)
    const now = new Date().toISOString()
    this.db.prepare(
      'UPDATE platform_profiles SET name=?, kind=?, adapter=?, endpoint=?, model=?, defaults=?, billing_mode=?, credit_cost=?, input_credit_per_m=?, output_credit_per_m=?, enabled=?, secret=?, updated_at=? WHERE id=?',
    ).run(
      v.value.name,
      v.value.kind,
      v.value.adapter,
      v.value.endpoint,
      v.value.model,
      JSON.stringify(v.value.defaults ?? {}),
      billingMode,
      creditCost,
      inputCreditPerM,
      outputCreditPerM,
      enabled,
      sealed,
      now,
      id,
    )
    return this.getAdminModel(id)
  }

  /**
   * Seed built-in image / video / text gateways with 0.1× official pricing (per_call for image/video,
   * per_token for LLM/VLM, Gemini 3.8 Flash prioritized #1) once per commercial platform database.
   * Upstream endpoints & keys come strictly from operator environment variables or explicit options (never hardcoded secrets).
   */
  seedBuiltinCatalog(opts?: {
    endpoints?: Partial<Record<'image' | 'video' | 'text', string>>
    keys?: Partial<Record<'image' | 'video' | 'text', string>>
  }): number {
    const versionKey = 'builtin_catalog_v1'
    if (this.getSetting(versionKey) === '1') return 0

    const endpoints = {
      image: opts?.endpoints?.image || process.env.HZC_BUILTIN_IMAGE_ENDPOINT || BUILTIN_GATEWAYS.image.endpoint,
      video: opts?.endpoints?.video || process.env.HZC_BUILTIN_VIDEO_ENDPOINT || BUILTIN_GATEWAYS.video.endpoint,
      text: opts?.endpoints?.text || process.env.HZC_BUILTIN_TEXT_ENDPOINT || BUILTIN_GATEWAYS.text.endpoint,
    }
    const keys = {
      image: opts?.keys?.image ?? process.env.HZC_BUILTIN_IMAGE_KEY ?? BUILTIN_GATEWAYS.image.defaultKey,
      video: opts?.keys?.video ?? process.env.HZC_BUILTIN_VIDEO_KEY ?? BUILTIN_GATEWAYS.video.defaultKey,
      text: opts?.keys?.text ?? process.env.HZC_BUILTIN_TEXT_KEY ?? BUILTIN_GATEWAYS.text.defaultKey,
    }

    const existing = new Set(
      this.listAdminModels().map((m) => `${m.kind}|${m.endpoint.replace(/\/+$/, '')}|${m.model}`),
    )
    let added = 0
    const baseMs = Date.now()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      for (const [idx, item] of BUILTIN_MODEL_CATALOG.entries()) {
        const ep = endpoints[item.gateway]
        const sig = `${item.kind}|${ep.replace(/\/+$/, '')}|${item.model}`
        if (existing.has(sig)) continue
        const id = randomUUID()
        const ts = new Date(baseMs + idx).toISOString()
        const rawKey = keys[item.gateway]
        const sealed = rawKey ? this.secrets.encrypt(rawKey) : null
        this.db.prepare(
          'INSERT INTO platform_profiles (id, name, kind, adapter, endpoint, model, defaults, billing_mode, credit_cost, input_credit_per_m, output_credit_per_m, enabled, secret, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,1,?,?,?)',
        ).run(
          id,
          item.name,
          item.kind,
          item.adapter,
          ep,
          item.model,
          JSON.stringify(item.defaults ?? {}),
          item.billingMode,
          roundCredits(item.creditCost),
          roundCredits(item.inputCreditPerM ?? 0),
          roundCredits(item.outputCreditPerM ?? 0),
          sealed,
          ts,
          ts,
        )
        existing.add(sig)
        added++
      }
      this.setSetting(versionKey, '1')
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
    return added
  }

  deleteModel(id: string): boolean {
    return this.db.prepare('DELETE FROM platform_profiles WHERE id = ?').run(id).changes > 0
  }

  importModelsBatch(items: unknown): { imported: number; models: PlatformModelAdminView[] } {
    if (!Array.isArray(items) || !items.length || items.length > 100) {
      throw new PlatformError('请提供 1–100 条模型配置数组')
    }
    const created: PlatformModelAdminView[] = []
    this.db.exec('BEGIN IMMEDIATE')
    try {
      for (const item of items) {
        created.push(this.createModel(item))
      }
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
    return { imported: created.length, models: created }
  }

  // ---------- credit wallet & ledger
  getBalance(userId: string): number {
    const r = this.db.prepare('SELECT balance FROM wallets WHERE user_id = ?').get(userId) as { balance: number } | undefined
    return roundCredits(Number(r?.balance ?? 0))
  }

  walletSummary(userId: string): { balance: number; totalRecharged: number; totalSpent: number } {
    const r = this.db.prepare('SELECT balance, total_recharged, total_spent FROM wallets WHERE user_id = ?').get(userId) as
      | { balance: number; total_recharged: number; total_spent: number }
      | undefined
    return {
      balance: roundCredits(Number(r?.balance ?? 0)),
      totalRecharged: roundCredits(Number(r?.total_recharged ?? 0)),
      totalSpent: roundCredits(Number(r?.total_spent ?? 0)),
    }
  }

  balancesByUserIds(userIds: string[]): Record<string, number> {
    const out: Record<string, number> = {}
    for (const uid of userIds) out[uid] = this.getBalance(uid)
    return out
  }

  listLedger(userId: string, limit = 50): CreditLedgerEntry[] {
    const cap = Math.min(200, Math.max(1, limit))
    const rows = this.db.prepare('SELECT * FROM credit_ledger WHERE user_id = ? ORDER BY created_at DESC LIMIT ?').all(userId, cap) as Record<string, unknown>[]
    return rows.map((r) => ({
      id: String(r.id),
      userId: String(r.user_id),
      delta: roundCredits(Number(r.delta)),
      balanceAfter: roundCredits(Number(r.balance_after)),
      kind: r.kind as LedgerKind,
      refId: r.ref_id ? String(r.ref_id) : undefined,
      note: r.note ? String(r.note) : undefined,
      createdAt: String(r.created_at),
    }))
  }

  adjustCredits(
    userId: string,
    rawDelta: number,
    kind: LedgerKind,
    opts: { refId?: string; note?: string; allowInsufficient?: boolean } = {},
  ): CreditLedgerEntry {
    const delta = roundCredits(rawDelta)
    if (!Number.isFinite(delta) || delta === 0) {
      throw new PlatformError('积分变动值必须是非 0 数值')
    }
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const cur = this.walletSummary(userId)
      const next = roundCredits(cur.balance + delta)
      if (next < 0 && !opts.allowInsufficient) {
        throw new PlatformError(`算力积分不足（需要 ${formatCreditAmount(Math.abs(delta))} 积分，当前余额 ${formatCreditAmount(cur.balance)} 积分）`, 402)
      }
      const finalBalance = roundCredits(Math.max(0, next))
      const rechargedAdd = delta > 0 && kind !== 'run_refund' ? delta : 0
      const spentAdd = delta < 0 ? Math.abs(delta) : (kind === 'run_refund' ? -Math.min(cur.totalSpent, delta) : 0)
      const now = new Date().toISOString()

      this.db.prepare(
        `INSERT INTO wallets (user_id, balance, total_recharged, total_spent, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           balance = excluded.balance,
           total_recharged = ROUND(wallets.total_recharged + ?, 4),
           total_spent = MAX(0, ROUND(wallets.total_spent + ?, 4)),
           updated_at = excluded.updated_at`,
      ).run(userId, finalBalance, rechargedAdd, roundCredits(Math.max(0, spentAdd)), now, rechargedAdd, spentAdd)

      const entryId = randomUUID()
      this.db.prepare(
        'INSERT INTO credit_ledger (id, user_id, delta, balance_after, kind, ref_id, note, created_at) VALUES (?,?,?,?,?,?,?,?)',
      ).run(entryId, userId, delta, finalBalance, kind, opts.refId ?? null, opts.note?.slice(0, 200) ?? null, now)

      this.db.exec('COMMIT')
      return {
        id: entryId,
        userId,
        delta,
        balanceAfter: finalBalance,
        kind,
        refId: opts.refId,
        note: opts.note,
        createdAt: now,
      }
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }

  grantSignupBonus(userId: string, fallback = 50) {
    const bonus = this.signupBonusCredits(fallback)
    if (bonus > 0) {
      this.adjustCredits(userId, bonus, 'signup_bonus', { note: '新用户注册赠送算力积分' })
    }
  }

  removeUserBilling(userId: string) {
    this.db.prepare('DELETE FROM wallets WHERE user_id = ?').run(userId)
    this.db.prepare('DELETE FROM credit_ledger WHERE user_id = ?').run(userId)
    this.db.prepare('DELETE FROM redeem_uses WHERE user_id = ?').run(userId)
  }

  /**
   * Engine & Workbench dual-mode billing hooks:
   * - `per_call` (Image & Video): pre-hold exact `creditCost * count` before execution; auto-refund in full on failure/cancellation.
   * - `per_token` (LLM & VLM Chat): verify positive credit balance upfront, then settle exact `(promptTokens * inputPerM + completionTokens * outputPerM) / 1e6` after completion.
   */
  billingHooksForUser(userId: string): EngineBillingHooks {
    return {
      beforeCall: (ctx: EngineCallBillingContext) => {
        const c = ctx.profile?.cost
        const isToken = c?.billingMode === 'per_token' && ((c.inputPerM ?? 0) > 0 || (c.outputPerM ?? 0) > 0)
        if (isToken) {
          const bal = this.getBalance(userId)
          if (bal <= 0) {
            throw new NodeError('算力积分不足（当前可用余额 0 积分）。可在顶部「积分钱包」兑换充值码或联系管理员充值')
          }
          return { mode: 'per_token' as const, held: 0, inputPerM: c!.inputPerM ?? 0, outputPerM: c!.outputPerM ?? 0 }
        }
        const unit = roundCredits(Math.max(0, Number(c?.amount ?? 0)))
        const need = roundCredits(unit * Math.max(1, ctx.count))
        if (need <= 0) return { mode: 'per_call' as const, held: 0 }
        try {
          this.adjustCredits(userId, -need, 'run_hold', {
            refId: `${ctx.runId}:${ctx.nodeId}`,
            note: `${ctx.profile?.name ?? ctx.nodeType}${ctx.count > 1 ? ` ×${ctx.count}` : ''} 按次调用（0.1×官方价）`,
          })
          return { mode: 'per_call' as const, held: need }
        } catch (e) {
          if (e instanceof PlatformError) {
            throw new NodeError(`${e.message}。可在顶部「积分钱包」兑换充值码或联系管理员充值`)
          }
          throw e
        }
      },
      afterCall: (ctx: EngineCallBillingContext & { ok: boolean; hold?: unknown; usage?: ChatTokenUsage }) => {
        const h = (ctx.hold ?? {}) as { mode?: BillingMode; held?: number; inputPerM?: number; outputPerM?: number }
        if (h.mode === 'per_token') {
          if (ctx.usage && (ctx.usage.promptTokens > 0 || ctx.usage.completionTokens > 0)) {
            const spent = computeTokenCredits(ctx.usage, h.inputPerM ?? 0, h.outputPerM ?? 0)
            if (spent > 0) {
              this.adjustCredits(userId, -spent, 'run_hold', {
                refId: `${ctx.runId}:${ctx.nodeId}`,
                allowInsufficient: true,
                note: `${ctx.profile?.name ?? ctx.nodeType} · 输入 ${ctx.usage.promptTokens} + 输出 ${ctx.usage.completionTokens} tokens（0.1×官方价）`,
              })
            }
          }
          return
        }
        const held = h.held ?? 0
        if (!ctx.ok && held > 0) {
          this.adjustCredits(userId, held, 'run_refund', {
            refId: `${ctx.runId}:${ctx.nodeId}`,
            note: `${ctx.profile?.name ?? ctx.nodeType} 未完成自动退回积分`,
          })
        }
      },
    }
  }

  // ---------- redeem / recharge codes (卡密兑换码)
  createRedeemCodes(opts: {
    count?: number
    credits: number
    maxUses?: number
    days?: number
    note?: string
    createdBy?: string
  }): { codes: string[]; items: RedeemCodeSummary[] } {
    const count = Math.min(100, Math.max(1, Math.round(opts.count ?? 1)))
    const credits = Math.round(opts.credits)
    if (!Number.isInteger(credits) || credits < 1 || credits > 1_000_000) {
      throw new PlatformError('每张兑换码面额（credits）必须是 1 到 1,000,000 之间的整数')
    }
    const maxUses = Math.min(10_000, Math.max(1, Math.round(opts.maxUses ?? 1)))
    const days = Math.min(3650, Math.max(1, Math.round(opts.days ?? 90)))
    const now = new Date()
    const createdAt = now.toISOString()
    const expiresAt = new Date(now.getTime() + days * 86_400_000).toISOString()

    const codes: string[] = []
    const items: RedeemCodeSummary[] = []
    this.db.exec('BEGIN IMMEDIATE')
    try {
      for (let i = 0; i < count; i++) {
        const generated = makeHumanRedeemCode()
        const id = randomUUID()
        const hash = sha256Hex(generated.raw)
        this.db.prepare(
          'INSERT INTO redeem_codes (id, hash, label, credits, max_uses, uses, note, created_by, created_at, expires_at, revoked) VALUES (?,?,?,?,?,0,?,?,?,?,0)',
        ).run(id, hash, generated.label, credits, maxUses, opts.note?.trim().slice(0, 120) ?? null, opts.createdBy ?? null, createdAt, expiresAt)
        codes.push(generated.formatted)
        items.push({
          id,
          label: generated.label,
          credits,
          maxUses,
          uses: 0,
          note: opts.note?.trim() || undefined,
          createdAt,
          expiresAt,
          revoked: false,
          active: true,
        })
      }
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
    return { codes, items }
  }

  listRedeemCodes(limit = 100): RedeemCodeSummary[] {
    const now = new Date().toISOString()
    const rows = this.db.prepare('SELECT * FROM redeem_codes ORDER BY created_at DESC LIMIT ?').all(Math.min(500, Math.max(1, limit))) as Record<string, unknown>[]
    return rows.map((r) => {
      const revoked = !!r.revoked
      const uses = Number(r.uses)
      const maxUses = Number(r.max_uses)
      const expiresAt = String(r.expires_at)
      return {
        id: String(r.id),
        label: String(r.label),
        credits: Number(r.credits),
        maxUses,
        uses,
        note: r.note ? String(r.note) : undefined,
        createdAt: String(r.created_at),
        expiresAt,
        revoked,
        active: !revoked && uses < maxUses && expiresAt > now,
      }
    })
  }

  revokeRedeemCode(id: string): boolean {
    return this.db.prepare('UPDATE redeem_codes SET revoked = 1 WHERE id = ? AND revoked = 0').run(id).changes > 0
  }

  redeemCode(userId: string, inputCode: string): { creditsAdded: number; balance: number } {
    const normalized = normalizeCode(inputCode)
    if (normalized.length < 8) throw new PlatformError('请输入完整的充值兑换码')
    const hash = sha256Hex(normalized)
    const now = new Date().toISOString()

    this.db.exec('BEGIN IMMEDIATE')
    try {
      const row = this.db.prepare('SELECT * FROM redeem_codes WHERE hash = ?').get(hash) as Record<string, unknown> | undefined
      if (!row) throw new PlatformError('兑换码无效，请核对后重试')
      if (row.revoked) throw new PlatformError('该兑换码已作废')
      if (String(row.expires_at) <= now) throw new PlatformError('该兑换码已过期')
      if (Number(row.uses) >= Number(row.max_uses)) throw new PlatformError('该兑换码已被使用完')

      const codeId = String(row.id)
      const already = this.db.prepare('SELECT 1 FROM redeem_uses WHERE code_id = ? AND user_id = ?').get(codeId, userId)
      if (already) throw new PlatformError('你的账号已经兑换过这枚充值码')

      this.db.prepare('UPDATE redeem_codes SET uses = uses + 1 WHERE id = ?').run(codeId)
      this.db.prepare('INSERT INTO redeem_uses (code_id, user_id, used_at) VALUES (?, ?, ?)').run(codeId, userId, now)

      const credits = Number(row.credits)
      const cur = this.walletSummary(userId)
      const finalBalance = cur.balance + credits
      this.db.prepare(
        `INSERT INTO wallets (user_id, balance, total_recharged, total_spent, updated_at)
         VALUES (?, ?, ?, 0, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           balance = excluded.balance,
           total_recharged = wallets.total_recharged + ?,
           updated_at = excluded.updated_at`,
      ).run(userId, finalBalance, credits, now, credits)

      this.db.prepare(
        'INSERT INTO credit_ledger (id, user_id, delta, balance_after, kind, ref_id, note, created_at) VALUES (?,?,?,?,?,?,?,?)',
      ).run(randomUUID(), userId, credits, finalBalance, 'redeem_code', codeId, `兑换码 ${String(row.label)}`, now)

      this.db.exec('COMMIT')
      return { creditsAdded: credits, balance: finalBalance }
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }

  // ---------- external payment gateway HMAC webhook (idempotent)
  verifyWebhookSignature(rawBody: Buffer, signatureHeader: string | undefined, secret: string | undefined): boolean {
    if (!secret || !signatureHeader) return false
    const cleanSig = signatureHeader.trim().replace(/^sha256=/i, '')
    if (!/^[0-9a-f]{64}$/i.test(cleanSig)) return false
    const expected = createHmac('sha256', secret).update(rawBody).digest()
    const given = Buffer.from(cleanSig, 'hex')
    return expected.length === given.length && timingSafeEqual(expected, given)
  }

  creditPaymentWebhook(order: {
    orderId: string
    userId: string
    credits: number
    amountCents?: number
    currency?: string
    provider?: string
  }): { duplicate: boolean; balance: number } {
    const orderId = order.orderId.trim().slice(0, 128)
    if (!orderId) throw new PlatformError('orderId is required')
    const credits = Math.round(order.credits)
    if (!Number.isInteger(credits) || credits < 1 || credits > 10_000_000) {
      throw new PlatformError('credits must be a positive integer')
    }

    this.db.exec('BEGIN IMMEDIATE')
    try {
      const existing = this.db.prepare('SELECT order_id FROM payment_orders WHERE order_id = ?').get(orderId)
      if (existing) {
        this.db.exec('COMMIT')
        return { duplicate: true, balance: this.getBalance(order.userId) }
      }
      const now = new Date().toISOString()
      this.db.prepare(
        'INSERT INTO payment_orders (order_id, user_id, credits, amount_cents, currency, provider, created_at) VALUES (?,?,?,?,?,?,?)',
      ).run(orderId, order.userId, credits, order.amountCents ?? null, order.currency ?? null, order.provider ?? null, now)

      const cur = this.walletSummary(order.userId)
      const finalBalance = cur.balance + credits
      this.db.prepare(
        `INSERT INTO wallets (user_id, balance, total_recharged, total_spent, updated_at)
         VALUES (?, ?, ?, 0, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           balance = excluded.balance,
           total_recharged = wallets.total_recharged + ?,
           updated_at = excluded.updated_at`,
      ).run(order.userId, finalBalance, credits, now, credits)

      this.db.prepare(
        'INSERT INTO credit_ledger (id, user_id, delta, balance_after, kind, ref_id, note, created_at) VALUES (?,?,?,?,?,?,?,?)',
      ).run(randomUUID(), order.userId, credits, finalBalance, 'payment_webhook', orderId, `在线充值订单 ${orderId}`, now)

      this.db.exec('COMMIT')
      return { duplicate: false, balance: finalBalance }
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }

  overviewStats() {
    const w = this.db.prepare('SELECT coalesce(sum(balance),0) AS bal, coalesce(sum(total_recharged),0) AS rech, coalesce(sum(total_spent),0) AS spent FROM wallets').get() as {
      bal: number
      rech: number
      spent: number
    }
    const models = (this.db.prepare('SELECT count(*) AS n FROM platform_profiles').get() as { n: number }).n
    const enabledModels = (this.db.prepare('SELECT count(*) AS n FROM platform_profiles WHERE enabled = 1').get() as { n: number }).n
    const activeCodes = (this.db.prepare('SELECT count(*) AS n FROM redeem_codes WHERE revoked = 0 AND uses < max_uses AND expires_at > ?').get(new Date().toISOString()) as { n: number }).n
    return {
      models,
      enabledModels,
      activeRedeemCodes: activeCodes,
      totalBalanceCredits: roundCredits(Number(w.bal)),
      totalRechargedCredits: roundCredits(Number(w.rech)),
      totalSpentCredits: roundCredits(Number(w.spent)),
      signupBonusCredits: this.signupBonusCredits(),
      allowAgentAccess: this.agentAccessAllowed(),
    }
  }

  backupTo(file: string) {
    this.db.prepare('VACUUM INTO ?').run(file)
  }

  close() {
    this.db.close()
  }
}
