import { MODEL_KINDS, type ModelKind, type ModelProfileInput } from './profiles'

export const PLUGIN_FORMAT = 'hzc-plugin' as const
export const PLUGIN_VERSION = 1 as const
export const PLUGIN_KINDS = ['provider', 'comfy-workflow'] as const
export type PluginKind = (typeof PLUGIN_KINDS)[number]
export type PluginSource = 'builtin' | 'platform' | 'user'

export class PluginManifestError extends Error {}

export interface PluginAuthSpec {
  type: 'bearer' | 'header' | 'query' | 'none'
  /** Header name when type === 'header' (e.g. 'x-api-key'), or query key when type === 'query' (e.g. 'key'). */
  name?: string
  /** Optional prefix when type === 'header' (e.g. 'Token '). */
  prefix?: string
}

export interface PluginSubmitSpec {
  method?: 'POST' | 'PUT'
  /** Path relative to endpoint (starting with `/`), Supports `{{model}}` interpolation. */
  path: string
  headers?: Record<string, string>
  body: Record<string, unknown>
  responseType?: 'json' | 'binary'
}

export interface PluginResponseSpec {
  /** Dot-path for LLM / VLM text output, e.g. `choices.0.message.content` */
  textPath?: string
  /** Dot-paths (supports `*` array wildcard) yielding media URLs or data URIs */
  outputPaths?: string[]
  /** Dot-paths yielding raw base64 media payloads */
  b64Paths?: string[]
  b64Mime?: string
  /** Dot-path yielding hex-encoded audio bytes */
  audioHexPath?: string
  /** Default MIME when responseType === 'binary' or audioHexPath is used */
  audioMime?: string
  /** Async job ID path on submit response */
  taskIdPath?: string
  pollUrlPath?: string
  cancelUrlPath?: string
}

export interface PluginPollSpec {
  method?: 'GET' | 'POST'
  /** Supports `{{task_id}}` and `{{model}}` */
  path: string
  body?: Record<string, unknown>
  statePath: string
  successStates: string[]
  failStates: string[]
  outputPaths: string[]
  b64Paths?: string[]
  b64Mime?: string
  errorPath?: string
  progressPath?: string
}

export interface PluginCancelSpec {
  method?: 'POST' | 'DELETE' | 'PUT'
  path: string
  body?: Record<string, unknown>
}

export interface PluginTestSpec {
  path: string
  /** True when a 404/400 on a probe task ID proves the API key was accepted */
  acceptNotFound?: boolean
  modelsPath?: string
}

export interface ComfyWorkflowBindings {
  promptNode?: string
  negativeNode?: string
  samplerNode?: string
  latentNode?: string
  imageNode?: string
  lastImageNode?: string
  modelNode?: string
  modelField?: string
}

export interface HzcPluginManifest {
  format: typeof PLUGIN_FORMAT
  version: typeof PLUGIN_VERSION
  id: string
  name: string
  description: string
  pluginKind: PluginKind
  modelKind: ModelKind
  vendor?: string
  author?: string
  license?: string
  homepage?: string
  defaultEndpoint: string
  recommendedModels: string[]
  tags: string[]
  // Provider plugin fields
  auth?: PluginAuthSpec
  mode?: 'sync' | 'async'
  submit?: PluginSubmitSpec
  response?: PluginResponseSpec
  poll?: PluginPollSpec
  cancel?: PluginCancelSpec
  test?: PluginTestSpec
  // ComfyUI workflow plugin fields
  workflow?: Record<string, Record<string, unknown>>
  bindings?: ComfyWorkflowBindings
}

export interface PluginSummary {
  id: string
  name: string
  description: string
  pluginKind: PluginKind
  modelKind: ModelKind
  source: PluginSource
  vendor?: string
  author?: string
  license?: string
  homepage?: string
  defaultEndpoint: string
  recommendedModels: string[]
  tags: string[]
}

const ID_RE = /^[a-z0-9][a-z0-9-]{0,47}$/
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export function slugifyIdentifier(raw: string, fallback = 'custom-item'): string {
  const s = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '')
  return s && ID_RE.test(s) ? s : fallback
}

