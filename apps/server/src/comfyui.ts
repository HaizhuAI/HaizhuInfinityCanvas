import { randomInt } from 'node:crypto'
import {
  BUILTIN_PLUGINS,
  inspectComfyWorkflow,
  renderPluginTemplate,
  type ComfyWorkflowBindings,
  type ModelProfile,
} from '@hzc/core'
import type { ConnTestResult } from './conntest'
import { call, fail, type AsyncProvider, type GenRequest, type PollResult } from './generation'
import { checkUrl } from './netguard'
import { resolveProfilePlugin, type PluginStore } from './plugins'
import { ProviderError } from './providers'

export const COMFYUI_DEFAULT = 'http://127.0.0.1:8188'

const IMAGE_DIMS: Record<string, [number, number]> = {
  '1:1': [1024, 1024],
  '16:9': [1216, 832],
  '9:16': [832, 1216],
  '4:3': [1152, 896],
  '3:4': [896, 1152],
  '21:9': [1344, 576],
}

const VIDEO_DIMS: Record<string, [number, number]> = {
  '16:9': [832, 480],
  '9:16': [480, 832],
  '1:1': [640, 640],
  '4:3': [768, 576],
  '3:4': [576, 768],
  '21:9': [896, 384],
}

function comfyBase(profile: Pick<ModelProfile, 'endpoint'>): string {
  return (profile.endpoint || COMFYUI_DEFAULT).trim().replace(/\/+$/, '')
}

function authHeaders(apiKey?: string): Record<string, string> {
  return apiKey ? { authorization: `Bearer ${apiKey}` } : {}
}

function parseDataUri(uri: string): { mime: string; bytes: Buffer; ext: string } {
  const m = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(uri)
  if (!m) throw new ProviderError('ComfyUI 输入参考图必须是有效的 data URI')
  const mime = m[1]!.toLowerCase()
  const bytes = m[2] ? Buffer.from(m[3]!, 'base64') : Buffer.from(decodeURIComponent(m[3]!))
  const ext = (mime.split('/')[1] ?? 'png').replace('jpeg', 'jpg')
  return { mime, bytes, ext }
}

async function uploadImageToComfy(base: string, apiKey: string | undefined, dataUri: string, tag: string, signal: AbortSignal): Promise<string> {
  const { mime, bytes, ext } = parseDataUri(dataUri)
  const form = new FormData()
  form.append('image', new Blob([new Uint8Array(bytes)], { type: mime }), `hzc-${tag}-${Date.now()}.${ext}`)
  form.append('overwrite', 'true')
  const r = await call(`${base}/upload/image`, { method: 'POST', apiKey, headers: authHeaders(apiKey), body: form }, signal, 'paid')
  if (r.status < 200 || r.status >= 300 || !r.json?.name) {
    fail(r.status, r.text)
  }
  const sub = typeof r.json.subfolder === 'string' && r.json.subfolder ? `${r.json.subfolder}/` : ''
  return `${sub}${String(r.json.name)}`
}

function defaultComfyPlugin(want: 'image' | 'video') {
  const id = want === 'video' ? 'comfyui-ltx-wan-video' : 'comfyui-sdxl-flux-image'
  return BUILTIN_PLUGINS.find((p) => p.id === id)!
}

