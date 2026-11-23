import type { AdapterId, ModelProfile } from '@hzc/core'
import { createCustomHttpChatAdapter } from './customHttp'
import type { PluginStore } from './plugins'
import { checkUrl } from './netguard'
import { attempts, retryDelay, retryError, retryStatus, sleepFor } from './retry'

export interface ChatImage { mime: string; base64: string }

export interface ChatTokenUsage {
  promptTokens: number
  completionTokens: number
  totalTokens: number
  estimated?: boolean
}

export interface ChatRequest {
  system?: string
  prompt: string
  images?: ChatImage[]
  signal: AbortSignal
  onUsage?: (usage: ChatTokenUsage) => void
}

export function estimateChatTokens(req: Pick<ChatRequest, 'system' | 'prompt' | 'images'>, outputText: string): ChatTokenUsage {
  const inChars = (req.system?.length ?? 0) + req.prompt.length
  const imgTokens = (req.images?.length ?? 0) * 768
  const promptTokens = Math.max(1, Math.ceil(inChars / 3.5) + imgTokens)
  const completionTokens = Math.max(1, Math.ceil(outputText.length / 3.5))
  return { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens, estimated: true }
}

export function extractOpenAiUsage(raw: unknown, req: Pick<ChatRequest, 'system' | 'prompt' | 'images'>, outputText: string): ChatTokenUsage {
  const u = (raw && typeof raw === 'object' ? (raw as { usage?: Record<string, unknown> }).usage : undefined)
  if (u && typeof u === 'object') {
    const p = Number(u.prompt_tokens ?? u.input_tokens ?? 0)
    const c = Number(u.completion_tokens ?? u.output_tokens ?? 0)
    if (Number.isFinite(p) && Number.isFinite(c) && (p > 0 || c > 0)) {
      const promptTokens = Math.max(0, Math.round(p))
      const completionTokens = Math.max(0, Math.round(c))
      const totalTokens = Math.max(promptTokens + completionTokens, Math.round(Number(u.total_tokens ?? 0) || 0))
      return { promptTokens, completionTokens, totalTokens }
    }
  }
  return estimateChatTokens(req, outputText)
}

export type ChatProfile = Pick<ModelProfile, 'adapter' | 'endpoint' | 'model' | 'defaults'>

export interface ChatAdapter {
  chat(profile: ChatProfile, apiKey: string | undefined, req: ChatRequest): Promise<string>
}

export class ProviderError extends Error {}

const TIMEOUT_MS = Number(process.env.HZC_PROVIDER_TIMEOUT_MS ?? 180_000)
/** keys the user may not override through `defaults` */
const RESERVED = new Set(['model', 'messages', 'stream'])

function joinUrl(base: string, path: string) {
  const b = base.replace(/\/+$/, '')
  return b.endsWith(path) ? b : b + path
}

/** request parameters from the profile; keys starting with _ configure the canvas (never sent) */
function pickDefaults(d: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(d ?? {}).filter(([k]) => !RESERVED.has(k) && !k.startsWith('_')))
}

/** Chat calls: checked against the outbound guard, retried on transient failures (a chat is cheap and has no side effects). */
async function postJson(url: string, body: unknown, headers: Record<string, string>, signal: AbortSignal, apiKey?: string) {
  try { await checkUrl(url) } catch (e) { throw new ProviderError((e as Error).message) }
  const tries = attempts('idempotent')
  for (let attempt = 0; ; attempt++) {
    let res: Response
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
      })
    } catch (e) {
      if (signal.aborted) throw e
      if (attempt + 1 < tries && retryError('idempotent', e)) { await sleepFor(retryDelay(attempt), signal); continue }
      const err = e as Error & { cause?: { code?: string } }
      throw new ProviderError(`请求失败：${err.name === 'TimeoutError' ? `超时（${TIMEOUT_MS / 1000}s）` : (err.cause?.code ?? err.message)}`)
    }
    const text = await res.text()
    if (!res.ok) {
      if (attempt + 1 < tries && retryStatus('idempotent', res.status)) { await sleepFor(retryDelay(attempt, res.headers.get('retry-after')), signal); continue }
      const safe = (apiKey ? text.split(apiKey).join('***') : text).slice(0, 500)
      throw new ProviderError(`模型服务返回 ${res.status}${attempt ? `（已重试 ${attempt} 次）` : ''}：${safe}`)
    }
    try { return JSON.parse(text) as unknown } catch { throw new ProviderError('模型服务返回了非 JSON 内容') }
  }
}

