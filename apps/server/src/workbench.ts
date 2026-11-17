import { createHash, randomUUID } from 'node:crypto'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import {
  ASPECT_RATIOS,
  EMPTY_GRAPH,
  MAX_SUBJECT_IMAGES,
  subjectsOf,
  variationCount,
  workbenchToCanvasGraph,
  type GraphNode,
  type PortValue,
  type ProjectGraph,
  type SubjectImage,
} from '@hzc/core'
import type { AssetStore } from './assets'
import type { PackStore } from './assetPacks'
import type { Store } from './db'
import type { EngineBillingHooks, ProfileCatalog } from './engine'
import { handlerFor, NodeError, type HandlerCtx } from './handlers'
import { ProviderError } from './providers'
import { SecretError } from './secrets'
import type { SkillStore } from './skills'
import type { PluginStore } from './plugins'
import { hubFor } from './agent'

export interface WorkbenchWorkspace {
  store: Store
  assets: AssetStore
  skills: SkillStore
  packs: PackStore
  plugins?: PluginStore
}

export interface WorkbenchRoutesOptions {
  ws: (req: FastifyRequest) => WorkbenchWorkspace
  profileCatalog?: (req: FastifyRequest) => ProfileCatalog
  billing?: (req: FastifyRequest) => EngineBillingHooks | undefined
  chatAdapter?: HandlerCtx['chatAdapter']
  pollDelays?: number[]
  onRun?: (req: FastifyRequest) => void
}

const activeControllers = new Map<string, AbortController>()