function applyComfyBindings(
  workflow: Record<string, Record<string, unknown>>,
  bindings: ComfyWorkflowBindings,
  vars: {
    model: string
    prompt: string
    negative: string
    width: number
    height: number
    frames: number
    seed: number
    firstImage?: string
    lastImage?: string
  },
): Record<string, Record<string, unknown>> {
  const rendered = renderPluginTemplate(workflow, {
    model: vars.model,
    prompt: vars.prompt,
    negative_prompt: vars.negative,
    width: vars.width,
    height: vars.height,
    frames: vars.frames,
    seed: vars.seed,
    image: vars.firstImage ?? '',
    first_image: vars.firstImage ?? '',
    last_image: vars.lastImage ?? '',
  }) as Record<string, Record<string, unknown>>

  const clone = structuredClone(rendered)
  const nodeInputs = (id?: string) => (id && clone[id] && typeof clone[id]!.inputs === 'object' ? (clone[id]!.inputs as Record<string, unknown>) : undefined)

  const mIn = nodeInputs(bindings.modelNode)
  if (mIn && bindings.modelField && vars.model && vars.model !== 'default') {
    mIn[bindings.modelField] = vars.model
  }
  const pIn = nodeInputs(bindings.promptNode)
  if (pIn && 'text' in pIn) pIn.text = vars.prompt
  const nIn = nodeInputs(bindings.negativeNode)
  if (nIn && 'text' in nIn) nIn.text = vars.negative

  const sIn = nodeInputs(bindings.samplerNode)
  if (sIn) {
    if ('seed' in sIn) sIn.seed = vars.seed
    else if ('noise_seed' in sIn) sIn.noise_seed = vars.seed
  }

  const lIn = nodeInputs(bindings.latentNode)
  if (lIn) {
    if ('width' in lIn) lIn.width = vars.width
    if ('height' in lIn) lIn.height = vars.height
    if ('length' in lIn) lIn.length = vars.frames
  }

  // Inject uploaded reference / first-frame image
  if (vars.firstImage) {
    const imgIn = nodeInputs(bindings.imageNode)
    if (imgIn && 'image' in imgIn) {
      imgIn.image = vars.firstImage
    } else if (bindings.latentNode && clone[bindings.latentNode] && bindings.modelNode && bindings.samplerNode) {
      // Built-in default workflow has EmptyLatentImage at node '4': automatically upgrade to LoadImage + VAEEncode img2img!
      clone._hzc_load_img = {
        class_type: 'LoadImage',
        inputs: { image: vars.firstImage },
      }
      clone[bindings.latentNode] = {
        class_type: 'VAEEncode',
        inputs: {
          pixels: ['_hzc_load_img', 0],
          vae: [bindings.modelNode, 2],
        },
      }
      if (sIn && typeof sIn.denoise === 'number' && sIn.denoise >= 0.99) {
        sIn.denoise = 0.72
      }
    }
  }
  if (vars.lastImage && bindings.lastImageNode) {
    const lastIn = nodeInputs(bindings.lastImageNode)
    if (lastIn && 'image' in lastIn) lastIn.image = vars.lastImage
  }

  return clone
}