/** Detect whether an arbitrary parsed JSON object is a ComfyUI "Save (API Format)" workflow graph. */
export function isComfyApiWorkflow(raw: unknown): raw is Record<string, { class_type: string; inputs: Record<string, unknown>; _meta?: { title?: string } }> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const entries = Object.entries(raw as Record<string, unknown>)
  if (entries.length === 0 || entries.length > 500) return false
  let nodeCount = 0
  for (const [k, v] of entries) {
    if (FORBIDDEN_KEYS.has(k)) return false
    if (!v || typeof v !== 'object' || Array.isArray(v)) return false
    const node = v as Record<string, unknown>
    if (typeof node.class_type !== 'string' || !node.inputs || typeof node.inputs !== 'object' || Array.isArray(node.inputs)) {
      return false
    }
    nodeCount++
  }
  return nodeCount >= 1
}

/** Inspect a ComfyUI API workflow to infer whether it produces video or image, and extract any default model filename. */
export function inspectComfyWorkflow(workflow: Record<string, Record<string, unknown>>): {
  modelKind: 'image' | 'video'
  detectedModel?: string
  bindings: ComfyWorkflowBindings
} {
  let isVideo = false
  let detectedModel: string | undefined
  const bindings: ComfyWorkflowBindings = {}

  for (const [nodeId, raw] of Object.entries(workflow)) {
    const cls = String(raw.class_type ?? '')
    const inputs = (raw.inputs ?? {}) as Record<string, unknown>
    const title = String((raw._meta as { title?: string } | undefined)?.title ?? '').toLowerCase()

    if (/video|vhs_videocombine|saveanimatedwebp|savewebm|ltxv|wan|hunyuanvideo|svd|cogvideo/i.test(cls)) {
      isVideo = true
    }
    if (!bindings.modelNode && (cls === 'CheckpointLoaderSimple' || cls === 'UNETLoader' || cls === ' CheckpointLoader')) {
      bindings.modelNode = nodeId
      const field = 'ckpt_name' in inputs ? 'ckpt_name' : 'unet_name' in inputs ? 'unet_name' : undefined
      bindings.modelField = field
      if (field && typeof inputs[field] === 'string' && inputs[field] && !String(inputs[field]).includes('{{')) {
        detectedModel = String(inputs[field])
      }
    }
    if (cls === 'CLIPTextEncode' || cls === 'CLIPTextEncodeFlux') {
      if (title.includes('neg') || title.includes('负面') || title.includes('反向')) {
        bindings.negativeNode ??= nodeId
      } else if (!bindings.promptNode) {
        bindings.promptNode = nodeId
      } else if (!bindings.negativeNode) {
        bindings.negativeNode = nodeId
      }
    }
    if (!bindings.samplerNode && /ksampler|samplercustom/i.test(cls)) {
      bindings.samplerNode = nodeId
    }
    if (!bindings.latentNode && /emptylatent|emptysd3latent|emptyltxvlatent|emptyhunyuanlatent/i.test(cls)) {
      bindings.latentNode = nodeId
    }
    if (cls === 'LoadImage') {
      if (title.includes('last') || title.includes('end') || title.includes('尾帧')) {
        bindings.lastImageNode ??= nodeId
      } else if (!bindings.imageNode) {
        bindings.imageNode = nodeId
      } else if (!bindings.lastImageNode) {
        bindings.lastImageNode = nodeId
      }
    }
  }

  return { modelKind: isVideo ? 'video' : 'image', detectedModel, bindings }
}

function sanitizeJsonClone<T>(val: T): T {
  if (val === null || typeof val !== 'object') return val
  if (Array.isArray(val)) return val.map(sanitizeJsonClone) as unknown as T
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
    if (FORBIDDEN_KEYS.has(k)) continue
    out[k] = sanitizeJsonClone(v)
  }
  return out as T
}

/**
 * Validate and normalize either:
 * 1) A native `HzcPluginManifest` JSON, OR
 * 2) A raw ComfyUI `Save (API Format)` `workflow_api.json` (auto-wrapped into a `comfy-workflow` plugin!).
 */
