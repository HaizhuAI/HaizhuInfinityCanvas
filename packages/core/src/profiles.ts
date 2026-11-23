export const MODEL_KINDS = ['llm', 'vlm', 'image', 'video', 'tts'] as const
export type ModelKind = (typeof MODEL_KINDS)[number]

export const ADAPTERS = [
  'openai-compat',
  'ollama',
  'replicate',
  'fal',
  'wavespeed',
  'comfyui',
  'custom-http',
  // provider-native APIs (video / image / speech)
  'ark',
  'dashscope',
  'kling',
  'minimax',
  'runway',
  'zhipu',
  'siliconflow',
  'elevenlabs',
] as const
export type AdapterId = (typeof ADAPTERS)[number]

/**
 * What each provider-native adapter can do. Chat, vision and most images on the same services go
 * through `openai-compat` (same key, often the same address); these adapters cover what that can't.
 */
export const NATIVE_ADAPTER_KINDS: Partial<Record<AdapterId, readonly ModelKind[]>> = {
  ark: ['video'],
  dashscope: ['image', 'video'],
  kling: ['image', 'video'],
  minimax: ['video', 'tts'],
  runway: ['image', 'video', 'tts'],
  zhipu: ['video'],
  siliconflow: ['video'],
  elevenlabs: ['tts'],
}

/** human names for the adapters, shown in settings */
export const ADAPTER_LABEL: Record<AdapterId, string> = {
  'openai-compat': 'OpenAI 兼容',
  ollama: 'Ollama',
  replicate: 'Replicate',
  fal: 'fal.ai',
  wavespeed: 'WaveSpeed',
  comfyui: 'ComfyUI',
  'custom-http': '自定义 HTTP',
  ark: '火山方舟 Seedance',
  dashscope: '阿里云百炼 万相',
  kling: '可灵 Kling',
  minimax: 'MiniMax 海螺',
  runway: 'Runway',
  zhipu: '智谱 CogVideoX',
  siliconflow: '硅基流动 视频',
  elevenlabs: 'ElevenLabs',
}

/**
 * A user-configured model. Each profile appears as a draggable icon in the sidebar.
 * The API key is never part of this object: it lives in the encrypted secret store
 * and is referenced by `secretRef`.
 */
export interface ModelProfile {
  id: string
  name: string
  kind: ModelKind
  adapter: AdapterId
  endpoint: string
  /** identifier of the secret in the server-side encrypted store; empty = no key */
  secretRef: string
  model: string
  defaults: Record<string, unknown>
  /** optional user-entered price of one call, used for the pre-run estimate */
  cost?: ProfileCost
  createdAt: string
  updatedAt: string
}

export type BillingMode = 'per_call' | 'per_token'

export interface ProfileCost {
  amount: number
  currency: string
  /** 'per_call' (image/video/tts) or 'per_token' (LLM/VLM chat & reasoning) */
  billingMode?: BillingMode
  /** Credits or currency units per 1M input tokens when billingMode === 'per_token' */
  inputPerM?: number
  /** Credits or currency units per 1M output tokens when billingMode === 'per_token' */
  outputPerM?: number
  /** Pricing multiplier relative to official list price (e.g. 0.1 = 10% of official price) */
  multiplier?: number
}

export function roundCredits(n: number): number {
  if (!Number.isFinite(n)) return 0
  return Math.round(n * 10000) / 10000
}

export function formatCreditAmount(n: number): string {
  if (!Number.isFinite(n)) return '0'
  const r = roundCredits(n)
  if (Number.isInteger(r)) return String(r)
  return r.toFixed(4).replace(/\.?0+$/, '')
}

export function formatProfileCostLabel(cost?: ProfileCost | null): string {
  if (!cost) return ''
  const unit = cost.currency === 'CREDITS'
    ? '积分'
    : cost.currency === 'CNY'
      ? '¥'
      : cost.currency === 'USD'
        ? '$'
        : cost.currency
  const prefix = unit === '¥' || unit === '$' ? unit : ''
  const suffix = unit === '¥' || unit === '$' ? '' : ` ${unit}`
  if (cost.billingMode === 'per_token' && ((cost.inputPerM ?? 0) > 0 || (cost.outputPerM ?? 0) > 0)) {
    return `按 Token · 输入 ${prefix}${formatCreditAmount(cost.inputPerM ?? 0)} / 输出 ${prefix}${formatCreditAmount(cost.outputPerM ?? 0)}${suffix}/百万`
  }
  return `${prefix}${formatCreditAmount(cost.amount)}${suffix}/次`
}

