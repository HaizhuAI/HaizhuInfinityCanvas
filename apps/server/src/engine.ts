import { createHash, randomUUID } from 'node:crypto'
import {
  GENERATIVE_TYPES, NODE_TYPE_MAP, ancestorsOf, collectInputs, inputSources, withoutGroups, mentionedSubjects, subjectOf, subjectsOf, topoOrder, variationCount,
  BATCH_PORT, BATCH_TYPE, MAX_BATCH_RUNS, batchContents, batchItemKey, planBatches, splitByItem, tagValues, untagged,
  type BatchItem, type BatchPlan, type BatchRunInfo, type Estimate, type EstimateItem, type GraphEdge, type GraphNode, type NodeOutputs, type NodeRunState, type PortValue, type ProjectGraph, type RunEvent,
} from '@hzc/core'
import type { AssetStore } from './assets'
import type { Store } from './db'
import { handlerFor, NodeError, type HandlerCtx } from './handlers'
import { ProviderError, type ChatTokenUsage } from './providers'
import { SecretError } from './secrets'
import type { SkillStore } from './skills'
import { resolveProfilePlugin, type PluginStore } from './plugins'
import { DEFAULT_DIRECTOR_SKILL } from './handlers'
import type { ModelProfile } from '@hzc/core'

export interface ProfileCatalog {
  getProfile(id: string): ModelProfile | undefined
  getApiKey(id: string): string | undefined
}

export interface EngineCallBillingContext {
  runId: string
  projectId: string
  nodeId: string
  nodeType: string
  profile?: ModelProfile
  count: number
}

export interface EngineBillingHooks {
  /** Called right before a non-cached provider handler runs; throw NodeError to refuse insufficient credits. */
  beforeCall?: (ctx: EngineCallBillingContext) => unknown
  /** Called after the provider handler settles (`ok: false` triggers automatic refund of held credits; `usage` carries LLM/VLM token counts). */
  afterCall?: (ctx: EngineCallBillingContext & { ok: boolean; hold?: unknown; usage?: ChatTokenUsage }) => void
}

type Listener = (e: RunEvent) => void

interface Run {
  id: string
  projectId: string
  events: RunEvent[]
  listeners: Set<Listener>
  ctrl: AbortController
  finished: boolean
}

export interface StartOptions {
  /** run these nodes (and their ancestors); default: whole graph */
  nodeIds?: string[]
  /** ignore the cache for the target nodes */
  force?: boolean
}

export const DEFAULT_MAX_PARALLEL = 4
export const DEFAULT_PER_MODEL = 3
export const MAX_PARALLEL_CAP = 8
const clampInt = (v: unknown, min: number, max: number) => {
  const n = typeof v === 'string' && v.trim() ? Number(v) : v
  return typeof n === 'number' && Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : undefined
}

/** Node types that never call a provider — always recomputed, never "cached" in the UI sense. */
const TRIVIAL = new Set(['text', 'image', 'video', 'audio', 'subject', 'preview', BATCH_TYPE])

/** per item of a node that runs once per batch entry: its outputs (tagged), by item key */
type ItemOutputs = Map<string, NodeOutputs>

/** a batch node's entries as outputs: all of them (tagged), and one per item */
function batchNodeOutputs(node: GraphNode, plan: BatchPlan | undefined): { all: NodeOutputs; items: ItemOutputs } {
  const c = batchContents(node)
  const port = BATCH_PORT[c.kind]
  const items: ItemOutputs = new Map()
  const all: PortValue[] = []
  for (const [i, it] of (plan?.items ?? []).entries()) {
    const entry = c.entries[it.at[node.id]!]!
    const [v] = tagValues([entry.value], { i, label: it.label })
    all.push(v!)
    items.set(batchItemKey(it.at, [node.id]), { [port]: [v!] })
  }
  return { all: { [port]: all }, items }
}

/**
 * The inputs of one item of a batched node: from a batched upstream node its value for this item,
 * from any other its whole output. undefined when an upstream item has no result (it failed).
 */
function collectItemInputs(
  edges: GraphEdge[], nodeId: string, item: BatchItem, plans: Map<string, BatchPlan>,
  outputs: Map<string, NodeOutputs>, itemOuts: Map<string, ItemOutputs>,
): Record<string, PortValue[]> | undefined {
  const res: Record<string, PortValue[]> = {}
  for (const e of edges) {
    if (e.target !== nodeId) continue
    const up = plans.get(e.source)
    let vals: PortValue[] | undefined
    if (up) {
      const o = itemOuts.get(e.source)?.get(batchItemKey(item.at, up.axes))
      if (!o) return undefined
      vals = o[e.sourceHandle] ?? []
    } else vals = outputs.get(e.source)?.[e.sourceHandle] ?? []
    res[e.targetHandle] = [...(res[e.targetHandle] ?? []), ...vals]
  }
  return res
}

