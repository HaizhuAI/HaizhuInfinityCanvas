import { useRef, useState } from 'react'
import { AudioLines, FileSpreadsheet, Info, Layers, Plus, TriangleExclamationPoint, Video, X } from 'lucide-react'
import type { Edge } from '@xyflow/react'
import {
  BATCH_JOIN_LABEL, BATCH_SOURCES, BATCH_SOURCE_LABEL, MAX_BATCH_FILES, MAX_BATCH_LIMIT, MAX_BATCH_RUNS, batchContents, batchFiles, batchJoin, planBatches,
  type BatchFile, type BatchPlan, type BatchRunInfo, type GraphEdge, type GraphNode, type PortValue,
} from '@hzc/core'
import { api, assetUrl } from './api'
import { DND_MIME, readDrag } from './dnd'
import { useStore, type CanvasNode, type CanvasNodeData } from './store'

/**
 * 批量 (rc.22) on the canvas: the batch node's own body, the chip on nodes that run once per entry,
 * results grouped by entry, and the entries that failed. The plan is computed once per change of the
 * canvas (not per node), and not at all on a canvas without batch nodes.
 */
let cache: { nodes: CanvasNode[]; edges: Edge[]; plans: Map<string, BatchPlan> } | undefined
const NONE = new Map<string, BatchPlan>()
export function batchPlans(nodes: CanvasNode[], edges: Edge[]): Map<string, BatchPlan> {
  if (cache?.nodes === nodes && cache.edges === edges) return cache.plans
  const plans = nodes.some((n) => n.type === 'batch')
    ? planBatches({ nodes: nodes as unknown as GraphNode[], edges: edges as unknown as GraphEdge[] })
    : NONE
  cache = { nodes, edges, plans }
  return plans
}

/** "12|2": how many runs (-1: too many) and how many batches meet here; '' when the node isn't batched */
export function useBatchShape(nodeId: string): { runs: number; axes: number } | undefined {
  const key = useStore((s) => {
    const p = batchPlans(s.nodes, s.edges).get(nodeId)
    return p ? `${p.over ? -1 : p.items.length}|${p.axes.length}` : ''
  })
  if (!key) return undefined
  const [runs, axes] = key.split('|').map(Number)
  return { runs: runs!, axes: axes! }
}

/** on a node that runs once per entry: how many times, and (with two batches) crossed or paired */
export function BatchChip({ id, params }: { id: string; params: Record<string, unknown> | undefined }) {
  const shape = useBatchShape(id)
  const select = useStore((s) => s.selectNode)
  if (!shape) return null
  const join = batchJoin(params)
  return (
    <button type="button" className={`batch-chip nodrag${shape.runs < 0 ? ' over' : ''}`} onClick={() => select(id)} data-testid="batch-chip"
      title={shape.runs < 0 ? `批量组合超过单次上限 ${MAX_BATCH_RUNS} 次：减少条目，或在属性面板改用「配对」` : '这个节点每条运行一次；在属性面板设置两个批量如何组合'}>
      {shape.runs < 0 ? <TriangleExclamationPoint aria-hidden="true" /> : <Layers aria-hidden="true" />}
      {shape.runs < 0 ? `批量组合超过 ${MAX_BATCH_RUNS} 次` : `每条运行一次 · ${shape.runs} 次`}
      {shape.axes > 1 && <span className="sep">{BATCH_JOIN_LABEL[join]}</span>}
    </button>
  )
}

const kindOf = (mime: string) => (mime.startsWith('image/') ? 'image' : mime.startsWith('video/') ? 'video' : mime.startsWith('audio/') ? 'audio' : undefined)
const KIND_WORD = { image: '图片', video: '视频', audio: '音频' } as const

