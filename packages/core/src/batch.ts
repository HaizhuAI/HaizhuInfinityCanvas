/**
 * Batches (rc.22): a 批量 node holds a list — lines of text, several files, or the first column of a
 * CSV — and every node downstream of it runs once per entry. Two batches that meet at one node are
 * either crossed (every combination) or paired (first with first, second with second …).
 *
 * The plan is worked out from the graph alone (no results needed), so the run, the cost estimate and
 * the canvas all agree on how many times a node will run:
 * - a batch node's items are its entries, up to its per-run limit;
 * - a node fed by batched nodes runs once per item of their combination;
 * - collector nodes (预览、导出成片) take every item at once and run a single time.
 *
 * Values that came out of item i carry `batch: { i, label }` so the results can be shown by entry and
 * split again by item; the tag never enters a cache key (editing the order of the lines doesn't
 * change what a line produces).
 */
import type { GraphNode, ProjectGraph } from './graph'
import type { BatchTag, PortValue } from './exec'

export const BATCH_TYPE = 'batch'
export const BATCH_SOURCES = ['lines', 'files', 'csv'] as const
export type BatchSource = (typeof BATCH_SOURCES)[number]
export const BATCH_SOURCE_LABEL: Record<BatchSource, string> = { lines: '按行', files: '多个文件', csv: 'CSV 第一列' }
export const BATCH_JOINS = ['cross', 'zip'] as const
export type BatchJoin = (typeof BATCH_JOINS)[number]
export const BATCH_JOIN_LABEL: Record<BatchJoin, string> = { cross: '交叉', zip: '配对' }
export const BATCH_JOIN_HINT: Record<BatchJoin, string> = { cross: '每种组合各运行一次（3 × 4 = 12 次）', zip: '按顺序一一对应（第 1 条配第 1 条，取较短的一边）' }

/** entries one batch node feeds into a run, by default and at most */
export const DEFAULT_BATCH_LIMIT = 20
export const MAX_BATCH_LIMIT = 100
/** runs of one node in one run, after batches are crossed */
export const MAX_BATCH_RUNS = 200
/** files one batch node can hold */
export const MAX_BATCH_FILES = 100

/** nodes that take every item of a batch at once (and run once) instead of once per item */
export const BATCH_COLLECTORS = new Set(['preview', 'export'])

export type BatchKind = 'text' | 'image' | 'video' | 'audio'
/** the output port each kind of entry leaves by */
export const BATCH_PORT: Record<BatchKind, string> = { text: 'out', image: 'image', video: 'video', audio: 'audio' }

export interface BatchFile { assetId: string; mime: string; name?: string }
export interface BatchEntry { label: string; value: PortValue }
export interface BatchContents {
  source: BatchSource
  kind: BatchKind
  /** every entry, before the limit */
  entries: BatchEntry[]
  /** entries a run uses */
  limit: number
}

const clampInt = (v: unknown, min: number, max: number, dflt: number) => {
  const n = typeof v === 'string' && v.trim() ? Number(v) : v
  return typeof n === 'number' && Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : dflt
}

export const batchLimit = (params: Record<string, unknown> | undefined) => clampInt(params?.limit, 1, MAX_BATCH_LIMIT, DEFAULT_BATCH_LIMIT)
export const batchSource = (params: Record<string, unknown> | undefined): BatchSource =>
  (BATCH_SOURCES as readonly string[]).includes(params?.source as string) ? (params!.source as BatchSource) : 'lines'
export const batchJoin = (params: Record<string, unknown> | undefined): BatchJoin => (params?.batchJoin === 'zip' ? 'zip' : 'cross')

const short = (s: string, n = 40) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

/** non-empty lines, trimmed */
export function splitLines(text: string): string[] {
  return text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
}

/**
 * The first column of CSV text (RFC 4180: quoted fields may hold commas, newlines and "" quotes; a
 * BOM and either line ending are fine). Empty cells are dropped; `header` drops the first row.
 */