/** a node's outputs for one item, tagged with that item */
const tagOutputs = (o: NodeOutputs, tag: { i: number; label: string }): NodeOutputs =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [k, tagValues(v, tag)]))

/** the outputs of several items, one after another */
function combineItems(per: (NodeOutputs | undefined)[]): NodeOutputs {
  const all: NodeOutputs = {}
  for (const o of per) if (o) for (const [k, v] of Object.entries(o)) all[k] = [...(all[k] ?? []), ...v]
  return all
}

const hasValues = (o: NodeOutputs | undefined) => !!o && Object.values(o).some((v) => v.length)

/** a batched node's own cache key: the keys of all its entries, in order */
const nodeKeyOf = (keys: (string | undefined)[]) => createHash('sha256').update(JSON.stringify(['batch', keys])).digest('hex')

const UPSTREAM_ITEM_FAILED = '上游这一条没有成功'

/** a node's params without `batchJoin` (the same object when it has none, so other cache keys don't change) */
function withoutBatchJoin(params: Record<string, unknown> | undefined) {
  if (!params || !('batchJoin' in params)) return params
  const { batchJoin: _join, ...rest } = params
  return rest
}

export const batchOverMessage = (over: NonNullable<BatchPlan['over']>) =>
  `批量展开后${over.runs ? `要运行 ${over.runs} 次` : '运行次数'}，超过单次上限 ${MAX_BATCH_RUNS} 次：减少条目、调低批量节点的「每次最多」，或在这个节点上改用「配对」`

/**
 * Multi-input ports receive values in canvas order (top-to-bottom, then left-to-right), so a column
 * of storyboard rows feeds an Export node in shot order regardless of wiring order. Used by both the
 * run and the estimate so their cache keys agree.
 */
function canvasOrderedEdges(graph: ProjectGraph) {
  const pos = new Map(graph.nodes.map((n) => [n.id, n.position]))
  return [...graph.edges].sort((a, b) => {
    const pa = pos.get(a.source), pb = pos.get(b.source)
    return (pa?.y ?? 0) - (pb?.y ?? 0) || (pa?.x ?? 0) - (pb?.x ?? 0)
  })
}

/** Outputs of trivial nodes computed without side effects (for estimates). undefined = would fail. */
function trivialOutputs(node: GraphNode, inputs: Record<string, NodeOutputs[string]>): NodeOutputs | undefined {
  if (node.type === 'text') return { out: [{ type: 'text', text: node.data.text ?? '' }] }
  if (node.type === BATCH_TYPE) return undefined // batch nodes are simulated with their items (see estimate)
  if (node.type === 'preview') return { in: inputs.in ?? [] }
  if (node.type === 'subject') return { out: (subjectOf(node)?.images ?? []).map((i) => ({ type: 'image' as const, assetId: i.assetId, mime: i.mime })) }
  if (!node.data.assetId || !node.data.mime) return undefined
  return { out: [{ type: node.type as 'image' | 'video' | 'audio', assetId: node.data.assetId, mime: node.data.mime }] }
}

export class Engine {
  private runs = new Map<string, Run>()
  /** one active run per project: starting a new one cancels the previous */
  private active = new Map<string, string>()

  isRunning(projectId: string): boolean { return this.active.has(projectId) }
  setPlugins(plugins: PluginStore) { this.plugins = plugins }
  /** any run in progress (a workspace with one must not be closed) */
  get busy(): boolean { return this.active.size > 0 }

  private chatAdapter?: HandlerCtx['chatAdapter']
  private pollDelays?: number[]
  private skills?: SkillStore
  private plugins?: PluginStore
  private onRun?: () => void
  private profileCatalog?: ProfileCatalog
  private billing?: EngineBillingHooks
  /** provider calls that may be in flight at once, over all models (1 = one node at a time) */
  readonly maxParallel: number

  constructor(
    private store: Store,
    private assets: AssetStore,
    opts: { chatAdapter?: HandlerCtx['chatAdapter']; /** test hook: provider polling schedule */ pollDelays?: number[]; skills?: SkillStore; plugins?: PluginStore; maxParallel?: number; /** usage counting (accounts mode) */ onRun?: () => void; profileCatalog?: ProfileCatalog; billing?: EngineBillingHooks } = {},
  ) {
    this.chatAdapter = opts.chatAdapter
    this.pollDelays = opts.pollDelays
    this.skills = opts.skills
    this.plugins = opts.plugins
    this.onRun = opts.onRun
    this.profileCatalog = opts.profileCatalog
    this.billing = opts.billing
    this.maxParallel = clampInt(opts.maxParallel, 1, MAX_PARALLEL_CAP) ?? DEFAULT_MAX_PARALLEL
  }