export function parsePluginManifest(raw: unknown, fallbackName?: string): HzcPluginManifest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new PluginManifestError('插件内容必须是 JSON 对象')
  }

  // Automatic conversion of raw ComfyUI API workflow JSON!
  if (isComfyApiWorkflow(raw)) {
    const wf = sanitizeJsonClone(raw) as unknown as Record<string, Record<string, unknown>>
    const info = inspectComfyWorkflow(wf)
    const baseTitle = (fallbackName ?? '').replace(/\.(?:api\.)?json$/i, '').trim() || `ComfyUI ${info.modelKind === 'video' ? '视频' : '生图'}工作流`
    const id = slugifyIdentifier(`comfy-${baseTitle}`, `comfy-workflow-${Date.now().toString(36).slice(-5)}`)
    return {
      format: PLUGIN_FORMAT,
      version: PLUGIN_VERSION,
      id,
      name: baseTitle.slice(0, 64),
      description: `由 ComfyUI API 格式工作流（共 ${Object.keys(wf).length} 个节点）自动转换生成的本地/远端工作流插件。`,
      pluginKind: 'comfy-workflow',
      modelKind: info.modelKind,
      vendor: 'comfyui',
      defaultEndpoint: 'http://127.0.0.1:8188',
      recommendedModels: info.detectedModel ? [info.detectedModel] : ['default'],
      tags: ['ComfyUI', info.modelKind === 'video' ? '视频工作流' : '生图工作流'],
      workflow: wf,
      bindings: info.bindings,
    }
  }

  const o = sanitizeJsonClone(raw as Record<string, unknown>)
  const rawName = typeof o.name === 'string' && o.name.trim() ? o.name.trim().slice(0, 64) : (fallbackName?.trim().slice(0, 64) || '')
  if (!rawName) throw new PluginManifestError('插件缺少 name 名称')
  const rawId = typeof o.id === 'string' && o.id.trim() ? slugifyIdentifier(o.id, '') : typeof o.key === 'string' && o.key.trim() ? slugifyIdentifier(o.key, '') : slugifyIdentifier(rawName)
  if (!rawId || !ID_RE.test(rawId)) throw new PluginManifestError('插件 id 必须由小写字母、数字或连字符组成')

  const pluginKind: PluginKind = o.pluginKind === 'comfy-workflow' || o.workflow ? 'comfy-workflow' : 'provider'
  const rawKind = o.modelKind ?? o.kind
  const kindAlias = rawKind === 'text' ? 'llm' : rawKind === 'audio' ? 'tts' : rawKind
  if (!MODEL_KINDS.includes(kindAlias as ModelKind)) {
    throw new PluginManifestError(`modelKind 必须是 ${MODEL_KINDS.join(' / ')} 之一`)
  }
  const modelKind = kindAlias as ModelKind
  const description = typeof o.description === 'string' && o.description.trim() ? o.description.trim().slice(0, 600) : `${rawName} 扩展插件`
  const defaultEndpoint = typeof o.defaultEndpoint === 'string' ? o.defaultEndpoint.trim() : ''
  if (defaultEndpoint && !/^https?:\/\//i.test(defaultEndpoint)) {
    throw new PluginManifestError('defaultEndpoint 必须以 http:// 或 https:// 开头')
  }
  const recommendedModels = Array.isArray(o.recommendedModels)
    ? o.recommendedModels.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim()).slice(0, 24)
    : ['default']
  const tags = Array.isArray(o.tags)
    ? o.tags.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim().slice(0, 24)).slice(0, 10)
    : []

  const base: HzcPluginManifest = {
    format: PLUGIN_FORMAT,
    version: PLUGIN_VERSION,
    id: rawId,
    name: rawName,
    description,
    pluginKind,
    modelKind,
    vendor: typeof o.vendor === 'string' && o.vendor.trim() ? o.vendor.trim().slice(0, 40) : undefined,
    author: typeof o.author === 'string' && o.author.trim() ? o.author.trim().slice(0, 60) : undefined,
    license: typeof o.license === 'string' && o.license.trim() ? o.license.trim().slice(0, 40) : undefined,
    homepage: typeof o.homepage === 'string' && /^https?:\/\//i.test(o.homepage) ? o.homepage.trim() : undefined,
    defaultEndpoint: defaultEndpoint || (pluginKind === 'comfy-workflow' ? 'http://127.0.0.1:8188' : ''),
    recommendedModels: recommendedModels.length ? recommendedModels : ['default'],
    tags,
  }

  if (pluginKind === 'comfy-workflow') {
    if (!isComfyApiWorkflow(o.workflow)) {
      throw new PluginManifestError('comfy-workflow 插件必须包含合法的 ComfyUI API 格式 workflow 对象')
    }
    const wf = o.workflow as unknown as Record<string, Record<string, unknown>>
    const info = inspectComfyWorkflow(wf)
    return {
      ...base,
      workflow: wf,
      bindings: o.bindings && typeof o.bindings === 'object' ? { ...info.bindings, ...(o.bindings as ComfyWorkflowBindings) } : info.bindings,
    }
  }

  // Provider declarative plugin validation
  const mode = o.mode === 'async' ? 'async' : 'sync'
  const authObj = (o.auth && typeof o.auth === 'object' ? o.auth : { type: 'bearer' }) as Record<string, unknown>
  const authType = authObj.type === 'header' || authObj.type === 'query' || authObj.type === 'none' ? authObj.type : 'bearer'
  if ((authType === 'header' || authType === 'query') && (typeof authObj.name !== 'string' || !authObj.name.trim())) {
    throw new PluginManifestError(`auth.type 为 ${authType} 时必须提供 auth.name`)
  }
  const sub = o.submit as Record<string, unknown> | undefined
  if (!sub || typeof sub !== 'object' || typeof sub.path !== 'string' || (!sub.path.startsWith('/') && !sub.path.startsWith('{{'))) {
    throw new PluginManifestError('provider 插件必须提供以 / 或 {{变量}} 开头的 submit.path')
  }
  if (!sub.body || typeof sub.body !== 'object' || Array.isArray(sub.body)) {
    throw new PluginManifestError('provider 插件必须提供 submit.body JSON 模板对象')
  }

  if (mode === 'async') {
    const p = o.poll as Record<string, unknown> | undefined
    if (!p || typeof p !== 'object' || typeof p.path !== 'string' || (!p.path.startsWith('/') && !p.path.startsWith('{{')) || typeof p.statePath !== 'string') {
      throw new PluginManifestError('异步 provider 插件必须提供 poll.path 与 poll.statePath')
    }
  }

  return {
    ...base,
    mode,
    auth: {
      type: authType,
      name: typeof authObj.name === 'string' ? authObj.name.trim() : undefined,
      prefix: typeof authObj.prefix === 'string' ? authObj.prefix : undefined,
    },
    submit: {
      method: sub.method === 'PUT' ? 'PUT' : 'POST',
      path: sub.path,
      headers: sub.headers && typeof sub.headers === 'object' ? (sub.headers as Record<string, string>) : undefined,
      body: sub.body as Record<string, unknown>,
      responseType: sub.responseType === 'binary' ? 'binary' : 'json',
    },
    response: o.response && typeof o.response === 'object' ? (o.response as PluginResponseSpec) : undefined,
    poll: o.poll && typeof o.poll === 'object' ? (o.poll as PluginPollSpec) : undefined,
    cancel: o.cancel && typeof o.cancel === 'object' ? (o.cancel as PluginCancelSpec) : undefined,
    test: o.test && typeof o.test === 'object' ? (o.test as PluginTestSpec) : undefined,
  }
}