/** OpenAI-compatible Chat Completions (OpenAI, DeepSeek, Qwen/DashScope compat, OpenRouter, vLLM, LM Studio …). */
export const openaiCompat: ChatAdapter = {
  async chat(profile, apiKey, req) {
    if (!profile.endpoint) throw new ProviderError('模型档案未填写接口地址')
    const content: unknown[] = [{ type: 'text', text: req.prompt }]
    for (const im of req.images ?? []) content.push({ type: 'image_url', image_url: { url: `data:${im.mime};base64,${im.base64}` } })
    const messages = [
      ...(req.system ? [{ role: 'system', content: req.system }] : []),
      { role: 'user', content: req.images?.length ? content : req.prompt },
    ]
    const json = (await postJson(
      joinUrl(profile.endpoint, '/chat/completions'),
      { ...pickDefaults(profile.defaults), model: profile.model, messages, stream: false },
      apiKey ? { authorization: `Bearer ${apiKey}` } : {},
      req.signal, apiKey,
    )) as { choices?: { message?: { content?: unknown } }[]; usage?: Record<string, unknown> }
    const c = json.choices?.[0]?.message?.content
    let out: string | undefined
    if (typeof c === 'string') out = c
    else if (Array.isArray(c)) out = c.map((p) => (typeof p === 'object' && p && 'text' in p ? String((p as { text: unknown }).text) : '')).join('')
    if (out === undefined) throw new ProviderError('模型服务响应中没有 choices[0].message.content')
    req.onUsage?.(extractOpenAiUsage(json, req, out))
    return out
  },
}

/** Ollama native /api/chat (local models, e.g. qwen2.5vl, llava). */
export const ollama: ChatAdapter = {
  async chat(profile, _apiKey, req) {
    const base = profile.endpoint || 'http://127.0.0.1:11434'
    const messages = [
      ...(req.system ? [{ role: 'system', content: req.system }] : []),
      { role: 'user', content: req.prompt, ...(req.images?.length ? { images: req.images.map((i) => i.base64) } : {}) },
    ]
    const json = (await postJson(
      joinUrl(base, '/api/chat'),
      { model: profile.model, messages, stream: false, options: pickDefaults(profile.defaults) },
      {}, req.signal,
    )) as { message?: { content?: string }; prompt_eval_count?: number; eval_count?: number }
    if (typeof json.message?.content !== 'string') throw new ProviderError('Ollama 响应中没有 message.content')
    const out = json.message.content
    if (typeof json.prompt_eval_count === 'number' || typeof json.eval_count === 'number') {
      const promptTokens = Math.max(0, Math.round(json.prompt_eval_count ?? 0))
      const completionTokens = Math.max(0, Math.round(json.eval_count ?? 0))
      req.onUsage?.({ promptTokens, completionTokens, totalTokens: promptTokens + completionTokens })
    } else {
      req.onUsage?.(estimateChatTokens(req, out))
    }
    return out
  },
}

const CHAT_ADAPTERS: Partial<Record<AdapterId, ChatAdapter>> = { 'openai-compat': openaiCompat, ollama, 'custom-http': createCustomHttpChatAdapter() }

export function chatAdapterFor(id: AdapterId, plugins?: PluginStore): ChatAdapter {
  if (id === 'custom-http' && plugins) return createCustomHttpChatAdapter(() => plugins)
  const a = CHAT_ADAPTERS[id]
  if (!a) throw new ProviderError(`适配器 ${id} 暂不支持文本/视觉对话（计划在后续 beta 支持）；请使用 openai-compat 或 ollama`)
  return a
}