  /**
   * How many calls of this node's kind may run at once, and what they share the limit with:
   * - a model profile: `defaults._concurrency` (1–8) when set, else 3;
   * - Ollama: 1 per server address — a local GPU serves one request at a time, and two models
   *   taking turns would keep reloading each other;
   * - nodes without a model (Export: FFmpeg on this computer): one at a time.
   */
  private limitFor(node: GraphNode): { key: string; max: number } {
    const p = node.data.profileId ? (this.profileCatalog ?? this.store).getProfile(node.data.profileId) : undefined
    if (!p) return { key: 'local', max: 1 }
    const own = clampInt(p.defaults?._concurrency, 1, MAX_PARALLEL_CAP)
    if (own) return { key: `p:${p.id}`, max: own }
    if (p.adapter === 'ollama') return { key: `ollama:${(p.endpoint || 'http://127.0.0.1:11434').replace(/\/+$/, '').toLowerCase()}`, max: 1 }
    if (p.adapter === 'comfyui') return { key: `comfyui:${(p.endpoint || 'http://127.0.0.1:8188').replace(/\/+$/, '').toLowerCase()}`, max: 1 }
    return { key: `p:${p.id}`, max: DEFAULT_PER_MODEL }
  }

  /**
   * What a run would do, without calling anything: which provider calls will be reused from cache,
   * which are generative (paid media), and the total of the user-entered per-call prices.
   */
  estimate(projectId: string, fullGraph: ProjectGraph, opts: StartOptions = {}): Estimate {
    const graph = withoutGroups(fullGraph) // group frames never run
    const targets = opts.nodeIds?.length ? new Set(opts.nodeIds) : undefined
    const order = topoOrder(graph, targets ? ancestorsOf(graph, [...targets]) : undefined)
    const sim = new Map<string, NodeOutputs>()
    const simItems = new Map<string, ItemOutputs>() // batched nodes: the items whose result is known
    const plans = planBatches(graph)
    const edges = canvasOrderedEdges(graph)
    const unknown = new Set<string>() // nodes whose output we cannot predict (they will really run)
    const items: EstimateItem[] = []
    for (const nodeId of order) {
      const node = graph.nodes.find((n) => n.id === nodeId)!
      const plan = plans.get(nodeId)
      if (node.type === BATCH_TYPE) {
        const { all, items: per } = batchNodeOutputs(node, plan)
        sim.set(nodeId, all); simItems.set(nodeId, per)
        continue
      }
      // a batched node judges its batched inputs entry by entry (below); other inputs must be known
      const upstreamUnknown = graph.edges.some((e) => e.target === nodeId && unknown.has(e.source) && !(plan && plans.has(e.source)))
      if (TRIVIAL.has(node.type)) {
        const out = trivialOutputs(node, collectInputs(edges, nodeId, sim))
        if (out && !upstreamUnknown) sim.set(nodeId, out); else unknown.add(nodeId)
        continue
      }
      const stored = this.store.getNodeOutput(projectId, nodeId)
      const force = opts.force && (!targets || targets.has(nodeId))
      const profile = node.data.profileId ? (this.profileCatalog ?? this.store).getProfile(node.data.profileId) : undefined
      const count = node.type === 'image-gen' || node.type === 'video-gen' ? variationCount(node.data.params?.count) : 1
      const priced = (runs: number) => profile?.cost ? { amount: Math.round(profile.cost.amount * count * runs * 10000) / 10000, currency: profile.cost.currency } : null
      const base = { nodeId, type: node.type, label: node.data.label ?? NODE_TYPE_MAP[node.type]?.label ?? node.type, profileName: profile?.name, generative: GENERATIVE_TYPES.has(node.type), count }
      if (plan) {
        // runs once per entry: each entry is reused or paid for on its own
        unknown.add(nodeId)
        if (plan.over) { items.push({ ...base, cached: false, cost: null, batch: { items: 0, cached: 0, over: true } }); continue }
        const n = plan.items.length
        const per: (NodeOutputs | undefined)[] = []
        if (!upstreamUnknown) {
          const keys = plan.items.map((it) => { const inp = collectItemInputs(edges, nodeId, it, plans, sim, simItems); return inp && this.cacheKey(graph, nodeId, inp) })
          const whole = !force && keys.every(Boolean) && stored?.cacheKey === nodeKeyOf(keys) ? splitByItem(stored.outputs, n) : undefined
          plan.items.forEach((it, i) => {
            const o = whole ? whole[i] : !force && keys[i] ? this.store.getBatchOutput(projectId, nodeId, keys[i]!) as NodeOutputs | undefined : undefined
            if (hasValues(o)) per[i] = tagOutputs(o!, { i, label: it.label })
          })
        }
        const known = per.filter(Boolean).length
        simItems.set(nodeId, new Map(plan.items.flatMap((it, i) => (per[i] ? [[batchItemKey(it.at, plan.axes), per[i]!] as const] : []))))
        if (n > 0 && known === n) { sim.set(nodeId, combineItems(per)); unknown.delete(nodeId) }
        items.push({ ...base, cached: n > 0 && known === n, cost: priced(n - known), batch: { items: n, cached: known } })
        continue
      }
      const cached = !upstreamUnknown && !force && !!stored && stored.cacheKey === this.cacheKey(graph, nodeId, collectInputs(edges, nodeId, sim))
      if (cached) sim.set(nodeId, stored!.outputs); else unknown.add(nodeId)
      items.push({ ...base, cached, cost: priced(1) })
    }
    const totals: Record<string, number> = {}
    let unpriced = 0
    for (const it of items) {
      if (it.cached) continue
      if (it.cost) totals[it.cost.currency] = Math.round(((totals[it.cost.currency] ?? 0) + it.cost.amount) * 10000) / 10000
      else unpriced++
    }
    return { items, totals, unpriced }
  }