/** Pure, safe template renderer with ZERO eval. */
export function renderPluginTemplate(template: unknown, vars: Record<string, unknown>): unknown {
  if (typeof template === 'string') {
    const exact = /^\{\{\s*([a-zA-Z0-9_]+)\s*\}\}$/.exec(template)
    if (exact) return vars[exact[1]!]
    if (!template.includes('{{')) return template
    let missingRequired = false
    const replaced = template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, key: string) => {
      const v = vars[key]
      if (v === undefined || v === null || v === '') {
        missingRequired = true
        return ''
      }
      return String(v)
    })
    return missingRequired && replaced.trim() === '' ? undefined : replaced
  }
  if (Array.isArray(template)) {
    return template.map((item) => renderPluginTemplate(item, vars)).filter((item) => item !== undefined)
  }
  if (template && typeof template === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(template as Record<string, unknown>)) {
      if (FORBIDDEN_KEYS.has(k)) continue
      const rendered = renderPluginTemplate(v, vars)
      if (rendered !== undefined) out[k] = rendered
    }
    return out
  }
  return template
}

/** Read values from a JSON object via dot-separated path with `*` array wildcard support. */
export function readByPath(target: unknown, path: string | undefined): unknown[] {
  if (!path || target === undefined || target === null) return []
  const parts = path.split('.').filter(Boolean)
  let current: unknown[] = [target]
  for (const seg of parts) {
    if (FORBIDDEN_KEYS.has(seg)) return []
    const next: unknown[] = []
    for (const item of current) {
      if (item === null || item === undefined) continue
      if (seg === '*' && Array.isArray(item)) {
        next.push(...item)
      } else if (Array.isArray(item) && /^\d+$/.test(seg)) {
        const v = item[Number(seg)]
        if (v !== undefined) next.push(v)
      } else if (typeof item === 'object' && seg in (item as Record<string, unknown>)) {
        const v = (item as Record<string, unknown>)[seg]
        if (v !== undefined) next.push(v)
      }
    }
    current = next
    if (!current.length) break
  }
  return current
}

