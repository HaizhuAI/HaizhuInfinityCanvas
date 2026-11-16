import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronLeft, ChevronRight, Clapperboard, Download, Expand, FileArchive, Music, Tags, X } from 'lucide-react'
import {
  NODE_TYPE_MAP, RESULT_TAGS, RESULT_TAG_KEY, RESULT_TAG_LABEL, resultKey,
  type NodeOutputs, type NodeVersion, type PortValue, type ResultTag,
} from '@hzc/core'
import { api, assetUrl } from './api'
import { enterOverlay } from './motion'
import { useEscape } from './Overlays'
import { useStore } from './store'

/**
 * 复核 (rc.22): every result a node has made — all of its versions, every variant and every batch
 * entry — in one grid. Arrow keys move, 1 / 2 / 3 tag 好 / 待定 / 不要 (again to clear, 0 clears),
 * space looks closer, Enter makes the result the node's current one (选用). Tags belong to the result
 * itself (its file or text), so they follow it between versions and are shared with agents.
 */
interface Cell {
  key: string
  v: PortValue
  /** the version it was found in (newest first), its number for people, its place in that version */
  seq: number
  n: number
  j: number
  of: number
}

type Filter = 'all' | ResultTag | 'none'

/** the port a node's results are read from */
const portOf = (type: string | undefined, o: NodeOutputs | undefined) =>
  type === 'preview' ? 'in' : o?.out?.length ? 'out' : Object.keys(o ?? {}).find((k) => o![k]!.length) ?? 'out'

function cellsOf(type: string | undefined, versions: NodeVersion[]): Cell[] {
  const seen = new Set<string>()
  const out: Cell[] = []
  versions.forEach((ver, idx) => {
    const vals = ver.outputs[portOf(type, ver.outputs)] ?? []
    vals.forEach((v, j) => {
      const key = resultKey(v)
      if (seen.has(key)) return // the same file in an older version: shown once, as its newest
      seen.add(key)
      out.push({ key, v, seq: ver.seq, n: versions.length - idx, j, of: vals.length })
    })
  })
  return out
}

function Thumb({ v, big }: { v: PortValue; big?: boolean }) {
  if (v.type === 'image') return <img src={assetUrl(v.assetId)} alt={v.batch?.label ?? ''} loading="lazy" decoding="async" />
  if (v.type === 'video') return <video src={assetUrl(v.assetId)} preload="metadata" muted={!big} controls={big} autoPlay={big} playsInline />
  if (v.type === 'audio') return big ? <audio src={assetUrl(v.assetId)} controls autoPlay /> : <Music aria-hidden="true" />
  if (v.type === 'file') return <FileArchive aria-hidden="true" />
  if (v.type === 'storyboard') return <span className="rv-text"><Clapperboard aria-hidden="true" />{v.title ?? '分镜'} · {v.shots.length} 镜</span>
  return <span className={`rv-text${big ? ' big' : ''}`}>{big ? v.text : v.text.slice(0, 220)}</span>
}

export function Review() {
  const nodeId = useStore((s) => s.reviewNode)
  return nodeId ? <ReviewPanel key={nodeId} nodeId={nodeId} /> : null
}