  start(projectId: string, graph: ProjectGraph, opts: StartOptions = {}): string {
    const prev = this.active.get(projectId)
    if (prev) this.cancel(prev)
    const run: Run = { id: randomUUID(), projectId, events: [], listeners: new Set(), ctrl: new AbortController(), finished: false }
    this.runs.set(run.id, run)
    this.active.set(projectId, run.id)
    queueMicrotask(() => void this.execute(run, withoutGroups(graph), opts))
    try { this.onRun?.() } catch { /* counting must never stop a run */ }
    return run.id
  }

  /** stop every run (the workspace is being deleted) */
  cancelAll() { for (const r of this.runs.values()) if (!r.finished) r.ctrl.abort() }

  cancel(runId: string): boolean {
    const r = this.runs.get(runId)
    if (!r || r.finished) return false
    r.ctrl.abort()
    return true
  }

  /** Replays past events, then streams new ones. Returns an unsubscribe function. */
  subscribe(runId: string, fn: Listener): (() => void) | undefined {
    const r = this.runs.get(runId)
    if (!r) return undefined
    for (const e of r.events) fn(e)
    if (r.finished) return () => {}
    r.listeners.add(fn)
    return () => r.listeners.delete(fn)
  }

  isFinished(runId: string) { return this.runs.get(runId)?.finished ?? true }

  /** the run going on in a project, if any */
  activeRun(projectId: string): string | undefined { return this.active.get(projectId) }

  /** a run's project and events so far (agents follow runs by id) */
  runInfo(runId: string): { projectId: string; finished: boolean; events: RunEvent[] } | undefined {
    const r = this.runs.get(runId)
    return r ? { projectId: r.projectId, finished: r.finished, events: r.events } : undefined
  }

  /** resolves when the run finishes (tests / CLI) */
  wait(runId: string): Promise<RunEvent[]> {
    return new Promise((resolve) => {
      const r = this.runs.get(runId)
      if (!r) return resolve([])
      if (r.finished) return resolve(r.events)
      const un = this.subscribe(runId, (e) => { if (e.kind === 'run-end') { un?.(); resolve(r.events) } })
    })
  }

  private emit(run: Run, e: RunEvent) {
    run.events.push(e)
    for (const l of run.listeners) l(e)
  }

  private setNode(run: Run, nodeId: string, state: NodeRunState) {
    this.emit(run, { kind: 'node', runId: run.id, nodeId, state })
  }

