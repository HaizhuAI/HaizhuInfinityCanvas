import { roundCredits, type AdapterId, type BillingMode, type ModelKind } from './profiles'

/**
 * Official pricing multiplier: 0.1× (10% of official vendor list prices).
 * Credit anchor: 100 Credits = ¥1.00 CNY (1 Credit = ¥0.01 CNY; $1.00 USD ≈ 720 Credits).
 */
export const OFFICIAL_PRICE_MULTIPLIER = 0.1
export const CREDITS_PER_CNY = 100

export const BUILTIN_GATEWAYS = {
  image: {
    endpoint: 'https://api.openai.com/v1',
    defaultKey: '',
  },
  video: {
    endpoint: 'https://api.openai.com/v1',
    defaultKey: '',
  },
  text: {
    endpoint: 'https://api.openai.com/v1',
    defaultKey: '',
  },
} as const

export interface BuiltinModelSeed {
  slug: string
  name: string
  kind: ModelKind
  adapter: AdapterId
  gateway: keyof typeof BUILTIN_GATEWAYS
  endpoint: string
  model: string
  billingMode: BillingMode
  /** Per-call credits for image/video, or estimated typical single-call credits for per_token preview */
  creditCost: number
  /** Credits per 1M input tokens (0.1× official price, 100 credits = ¥1) */
  inputCreditPerM?: number
  /** Credits per 1M output tokens (0.1× official price, 100 credits = ¥1) */
  outputCreditPerM?: number
  /** Official vendor list price note for transparency */
  officialPriceNote: string
  defaults?: Record<string, unknown>
}

export interface TokenUsageCount {
  promptTokens: number
  completionTokens: number
  totalTokens?: number
}

/**
 * Compute exact credits for a token-billed LLM/VLM call at 0.1× official rates.
 * Preserves 4-decimal precision (0.0001 credit = ¥0.000001).
 */
export function computeTokenCredits(
  usage: TokenUsageCount,
  inputCreditPerM: number,
  outputCreditPerM: number,
): number {
  const p = Math.max(0, Number(usage.promptTokens) || 0)
  const c = Math.max(0, Number(usage.completionTokens) || 0)
  const raw = (p * Math.max(0, inputCreditPerM) + c * Math.max(0, outputCreditPerM)) / 1_000_000
  if (raw <= 0) return 0
  return Math.max(0.0001, roundCredits(raw))
}

/**
 * Built-in model catalog across image, video, and text/vision gateways:
 * - Text/Vision: Gemini 3.8 Flash prioritized #1, billed strictly per token at 0.1× official rate.
 * - Image: billed per generation call at 0.1× official rate.
 * - Video: billed per generation call at 0.1× official rate.
 */