/** Build a ready-to-save ModelProfileInput from an installed plugin. */
export function profileInputFromPlugin(plugin: Pick<HzcPluginManifest, 'id' | 'name' | 'pluginKind' | 'modelKind' | 'defaultEndpoint' | 'recommendedModels'>): ModelProfileInput {
  return {
    name: plugin.name,
    kind: plugin.modelKind,
    adapter: plugin.pluginKind === 'comfy-workflow' ? 'comfyui' : 'custom-http',
    endpoint: plugin.defaultEndpoint,
    model: plugin.recommendedModels[0] ?? 'default',
    defaults: { _plugin: plugin.id },
  }
}

/** Built-in out-of-the-box Provider & ComfyUI Workflow Plugins. */
export const BUILTIN_PLUGINS: readonly HzcPluginManifest[] = [
  {
    format: PLUGIN_FORMAT,
    version: PLUGIN_VERSION,
    id: 'vidu-video',
    name: '生数 Vidu 视频协议插件',
    description: '接入生数科技 Vidu 官方异步视频接口（支持文生视频、首帧图生视频与多参考图一致性生视频，如 viduq1 / vidu2.0）。',
    pluginKind: 'provider',
    modelKind: 'video',
    vendor: 'vidu',
    author: 'Haizhu Studio',
    license: 'MIT',
    homepage: 'https://platform.vidu.cn',
    defaultEndpoint: 'https://api.vidu.cn/ent/v2',
    recommendedModels: ['viduq1', 'vidu2.0', 'vidu1.5'],
    tags: ['国内视频', '多参考图', '漫剧常用'],
    auth: { type: 'header', name: 'Authorization', prefix: 'Token ' },
    mode: 'async',
    submit: {
      method: 'POST',
      path: '{{vidu_path}}',
      body: {
        model: '{{model}}',
        prompt: '{{prompt}}',
        images: '{{vidu_images}}',
        duration: '{{duration}}',
        aspect_ratio: '{{aspect}}',
        resolution: '{{resolution}}',
      },
    },
    response: {
      taskIdPath: 'task_id',
    },
    poll: {
      method: 'GET',
      path: '/tasks/{{task_id}}/creations',
      statePath: 'state',
      successStates: ['success', 'succeeded', 'completed'],
      failStates: ['failed', 'error', 'cancelled'],
      outputPaths: ['creations.*.url', 'creations.*.video_url'],
      errorPath: 'err_code',
    },
    cancel: {
      method: 'POST',
      path: '/tasks/{{task_id}}/cancel',
    },
    test: {
      path: '/tasks/0/creations',
      acceptNotFound: true,
    },
  },
  {
    format: PLUGIN_FORMAT,
    version: PLUGIN_VERSION,
    id: 'gemini-native-image',
    name: 'Google Gemini 原生生图与局部改图插件',
    description: '直连 Gemini Native generateContent 多模态生图接口（支持携带多张参考图或标注草图进行高保真局部重绘与角色一致性生图）。',
    pluginKind: 'provider',
    modelKind: 'image',
    vendor: 'google',
    author: 'Haizhu Studio',
    license: 'MIT',
    homepage: 'https://aistudio.google.com/apikey',
    defaultEndpoint: 'https://generativelanguage.googleapis.com/v1beta',
    recommendedModels: ['gemini-2.5-flash-image-preview', 'gemini-2.0-flash-preview-image-generation'],
    tags: ['原生多模态', '标注改图', '多图融合'],
    auth: { type: 'query', name: 'key' },
    mode: 'sync',
    submit: {
      method: 'POST',
      path: '/models/{{model}}:generateContent',
      body: {
        contents: [{ role: 'user', parts: '{{gemini_parts}}' }],
        generationConfig: { responseModalities: ['TEXT', 'IMAGE'] },
      },
    },
    response: {
      b64Paths: ['candidates.*.content.parts.*.inlineData.data'],
      b64Mime: 'image/png',
    },
    test: {
      path: '/models',
      modelsPath: 'models.*.name',
    },
  },
  {
    format: PLUGIN_FORMAT,
    version: PLUGIN_VERSION,
    id: 'veo-gemini-video',
    name: 'Google Veo 视频生成协议插件',
    description: '通过 Gemini API predictLongRunning 异步协议调用 Google Veo 2 / Veo 3 电影级视频生成模型。',
    pluginKind: 'provider',
    modelKind: 'video',
    vendor: 'google',
    author: 'Haizhu Studio',
    license: 'MIT',
    homepage: 'https://aistudio.google.com/apikey',
    defaultEndpoint: 'https://generativelanguage.googleapis.com/v1beta',
    recommendedModels: ['veo-3.0-generate-preview', 'veo-2.0-generate-001'],
    tags: ['海外视频', '电影质感', '原生音效'],
    auth: { type: 'query', name: 'key' },
    mode: 'async',
    submit: {
      method: 'POST',
      path: '/models/{{model}}:predictLongRunning',
      body: {
        instances: [{ prompt: '{{prompt}}' }],
        parameters: { aspectRatio: '{{aspect}}', durationSeconds: '{{duration}}' },
      },
    },
    response: {
      taskIdPath: 'name',
    },
    poll: {
      method: 'GET',
      path: '/{{task_id}}',
      statePath: 'done',
      successStates: ['true'],
      failStates: ['error'],
      outputPaths: [
        'response.generateVideoResponse.generatedSamples.*.video.uri',
        'response.videos.*.uri',
      ],
      errorPath: 'error.message',
    },
    test: {
      path: '/models',
      modelsPath: 'models.*.name',
    },
  },
  {
    format: PLUGIN_FORMAT,
    version: PLUGIN_VERSION,
    id: 'suno-music-bgm',
    name: 'Suno AI 短剧配乐与主题曲插件',
    description: '兼容主流 Suno API / NewAPI 网关的异步音乐生成插件（在画布语音/音频节点输入曲风或歌词即可生成成片 BGM 音轨）。',
    pluginKind: 'provider',
    modelKind: 'tts',
    vendor: 'suno',
    author: 'Haizhu Studio',
    license: 'MIT',
    defaultEndpoint: 'https://api.openai-proxy.example',
    recommendedModels: ['chirp-v4', 'chirp-v3-5'],
    tags: ['短剧配乐', 'BGM生成', 'NewAPI兼容'],
    auth: { type: 'bearer' },
    mode: 'async',
    submit: {
      method: 'POST',
      path: '/suno/submit/music',
      body: {
        prompt: '{{prompt}}',
        mv: '{{model}}',
        make_instrumental: false,
      },
    },
    response: {
      taskIdPath: 'data',
    },
    poll: {
      method: 'GET',
      path: '/suno/fetch/{{task_id}}',
      statePath: 'data.status',
      successStates: ['SUCCESS', 'COMPLETE', 'COMPLETED'],
      failStates: ['FAILURE', 'FAILED', 'ERROR'],
      outputPaths: ['data.data.*.audio_url', 'data.*.audio_url'],
      errorPath: 'data.fail_reason',
    },
    test: {
      path: '/v1/models',
      acceptNotFound: true,
    },
  },
  {
    format: PLUGIN_FORMAT,
    version: PLUGIN_VERSION,
    id: 'fish-audio-tts',
    name: 'Fish Audio 角色高表现力配音插件',
    description: '接入 Fish Audio（fish-speech）高情感动漫与短剧角色 TTS 接口；在节点「音色」栏填写 reference_id 即可绑定角色声线。',
    pluginKind: 'provider',
    modelKind: 'tts',
    vendor: 'fish-audio',
    author: 'Haizhu Studio',
    license: 'MIT',
    homepage: 'https://fish.audio',
    defaultEndpoint: 'https://api.fish.audio/v1',
    recommendedModels: ['speech-1.6', 'speech-1.5'],
    tags: ['角色配音', '漫剧声优', '情感语音'],
    auth: { type: 'bearer' },
    mode: 'sync',
    submit: {
      method: 'POST',
      path: '/tts',
      headers: { model: '{{model}}' },
      body: {
        text: '{{prompt}}',
        reference_id: '{{voice}}',
        format: 'mp3',
      },
      responseType: 'binary',
    },
    response: {
      audioMime: 'audio/mpeg',
    },
    test: {
      path: '/wallet/self/api-credit',
      acceptNotFound: true,
    },
  },
  {
    format: PLUGIN_FORMAT,
    version: PLUGIN_VERSION,
    id: 'comfyui-sdxl-flux-image',
    name: 'ComfyUI 本机通用生图工作流插件',
    description: '免配置直连本机或局域网 ComfyUI（8188 端口），支持 SDXL / SD-Turbo /SD1.5 文生图与参考图重绘（自动检测已安装 Checkpoint 模型）。',
    pluginKind: 'comfy-workflow',
    modelKind: 'image',
    vendor: 'comfyui',
    author: 'Haizhu Studio',
    license: 'MIT',
    homepage: 'https://github.com/comfyanonymous/ComfyUI',
    defaultEndpoint: 'http://127.0.0.1:8188',
    recommendedModels: ['sd_xl_turbo_1.0_fp16.safetensors', 'v1-5-pruned-emaonly.safetensors'],
    tags: ['本机算力', '零API费', 'ComfyUI'],
    workflow: {
      '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: '{{model}}' } },
      '2': { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}', clip: ['1', 1] }, _meta: { title: 'Positive Prompt' } },
      '3': { class_type: 'CLIPTextEncode', inputs: { text: '{{negative_prompt}}', clip: ['1', 1] }, _meta: { title: 'Negative Prompt' } },
      '4': { class_type: 'EmptyLatentImage', inputs: { width: '{{width}}', height: '{{height}}', batch_size: 1 } },
      '5': {
        class_type: 'KSampler',
        inputs: {
          seed: '{{seed}}',
          steps: 20,
          cfg: 7,
          sampler_name: 'euler',
          scheduler: 'normal',
          denoise: 1,
          model: ['1', 0],
          positive: ['2', 0],
          negative: ['3', 0],
          latent_image: ['4', 0],
        },
      },
      '6': { class_type: 'VAEDecode', inputs: { samples: ['5', 0], vae: ['1', 2] } },
      '7': { class_type: 'SaveImage', inputs: { filename_prefix: 'HaizhuCanvas', images: ['6', 0] } },
    },
    bindings: {
      modelNode: '1',
      modelField: 'ckpt_name',
      promptNode: '2',
      negativeNode: '3',
      latentNode: '4',
      samplerNode: '5',
    },
  },
  {
    format: PLUGIN_FORMAT,
    version: PLUGIN_VERSION,
    id: 'comfyui-ltx-wan-video',
    name: 'ComfyUI 本机图生视频工作流插件',
    description: '连接本机或远端算力机 ComfyUI 运行开源视频生成工作流（支持自动上传首帧图、队列进度追踪与中断取消；可导入自定义 API JSON 替换）。',
    pluginKind: 'comfy-workflow',
    modelKind: 'video',
    vendor: 'comfyui',
    author: 'Haizhu Studio',
    license: 'MIT',
    homepage: 'https://github.com/comfyanonymous/ComfyUI',
    defaultEndpoint: 'http://127.0.0.1:8188',
    recommendedModels: ['ltx-video-2b-v0.9.5.safetensors', 'svd_xt_1_1.safetensors'],
    tags: ['本机视频', '图生视频', 'ComfyUI'],
    workflow: {
      '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: '{{model}}' } },
      '2': { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}', clip: ['1', 1] }, _meta: { title: 'Positive Prompt' } },
      '3': { class_type: 'CLIPTextEncode', inputs: { text: '{{negative_prompt}}', clip: ['1', 1] }, _meta: { title: 'Negative Prompt' } },
      '4': { class_type: 'EmptyLatentImage', inputs: { width: '{{width}}', height: '{{height}}', batch_size: '{{frames}}' } },
      '5': {
        class_type: 'KSampler',
        inputs: {
          seed: '{{seed}}',
          steps: 20,
          cfg: 6,
          sampler_name: 'euler',
          scheduler: 'normal',
          denoise: 1,
          model: ['1', 0],
          positive: ['2', 0],
          negative: ['3', 0],
          latent_image: ['4', 0],
        },
      },
      '6': { class_type: 'VAEDecode', inputs: { samples: ['5', 0], vae: ['1', 2] } },
      '7': { class_type: 'SaveAnimatedWEBP', inputs: { filename_prefix: 'HaizhuVideo', fps: 16, lossless: false, quality: 88, method: 'default', images: ['6', 0] } },
    },
    bindings: {
      modelNode: '1',
      modelField: 'ckpt_name',
      promptNode: '2',
      negativeNode: '3',
      latentNode: '4',
      samplerNode: '5',
    },
  },
]