export function createComfyProvider(getPlugins?: () => PluginStore | undefined): AsyncProvider {
  return {
    input(profile, r: GenRequest) {
      if (r.want === 'audio') {
        throw new ProviderError('ComfyUI 适配器当前用于图片与视频工作流；语音/配乐请使用 openai-compat 或插件生态里的音频插件')
      }
      const plugin = resolveProfilePlugin(profile, getPlugins?.())
      const wfPlugin = plugin?.pluginKind === 'comfy-workflow' && plugin.workflow ? plugin : defaultComfyPlugin(r.want)
      const workflow = wfPlugin.workflow!
      const bindings = wfPlugin.bindings ?? inspectComfyWorkflow(workflow).bindings
      const dims = (r.want === 'video' ? VIDEO_DIMS[r.aspect ?? '16:9'] : IMAGE_DIMS[r.aspect ?? '1:1']) ?? (r.want === 'video' ? [832, 480] : [1024, 1024])
      const durationSec = r.duration ?? 4
      // 8n + 1 frame count for LTX / Wan / Hunyuan compatibility
      const rawFrames = Math.max(9, Math.round(durationSec * 16))
      const frames = Math.floor((rawFrames - 1) / 8) * 8 + 1
      const seed = typeof r.extra.seed === 'number' && Number.isFinite(r.extra.seed) ? Math.abs(Math.trunc(r.extra.seed)) : randomInt(1, 2_147_483_647)
      const primaryImage = r.first ?? r.images[0] ?? r.softImages?.[0]

      return {
        want: r.want,
        workflow,
        bindings,
        prompt: r.prompt,
        negative: r.negative || 'lowres, blurry, deformed, watermark, text, bad anatomy',
        width: dims[0],
        height: dims[1],
        frames,
        seed,
        firstDataUri: primaryImage,
        lastDataUri: r.last,
        extra: r.extra,
      }
    },

    async submit(profile, apiKey, input, signal) {
      const base = comfyBase(profile)
      const spec = input as {
        workflow: Record<string, Record<string, unknown>>
        bindings: ComfyWorkflowBindings
        prompt: string
        negative: string
        width: number
        height: number
        frames: number
        seed: number
        firstDataUri?: string
        lastDataUri?: string
      }

      let firstImage: string | undefined
      let lastImage: string | undefined
      if (spec.firstDataUri) {
        firstImage = await uploadImageToComfy(base, apiKey, spec.firstDataUri, 'first', signal)
      }
      if (spec.lastDataUri) {
        lastImage = await uploadImageToComfy(base, apiKey, spec.lastDataUri, 'last', signal)
      }

      const graph = applyComfyBindings(spec.workflow, spec.bindings, {
        model: profile.model,
        prompt: spec.prompt,
        negative: spec.negative,
        width: spec.width,
        height: spec.height,
        frames: spec.frames,
        seed: spec.seed,
        firstImage,
        lastImage,
      })

      const r = await call(
        `${base}/prompt`,
        {
          method: 'POST',
          apiKey,
          headers: { 'content-type': 'application/json', ...authHeaders(apiKey) },
          body: JSON.stringify({ prompt: graph, client_id: 'haizhu-infinity-canvas' }),
        },
        signal,
        'paid',
      )
      if (r.status < 200 || r.status >= 300 || !r.json?.prompt_id) {
        const nodeErr = r.json?.node_errors ? ` · 节点错误：${JSON.stringify(r.json.node_errors).slice(0, 260)}` : ''
        fail(r.status, `${r.text}${nodeErr}`)
      }
      return { remoteId: String(r.json.prompt_id) }
    },

    async poll(profile, apiKey, job, signal): Promise<PollResult> {
      const base = comfyBase(profile)
      const headers = authHeaders(apiKey)
      const h = await call(`${base}/history/${encodeURIComponent(job.remoteId)}`, { apiKey, headers }, signal, 'idempotent')
      if (h.status < 200 || h.status >= 300) fail(h.status, h.text)

      const entry = h.json?.[job.remoteId]
      if (entry && typeof entry === 'object') {
        const st = entry.status ?? {}
        if (st.status_str === 'error') {
          const errMsg = Array.isArray(st.messages)
            ? st.messages.find((m: unknown) => Array.isArray(m) && m[0] === 'execution_error')?.[1]?.exception_message
            : undefined
          return { state: 'failed', error: String(errMsg || 'ComfyUI 工作流执行报错') }
        }

        const outputs = (entry.outputs ?? {}) as Record<string, Record<string, unknown>>
        const files: { filename: string; subfolder: string; type: string }[] = []
        for (const nodeOut of Object.values(outputs)) {
          for (const key of ['videos', 'gifs', 'images', 'audio']) {
            const arr = nodeOut?.[key]
            if (!Array.isArray(arr)) continue
            for (const item of arr) {
              if (item && typeof item === 'object' && typeof (item as { filename?: unknown }).filename === 'string') {
                const f = item as { filename: string; subfolder?: string; type?: string }
                files.push({ filename: f.filename, subfolder: f.subfolder ?? '', type: f.type ?? 'output' })
              }
            }
          }
        }

        if (files.length > 0) {
          const urls: string[] = []
          for (const f of files) {
            const viewUrl = `${base}/view?filename=${encodeURIComponent(f.filename)}&subfolder=${encodeURIComponent(f.subfolder)}&type=${encodeURIComponent(f.type)}`
            if (apiKey) {
              // Authenticated ComfyUI tunnel: fetch with header here and convert to data URI so downloadToAsset never needs the token
              await checkUrl(viewUrl)
              const res = await fetch(viewUrl, { headers, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]) })
              if (!res.ok) throw new ProviderError(`读取 ComfyUI 输出文件失败：HTTP ${res.status}`)
              const mime = (res.headers.get('content-type') ?? 'image/png').split(';')[0]!.trim()
              const b64 = Buffer.from(await res.arrayBuffer()).toString('base64')
              urls.push(`data:${mime};base64,${b64}`)
            } else {
              urls.push(viewUrl)
            }
          }
          return { state: 'succeeded', output: { urls } }
        }
        if (st.completed === true) {
          return { state: 'failed', error: 'ComfyUI 工作流已完成，但没有产生可读取的图片或视频输出节点（SaveImage / SaveAnimatedWEBP / VHS_VideoCombine）' }
        }
      }

      // Inspect queue for live position / running status
      try {
        const q = await call(`${base}/queue`, { apiKey, headers }, signal, 'idempotent')
        if (q.status === 200 && q.json) {
          const running = Array.isArray(q.json.queue_running) ? q.json.queue_running : []
          if (running.some((item: unknown) => Array.isArray(item) && String(item[1]) === job.remoteId)) {
            return { state: 'running', progress: 'ComfyUI 正在推理节点…' }
          }
          const pending = Array.isArray(q.json.queue_pending) ? q.json.queue_pending : []
          const idx = pending.findIndex((item: unknown) => Array.isArray(item) && String(item[1]) === job.remoteId)
          if (idx >= 0) {
            return { state: 'queued', progress: `ComfyUI 排队中（第 ${idx + 1} 位）` }
          }
        }
      } catch { /* queue check is advisory */ }

      return { state: 'running' }
    },

    async cancel(profile, apiKey, job) {
      const base = comfyBase(profile)
      const headers = { 'content-type': 'application/json', ...authHeaders(apiKey) }
      await call(`${base}/queue`, { method: 'POST', apiKey, headers, body: JSON.stringify({ delete: [job.remoteId] }) }, AbortSignal.timeout(10_000)).catch(() => undefined)
      await call(`${base}/interrupt`, { method: 'POST', apiKey, headers, body: JSON.stringify({ prompt_id: job.remoteId }) }, AbortSignal.timeout(10_000)).catch(() => undefined)
    },
  }
}