export const BUILTIN_MODEL_CATALOG: readonly BuiltinModelSeed[] = [
  // ================= 1. 文本与多模态对话模型（Gemini 3.8 Flash 优先默认 · 按 Token 计费 · 官方 0.1 倍率） =================
  {
    slug: 'cpa-gemini-3-8-flash-llm',
    name: 'Gemini 3.8 Flash（★首选文本导演）',
    kind: 'llm',
    adapter: 'openai-compat',
    gateway: 'text',
    endpoint: BUILTIN_GATEWAYS.text.endpoint,
    model: 'gemini-3.8-flash-high',
    billingMode: 'per_token',
    creditCost: 0.2,
    inputCreditPerM: 21.6,
    outputCreditPerM: 180,
    officialPriceNote: '官方 $0.30/$2.50/M → 0.1倍率 ¥0.216/¥1.80/百万Token',
    defaults: { _priority: 1 },
  },
  {
    slug: 'cpa-gemini-3-8-flash-vlm',
    name: 'Gemini 3.8 Flash Vision（★首选视觉反推）',
    kind: 'vlm',
    adapter: 'openai-compat',
    gateway: 'text',
    endpoint: BUILTIN_GATEWAYS.text.endpoint,
    model: 'gemini-3.8-flash-high',
    billingMode: 'per_token',
    creditCost: 0.3,
    inputCreditPerM: 21.6,
    outputCreditPerM: 180,
    officialPriceNote: '官方 $0.30/$2.50/M → 0.1倍率 ¥0.216/¥1.80/百万Token',
    defaults: { _priority: 1 },
  },
  {
    slug: 'cpa-gemini-3-8-flash-tiered',
    name: 'Gemini 3.8 Flash Tiered（轻量极速）',
    kind: 'llm',
    adapter: 'openai-compat',
    gateway: 'text',
    endpoint: BUILTIN_GATEWAYS.text.endpoint,
    model: 'gemini-3.8-flash-tiered',
    billingMode: 'per_token',
    creditCost: 0.1,
    inputCreditPerM: 10.8,
    outputCreditPerM: 90,
    officialPriceNote: '官方 $0.15/$1.25/M → 0.1倍率 ¥0.108/¥0.90/百万Token',
  },
  {
    slug: 'cpa-gemini-4-neon',
    name: 'Gemini 4 Neon（深度创意推理）',
    kind: 'llm',
    adapter: 'openai-compat',
    gateway: 'text',
    endpoint: BUILTIN_GATEWAYS.text.endpoint,
    model: 'gemini-4-neon',
    billingMode: 'per_token',
    creditCost: 0.8,
    inputCreditPerM: 90,
    outputCreditPerM: 720,
    officialPriceNote: '官方 $1.25/$10.00/M → 0.1倍率 ¥0.90/¥7.20/百万Token',
  },
  {
    slug: 'cpa-claude-sonnet-5-5',
    name: 'Claude Sonnet 5.5（剧本台词精修）',
    kind: 'llm',
    adapter: 'openai-compat',
    gateway: 'text',
    endpoint: BUILTIN_GATEWAYS.text.endpoint,
    model: 'claude-sonnet-5-5',
    billingMode: 'per_token',
    creditCost: 1.2,
    inputCreditPerM: 216,
    outputCreditPerM: 1080,
    officialPriceNote: '官方 $3.00/$15.00/M → 0.1倍率 ¥2.16/¥10.80/百万Token',
  },
  {
    slug: 'cpa-claude-opus-5-5',
    name: 'Claude Opus 5.5（旗舰长篇导演）',
    kind: 'llm',
    adapter: 'openai-compat',
    gateway: 'text',
    endpoint: BUILTIN_GATEWAYS.text.endpoint,
    model: 'claude-opus-5-5',
    billingMode: 'per_token',
    creditCost: 2,
    inputCreditPerM: 360,
    outputCreditPerM: 1800,
    officialPriceNote: '官方 $5.00/$25.00/M → 0.1倍率 ¥3.60/¥18.00/百万Token',
  },
  {
    slug: 'cpa-gpt-6-2-sol',
    name: 'GPT-6.2 Sol（全能创意编剧）',
    kind: 'llm',
    adapter: 'openai-compat',
    gateway: 'text',
    endpoint: BUILTIN_GATEWAYS.text.endpoint,
    model: 'gpt-6.2-sol',
    billingMode: 'per_token',
    creditCost: 0.9,
    inputCreditPerM: 180,
    outputCreditPerM: 720,
    officialPriceNote: '官方 $2.50/$10.00/M → 0.1倍率 ¥1.80/¥7.20/百万Token',
  },
  {
    slug: 'cpa-deepseek-v4-1-flash',
    name: 'DeepSeek V4.1 Flash（高速中文分镜）',
    kind: 'llm',
    adapter: 'openai-compat',
    gateway: 'text',
    endpoint: BUILTIN_GATEWAYS.text.endpoint,
    model: 'deepseek-v4.1-flash-1017',
    billingMode: 'per_token',
    creditCost: 0.05,
    inputCreditPerM: 10,
    outputCreditPerM: 40,
    officialPriceNote: '官方 ¥1.00/¥4.00/M → 0.1倍率 ¥0.10/¥0.40/百万Token',
  },
  {
    slug: 'cpa-kimi-k3-1-pro',
    name: 'Kimi K3.1 Pro（长篇小说拆解）',
    kind: 'llm',
    adapter: 'openai-compat',
    gateway: 'text',
    endpoint: BUILTIN_GATEWAYS.text.endpoint,
    model: 'kimi-k3.1-pro',
    billingMode: 'per_token',
    creditCost: 0.2,
    inputCreditPerM: 40,
    outputCreditPerM: 160,
    officialPriceNote: '官方 ¥4.00/¥16.00/M → 0.1倍率 ¥0.40/¥1.60/百万Token',
  },
  {
    slug: 'cpa-glm-5-3-flash',
    name: 'GLM-5.3 Flash（普惠极速中文）',
    kind: 'llm',
    adapter: 'openai-compat',
    gateway: 'text',
    endpoint: BUILTIN_GATEWAYS.text.endpoint,
    model: 'GLM-5.3-Flash',
    billingMode: 'per_token',
    creditCost: 0.03,
    inputCreditPerM: 5,
    outputCreditPerM: 20,
    officialPriceNote: '官方 ¥0.50/¥2.00/M → 0.1倍率 ¥0.05/¥0.20/百万Token',
  },

  // ================= 2. 生图模型（按次计费 · 官方 0.1 倍率） =================
  {
    slug: 'img-seedream-5-pro',
    name: 'Seedream 5.0 Pro（旗舰电影生图）',
    kind: 'image',
    adapter: 'openai-compat',
    gateway: 'image',
    endpoint: BUILTIN_GATEWAYS.image.endpoint,
    model: 'seedream5.0_pro',
    billingMode: 'per_call',
    creditCost: 3,
    officialPriceNote: '官方 ¥0.30/次 → 0.1倍率 ¥0.03/次（3 积分）',
    defaults: { _imageRefs: 'json', _priority: 1 },
  },
  {
    slug: 'img-banana-2',
    name: 'Nano Banana 2（高速生图与参考融图）',
    kind: 'image',
    adapter: 'openai-compat',
    gateway: 'image',
    endpoint: BUILTIN_GATEWAYS.image.endpoint,
    model: 'banana2',
    billingMode: 'per_call',
    creditCost: 2.8,
    officialPriceNote: '官方 $0.039/次 → 0.1倍率 ¥0.028/次（2.8 积分）',
    defaults: { _imageRefs: 'json' },
  },
  {
    slug: 'img-banana-pro',
    name: 'Nano Banana Pro（写实海报高精生图）',
    kind: 'image',
    adapter: 'openai-compat',
    gateway: 'image',
    endpoint: BUILTIN_GATEWAYS.image.endpoint,
    model: 'banana_pro',
    billingMode: 'per_call',
    creditCost: 9.6,
    officialPriceNote: '官方 $0.134/次 → 0.1倍率 ¥0.096/次（9.6 积分）',
    defaults: { _imageRefs: 'json' },
  },
  {
    slug: 'img-seedream-5',
    name: 'Seedream 5.0（均衡质感生图）',
    kind: 'image',
    adapter: 'openai-compat',
    gateway: 'image',
    endpoint: BUILTIN_GATEWAYS.image.endpoint,
    model: 'seedream5.0',
    billingMode: 'per_call',
    creditCost: 2.2,
    officialPriceNote: '官方 ¥0.22/次 → 0.1倍率 ¥0.022/次（2.2 积分）',
    defaults: { _imageRefs: 'json' },
  },
  {
    slug: 'img-seedream-4-5',
    name: 'Seedream 4.5（角色一致性生图）',
    kind: 'image',
    adapter: 'openai-compat',
    gateway: 'image',
    endpoint: BUILTIN_GATEWAYS.image.endpoint,
    model: 'seedream4.5',
    billingMode: 'per_call',
    creditCost: 2,
    officialPriceNote: '官方 ¥0.20/次 → 0.1倍率 ¥0.020/次（2 积分）',
    defaults: { _imageRefs: 'json' },
  },
  {
    slug: 'img-seedream-4',
    name: 'Seedream 4.0（通用分镜生图）',
    kind: 'image',
    adapter: 'openai-compat',
    gateway: 'image',
    endpoint: BUILTIN_GATEWAYS.image.endpoint,
    model: 'seedream4',
    billingMode: 'per_call',
    creditCost: 1.6,
    officialPriceNote: '官方 ¥0.16/次 → 0.1倍率 ¥0.016/次（1.6 积分）',
    defaults: { _imageRefs: 'json' },
  },
  {
    slug: 'img-banana-2-lite',
    name: 'Nano Banana 2 Lite（极速草稿生图）',
    kind: 'image',
    adapter: 'openai-compat',
    gateway: 'image',
    endpoint: BUILTIN_GATEWAYS.image.endpoint,
    model: 'banana2_lite',
    billingMode: 'per_call',
    creditCost: 1.4,
    officialPriceNote: '官方 $0.020/次 → 0.1倍率 ¥0.014/次（1.4 积分）',
    defaults: { _imageRefs: 'json' },
  },
  {
    slug: 'img-gpt-image-2',
    name: 'GPT Image 2（高精排版文字生图）',
    kind: 'image',
    adapter: 'openai-compat',
    gateway: 'image',
    endpoint: BUILTIN_GATEWAYS.image.endpoint,
    model: 'gpt_image_2',
    billingMode: 'per_call',
    creditCost: 12,
    officialPriceNote: '官方 $0.167/次 → 0.1倍率 ¥0.120/次（12 积分）',
    defaults: { _imageRefs: 'json' },
  },

  // ================= 3. 视频模型（官方 0.1 倍率） =================
  {
    slug: 'vid-veo-3-1-fast',
    name: 'Veo 3.1 Fast（首选高清电影视频 8s）',
    kind: 'video',
    adapter: 'openai-compat',
    gateway: 'video',
    endpoint: BUILTIN_GATEWAYS.video.endpoint,
    model: 'veo-3.1-fast',
    billingMode: 'per_call',
    creditCost: 86,
    officialPriceNote: '官方 $1.20/8s → 0.1倍率 ¥0.86/次（86 积分）',
    defaults: { _priority: 1 },
  },
  {
    slug: 'vid-veo-3-1',
    name: 'Veo 3.1（旗舰电影级视频 8s）',
    kind: 'video',
    adapter: 'openai-compat',
    gateway: 'video',
    endpoint: BUILTIN_GATEWAYS.video.endpoint,
    model: 'veo-3.1',
    billingMode: 'per_call',
    creditCost: 115,
    officialPriceNote: '官方 $1.60/8s → 0.1倍率 ¥1.15/次（115 积分）',
  },
  {
    slug: 'vid-veo-3-1-lite',
    name: 'Veo 3.1 Lite（轻量高清视频 8s）',
    kind: 'video',
    adapter: 'openai-compat',
    gateway: 'video',
    endpoint: BUILTIN_GATEWAYS.video.endpoint,
    model: 'veo-3.1-lite',
    billingMode: 'per_call',
    creditCost: 46,
    officialPriceNote: '官方 $0.64/8s → 0.1倍率 ¥0.46/次（46 积分）',
  },
  {
    slug: 'vid-seedance-2-0',
    name: 'Seedance 2.0（字节灵动视频）',
    kind: 'video',
    adapter: 'openai-compat',
    gateway: 'video',
    endpoint: BUILTIN_GATEWAYS.video.endpoint,
    model: 'sd-2-lower',
    billingMode: 'per_call',
    creditCost: 25,
    officialPriceNote: '官方 ¥2.50/条 → 0.1倍率 ¥0.25/次（25 积分）',
  },
  {
    slug: 'vid-grok-1-5-lite',
    name: 'Grok Video 1.5 Lite（动态镜头视频）',
    kind: 'video',
    adapter: 'openai-compat',
    gateway: 'video',
    endpoint: BUILTIN_GATEWAYS.video.endpoint,
    model: 'grok-1.5-lite',
    billingMode: 'per_call',
    creditCost: 22,
    officialPriceNote: '官方 $0.30/条 → 0.1倍率 ¥0.22/次（22 积分）',
  },
  {
    slug: 'vid-muse-video',
    name: 'Muse Video（10s 叙事视频）',
    kind: 'video',
    adapter: 'openai-compat',
    gateway: 'video',
    endpoint: BUILTIN_GATEWAYS.video.endpoint,
    model: 'muse-video',
    billingMode: 'per_call',
    creditCost: 29,
    officialPriceNote: '官方 $0.40/10s → 0.1倍率 ¥0.29/次（29 积分）',
  },
  {
    slug: 'vid-vela-video',
    name: 'Vela Video（极速预演视频）',
    kind: 'video',
    adapter: 'openai-compat',
    gateway: 'video',
    endpoint: BUILTIN_GATEWAYS.video.endpoint,
    model: 'vela-video',
    billingMode: 'per_call',
    creditCost: 14,
    officialPriceNote: '官方 $0.20/条 → 0.1倍率 ¥0.14/次（14 积分）',
  },
]