export function isPreferredTextModel(p: { model?: string; defaults?: Record<string, unknown> } | undefined | null): boolean {
  if (!p) return false
  if (p.defaults?._priority === 1 || p.defaults?._priority === true) return true
  return /gemini[-_. ]?3\.8[-_. ]?flash/i.test(p.model ?? '')
}

/** Shape accepted from the client when creating/updating; `apiKey` is write-only. */
export interface ModelProfileInput {
  name: string
  kind: ModelKind
  adapter: AdapterId
  endpoint: string
  model: string
  defaults?: Record<string, unknown>
  cost?: ProfileCost | null
  apiKey?: string
}

/** Shape returned to the client: never includes the key, only whether one is set. */
export type ModelProfilePublic = Omit<ModelProfile, 'secretRef'> & { hasKey: boolean }

export function validateProfileInput(input: unknown): { ok: true; value: ModelProfileInput } | { ok: false; error: string } {
  if (typeof input !== 'object' || input === null) return { ok: false, error: 'body must be an object' }
  const o = input as Record<string, unknown>
  if (typeof o.name !== 'string' || !o.name.trim()) return { ok: false, error: 'name is required' }
  if (!MODEL_KINDS.includes(o.kind as ModelKind)) return { ok: false, error: `kind must be one of ${MODEL_KINDS.join(', ')}` }
  if (!ADAPTERS.includes(o.adapter as AdapterId)) return { ok: false, error: `adapter must be one of ${ADAPTERS.join(', ')}` }
  const native = NATIVE_ADAPTER_KINDS[o.adapter as AdapterId]
  if (native && !native.includes(o.kind as ModelKind)) return { ok: false, error: `adapter ${String(o.adapter)} supports ${native.join(', ')} only` }
  if (typeof o.endpoint !== 'string') return { ok: false, error: 'endpoint must be a string' }
  if (o.endpoint && !/^https?:\/\//i.test(o.endpoint)) return { ok: false, error: 'endpoint must start with http:// or https://' }
  if (typeof o.model !== 'string' || !o.model.trim()) return { ok: false, error: 'model is required' }
  if (o.defaults !== undefined && (typeof o.defaults !== 'object' || o.defaults === null || Array.isArray(o.defaults)))
    return { ok: false, error: 'defaults must be an object' }
  if (o.apiKey !== undefined && typeof o.apiKey !== 'string') return { ok: false, error: 'apiKey must be a string' }
  let cost: ProfileCost | null = null
  if (o.cost !== undefined && o.cost !== null) {
    const c = o.cost as Record<string, unknown>
    if (typeof c !== 'object' || typeof c.amount !== 'number' || !Number.isFinite(c.amount) || c.amount < 0)
      return { ok: false, error: 'cost.amount must be a non-negative number' }
    if (typeof c.currency !== 'string' || !/^[A-Za-z¥$€£]{1,8}$/.test(c.currency)) return { ok: false, error: 'cost.currency must be a short currency code, e.g. CNY or USD' }
    const billingMode: BillingMode | undefined = c.billingMode === 'per_token' ? 'per_token' : c.billingMode === 'per_call' ? 'per_call' : undefined
    const inputPerM = typeof c.inputPerM === 'number' && Number.isFinite(c.inputPerM) && c.inputPerM >= 0 ? roundCredits(c.inputPerM) : undefined
    const outputPerM = typeof c.outputPerM === 'number' && Number.isFinite(c.outputPerM) && c.outputPerM >= 0 ? roundCredits(c.outputPerM) : undefined
    const multiplier = typeof c.multiplier === 'number' && Number.isFinite(c.multiplier) && c.multiplier > 0 ? c.multiplier : undefined
    cost = {
      amount: roundCredits(c.amount),
      currency: c.currency.toUpperCase(),
      ...(billingMode ? { billingMode } : {}),
      ...(inputPerM !== undefined ? { inputPerM } : {}),
      ...(outputPerM !== undefined ? { outputPerM } : {}),
      ...(multiplier !== undefined ? { multiplier } : {}),
    }
  }
  return {
    ok: true,
    value: {
      name: o.name.trim(),
      kind: o.kind as ModelKind,
      adapter: o.adapter as AdapterId,
      endpoint: o.endpoint,
      model: o.model.trim(),
      defaults: (o.defaults as Record<string, unknown>) ?? {},
      cost,
      apiKey: o.apiKey as string | undefined,
    },
  }
}
