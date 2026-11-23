import {
  BUILTIN_PLUGINS,
  readByPath,
  renderPluginTemplate,
  type HzcPluginManifest,
  type ModelProfile,
  type PluginAuthSpec,
} from '@hzc/core'
import type { ConnTestResult } from './conntest'
import { call, extractMediaUrls, fail, fetchAudio, type AsyncProvider, type GenRequest, type PollResult } from './generation'
import { checkUrl } from './netguard'
import { resolveProfilePlugin, type PluginStore } from './plugins'
import { extractOpenAiUsage, ProviderError, type ChatAdapter, type ChatProfile, type ChatRequest } from './providers'

function buildPluginUrl(baseEndpoint: string, rawPath: string, auth: PluginAuthSpec | undefined, apiKey?: string): string {
  const base = baseEndpoint.trim().replace(/\/+$/, '')
  if (!base) throw new ProviderError('模型档案未填写接口地址（Endpoint）')
  const normalizedPath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`
  const url = new URL(base + normalizedPath)
  if (auth?.type === 'query' && auth.name && apiKey) {
    url.searchParams.set(auth.name, apiKey)
  }
  return url.toString()
}

function buildPluginHeaders(
  auth: PluginAuthSpec | undefined,
  apiKey: string | undefined,
  extraHeaders: Record<string, string> | undefined,
  vars: Record<string, unknown>,
  jsonContent = true,
): Record<string, string> {
  const out: Record<string, string> = jsonContent ? { 'content-type': 'application/json' } : {}
  if (auth?.type === 'bearer' && apiKey) {
    out.authorization = `Bearer ${apiKey}`
  } else if (auth?.type === 'header' && auth.name && apiKey) {
    out[auth.name] = `${auth.prefix ?? ''}${apiKey}`
  }
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      const rendered = renderPluginTemplate(v, vars)
      if (rendered !== undefined && rendered !== '') out[k] = String(rendered)
    }
  }
  return out
}

function parseInlineData(dataUri: string): { inlineData: { mimeType: string; data: string } } | undefined {
  const m = /^data:([^;,]+);base64,(.+)$/s.exec(dataUri)
  if (!m) return undefined
  return { inlineData: { mimeType: m[1]!, data: m[2]! } }
}

function buildTemplateVars(
  profile: Pick<ModelProfile, 'model' | 'defaults'>,
  req: {
    prompt: string
    negative?: string
    system?: string
    images?: string[]
    softImages?: string[]
    first?: string
    last?: string
    aspect?: string
    duration?: number
    resolution?: string
    audio?: boolean
    voice?: string
    speed?: number
  },
): Record<string, unknown> {
  const allImages = [...(req.images ?? []), ...(req.softImages ?? [])].slice(0, 8)
  const fullPrompt = req.negative ? `${req.prompt}\n\nAvoid: ${req.negative}` : req.prompt

  // Vidu dynamic path & images array
  const viduPath = req.images && req.images.length > 1
    ? '/reference2video'
    : req.first || allImages.length > 0
      ? '/img2video'
      : '/text2video'
  const viduImages = req.first
    ? [req.first, ...(req.last ? [req.last] : [])]
    : allImages.length > 0
      ? allImages
      : undefined

  // Gemini native generateContent parts
  const geminiParts: Record<string, unknown>[] = [{ text: fullPrompt }]
  for (const u of [req.first, req.last, ...allImages].filter((x): x is string => !!x)) {
    const inline = parseInlineData(u)
    if (inline) geminiParts.push(inline)
  }

  return {
    model: profile.model,
    prompt: req.prompt,
    full_prompt: fullPrompt,
    negative_prompt: req.negative || undefined,
    system: req.system || undefined,
    aspect: req.aspect || undefined,
    duration: req.duration,
    resolution: req.resolution || undefined,
    audio: req.audio,
    voice: req.voice || undefined,
    speed: req.speed,
    image: req.first ?? allImages[0],
    images: allImages.length ? allImages : undefined,
    first_frame: req.first,
    last_frame: req.last,
    vidu_path: viduPath,
    vidu_images: viduImages,
    gemini_parts: geminiParts,
  }
}

function requireProviderPlugin(
  profile: Pick<ModelProfile, 'name' | 'kind' | 'adapter' | 'endpoint' | 'model' | 'defaults'>,
  plugins?: PluginStore,
): HzcPluginManifest {
  const p = resolveProfilePlugin(profile, plugins)
  if (!p) {
    throw new ProviderError(
      `模型「${profile.name}」使用了 custom-http 协议插件适配器，但尚未关联插件：请在「设置 → 插件生态」一键创建模型，或在默认参数填写 {"_plugin": "插件ID"}`,
    )
  }
  if (p.pluginKind !== 'provider' || !p.submit) {
    throw new ProviderError(`插件「${p.name}」不是 HTTP 服务商协议插件（ComfyUI 工作流插件请选用 comfyui 适配器）`)
  }
  return p
}

function requireKeyIfConfigured(plugin: HzcPluginManifest, apiKey?: string) {
  if (plugin.auth && plugin.auth.type !== 'none' && !apiKey) {
    throw new ProviderError(`插件「${plugin.name}」需要填写 API Key`)
  }
}

function collectMediaFromJson(
  json: unknown,
  outputPaths: string[] | undefined,
  b64Paths: string[] | undefined,
  b64Mime = 'image/png',
): string[] {
  const urls: string[] = []
  for (const p of outputPaths ?? []) {
    for (const v of readByPath(json, p)) {
      if (typeof v === 'string' && v.trim()) urls.push(v.trim())
    }
  }
  for (const p of b64Paths ?? []) {
    for (const v of readByPath(json, p)) {
      if (typeof v === 'string' && v.trim()) {
        urls.push(v.startsWith('data:') ? v : `data:${b64Mime};base64,${v.trim()}`)
      }
    }
  }
  if (!urls.length) {
    return extractMediaUrls(json)
  }
  return [...new Set(urls)]
}

/** ChatAdapter implementation for `custom-http` LLM / VLM plugins. */
export function createCustomHttpChatAdapter(getPlugins?: () => PluginStore | undefined): ChatAdapter {
  return {
    async chat(profile: ChatProfile, apiKey: string | undefined, req: ChatRequest): Promise<string> {
      const plugin = requireProviderPlugin(
        { name: profile.model, kind: 'llm', adapter: profile.adapter, endpoint: profile.endpoint, model: profile.model, defaults: profile.defaults },
        getPlugins?.(),
      )
      requireKeyIfConfigured(plugin, apiKey)
      const dataUris = (req.images ?? []).map((im) => `data:${im.mime};base64,${im.base64}`)
      const vars = buildTemplateVars(profile, { prompt: req.prompt, system: req.system, images: dataUris })
      const pathStr = String(renderPluginTemplate(plugin.submit!.path, vars) ?? plugin.submit!.path)
      const url = buildPluginUrl(profile.endpoint || plugin.defaultEndpoint, pathStr, plugin.auth, apiKey)
      const body = renderPluginTemplate(plugin.submit!.body, vars)
      const headers = buildPluginHeaders(plugin.auth, apiKey, plugin.submit!.headers, vars, true)
      const r = await call(url, { method: plugin.submit!.method ?? 'POST', apiKey, headers, body: JSON.stringify(body) }, req.signal, 'idempotent')
      if (r.status < 200 || r.status >= 300) fail(r.status, r.text)
      const textVals = readByPath(r.json, plugin.response?.textPath ?? 'choices.0.message.content')
      const out = textVals.map((x) => (typeof x === 'string' ? x : '')).join('').trim()
      if (!out) throw new ProviderError(`插件「${plugin.name}」响应中未找到文本结果`)
      req.onUsage?.(extractOpenAiUsage(r.json, req, out))
      return out
    },
  }
}

/** Synchronous image generation for `custom-http` plugins with `mode === 'sync'` (e.g. `gemini-native-image`). */
export async function customHttpSyncImages(
  profile: ModelProfile,
  apiKey: string | undefined,
  req: { prompt: string; negative?: string; aspect?: string; images?: string[]; softImages?: string[]; signal: AbortSignal },
  plugins?: PluginStore,
): Promise<string[]> {
  const plugin = requireProviderPlugin(profile, plugins)
  requireKeyIfConfigured(plugin, apiKey)
  const vars = buildTemplateVars(profile, req)
  const pathStr = String(renderPluginTemplate(plugin.submit!.path, vars) ?? plugin.submit!.path)
  const url = buildPluginUrl(profile.endpoint || plugin.defaultEndpoint, pathStr, plugin.auth, apiKey)
  const body = renderPluginTemplate(plugin.submit!.body, vars)
  const headers = buildPluginHeaders(plugin.auth, apiKey, plugin.submit!.headers, vars, true)
  const r = await call(url, { method: plugin.submit!.method ?? 'POST', apiKey, headers, body: JSON.stringify(body) }, req.signal, 'paid')
  if (r.status < 200 || r.status >= 300) fail(r.status, r.text)
  const urls = collectMediaFromJson(r.json, plugin.response?.outputPaths, plugin.response?.b64Paths, plugin.response?.b64Mime ?? 'image/png')
  if (!urls.length) throw new ProviderError(`插件「${plugin.name}」未返回图片数据`)
  return urls
}

/** Synchronous speech/audio generation for `custom-http` plugins with `mode === 'sync'` (e.g. `fish-audio-tts`). */
export async function customHttpSyncSpeech(
  profile: ModelProfile,
  apiKey: string | undefined,
  req: { input: string; voice?: string; speed?: number; signal: AbortSignal },
  plugins?: PluginStore,
): Promise<{ bytes: Buffer; mime: string }> {
  const plugin = requireProviderPlugin(profile, plugins)
  requireKeyIfConfigured(plugin, apiKey)
  const vars = buildTemplateVars(profile, { prompt: req.input, voice: req.voice, speed: req.speed })
  const pathStr = String(renderPluginTemplate(plugin.submit!.path, vars) ?? plugin.submit!.path)
  const url = buildPluginUrl(profile.endpoint || plugin.defaultEndpoint, pathStr, plugin.auth, apiKey)
  const body = renderPluginTemplate(plugin.submit!.body, vars)

  if (plugin.submit!.responseType === 'binary') {
    const headers = buildPluginHeaders(plugin.auth, apiKey, plugin.submit!.headers, vars, true)
    return fetchAudio(url, { headers, body: JSON.stringify(body) }, req.signal, apiKey, plugin.response?.audioMime ?? 'audio/mpeg')
  }

  const headers = buildPluginHeaders(plugin.auth, apiKey, plugin.submit!.headers, vars, true)
  const r = await call(url, { method: plugin.submit!.method ?? 'POST', apiKey, headers, body: JSON.stringify(body) }, req.signal, 'paid')
  if (r.status < 200 || r.status >= 300) fail(r.status, r.text)
  if (plugin.response?.audioHexPath) {
    const hex = String(readByPath(r.json, plugin.response.audioHexPath)[0] ?? '')
    if (!hex || hex.length % 2 !== 0) throw new ProviderError(`插件「${plugin.name}」未返回有效音频数据`)
    return { bytes: Buffer.from(hex, 'hex'), mime: plugin.response.audioMime ?? 'audio/mpeg' }
  }
  throw new ProviderError(`插件「${plugin.name}」未配置音频解析字段`)
}

/** Check whether a `custom-http` profile resolves to a synchronous (`mode === 'sync'`) plugin. */
export function isSyncCustomHttpProfile(profile: ModelProfile, plugins?: PluginStore): boolean {
  try {
    const p = resolveProfilePlugin(profile, plugins)
    return p?.pluginKind === 'provider' && p.mode !== 'async'
  } catch {
    return false
  }
}

/** AsyncProvider implementation for `custom-http` plugins with `mode === 'async'` (e.g. Vidu, Google Veo, Suno). */
export function createCustomHttpAsyncProvider(getPlugins?: () => PluginStore | undefined): AsyncProvider {
  return {
    input(profile, r: GenRequest) {
      const plugin = requireProviderPlugin(profile, getPlugins?.())
      const vars = buildTemplateVars(profile, {
        prompt: r.prompt,
        negative: r.negative,
        images: r.images,
        softImages: r.softImages,
        first: r.first,
        last: r.last,
        aspect: r.aspect,
        duration: r.duration,
        resolution: r.resolution,
        audio: r.audio,
        voice: r.voice,
        speed: r.speed,
      })
      const submitPath = String(renderPluginTemplate(plugin.submit!.path, vars) ?? '')
      if (!submitPath.startsWith('/')) {
        throw new ProviderError(`插件「${plugin.name}」渲染后的请求路径无效：${submitPath}`)
      }
      const renderedBody = renderPluginTemplate(plugin.submit!.body, vars) as Record<string, unknown>
      return {
        submitPath,
        body: { ...renderedBody, ...r.extra },
        vars,
      }
    },

    async submit(profile, apiKey, input, signal) {
      const plugin = requireProviderPlugin(profile, getPlugins?.())
      requireKeyIfConfigured(plugin, apiKey)
      const spec = input as { submitPath: string; body: Record<string, unknown>; vars: Record<string, unknown> }
      const base = profile.endpoint || plugin.defaultEndpoint
      const url = buildPluginUrl(base, spec.submitPath, plugin.auth, apiKey)
      const headers = buildPluginHeaders(plugin.auth, apiKey, plugin.submit!.headers, spec.vars, true)
      const r = await call(url, { method: plugin.submit!.method ?? 'POST', apiKey, headers, body: JSON.stringify(spec.body) }, signal, 'paid')
      if (r.status < 200 || r.status >= 300) fail(r.status, r.text)

      const idPath = plugin.response?.taskIdPath ?? 'id'
      const rawId = readByPath(r.json, idPath)[0]
      if (rawId === undefined || rawId === null || String(rawId).trim() === '') {
        fail(r.status, `未找到异步任务 ID（路径 ${idPath}）：${r.text}`)
      }
      return { remoteId: String(rawId).trim() }
    },

    async poll(profile, apiKey, job, signal): Promise<PollResult> {
      const plugin = requireProviderPlugin(profile, getPlugins?.())
      requireKeyIfConfigured(plugin, apiKey)
      const pollSpec = plugin.poll!
      const vars = { model: profile.model, task_id: job.remoteId.replace(/^\/+/, '') }
      const pathStr = String(renderPluginTemplate(pollSpec.path, vars) ?? pollSpec.path)
      const base = profile.endpoint || plugin.defaultEndpoint
      const url = buildPluginUrl(base, pathStr, plugin.auth, apiKey)
      const method = pollSpec.method ?? 'GET'
      const headers = buildPluginHeaders(plugin.auth, apiKey, undefined, vars, method === 'POST')
      const body = method === 'POST' && pollSpec.body ? JSON.stringify(renderPluginTemplate(pollSpec.body, vars)) : undefined

      const r = await call(url, { method, apiKey, headers, body }, signal, 'idempotent')
      if (r.status < 200 || r.status >= 300) fail(r.status, r.text)

      const rawState = readByPath(r.json, pollSpec.statePath)[0]
      const stateStr = rawState === undefined || rawState === null ? '' : String(rawState)

      // Check failure error object (e.g. Google Operations `{ done: true, error: { message } }`)
      if (pollSpec.errorPath) {
        const errVal = readByPath(r.json, pollSpec.errorPath)[0]
        if (errVal && pollSpec.successStates.includes(stateStr) && !collectMediaFromJson(r.json, pollSpec.outputPaths, pollSpec.b64Paths).length) {
          return { state: 'failed', error: String(errVal) }
        }
      }

      if (pollSpec.failStates.some((s) => s.toLowerCase() === stateStr.toLowerCase())) {
        const msg = pollSpec.errorPath ? readByPath(r.json, pollSpec.errorPath)[0] : undefined
        return { state: 'failed', error: String(msg || stateStr || '生成任务失败') }
      }

      if (pollSpec.successStates.some((s) => s.toLowerCase() === stateStr.toLowerCase())) {
        const rawUrls = collectMediaFromJson(r.json, pollSpec.outputPaths, pollSpec.b64Paths, pollSpec.b64Mime)
        // If auth is query-based (e.g. Google Veo URI on generativelanguage.googleapis.com), fetch bytes with key here so key never leaks into asset URLs
        const baseHost = new URL(base).hostname
        const resolvedUrls: string[] = []
        for (const u of rawUrls) {
          if (plugin.auth?.type === 'query' && plugin.auth.name && apiKey && /^https?:\/\//i.test(u) && new URL(u).hostname === baseHost) {
            const authed = new URL(u)
            authed.searchParams.set(plugin.auth.name, apiKey)
            await checkUrl(authed.toString())
            const dl = await fetch(authed.toString(), { redirect: 'follow', signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]) })
            if (!dl.ok) throw new ProviderError(`下载插件生成结果失败：HTTP ${dl.status}`)
            const fallbackMime = plugin.modelKind === 'video' ? 'video/mp4' : plugin.modelKind === 'tts' ? 'audio/mpeg' : 'image/png'
            const mime = (dl.headers.get('content-type') ?? fallbackMime).split(';')[0]!.trim()
            const b64 = Buffer.from(await dl.arrayBuffer()).toString('base64')
            resolvedUrls.push(`data:${mime};base64,${b64}`)
          } else {
            resolvedUrls.push(u)
          }
        }
        return { state: 'succeeded', output: { urls: resolvedUrls } }
      }

      const prog = pollSpec.progressPath ? readByPath(r.json, pollSpec.progressPath)[0] : undefined
      return { state: 'running', progress: prog !== undefined ? `生成中 · ${String(prog)}` : undefined }
    },

    async cancel(profile, apiKey, job) {
      const plugin = resolveProfilePlugin(profile, getPlugins?.())
      if (!plugin?.cancel) return
      const vars = { model: profile.model, task_id: job.remoteId }
      const pathStr = String(renderPluginTemplate(plugin.cancel.path, vars) ?? plugin.cancel.path)
      const url = buildPluginUrl(profile.endpoint || plugin.defaultEndpoint, pathStr, plugin.auth, apiKey)
      const method = plugin.cancel.method ?? 'POST'
      const headers = buildPluginHeaders(plugin.auth, apiKey, undefined, vars, !!plugin.cancel.body)
      const body = plugin.cancel.body ? JSON.stringify(renderPluginTemplate(plugin.cancel.body, vars)) : undefined
      await call(url, { method, apiKey, headers, body }, AbortSignal.timeout(12_000)).catch(() => undefined)
    },
  }
}

/** Free read-only connectivity check for `custom-http` plugins. */
export async function testCustomHttpConnection(
  endpointIn: string,
  apiKey?: string,
  plugin?: HzcPluginManifest,
  signal?: AbortSignal,
): Promise<ConnTestResult> {
  const resolved = plugin ?? BUILTIN_PLUGINS.find((p) => p.defaultEndpoint && endpointIn.startsWith(p.defaultEndpoint))
  const endpoint = (endpointIn || resolved?.defaultEndpoint || '').trim().replace(/\/+$/, '')
  if (!/^https?:\/\//i.test(endpoint)) return { status: 'error', message: '接口地址需要以 http:// 或 https:// 开头。' }
  if (resolved?.auth && resolved.auth.type !== 'none' && !apiKey) {
    return { status: 'error', message: `插件「${resolved.name}」需要填写 API Key。` }
  }
  if (!resolved?.test) {
    return { status: 'skipped', message: '该自定义 HTTP 插件未声明免费探测路径，保存后运行一次节点即可验证。' }
  }

  const url = buildPluginUrl(endpoint, resolved.test.path, resolved.auth, apiKey)
  await checkUrl(url)
  const headers = buildPluginHeaders(resolved.auth, apiKey, undefined, {}, false)
  headers.accept = 'application/json'
  const res = await fetch(url, {
    headers,
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(12_000)]) : AbortSignal.timeout(12_000),
  })
  if (res.status === 401 || res.status === 403) {
    return { status: 'error', message: `API Key 无效或无权限（HTTP ${res.status}）。` }
  }
  if (res.status >= 500) {
    return { status: 'error', message: `服务端返回错误（HTTP ${res.status}）。` }
  }
  if (!res.ok && !resolved.test.acceptNotFound) {
    return { status: 'error', message: `探测接口返回 HTTP ${res.status}，请检查接口地址是否完整。` }
  }

  let models: string[] = []
  if (res.ok && resolved.test.modelsPath) {
    try {
      const json = await res.json()
      models = readByPath(json, resolved.test.modelsPath)
        .filter((x): x is string => typeof x === 'string' && !!x.trim())
        .map((s) => s.replace(/^models\//, ''))
        .slice(0, 300)
    } catch { /* ignore */ }
  }
  return {
    status: 'ok',
    message: models.length
      ? `已连接「${resolved.name}」，可用模型 ${models.length} 个。`
      : `「${resolved.name}」连通正常，鉴权已通过。`,
    models,
  }
}