/** the batch node: where its entries come from, the entries, and how many a run uses */
export function BatchBody({ id, data }: { id: string; data: CanvasNodeData }) {
  const setNodeData = useStore((s) => s.setNodeData)
  const setNodeParam = useStore((s) => s.setNodeParam)
  const showToast = useStore((s) => s.showToast)
  const loadAssets = useStore((s) => s.loadAssets)
  const fileRef = useRef<HTMLInputElement>(null)
  const csvRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [over, setOver] = useState(false)
  const p = data.params ?? {}
  const c = batchContents({ type: 'batch', data })
  const files = batchFiles(p)
  const n = c.entries.length

  const addFiles = (more: BatchFile[]) => {
    const kind = files[0] ? kindOf(files[0].mime) : kindOf(more[0]?.mime ?? '')
    const same = more.filter((f) => kindOf(f.mime) === kind)
    if (same.length < more.length) showToast(`一个批量节点里只放一种文件：已跳过 ${more.length - same.length} 个不是${kind ? KIND_WORD[kind] : '同类'}的文件`)
    const next = [...files, ...same].slice(0, MAX_BATCH_FILES)
    if (files.length + same.length > MAX_BATCH_FILES) showToast(`一个批量节点最多 ${MAX_BATCH_FILES} 个文件`)
    setNodeParam(id, 'files', next)
    if (p.source !== 'files') setNodeParam(id, 'source', 'files')
  }
  async function upload(list: File[]) {
    const media = list.filter((f) => kindOf(f.type))
    if (!media.length) { showToast('这里需要图片、视频或音频文件'); return }
    setBusy(true)
    try {
      const out: BatchFile[] = []
      for (const f of media.slice(0, MAX_BATCH_FILES - files.length)) { const a = await api.uploadAsset(f); out.push({ assetId: a.id, mime: a.mime, name: f.name }) }
      addFiles(out)
      void loadAssets()
    } catch (e) { showToast(`上传失败：${(e as Error).message}`, { tone: 'error' }) } finally { setBusy(false) }
  }
  async function importCsv(f: File | undefined) {
    if (!f) return
    if (f.size > 2 * 1024 * 1024) { showToast('CSV 文件太大（最多 2 MB）'); return }
    setNodeData(id, { text: await f.text() })
    if (p.source !== 'csv') setNodeParam(id, 'source', 'csv')
  }
  const dropProps = {
    onDragOver: (e: React.DragEvent) => { if (e.dataTransfer.types.includes('Files') || e.dataTransfer.types.includes(DND_MIME)) { e.preventDefault(); e.stopPropagation(); setOver(true) } },
    onDragLeave: () => setOver(false),
    onDrop: (e: React.DragEvent) => {
      setOver(false)
      const dropped = Array.from(e.dataTransfer.files)
      if (dropped.length) {
        e.preventDefault(); e.stopPropagation()
        const csv = dropped.find((f) => /\.csv$/i.test(f.name) || f.type === 'text/csv')
        if (csv) void importCsv(csv); else void upload(dropped)
        return
      }
      const d = readDrag(e)
      if (d && 'assetId' in d) { e.preventDefault(); e.stopPropagation(); addFiles([{ assetId: d.assetId, mime: d.mime, name: d.name }]) }
    },
  }

  return (
    <div className={`batch${over ? ' over' : ''}`} {...dropProps}>
      <div className="seg2 sm nodrag" role="radiogroup" aria-label="条目来源">
        {BATCH_SOURCES.map((s) => (
          <button type="button" key={s} role="radio" aria-checked={c.source === s} className={c.source === s ? 'on' : ''} onClick={() => setNodeParam(id, 'source', s)} data-testid={`batch-source-${s}`}>{BATCH_SOURCE_LABEL[s]}</button>
        ))}
      </div>
      {c.source === 'lines' && (
        <textarea className="nodrag nowheel" rows={5} value={data.text ?? ''} onChange={(e) => setNodeData(id, { text: e.target.value })} data-testid="batch-lines"
          placeholder={'每行一条，例如：\n清晨的海边灯塔\n雨夜霓虹街头\n雪山下的小木屋'} aria-label="批量条目（每行一条）" />
      )}
      {c.source === 'csv' && (
        <>
          <textarea className="nodrag nowheel mono" rows={5} value={data.text ?? ''} onChange={(e) => setNodeData(id, { text: e.target.value })} data-testid="batch-csv"
            placeholder={'粘贴 CSV，或导入 / 拖入 .csv 文件；每行的第一列是一条\nprompt,备注\n清晨的海边灯塔,封面'} aria-label="CSV 内容" />
          <div className="batch-row">
            <label className="batch-check nodrag"><input type="checkbox" checked={p.header !== false} onChange={(e) => setNodeParam(id, 'header', e.target.checked)} data-testid="batch-header" />第一行是表头</label>
            <button type="button" className="btn xs nodrag" onClick={() => csvRef.current?.click()} data-testid="batch-csv-import"><FileSpreadsheet />导入 CSV</button>
            <input ref={csvRef} type="file" accept=".csv,text/csv" hidden data-testid="batch-csv-file" onChange={(e) => { void importCsv(e.target.files?.[0]); e.target.value = '' }} />
          </div>
        </>
      )}
      {c.source === 'files' && (
        <div className="batch-files">
          {files.map((f, i) => (
            <span className="batch-file" key={`${f.assetId}-${i}`} title={f.name}>
              {kindOf(f.mime) === 'image' ? <img src={assetUrl(f.assetId)} alt="" loading="lazy" decoding="async" />
                : kindOf(f.mime) === 'video' ? <Video aria-hidden="true" /> : <AudioLines aria-hidden="true" />}
              <button type="button" className="nodrag" aria-label={`移除 ${f.name ?? `第 ${i + 1} 个`}`} onClick={() => setNodeParam(id, 'files', files.filter((_, j) => j !== i))}><X /></button>
            </span>
          ))}
          {files.length < MAX_BATCH_FILES && (
            <button type="button" className="subj-add nodrag" disabled={busy} onClick={() => fileRef.current?.click()} aria-label="添加文件" title="添加图片、视频或音频（也可以拖进来）" data-testid="batch-add-files">
              {busy ? <span className="orbit" style={{ '--s': '14px' } as React.CSSProperties} aria-hidden="true" /> : <Plus />}
            </button>
          )}
          <input ref={fileRef} type="file" multiple accept="image/*,video/*,audio/*" hidden data-testid="batch-upload" onChange={(e) => { void upload(Array.from(e.target.files ?? [])); e.target.value = '' }} />
        </div>
      )}
      <div className="batch-foot">
        <span className={n ? '' : 'muted'} data-testid="batch-count">
          {n ? `${n} 条${n > c.limit ? `，每次运行用前 ${c.limit} 条` : ''}` : '还没有条目'}
        </span>
        <label className="batch-limit nodrag" title={`每次运行最多用多少条（1–${MAX_BATCH_LIMIT}），避免一次花太多`}>
          每次最多
          <input type="number" min={1} max={MAX_BATCH_LIMIT} value={c.limit} data-testid="batch-limit" aria-label="每次运行最多用多少条"
            onChange={(e) => { const v = Math.round(Number(e.target.value)); if (v >= 1 && v <= MAX_BATCH_LIMIT) setNodeParam(id, 'limit', v) }} />
          条
        </label>
      </div>
      {c.source === 'csv' && n > 0 && (
        <div className="hint" data-testid="batch-csv-preview"><Info aria-hidden="true" /><span>第一列：{c.entries.slice(0, 3).map((e) => e.label).join(' · ')}{n > 3 ? ' …' : ''}</span></div>
      )}
      {!n && <div className="hint"><Info aria-hidden="true" /><span>连到下游节点后，下游会每条运行一次；预览和导出节点一次收齐全部结果</span></div>}
    </div>
  )
}