  private cacheKey(graph: ProjectGraph, nodeId: string, tagged: Record<string, PortValue[]>): string {
    // which batch entry a value came from never changes what it produces (untagged inputs are kept as they are)
    const inputs = untagged(tagged)
    const n = graph.nodes.find((x) => x.id === nodeId)!
    const p = n.data.profileId ? (this.profileCatalog ?? this.store).getProfile(n.data.profileId) : undefined
    const material = {
      type: n.type,
      ...(n.type === 'video-reverse' || n.type === 'export' ? { cutFormat: 2 } : {}),
      // how batches are combined decides which entries run, never what one entry makes
      data: { text: n.data.text, params: withoutBatchJoin(n.data.params), assetId: n.data.assetId, profileId: n.data.profileId },
      profile: p ? { adapter: p.adapter, endpoint: p.endpoint, model: p.model, defaults: p.defaults, updatedAt: p.updatedAt, plugin: (p.adapter === 'comfyui' || p.adapter === 'custom-http') ? resolveProfilePlugin(p, this.plugins) : undefined } : null,
      // editing a skill's instructions must invalidate cached director results
      skill: n.type === 'director' ? (this.skills?.instructions(String(n.data.params?.skill || DEFAULT_DIRECTOR_SKILL)) ?? null)
        : n.type === 'image-reverse' && n.data.params?.skill ? (this.skills?.instructions(String(n.data.params.skill)) ?? null) : undefined,
      inputs,
      // the subjects its text mentions (@name): editing one must re-run what uses it
      subjects: mentionedSubjects(JSON.stringify([n.data.text ?? '', inputs]), subjectsOf(graph)).map((x) => ({ name: x.name, kind: x.kind, description: x.description, images: x.images })),
    }
    return createHash('sha256').update(JSON.stringify(material)).digest('hex')
  }