export async function testComfyConnection(endpointIn: string, apiKey?: string, signal?: AbortSignal): Promise<ConnTestResult> {
  const base = (endpointIn || COMFYUI_DEFAULT).trim().replace(/\/+$/, '')
  if (!/^https?:\/\//i.test(base)) return { status: 'error', message: 'ComfyUI 地址必须以 http:// 或 https:// 开头（例如 http://127.0.0.1:8188）' }
  await checkUrl(`${base}/system_stats`)
  const headers = { accept: 'application/json', ...authHeaders(apiKey) }
  const statsRes = await fetch(`${base}/system_stats`, {
    headers,
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000),
  })
  if (statsRes.status === 401 || statsRes.status === 403) {
    return { status: 'error', message: `ComfyUI 拒绝访问（${statsRes.status}）：如启用了网关鉴权请填写 API Key。` }
  }
  if (!statsRes.ok) {
    return { status: 'error', message: `连接 ComfyUI 失败（HTTP ${statsRes.status}）。请确认 ComfyUI 已启动并监听该端口。` }
  }
  const stats = (await statsRes.json().catch(() => ({}))) as { system?: { comfyui_version?: string }; devices?: { name?: string }[] }
  const ver = stats.system?.comfyui_version ? ` v${stats.system.comfyui_version}` : ''
  const gpu = stats.devices?.[0]?.name ? `（${stats.devices[0].name}）` : ''

  const models: string[] = []
  for (const loader of ['CheckpointLoaderSimple', 'UNETLoader']) {
    try {
      const infoRes = await fetch(`${base}/object_info/${loader}`, {
        headers,
        redirect: 'error',
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8_000)]) : AbortSignal.timeout(8_000),
      })
      if (!infoRes.ok) continue
      const info = (await infoRes.json()) as Record<string, { input?: { required?: Record<string, unknown[]> } }>
      const req = info?.[loader]?.input?.required ?? {}
      const list = req.ckpt_name?.[0] ?? req.unet_name?.[0]
      if (Array.isArray(list)) {
        for (const item of list) if (typeof item === 'string' && item && !models.includes(item)) models.push(item)
      }
    } catch { /* optional model discovery */ }
  }

  return {
    status: 'ok',
    message: models.length
      ? `已连接 ComfyUI${ver}${gpu}，检测到 ${models.length} 个本地模型权重。`
      : `已连接 ComfyUI${ver}${gpu}。请在模型 ID 填写工作流所需的模型文件名或保留 default。`,
    models: models.slice(0, 300),
  }
}