export function installWorkbenchRoutes(app: FastifyInstance, opts: WorkbenchRoutesOptions) {
  app.get<{ Querystring: { kind?: string; limit?: string } }>('/api/workbench/items', async (req) => {
    const w = opts.ws(req)
    const kind = req.query.kind === 'image' || req.query.kind === 'video' ? req.query.kind : undefined
    const limit = Number(req.query.limit ?? 60) || 60
    return { items: w.store.listWorkbenchItems(kind, limit) }
  })

  app.get<{ Params: { id: string } }>('/api/workbench/items/:id', async (req, reply) => {
    const item = opts.ws(req).store.getWorkbenchItem(req.params.id)
    return item ?? reply.code(404).send({ error: 'not found' })
  })

  app.post<{
    Body: {
      kind?: unknown
      mode?: unknown
      profileId?: unknown
      prompt?: unknown
      negativePrompt?: unknown
      params?: unknown
      firstFrameAssetId?: unknown
      lastFrameAssetId?: unknown
      referenceAssetIds?: unknown
      projectId?: unknown
    }
  }>('/api/workbench/generate', async (req, reply) => {
    const w = opts.ws(req)
    const b = req.body ?? {}
    const kind = b.kind === 'video' ? 'video' : b.kind === 'image' ? 'image' : undefined
    if (!kind) return reply.code(400).send({ error: 'kind 必须是 image 或 video' })

    const mode: 'text' | 'refs' | 'first-last' =
      b.mode === 'first-last' && kind === 'video' ? 'first-last' : b.mode === 'refs' ? 'refs' : 'text'

    const prompt = typeof b.prompt === 'string' ? b.prompt.trim().slice(0, 8000) : ''
    if (!prompt) return reply.code(400).send({ error: '请先输入创作提示词' })
    const negativePrompt = typeof b.negativePrompt === 'string' && b.negativePrompt.trim()
      ? b.negativePrompt.trim().slice(0, 2000)
      : undefined

    const catalog: ProfileCatalog = opts.profileCatalog ? opts.profileCatalog(req) : w.store
    const profileId = typeof b.profileId === 'string' ? b.profileId.trim() : ''
    const profile = profileId ? catalog.getProfile(profileId) : undefined
    if (!profile) return reply.code(400).send({ error: `请先选择一个可用的${kind === 'image' ? '生图' : '视频'}模型` })
    if (profile.kind !== kind) return reply.code(400).send({ error: `所选模型不是${kind === 'image' ? '图片' : '视频'}生成模型` })

    const rawParams = b.params && typeof b.params === 'object' && !Array.isArray(b.params) ? (b.params as Record<string, unknown>) : {}
    const count = variationCount(rawParams.count)
    const aspect = typeof rawParams.aspect_ratio === 'string' && (ASPECT_RATIOS as readonly string[]).includes(rawParams.aspect_ratio)
      ? rawParams.aspect_ratio
      : '16:9'
    const params: Record<string, unknown> = {
      aspect_ratio: aspect,
      count,
      ...(kind === 'video' && typeof rawParams.duration === 'number' && Number.isFinite(rawParams.duration) ? { duration: Math.max(1, Math.min(60, Math.round(rawParams.duration))) } : {}),
      ...(kind === 'video' && typeof rawParams.resolution === 'string' && rawParams.resolution ? { resolution: rawParams.resolution.slice(0, 16) } : {}),
      ...(kind === 'video' && (typeof rawParams.audio === 'boolean' || typeof rawParams.generate_audio === 'boolean') ? { audio: typeof rawParams.audio === 'boolean' ? rawParams.audio : rawParams.generate_audio } : {}),
      ...(negativePrompt ? { negative: negativePrompt } : {}),
    }

    const resolveImageRef = (rawId: unknown, roleLabel: string) => {
      if (typeof rawId !== 'string' || !rawId.trim()) return undefined
      const a = w.assets.get(rawId.trim())
      if (!a) throw new NodeError(`找不到${roleLabel}素材（可能已被删除）`)
      if (!a.mime.startsWith('image/')) throw new NodeError(`${roleLabel}必须是图片文件`)
      return { assetId: a.id, mime: a.mime, name: a.name }
    }

    let firstFrame: { assetId: string; mime: string; name?: string } | undefined
    let lastFrame: { assetId: string; mime: string; name?: string } | undefined
    let references: { assetId: string; mime: string; name?: string }[] = []
    try {
      if (kind === 'video' && mode === 'first-last') {
        firstFrame = resolveImageRef(b.firstFrameAssetId, '首帧')
        lastFrame = resolveImageRef(b.lastFrameAssetId, '尾帧')
        if (!firstFrame && !lastFrame) return reply.code(400).send({ error: '首尾帧模式下请至少上传首帧或尾帧图片' })
      }
      if (Array.isArray(b.referenceAssetIds)) {
        references = b.referenceAssetIds
          .slice(0, 9)
          .map((id, i) => resolveImageRef(id, `参考图 ${i + 1}`))
          .filter((x): x is NonNullable<typeof x> => !!x)
      }
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message })
    }

    // Build subject context from the open project + installed/preset Asset Packs when @mentions appear
    const subjectNodes: GraphNode[] = []
    if (prompt.includes('@')) {
      const proj = typeof b.projectId === 'string' ? w.store.getProject(b.projectId) : undefined
      const seenHandles = new Set<string>()
      if (proj) {
        for (const n of proj.graph.nodes) {
          if (n.type === 'subject') {
            subjectNodes.push(n)
          }
        }
        for (const s of subjectsOf(proj.graph)) seenHandles.add(s.name)
      }
      for (const summary of w.packs.list()) {
        const detail = w.packs.get(summary.id)
        if (!detail) continue
        for (const sub of detail.subjects) {
          if (seenHandles.has(sub.name) || !prompt.includes(`@${sub.name}`)) continue
          seenHandles.add(sub.name)
          const imgs: SubjectImage[] = []
          for (const [idx, f] of sub.files.slice(0, MAX_SUBJECT_IMAGES).entries()) {
            const bytes = w.packs.readFile(detail.id, f.file)
            if (bytes) {
              const stored = w.assets.put(bytes.data, bytes.mime, `${sub.name}-参考图${idx + 1}`)
              imgs.push({ assetId: stored.id, mime: stored.mime })
            }
          }
          subjectNodes.push({
            id: `pack_sub_${seenHandles.size}`,
            type: 'subject',
            position: { x: 0, y: 0 },
            data: {
              label: `@${sub.name}`,
              text: sub.description,
              params: { name: sub.name, kind: sub.kind, images: imgs },
            },
          })
        }
      }
    }

    const itemId = randomUUID()
    const nodeType = kind === 'image' ? 'image-gen' : 'video-gen'
    const billing = opts.billing?.(req)
    const billCtx = {
      runId: `wb_${itemId}`,
      projectId: '_workbench',
      nodeId: `wb_node_${itemId}`,
      nodeType,
      profile,
      count,
    }

    let hold: unknown
    if (billing?.beforeCall) {
      try {
        hold = billing.beforeCall(billCtx)
      } catch (e) {
        return reply.code(402).send({ error: (e as Error).message })
      }
    }

    const estimatedCost = profile.cost
      ? { amount: Math.round(profile.cost.amount * count * 10000) / 10000, currency: profile.cost.currency }
      : null

    const item = w.store.createWorkbenchItem({
      id: itemId,
      kind,
      mode,
      status: 'running',
      prompt,
      negativePrompt,
      profileId: profile.id,
      profileName: profile.name,
      params,
      refs: {
        ...(firstFrame ? { firstFrame } : {}),
        ...(lastFrame ? { lastFrame } : {}),
        ...(references.length ? { references } : {}),
      },
      outputs: [],
      cost: estimatedCost,
    })

    try { opts.onRun?.(req) } catch { /* ignore */ }
    hubFor(w.store).emit({ kind: 'workbench', itemId: item.id })

    const ctrl = new AbortController()
    activeControllers.set(item.id, ctrl)

    // Run provider call asynchronously so the Workbench UI stays non-blocking and responsive
    queueMicrotask(() => {
      void (async () => {
        try {
          const inputs: Record<string, PortValue[]> = {}
          if (firstFrame) inputs.first = [{ type: 'image', assetId: firstFrame.assetId, mime: firstFrame.mime }]
          if (lastFrame) inputs.last = [{ type: 'image', assetId: lastFrame.assetId, mime: lastFrame.mime }]
          if (references.length) {
            inputs.ref = references.map((r) => ({ type: 'image' as const, assetId: r.assetId, mime: r.mime }))
          }
          const synthNode: GraphNode = {
            id: billCtx.nodeId,
            type: nodeType,
            position: { x: 0, y: 0 },
            data: { text: prompt, profileId: profile.id, params },
          }
          const synthGraph: ProjectGraph = { version: 1, nodes: [...subjectNodes, synthNode], edges: [] }
          const cacheKey = createHash('sha256').update(JSON.stringify({ itemId, prompt, params, profileId: profile.id })).digest('hex')
          let apiKey: string | undefined
          try { apiKey = catalog.getApiKey(profile.id) } catch (e) { throw new SecretError((e as Error).message) }

          const res = await handlerFor(nodeType)({
            node: synthNode,
            inputs,
            profile,
            apiKey,
            assets: w.assets,
            signal: ctrl.signal,
            chatAdapter: opts.chatAdapter,
            skills: w.skills,
            plugins: w.plugins,
            graph: synthGraph,
            job: {
              store: w.store,
              projectId: '_workbench',
              nodeId: synthNode.id,
              cacheKey,
              force: true,
              report: () => undefined,
              pollDelays: opts.pollDelays,
            },
          })
          const mediaOuts = (res.out ?? [])
            .filter((v): v is Extract<PortValue, { type: 'image' | 'video' }> => v.type === 'image' || v.type === 'video')
            .map((v) => ({ assetId: v.assetId, mime: v.mime }))

          billing?.afterCall?.({ ...billCtx, ok: true, hold })
          w.store.updateWorkbenchItem(item.id, { status: 'done', outputs: mediaOuts, error: null })
        } catch (e) {
          try { billing?.afterCall?.({ ...billCtx, ok: false, hold }) } catch { /* never mask */ }
          if (ctrl.signal.aborted) {
            w.store.updateWorkbenchItem(item.id, { status: 'cancelled', error: '已取消', cost: null })
          } else {
            const known = e instanceof NodeError || e instanceof ProviderError || e instanceof SecretError
            const msg = known ? (e as Error).message : `生成失败：${(e as Error).message}`
            w.store.updateWorkbenchItem(item.id, { status: 'error', error: msg, cost: null })
          }
        } finally {
          activeControllers.delete(item.id)
          hubFor(w.store).emit({ kind: 'workbench', itemId: item.id })
        }
      })()
    })

    return reply.code(202).send({ item })
  })

  app.post<{ Params: { id: string } }>('/api/workbench/items/:id/cancel', async (req, reply) => {
    const w = opts.ws(req)
    const item = w.store.getWorkbenchItem(req.params.id)
    if (!item) return reply.code(404).send({ error: 'not found' })
    const ctrl = activeControllers.get(item.id)
    if (ctrl) ctrl.abort()
    else if (item.status === 'running') {
      w.store.updateWorkbenchItem(item.id, { status: 'cancelled', error: '已取消', cost: null })
      hubFor(w.store).emit({ kind: 'workbench', itemId: item.id })
    }
    return { ok: true }
  })

  app.delete<{ Params: { id: string } }>('/api/workbench/items/:id', async (req, reply) => {
    const w = opts.ws(req)
    const ctrl = activeControllers.get(req.params.id)
    if (ctrl) ctrl.abort()
    return w.store.deleteWorkbenchItem(req.params.id) ? reply.code(204).send() : reply.code(404).send({ error: 'not found' })
  })

  /** One-click Send to Canvas: materialise a Workbench item onto an existing or newly created Infinite Canvas. */
  app.post<{
    Params: { id: string }
    Body: { projectId?: unknown; newProjectName?: unknown; at?: unknown }
  }>('/api/workbench/items/:id/to-canvas', async (req, reply) => {
    const w = opts.ws(req)
    const item = w.store.getWorkbenchItem(req.params.id)
    if (!item) return reply.code(404).send({ error: '找不到这条工作台记录' })

    let proj = typeof req.body?.projectId === 'string' && req.body.projectId.trim()
      ? w.store.getProject(req.body.projectId.trim())
      : undefined

    if (!proj) {
      const defaultName = typeof req.body?.newProjectName === 'string' && req.body.newProjectName.trim()
        ? req.body.newProjectName.trim().slice(0, 80)
        : `${item.kind === 'image' ? '生图' : '视频'}创作 · ${item.prompt.trim().replace(/\s+/g, ' ').slice(0, 16) || '未命名'}`
      proj = w.store.createProject(defaultName, EMPTY_GRAPH)
      hubFor(w.store).emit({ kind: 'projects' })
    }

    const rawAt = req.body?.at as { x?: unknown; y?: unknown } | undefined
    const at = rawAt && typeof rawAt.x === 'number' && typeof rawAt.y === 'number' && Number.isFinite(rawAt.x) && Number.isFinite(rawAt.y)
      ? { x: rawAt.x, y: rawAt.y }
      : undefined

    let seq = 0
    const placed = workbenchToCanvasGraph(
      proj.graph,
      {
        kind: item.kind,
        prompt: item.prompt,
        negativePrompt: item.negativePrompt,
        profileId: item.profileId,
        params: item.params,
        outputs: item.outputs,
        firstFrame: item.refs.firstFrame,
        lastFrame: item.refs.lastFrame,
        references: item.refs.references,
      },
      at,
      () => `${Date.now().toString(36)}${(++seq).toString(36)}`,
    )

    const saved = w.store.saveProject(proj.id, { graph: placed.graph })!
    if (item.outputs.length > 0) {
      const outPortValues: PortValue[] = item.outputs.map((o) => ({
        type: item.kind,
        assetId: o.assetId,
        mime: o.mime,
      }))
      const outMap = { out: outPortValues }
      const cacheSeed = `workbench:${item.id}`
      w.store.setNodeOutput(proj.id, placed.generatorNodeId, cacheSeed, outMap)
      w.store.addNodeVersion(proj.id, placed.generatorNodeId, cacheSeed, outMap)
    }

    const client = req.headers['x-hzc-client']
    hubFor(w.store).emit({
      kind: 'project',
      projectId: proj.id,
      rev: saved.updatedAt,
      source: typeof client === 'string' ? client.slice(0, 64) : 'workbench',
    })

    return reply.code(201).send({
      projectId: proj.id,
      projectName: saved.name,
      rev: saved.updatedAt,
      generatorNodeId: placed.generatorNodeId,
      outputNodeIds: placed.outputNodeIds,
      addedNodeIds: placed.addedNodeIds,
    })
  })
}