function ReviewPanel({ nodeId }: { nodeId: string }) {
  const projectId = useStore((s) => s.projectId)
  const node = useStore((s) => s.nodes.find((n) => n.id === nodeId))
  const current = useStore((s) => s.runStates[nodeId]?.outputs)
  const versionCount = useStore((s) => s.runStates[nodeId]?.versions ?? 0)
  const running = useStore((s) => s.runId !== null)
  const close = useCallback(() => useStore.getState().openReview(null), [])
  const [versions, setVersions] = useState<NodeVersion[] | null>(null)
  const [tags, setTags] = useState<Record<string, ResultTag>>({})
  const [filter, setFilter] = useState<Filter>('all')
  const [focus, setFocus] = useState(0)
  const [big, setBig] = useState(false)
  const [error, setError] = useState('')
  const panelRef = useRef<HTMLDivElement>(null)
  const gridRef = useRef<HTMLDivElement>(null)

  useEffect(() => { enterOverlay(panelRef.current) }, [])
  useEffect(() => {
    if (!projectId) return
    let live = true
    Promise.all([api.listVersions(projectId, nodeId), api.resultTags(projectId, nodeId)])
      .then(([v, t]) => { if (live) { setVersions(v); setTags(t.tags) } })
      .catch((e: Error) => { if (live) setError(e.message) })
    return () => { live = false }
  }, [projectId, nodeId, versionCount])

  // a node whose result predates kept versions still has its current one
  const all = useMemo(() => {
    const list = versions?.length ? versions : current ? [{ seq: -1, outputs: current, finishedAt: '' }] : []
    return cellsOf(node?.type, list)
  }, [versions, current, node?.type])
  const currentKeys = useMemo(() => new Set((current?.[portOf(node?.type, current)] ?? []).map(resultKey)), [current, node?.type])
  const shown = useMemo(() => all.filter((c) => filter === 'all' || (filter === 'none' ? !tags[c.key] : tags[c.key] === filter)), [all, tags, filter])
  const counts = useMemo(() => {
    const m: Record<Filter, number> = { all: all.length, good: 0, maybe: 0, reject: 0, none: 0 }
    for (const c of all) m[tags[c.key] ?? 'none']++
    return m
  }, [all, tags])
  const at = Math.min(focus, Math.max(0, shown.length - 1))
  const cell = shown[at]

  const tag = useCallback(async (c: Cell | undefined, t: ResultTag | null) => {
    if (!c || !projectId) return
    const next = t && tags[c.key] === t ? null : t // the same key again clears it
    const before = tags
    setTags((m) => { const x = { ...m }; if (next) x[c.key] = next; else delete x[c.key]; return x })
    try { setTags((await api.setResultTag(projectId, nodeId, c.key, next)).tags) }
    catch (e) { setTags(before); useStore.getState().showToast(`标记失败：${(e as Error).message}`, { tone: 'error' }) }
  }, [projectId, nodeId, tags])

  const choose = useCallback(async (c: Cell | undefined) => {
    if (!c || running) return
    const st = useStore.getState()
    if (currentKeys.has(c.key) && (c.of === 1 || (current?.[portOf(node?.type, current)]?.length ?? 0) === 1 || c.v.batch)) { st.showToast('这个结果已经在使用'); return }
    if (c.seq >= 0) await st.useVersion(nodeId, c.seq)
    if (c.of > 1 && !c.v.batch) await st.pickResult(nodeId, c.j)
    else st.showToast(c.v.batch ? `已切换到第 ${c.n} 版（批量结果整版切换），下游下次运行时使用它` : `已选用第 ${c.n} 版，下游下次运行时使用它`)
  }, [running, currentKeys, current, node?.type, nodeId])

  // arrow keys follow the grid's real column count
  const columns = () => {
    const g = gridRef.current
    if (!g) return 1
    return Math.max(1, getComputedStyle(g).gridTemplateColumns.split(' ').filter(Boolean).length)
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return
      const move = (d: number) => { e.preventDefault(); setFocus(Math.max(0, Math.min(shown.length - 1, at + d))) }
      if (e.key === 'ArrowRight') move(1)
      else if (e.key === 'ArrowLeft') move(-1)
      else if (e.key === 'ArrowDown') move(big ? 1 : columns())
      else if (e.key === 'ArrowUp') move(big ? -1 : -columns())
      else if (e.key === 'Home') move(-at)
      else if (e.key === 'End') move(shown.length)
      else if (e.key === ' ') { e.preventDefault(); setBig((b) => !b) }
      else if (e.key === 'Enter') { e.preventDefault(); void choose(cell) }
      else if (e.key === '0' || e.key === 'Backspace') { e.preventDefault(); void tag(cell, null) }
      else {
        const t2 = RESULT_TAGS.find((x) => RESULT_TAG_KEY[x] === e.key)
        if (t2) { e.preventDefault(); void tag(cell, t2) }
        else return
      }
      e.stopPropagation()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })
  useEscape(() => (big ? setBig(false) : close()))
  useEffect(() => { gridRef.current?.querySelector<HTMLElement>(`[data-cell="${at}"]`)?.scrollIntoView({ block: 'nearest' }) }, [at, shown.length])

  const def = NODE_TYPE_MAP[node?.type ?? '']
  const name = node?.data.label ?? def?.label ?? '节点'
  const label = (c: Cell) => [versions?.length ? `第 ${c.n} 版` : '当前', c.of > 1 && !c.v.batch ? `${c.j + 1}/${c.of}` : ''].filter(Boolean).join(' · ')

  return (
    <div className="sbt-back" onMouseDown={(e) => { if (e.target === e.currentTarget) close() }}>
      <div className="sbt review" ref={panelRef} role="dialog" aria-label={`复核：${name}`} data-testid="review">
        <div className="sbt-head">
          <Tags aria-hidden="true" />
          <b className="rv-title" title={name}>复核 · {name}</b>
          <div className="rv-filters" role="radiogroup" aria-label="按标签筛选">
            {(['all', ...RESULT_TAGS, 'none'] as Filter[]).map((f) => (
              <button type="button" key={f} role="radio" aria-checked={filter === f} className={`pchip${filter === f ? ' on' : ''}${f !== 'all' && f !== 'none' ? ` t-${f}` : ''}`}
                onClick={() => { setFilter(f); setFocus(0) }} data-testid={`review-filter-${f}`}>
                {f === 'all' ? '全部' : f === 'none' ? '未标记' : RESULT_TAG_LABEL[f]} <span className="num">{counts[f]}</span>
              </button>
            ))}
          </div>
          <span className="sbt-spacer" />
          <button type="button" className="btn sm icon ghost" onClick={close} aria-label="关闭复核"><X /></button>
        </div>

        {big && cell ? (
          <div className="rv-big" data-testid="review-big">
            <button type="button" className="btn icon ghost" disabled={at <= 0} onClick={() => setFocus(at - 1)} aria-label="上一个"><ChevronLeft /></button>
            <div className="rv-stage"><Thumb v={cell.v} big /></div>
            <button type="button" className="btn icon ghost" disabled={at >= shown.length - 1} onClick={() => setFocus(at + 1)} aria-label="下一个"><ChevronRight /></button>
          </div>
        ) : (
          <div className="rv-grid nowheel" ref={gridRef} role="listbox" aria-label="全部结果" aria-activedescendant={cell ? `rv-${at}` : undefined} data-testid="review-grid">
            {!versions && !error && <div className="rv-empty"><span className="orbit" aria-hidden="true" />读取结果…</div>}
            {error && <div className="err">读取失败：{error}</div>}
            {versions && !shown.length && <div className="rv-empty">{all.length ? '这个标签下还没有结果' : '还没有结果：运行后再来复核'}</div>}
            {shown.map((c, i) => {
              const t = tags[c.key]
              return (
                <div key={c.key} id={`rv-${i}`} role="option" aria-selected={i === at} data-cell={i} data-testid="review-cell"
                  className={`rv-cell${i === at ? ' focus' : ''}${t ? ` t-${t}` : ''}${currentKeys.has(c.key) ? ' current' : ''}`}
                  onClick={() => setFocus(i)} onDoubleClick={() => { setFocus(i); setBig(true) }}>
                  <div className="rv-thumb"><Thumb v={c.v} /></div>
                  <div className="rv-meta">
                    {c.v.batch && <span className="rv-entry" title={c.v.batch.label}>{c.v.batch.label}</span>}
                    <span className="rv-ver">{label(c)}{currentKeys.has(c.key) && <b className="rv-cur"><Check aria-hidden="true" />当前</b>}</span>
                  </div>
                  <div className="rv-tags">
                    {RESULT_TAGS.map((x) => (
                      <button type="button" key={x} className={`rv-tag t-${x}${t === x ? ' on' : ''}`} aria-pressed={t === x} title={`${RESULT_TAG_LABEL[x]}（${RESULT_TAG_KEY[x]}）`}
                        onClick={(e) => { e.stopPropagation(); setFocus(i); void tag(c, x) }} data-testid={`review-tag-${x}`}>{RESULT_TAG_LABEL[x]}</button>
                    ))}
                    <button type="button" className="rv-tag open" title="放大（空格）" aria-label="放大" onClick={(e) => { e.stopPropagation(); setFocus(i); setBig(true) }}><Expand /></button>
                  </div>
                </div>
              )
            })}
          </div>
        )}

        <div className="sbt-foot">
          <span className="muted rv-keys">
            <kbd>←</kbd><kbd>→</kbd><kbd>↑</kbd><kbd>↓</kbd> 移动 · <kbd>1</kbd> 好 <kbd>2</kbd> 待定 <kbd>3</kbd> 不要（再按一次取消）<kbd>0</kbd> 清除 · <kbd>空格</kbd> 放大 · <kbd>Enter</kbd> 选用 · <kbd>Esc</kbd> {big ? '返回网格' : '关闭'}
          </span>
          <span className="sbt-spacer" />
          {cell && <span className="muted" data-testid="review-position">{at + 1} / {shown.length}</span>}
          <button type="button" className="btn sm" disabled={!counts.good} onClick={() => void useStore.getState().downloadResults([nodeId], ['good'])}
            title="把标为「好」的结果打包下载（只含现在还在这个节点结果里的）" data-testid="review-download-good"><Download />下载标为好的</button>
          <button type="button" className="btn sm primary" disabled={!cell || running || (currentKeys.has(cell.key) && (cell.of === 1 || !!cell.v.batch))} onClick={() => void choose(cell)}
            title={running ? '运行中不能选用' : '让这个结果成为节点当前的结果，下游下次运行时使用它'} data-testid="review-use"><Check />选用</button>
        </div>
      </div>
    </div>
  )
}