export function csvFirstColumn(text: string, header: boolean): string[] {
  const src = text.replace(/^﻿/, '')
  const firsts: string[] = []
  let i = 0
  while (i < src.length) {
    // one row: read its first field, then skip to the end of the row
    let cell = ''
    if (src[i] === '"') {
      i++
      for (;;) {
        if (i >= src.length) break
        if (src[i] === '"') {
          if (src[i + 1] === '"') { cell += '"'; i += 2; continue }
          i++; break
        }
        cell += src[i++]
      }
    } else {
      while (i < src.length && src[i] !== ',' && src[i] !== '\n' && src[i] !== '\r') cell += src[i++]
    }
    // rest of the row (later fields may be quoted and contain newlines)
    let quoted = false
    while (i < src.length) {
      const c = src[i]
      if (c === '"') quoted = !quoted
      else if (!quoted && (c === '\n' || c === '\r')) break
      i++
    }
    if (src[i] === '\r') i++
    if (src[i] === '\n') i++
    firsts.push(cell.trim())
  }
  return (header ? firsts.slice(1) : firsts).filter(Boolean)
}

const fileKind = (mime: string): BatchKind | undefined =>
  mime.startsWith('image/') ? 'image' : mime.startsWith('video/') ? 'video' : mime.startsWith('audio/') ? 'audio' : undefined

/** the files of a batch node: checked, all of the first file's kind */
export function batchFiles(params: Record<string, unknown> | undefined): BatchFile[] {
  const raw = Array.isArray(params?.files) ? params!.files : []
  const files = raw.filter((f): f is BatchFile => !!f && typeof f === 'object' && typeof (f as BatchFile).assetId === 'string' && typeof (f as BatchFile).mime === 'string' && !!fileKind((f as BatchFile).mime))
  const kind = files[0] ? fileKind(files[0].mime) : undefined
  return files.filter((f) => fileKind(f.mime) === kind).slice(0, MAX_BATCH_FILES)
}

/** What a batch node holds. */
export function batchContents(node: Pick<GraphNode, 'type' | 'data'>): BatchContents {
  const p = node.data.params ?? {}
  const source = batchSource(p)
  const limit = batchLimit(p)
  if (source === 'files') {
    const files = batchFiles(p)
    const kind = files[0] ? fileKind(files[0].mime)! : 'image'
    const entries = files.map((f, i) => ({
      label: short(f.name || `第 ${i + 1} 个文件`),
      value: { type: kind, assetId: f.assetId, mime: f.mime } as PortValue,
    }))
    return { source, kind, entries, limit }
  }
  const text = node.data.text ?? ''
  const rows = source === 'csv' ? csvFirstColumn(text, p.header !== false) : splitLines(text)
  return { source, kind: 'text', entries: rows.map((t) => ({ label: short(t.replace(/\s+/g, ' ')), value: { type: 'text', text: t } })), limit }
}

/** One run of a batched node: which entry of each batch it uses. */
export interface BatchItem {
  /** batch node id → entry index */
  at: Record<string, number>
  label: string
}

export interface BatchPlan {
  /** the batch nodes this node's runs vary over */
  axes: string[]
  items: BatchItem[]
  /** the combination would need more than MAX_BATCH_RUNS runs (items is then empty) */
  over?: { runs: number | null }
}

/** a stable key of an item over some axes (an upstream node's items are looked up by it) */
export function batchItemKey(at: Record<string, number>, axes: string[]): string {
  return axes.map((a) => `${a}:${at[a]}`).join('|')
}

function combine(a: BatchPlan, b: BatchPlan, join: BatchJoin): BatchPlan {
  if (a.over || b.over) return { axes: [...new Set([...a.axes, ...b.axes])], items: [], over: { runs: null } }
  const axes = [...a.axes, ...b.axes.filter((x) => !a.axes.includes(x))]
  const shared = a.axes.filter((x) => b.axes.includes(x))
  const merge = (x: BatchItem, y: BatchItem): BatchItem => {
    const extra = Object.keys(y.at).filter((k) => !(k in x.at))
    return { at: { ...x.at, ...y.at }, label: extra.length ? `${x.label} × ${y.label}` : x.label }
  }
  if (!shared.length && join === 'zip') {
    const n = Math.min(a.items.length, b.items.length)
    return { axes, items: Array.from({ length: n }, (_, i) => merge(a.items[i]!, b.items[i]!)) }
  }
  if (!shared.length && a.items.length * b.items.length > MAX_BATCH_RUNS) return { axes, items: [], over: { runs: a.items.length * b.items.length } }
  const items: BatchItem[] = []
  for (const x of a.items) for (const y of b.items) {
    if (!shared.every((s) => x.at[s] === y.at[s])) continue
    items.push(merge(x, y))
    if (items.length > MAX_BATCH_RUNS) return { axes, items: [], over: { runs: null } }
  }
  return { axes, items }
}