  private async execute(run: Run, graph: ProjectGraph, opts: StartOptions) {
    const targets = opts.nodeIds?.length ? new Set(opts.nodeIds) : undefined
    let order: string[]
    try {
      order = topoOrder(graph, targets ? ancestorsOf(graph, [...targets]) : undefined)
    } catch (e) {
      this.emit(run, { kind: 'run-start', runId: run.id, nodeIds: [] })
      return this.finish(run, 'error')
    }
    this.emit(run, { kind: 'run-start', runId: run.id, nodeIds: order })
    for (const id of order) this.setNode(run, id, { status: 'queued' })

    const outputs = new Map<string, NodeOutputs>()
    const itemOuts = new Map<string, ItemOutputs>() // nodes that run once per batch entry: each entry's result
    const plans = planBatches(graph)
    const failed = new Set<string>()
    const edgesInOrder = canvasOrderedEdges(graph)
    let anyError = false

    // Independent nodes run at the same time (a storyboard's shots, the variants of a comparison, the
    // entries of a batch), within limits: `maxParallel` provider calls overall, and a few per model so
    // one provider isn't flooded. A node starts once everything upstream of it has settled; ties go in
    // canvas order.
    const nodeOf = new Map(graph.nodes.map((n) => [n.id, n]))
    const inRun = new Set(order)
    const preds = new Map(order.map((id) => [id, [...new Set(graph.edges.filter((e) => e.target === id && inRun.has(e.source)).map((e) => e.source))]]))
    const pending = new Set(order)
    const settled = new Set<string>()
    const busy = new Map<string, number>() // limit key -> calls in flight
    let slots = 0                          // provider calls in flight (trivial nodes don't count)
    let inFlight = 0

    const errorText = (e: unknown) => {
      const known = e instanceof NodeError || e instanceof ProviderError || e instanceof SecretError
      return known ? (e as Error).message : `内部错误：${(e as Error).message}`
    }

    /** the node's handler (throws) */
    const call = async (node: GraphNode, inputs: Record<string, PortValue[]>, key: string, force: boolean, sources: ReturnType<typeof inputSources> | undefined, report: (p: string) => void) => {
      const catalog = this.profileCatalog ?? this.store
      const profile = node.data.profileId ? catalog.getProfile(node.data.profileId) : undefined
      const count = node.type === 'image-gen' || node.type === 'video-gen' ? variationCount(node.data.params?.count) : 1
      const billCtx: EngineCallBillingContext = { runId: run.id, projectId: run.projectId, nodeId: node.id, nodeType: node.type, profile, count }
      const hold = this.billing?.beforeCall ? this.billing.beforeCall(billCtx) : undefined
      let tokenUsage: ChatTokenUsage | undefined
      const onTokenUsage = (u: ChatTokenUsage) => {
        tokenUsage = {
          promptTokens: (tokenUsage?.promptTokens ?? 0) + u.promptTokens,
          completionTokens: (tokenUsage?.completionTokens ?? 0) + u.completionTokens,
          totalTokens: (tokenUsage?.totalTokens ?? 0) + u.totalTokens,
          ...(u.estimated ? { estimated: true } : {}),
        }
      }
      try {
        const out = await handlerFor(node.type)({
          node, inputs, sources, profile,
          apiKey: profile ? catalog.getApiKey(profile.id) : undefined,
          assets: this.assets, signal: run.ctrl.signal, chatAdapter: this.chatAdapter, skills: this.skills, plugins: this.plugins, graph,
          onTokenUsage,
          job: { store: this.store, projectId: run.projectId, nodeId: node.id, cacheKey: key, force, report, pollDelays: this.pollDelays },
        })
        this.billing?.afterCall?.({ ...billCtx, ok: true, hold, usage: tokenUsage })
        return out
      } catch (err) {
        try { this.billing?.afterCall?.({ ...billCtx, ok: false, hold, usage: tokenUsage }) } catch { /* refund must never mask the provider error */ }
        throw err
      }
    }

    const _unusedOldCall = (node: GraphNode, inputs: Record<string, PortValue[]>, key: string, force: boolean, sources: ReturnType<typeof inputSources> | undefined, report: (p: string) => void) => {
      const profile = node.data.profileId ? (this.profileCatalog ?? this.store).getProfile(node.data.profileId) : undefined
      return handlerFor(node.type)({
        node, inputs, sources, profile,
        apiKey: profile ? this.store.getApiKey(profile.id) : undefined,
        assets: this.assets, signal: run.ctrl.signal, chatAdapter: this.chatAdapter, skills: this.skills, graph,
        job: { store: this.store, projectId: run.projectId, nodeId: node.id, cacheKey: key, force, report, pollDelays: this.pollDelays },
      })
    }

    /** one node from "running" to its final state; never throws */
    const runNode = async (nodeId: string, node: GraphNode, inputs: ReturnType<typeof collectInputs>, key: string, force: boolean, sources: ReturnType<typeof inputSources>) => {
      const startedAt = new Date().toISOString()
      this.setNode(run, nodeId, { status: 'running', startedAt })
      try {
        // provider polling is already rate-limited; only forward changed messages (never drop the latest one)
        let lastProgress = ''
        const report = (progress: string) => {
          if (progress === lastProgress) return
          lastProgress = progress
          this.setNode(run, nodeId, { status: 'running', startedAt, progress })
        }
        const out = await call(node, inputs, key, force, sources, report)
        outputs.set(nodeId, out)
        this.store.setNodeOutput(run.projectId, nodeId, key, out)
        const versions = this.store.addNodeVersion(run.projectId, nodeId, key, out)
        this.setNode(run, nodeId, { status: 'done', outputs: out, startedAt, finishedAt: new Date().toISOString(), versions })
      } catch (e) {
        failed.add(nodeId)
        if (run.ctrl.signal.aborted) { this.setNode(run, nodeId, { status: 'cancelled' }); return }
        anyError = true
        this.setNode(run, nodeId, { status: 'error', error: errorText(e), startedAt, finishedAt: new Date().toISOString() })
      }
    }

    // ---- nodes that run once per batch entry (rc.22): each entry is a provider call of its own,
    // reused from its own cache, and shares the same limits as everything else
    interface Open {
      node: GraphNode; plan: BatchPlan; startedAt: string; force: boolean
      inputs: (Record<string, PortValue[]> | undefined)[]; keys: (string | undefined)[]
      per: (NodeOutputs | undefined)[]; queue: number[]; running: number
      info: BatchRunInfo; upstreamFailed: number; limit: { key: string; max: number }; shown: string
    }
    const open = new Map<string, Open>()
    const infoOf = (b: Open): BatchRunInfo => ({ ...b.info, failed: [...b.info.failed] })
    const showBatch = (nodeId: string, b: Open, now?: string) => {
      const { done, total, cached, failed: bad } = b.info
      const progress = `${done}/${total} 条${cached ? `（复用 ${cached}）` : ''}${bad.length ? ` · ${bad.length} 条失败` : ''}${now ? ` · ${now}` : ''}`
      if (progress === b.shown) return
      b.shown = progress
      this.setNode(run, nodeId, { status: 'running', startedAt: b.startedAt, progress, batch: infoOf(b) })
    }

    /** every entry has settled: the node's result is all of them, in order */
    const finishBatch = (nodeId: string, b: Open) => {
      open.delete(nodeId)
      settled.add(nodeId)
      const finishedAt = new Date().toISOString()
      const n = b.plan.items.length, ok = b.per.filter(Boolean).length
      if (run.ctrl.signal.aborted && ok < n) { failed.add(nodeId); this.setNode(run, nodeId, { status: 'cancelled', batch: infoOf(b) }); return }
      if (!ok) {
        failed.add(nodeId)
        if (n > 0 && b.upstreamFailed === n) { this.setNode(run, nodeId, { status: 'skipped', error: '上游的条目都没有成功', batch: infoOf(b) }); return }
        anyError = true
        const first = b.info.failed.find((f) => f.error !== UPSTREAM_ITEM_FAILED) ?? b.info.failed[0]
        const error = !first ? '批量没有可运行的条目：批量节点是空的，或配对时有一边是空的'
          : n > 1 ? `${n} 条都没有成功。「${first.label}」：${first.error}` : first.error
        this.setNode(run, nodeId, { status: 'error', error, startedAt: b.startedAt, finishedAt, batch: infoOf(b) })
        return
      }
      const all = combineItems(b.per)
      outputs.set(nodeId, all)
      itemOuts.set(nodeId, new Map(b.plan.items.flatMap((it, i) => (b.per[i] ? [[batchItemKey(it.at, b.plan.axes), b.per[i]!] as const] : []))))
      // only a complete result is the node's cache: a failed entry is tried again on the next run
      const complete = ok === n
      if (!complete) anyError = true
      const key = complete ? nodeKeyOf(b.keys) : `partial:${nodeKeyOf(b.keys)}`
      this.store.setNodeOutput(run.projectId, nodeId, key, all)
      const versions = this.store.addNodeVersion(run.projectId, nodeId, key, all)
      this.setNode(run, nodeId, { status: b.info.cached === n ? 'cached' : 'done', outputs: all, startedAt: b.startedAt, finishedAt, versions, batch: infoOf(b) })
    }

    /** a batched node is ready: reuse what can be reused, queue the rest */
    const openBatch = (nodeId: string, node: GraphNode, plan: BatchPlan, force: boolean) => {
      pending.delete(nodeId)
      const startedAt = new Date().toISOString()
      if (plan.over) {
        failed.add(nodeId); settled.add(nodeId); anyError = true
        this.setNode(run, nodeId, { status: 'error', error: batchOverMessage(plan.over), startedAt, finishedAt: startedAt })
        return
      }
      const n = plan.items.length
      const inputs = plan.items.map((it) => collectItemInputs(edgesInOrder, nodeId, it, plans, outputs, itemOuts))
      const keys = inputs.map((inp) => inp && this.cacheKey(graph, nodeId, inp))
      // the whole node first: same entries, same inputs (a version switched to by hand counts too)
      const stored = force ? undefined : this.store.getNodeOutput(run.projectId, nodeId)
      if (n && stored && keys.every(Boolean) && stored.cacheKey === nodeKeyOf(keys)) {
        const split = splitByItem(stored.outputs as NodeOutputs, n)
        if (split?.every(hasValues)) {
          outputs.set(nodeId, stored.outputs)
          itemOuts.set(nodeId, new Map(plan.items.map((it, i) => [batchItemKey(it.at, plan.axes), split[i]!] as const)))
          settled.add(nodeId)
          this.setNode(run, nodeId, { status: 'cached', outputs: stored.outputs, finishedAt: stored.finishedAt, batch: { total: n, done: n, cached: n, failed: [] } })
          return
        }
      }
      const b: Open = {
        node, plan, startedAt, force, inputs, keys, per: [], queue: [], running: 0,
        info: { total: n, done: 0, cached: 0, failed: [] }, upstreamFailed: 0, limit: this.limitFor(node), shown: '',
      }
      plan.items.forEach((it, i) => {
        if (!inputs[i]) { b.upstreamFailed++; b.info.failed.push({ label: it.label, error: UPSTREAM_ITEM_FAILED }); return }
        const hit = force ? undefined : this.store.getBatchOutput(run.projectId, nodeId, keys[i]!) as NodeOutputs | undefined
        if (hasValues(hit)) { b.per[i] = tagOutputs(hit!, { i, label: it.label }); b.info.done++; b.info.cached++; return }
        b.queue.push(i)
      })
      open.set(nodeId, b)
      if (b.queue.length) showBatch(nodeId, b); else finishBatch(nodeId, b)
    }

    /** one entry of a batched node; never throws */
    const runItem = async (nodeId: string, b: Open, i: number) => {
      const it = b.plan.items[i]!
      showBatch(nodeId, b, it.label)
      try {
        const out = untagged(await call(b.node, b.inputs[i]!, b.keys[i]!, b.force, undefined, (p) => showBatch(nodeId, b, `${it.label}：${p}`)))
        this.store.setBatchOutput(run.projectId, nodeId, b.keys[i]!, out)
        b.per[i] = tagOutputs(out, { i, label: it.label })
        b.info.done++
      } catch (e) {
        if (run.ctrl.signal.aborted) return
        b.info.failed.push({ label: it.label, error: errorText(e) })
      }
      showBatch(nodeId, b)
    }

    await new Promise<void>((resolve) => {
      const pump = () => {
        // settle or start everything that is ready; repeat while that makes more nodes ready
        for (let progressed = true; progressed;) {
          progressed = false
          for (const nodeId of order) {
            if (!pending.has(nodeId) || !preds.get(nodeId)!.every((p) => settled.has(p))) continue
            const node = nodeOf.get(nodeId)!
            const settle = (state?: NodeRunState) => { pending.delete(nodeId); settled.add(nodeId); if (state) this.setNode(run, nodeId, state); progressed = true }
            if (run.ctrl.signal.aborted) { failed.add(nodeId); settle({ status: 'cancelled' }); continue }
            if (preds.get(nodeId)!.some((p) => failed.has(p))) { failed.add(nodeId); settle({ status: 'skipped', error: '上游节点未成功' }); continue }

            const force = !!opts.force && (!targets || targets.has(nodeId))
            const plan = plans.get(nodeId)
            if (node.type === BATCH_TYPE) {
              const { all, items } = batchNodeOutputs(node, plan)
              if (!plan?.items.length) { failed.add(nodeId); anyError = true; settle({ status: 'error', error: '批量里还没有条目：按行填写、添加文件，或粘贴 CSV' }); continue }
              outputs.set(nodeId, all)
              itemOuts.set(nodeId, items)
              settle({ status: 'done', outputs: all, finishedAt: new Date().toISOString() })
              continue
            }
            if (plan) { openBatch(nodeId, node, plan, force); progressed = true; continue }

            const inputs = collectInputs(edgesInOrder, nodeId, outputs)
            const key = this.cacheKey(graph, nodeId, inputs)
            const trivial = TRIVIAL.has(node.type)
            if (!trivial && !force) {
              const cached = this.store.getNodeOutput(run.projectId, nodeId)
              if (cached?.cacheKey === key) {
                outputs.set(nodeId, cached.outputs)
                settle({ status: 'cached', outputs: cached.outputs, finishedAt: cached.finishedAt })
                continue
              }
            }
            const limit = trivial ? undefined : this.limitFor(node)
            if (limit && (slots >= this.maxParallel || (busy.get(limit.key) ?? 0) >= limit.max)) continue // waits for a free slot
            pending.delete(nodeId)
            if (limit) { slots++; busy.set(limit.key, (busy.get(limit.key) ?? 0) + 1) }
            inFlight++
            void runNode(nodeId, node, inputs, key, force, inputSources(edgesInOrder, nodeId, outputs)).then(() => {
              if (limit) { slots--; busy.set(limit.key, busy.get(limit.key)! - 1) }
              inFlight--
              settled.add(nodeId)
              pump()
            })
          }
          // entries of batched nodes, earlier nodes first, while there is room
          for (const [nodeId, b] of open) {
            if (run.ctrl.signal.aborted) {
              b.queue = []
              if (!b.running) { finishBatch(nodeId, b); progressed = true }
              continue
            }
            while (b.queue.length && slots < this.maxParallel && (busy.get(b.limit.key) ?? 0) < b.limit.max) {
              const i = b.queue.shift()!
              slots++; busy.set(b.limit.key, (busy.get(b.limit.key) ?? 0) + 1); inFlight++; b.running++
              void runItem(nodeId, b, i).then(() => {
                slots--; busy.set(b.limit.key, busy.get(b.limit.key)! - 1); inFlight--; b.running--
                if (!b.queue.length && !b.running && open.has(nodeId)) finishBatch(nodeId, b)
                pump()
              })
            }
          }
        }
        if (!pending.size && !inFlight && !open.size) resolve()
      }
      // stopping: nodes still waiting are marked at once, without waiting for the calls in flight
      run.ctrl.signal.addEventListener('abort', pump, { once: true })
      pump()
    })
    this.finish(run, run.ctrl.signal.aborted ? 'cancelled' : anyError ? 'error' : 'done')
  }

  private finish(run: Run, status: 'done' | 'error' | 'cancelled') {
    this.emit(run, { kind: 'run-end', runId: run.id, status })
    run.finished = true
    run.listeners.clear()
    if (this.active.get(run.projectId) === run.id) this.active.delete(run.projectId)
    // keep finished runs briefly so late subscribers can replay, then drop them
    setTimeout(() => this.runs.delete(run.id), 10 * 60_000).unref?.()
  }
}