/** the entries that failed in the last run (the rest of the results are kept and flowed on) */
export function BatchFailed({ info }: { info?: BatchRunInfo }) {
  if (!info?.failed.length) return null
  const own = info.failed.filter((f) => f.error !== '上游这一条没有成功')
  return (
    <details className="batch-failed nodrag" data-testid="batch-failed">
      <summary><TriangleExclamationPoint aria-hidden="true" />{info.failed.length} / {info.total} 条没有成功{own.length < info.failed.length ? `（${info.failed.length - own.length} 条是上游没有成功）` : ''} · 再次运行只重试这些</summary>
      <ul>{info.failed.map((f, i) => <li key={i}><b>{f.label}</b>：{f.error}</li>)}</ul>
    </details>
  )
}

/** values tagged with batch entries, grouped by entry (label first) */
export function groupByEntry(vals: PortValue[]): { i: number; label: string; vals: PortValue[] }[] {
  const groups: { i: number; label: string; vals: PortValue[] }[] = []
  for (const v of vals) {
    const i = v.batch?.i ?? -1
    const last = groups.at(-1)
    if (last && last.i === i) last.vals.push(v)
    else groups.push({ i, label: v.batch?.label ?? '', vals: [v] })
  }
  return groups
}

export const untag = (v: PortValue): PortValue => {
  if (!v.batch) return v
  const { batch: _tag, ...rest } = v
  return rest as PortValue
}