/**
 * Which nodes run per item, and over which items. Nodes missing from the map run once as usual.
 * Inputs from several batched nodes are combined in canvas order (top first), crossed or paired as
 * the node's `params.batchJoin` says.
 */
export function planBatches(graph: Pick<ProjectGraph, 'nodes' | 'edges'>): Map<string, BatchPlan> {
  const plans = new Map<string, BatchPlan>()
  const byId = new Map(graph.nodes.map((n) => [n.id, n]))
  const preds = new Map<string, string[]>()
  for (const e of graph.edges) if (byId.has(e.source) && byId.has(e.target)) preds.set(e.target, [...new Set([...(preds.get(e.target) ?? []), e.source])])
  const visiting = new Set<string>()
  const planOf = (id: string): BatchPlan | undefined => {
    if (plans.has(id)) return plans.get(id)
    const node = byId.get(id)
    if (!node || visiting.has(id)) return undefined // a cycle: the run reports it
    visiting.add(id)
    let plan: BatchPlan | undefined
    if (node.type === BATCH_TYPE) {
      const c = batchContents(node)
      plan = { axes: [id], items: c.entries.slice(0, c.limit).map((e, i) => ({ at: { [id]: i }, label: e.label })) }
    } else if (!BATCH_COLLECTORS.has(node.type)) {
      const pos = (x: string) => byId.get(x)!.position
      const ups = (preds.get(id) ?? []).slice().sort((x, y) => pos(x).y - pos(y).y || pos(x).x - pos(y).x)
      const join = batchJoin(node.data.params)
      for (const u of ups) {
        const p = planOf(u)
        if (p) plan = plan ? combine(plan, p, join) : { axes: p.axes, items: p.items, ...(p.over ? { over: p.over } : {}) }
      }
    }
    visiting.delete(id)
    if (plan) plans.set(id, plan)
    return plan
  }
  for (const n of graph.nodes) planOf(n.id)
  return plans
}

/** how many distinct batches meet at a node (2 or more: it can cross or pair them) */
export function batchAxesInto(graph: Pick<ProjectGraph, 'nodes' | 'edges'>, nodeId: string, plans = planBatches(graph)): number {
  const sources = new Set(graph.edges.filter((e) => e.target === nodeId).map((e) => e.source))
  const axes = new Set<string>()
  for (const s of sources) for (const a of plans.get(s)?.axes ?? []) axes.add(a)
  return axes.size
}

/** values with their item's tag */
export function tagValues(vals: PortValue[], tag: BatchTag): PortValue[] {
  return vals.map((v) => ({ ...v, batch: tag }))
}

/**
 * Inputs without batch tags (what cache keys see). Untagged inputs come back as the same object, so
 * nodes outside batches keep exactly the cache keys they had before batches existed.
 */
export function untagged(inputs: Record<string, PortValue[]>): Record<string, PortValue[]> {
  if (!Object.values(inputs).some((vals) => vals.some((v) => v.batch))) return inputs
  return Object.fromEntries(Object.entries(inputs).map(([k, vals]) => [k, vals.map((v) => {
    if (!v.batch) return v
    const { batch: _tag, ...rest } = v
    return rest as PortValue
  })]))
}

/** a batched node's combined outputs split back into its items (by tag), or undefined when they don't line up */
export function splitByItem<O extends Record<string, PortValue[]>>(outputs: O, count: number): Record<string, PortValue[]>[] | undefined {
  const per: Record<string, PortValue[]>[] = Array.from({ length: count }, () => ({}))
  for (const [port, vals] of Object.entries(outputs)) {
    for (const v of vals) {
      const i = v.batch?.i
      if (typeof i !== 'number' || i < 0 || i >= count) return undefined
      ;(per[i]![port] ??= []).push(v)
    }
  }
  return per
}
