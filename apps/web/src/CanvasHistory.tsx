import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Bookmark, Download, History, LoaderCircle, RotateCcw, X } from 'lucide-react'
import { NODE_TYPE_MAP, isGroup, nodeBox, type GraphNode, type ProjectGraph } from '@hzc/core'
import { api, assetUrl, type SnapshotMeta, type SnapshotReason } from './api'
import { CATEGORY_COLOR, NODE_ICON } from './icons'
import { enterOverlay } from './motion'
import { useEscape } from './Overlays'
import { useStore } from './store'

/**
 * 版本记录 (rc.21, the idea from BeefTV's canvas history): the server keeps the canvas as it was before
 * a save replaced it — the first time, then at most every 5 minutes, and always before a save that
 * removes many nodes — plus versions kept by hand. Pick one to see it read-only and how it differs
 * from the canvas now; restoring keeps the current canvas as a version first, so it can be undone.
 */
const REASON: Record<SnapshotReason, string> = { auto: '自动保存', 'before-delete': '删除前', manual: '手动保存', 'before-restore': '恢复前备份' }

const pad = (n: number) => String(n).padStart(2, '0')
const hm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`
function dayLabel(d: Date) {
  const today = new Date(); today.setHours(0, 0, 0, 0)
  const days = Math.round((today.getTime() - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 86_400_000)
  return days === 0 ? '今天' : days === 1 ? '昨天' : `${d.getMonth() + 1} 月 ${d.getDate()} 日${d.getFullYear() !== today.getFullYear() ? `，${d.getFullYear()}` : ''}`
}
const stamp = (iso: string) => { const d = new Date(iso); return `${dayLabel(d)} ${hm(d)}` }

/** what restoring `v` would change on the canvas as it is now */
function diff(v: ProjectGraph, now: ProjectGraph) {
  const cur = new Map(now.nodes.filter((n) => !isGroup(n)).map((n) => [n.id, n]))
  const old = v.nodes.filter((n) => !isGroup(n))
  const ids = new Set(old.map((n) => n.id))
  const back = old.filter((n) => !cur.has(n.id)).length
  const gone = [...cur.keys()].filter((id) => !ids.has(id)).length
  const changed = old.filter((n) => { const c = cur.get(n.id); return c && JSON.stringify(c.data) !== JSON.stringify(n.data) }).length
  const moved = old.filter((n) => { const c = cur.get(n.id); return c && JSON.stringify(c.data) === JSON.stringify(n.data) && (Math.round(c.position.x) !== Math.round(n.position.x) || Math.round(c.position.y) !== Math.round(n.position.y)) }).length
  const parts = [back ? `找回 ${back} 个已删除的节点` : '', gone ? `移除 ${gone} 个之后添加的节点` : '', changed ? `${changed} 个节点的内容回到当时` : '', moved ? `${moved} 个节点回到原位置` : '']
  const frames = (g: ProjectGraph) => JSON.stringify(g.nodes.filter((n) => isGroup(n)).map((n) => [n.id, Math.round(n.position.x), Math.round(n.position.y), n.data]).sort())
  if (frames(v) !== frames(now)) parts.push('分组回到当时')
  const edgesDiffer = JSON.stringify(v.edges.map((e) => e.id).sort()) !== JSON.stringify(now.edges.map((e) => e.id).sort())
  if (!parts.some(Boolean) && edgesDiffer) parts.push('连线回到当时')
  return parts.filter(Boolean)
}

function excerpt(n: GraphNode) {
  const prompt = typeof n.data.params?.prompt === 'string' ? n.data.params.prompt : ''
  return (n.data.text || prompt || '').slice(0, 140)
}

/** a read-only picture of a kept canvas: frames, nodes (title, picture or text), connections */
function Preview({ graph }: { graph: ProjectGraph }) {
  const box = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const layout = useMemo(() => {
    const boxes = new Map(graph.nodes.map((n) => [n.id, nodeBox(n)]))
    const all = [...boxes.values()]
    if (!all.length) return null
    const x0 = Math.min(...all.map((b) => b.x)), y0 = Math.min(...all.map((b) => b.y))
    const w = Math.max(...all.map((b) => b.x + b.w)) - x0, h = Math.max(...all.map((b) => b.y + b.h)) - y0
    return { boxes, x0, y0, w, h }
  }, [graph])
  if (!layout) return <div className="hprev empty" ref={box}><span>这个版本是空画布</span></div>
  const pad = 24
  const k = size.w && size.h ? Math.min((size.w - pad * 2) / layout.w, (size.h - pad * 2) / layout.h, 1) : 0
  const ox = (size.w - layout.w * k) / 2, oy = (size.h - layout.h * k) / 2
  const at = (id: string) => layout.boxes.get(id)
  const groups = graph.nodes.filter((n) => isGroup(n))
  const nodes = graph.nodes.filter((n) => !isGroup(n))
  return (
    <div className="hprev" ref={box} data-testid="history-preview">
      {k > 0 && (
        <div className="hprev-world" style={{ width: layout.w, height: layout.h, transform: `translate(${ox}px, ${oy}px) scale(${k})` }}>
          {groups.map((g) => { const b = at(g.id)!; return (
            <div key={g.id} className="hp-group" style={{ left: b.x - layout.x0, top: b.y - layout.y0, width: b.w, height: b.h }}><span>{g.data.label || '分组'}</span></div>
          ) })}
          <svg className="hp-edges" width={layout.w} height={layout.h} aria-hidden="true">
            {graph.edges.map((e) => {
              const s = at(e.source), t = at(e.target)
              if (!s || !t) return null
              const x1 = s.x + s.w - layout.x0, y1 = s.y + Math.min(s.h / 2, 120) - layout.y0
              const x2 = t.x - layout.x0, y2 = t.y + Math.min(t.h / 2, 120) - layout.y0
              const c = Math.max(40, Math.abs(x2 - x1) / 2)
              return <path key={e.id} d={`M${x1},${y1} C${x1 + c},${y1} ${x2 - c},${y2} ${x2},${y2}`} />
            })}
          </svg>
          {nodes.map((n) => {
            const b = at(n.id)!
            const def = NODE_TYPE_MAP[n.type]
            const Icon = NODE_ICON[n.type]
            const media = n.data.assetId && n.data.mime?.startsWith('image/') ? n.data.assetId : undefined
            const text = media ? '' : excerpt(n)
            return (
              <div key={n.id} className="hp-node" style={{ left: b.x - layout.x0, top: b.y - layout.y0, width: b.w, height: b.h, ['--cat' as string]: def ? CATEGORY_COLOR[def.category] : 'var(--muted)' }} title={n.data.label || def?.label}>
                <div className="hp-head">{Icon && <Icon aria-hidden="true" />}<span>{n.data.label || def?.label || n.type}</span></div>
                {media ? <img src={assetUrl(media)} alt="" loading="lazy" decoding="async" /> : text ? <p>{text}</p> : null}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

/** mounted only while open, so the panel doesn't follow every change on the canvas when nobody looks */
export function CanvasHistory() {
  const open = useStore((s) => s.historyOpen)
  return open ? <HistoryPanel /> : null
}

function HistoryPanel() {
  const projectId = useStore((s) => s.projectId)
  const projectName = useStore((s) => s.projectName)
  const running = useStore((s) => s.runId !== null)
  const { setHistoryOpen, showToast, save, restoreSnapshot } = useStore.getState()
  const [list, setList] = useState<SnapshotMeta[] | null>(null)
  const [sel, setSel] = useState<string | null>(null)
  const [graphs, setGraphs] = useState<Record<string, ProjectGraph>>({})
  const [naming, setNaming] = useState<string | null>(null)
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const backRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const close = () => setHistoryOpen(false)
  useEscape(() => { if (naming !== null) setNaming(null); else if (confirm) setConfirm(false); else close() })

  const load = async (pick?: string) => {
    if (!projectId) return
    const l = await api.listHistory(projectId)
    setList(l)
    setSel((cur) => pick ?? (cur && l.some((v) => v.id === cur) ? cur : l[0]?.id ?? null))
  }
  useEffect(() => {
    setList(null); setSel(null); setGraphs({}); setNaming(null); setConfirm(false)
    enterOverlay(panelRef.current, backRef.current)
    void load().catch((e: Error) => showToast(`读取版本记录失败：${e.message}`, { tone: 'error' }))
  }, [projectId]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    setConfirm(false)
    if (!projectId || !sel || graphs[sel]) return
    void api.getHistory(projectId, sel).then((v) => setGraphs((g) => ({ ...g, [v.id]: v.graph }))).catch(() => undefined)
  }, [sel, projectId]) // eslint-disable-line react-hooks/exhaustive-deps

  const nodes = useStore((s) => s.nodes)
  const edges = useStore((s) => s.edges)
  const now = useMemo<ProjectGraph>(() => ({
    version: 1,
    nodes: nodes.map((n) => ({ id: n.id, type: n.type ?? 'text', position: n.position, data: n.data })),
    edges: edges.map((e) => ({ id: e.id, source: e.source, sourceHandle: e.sourceHandle ?? 'out', target: e.target, targetHandle: e.targetHandle ?? 'in' })),
  }), [nodes, edges])

  const days = useMemo(() => {
    const out: { day: string; items: SnapshotMeta[] }[] = []
    for (const v of list ?? []) {
      const day = dayLabel(new Date(v.createdAt))
      const last = out[out.length - 1]
      if (last?.day === day) last.items.push(v); else out.push({ day, items: [v] })
    }
    return out
  }, [list])

  const meta = list?.find((v) => v.id === sel)
  const graph = sel ? graphs[sel] : undefined
  const changes = graph ? diff(graph, now) : []

  const keepNow = async () => {
    if (!projectId || busy) return
    setBusy(true)
    try {
      await save()
      const v = await api.snapshotNow(projectId, naming?.trim() || undefined)
      setNaming(null)
      await load(v.id)
      showToast('已保存当前版本')
    } catch (e) { showToast(`保存版本失败：${(e as Error).message}`, { tone: 'error' }) } finally { setBusy(false) }
  }
  const restore = async () => {
    if (!meta || busy) return
    setBusy(true)
    const r = await restoreSnapshot(meta.id)
    setBusy(false)
    if (!r) return
    close()
    showToast(`已恢复到 ${stamp(meta.createdAt)} 的版本`, {
      ms: 12000,
      action: { label: '撤销', run: () => void restoreSnapshot(r.backupId).then((u) => { if (u) showToast('已撤销恢复') }) },
    })
  }
  const download = () => {
    if (!graph || !meta) return
    const d = new Date(meta.createdAt)
    const name = `${projectName || 'canvas'}-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`
    const blob = new Blob([JSON.stringify({ format: 'haizhu-canvas', version: 1, name, exportedAt: new Date().toISOString(), graph }, null, 2)], { type: 'application/json' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `${name}.haizhu.json`
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 2000)
  }

  return (
    <div className="modal-back" ref={backRef} onMouseDown={(e) => { if (e.target === e.currentTarget) close() }}>
      <div className="modal history" ref={panelRef} role="dialog" aria-label="版本记录" data-testid="history">
        <div className="modal-head">
          <h2>版本记录</h2>
          <span className="hsub">自动保存：第一次保存时、之后每 5 分钟、一次删除较多节点之前</span>
          {naming === null
            ? <button className="btn sm" onClick={() => setNaming('')} disabled={busy} data-testid="history-keep"><Bookmark />保存当前版本</button>
            : (
              <form className="hname" onSubmit={(e) => { e.preventDefault(); void keepNow() }}>
                <input autoFocus value={naming} onChange={(e) => setNaming(e.target.value)} maxLength={60} placeholder="版本名称（可不填）" aria-label="版本名称" data-testid="history-name" />
                <button className="btn primary sm" type="submit" disabled={busy} data-testid="history-keep-confirm">保存</button>
              </form>
            )}
          <button className="btn icon ghost" onClick={close} aria-label="关闭"><X /></button>
        </div>
        <div className="modal-body">
          <aside className="hlist" aria-label="版本列表">
            {list === null && <div className="hempty"><LoaderCircle className="spin" aria-hidden="true" /></div>}
            {list?.length === 0 && (
              <div className="hempty" data-testid="history-empty">
                <History aria-hidden="true" />
                <p>还没有历史版本。</p>
                <p className="muted">画布保存后会自动留下版本；也可以点「保存当前版本」，在大改之前留一份。</p>
              </div>
            )}
            {days.map((d) => (
              <section key={d.day}>
                <h3>{d.day}</h3>
                {d.items.map((v) => (
                  <button key={v.id} className={`hitem${v.id === sel ? ' on' : ''}`} onClick={() => setSel(v.id)} aria-pressed={v.id === sel} data-testid="history-item">
                    <span className="t">{hm(new Date(v.createdAt))}</span>
                    <span className="grow">
                      <span className="nm">{v.label || REASON[v.reason]}</span>
                      <small>{v.label ? `${REASON[v.reason]} · ` : ''}{v.nodes} 个节点 · {v.edges} 条连线</small>
                    </span>
                    <span className={`hreason r-${v.reason}`} aria-hidden="true" />
                  </button>
                ))}
              </section>
            ))}
          </aside>
          <section className="hmain">
            {meta ? (
              <>
                <div className="hmain-head">
                  <div className="grow">
                    <div className="nm">{meta.label || REASON[meta.reason]} · {stamp(meta.createdAt)}</div>
                    <div className="muted" data-testid="history-diff">{graph ? (changes.length ? `恢复后：${changes.join('；')}` : '和现在的画布相同') : '读取中…'}</div>
                  </div>
                  <button className="btn sm ghost" onClick={download} disabled={!graph} data-testid="history-download"><Download />下载 JSON</button>
                  {confirm ? (
                    <span className="hconfirm">
                      <span className="muted">现在的画布会先存为一个版本</span>
                      <button className="btn sm" onClick={() => setConfirm(false)}>取消</button>
                      <button className="btn sm primary" onClick={() => void restore()} disabled={busy} data-testid="history-restore-confirm">{busy ? <LoaderCircle className="spin" /> : <RotateCcw />}确认恢复</button>
                    </span>
                  ) : (
                    <button className="btn sm primary" onClick={() => setConfirm(true)} disabled={!graph || !changes.length || running} title={running ? '画布正在运行，等运行结束后再恢复' : undefined} data-testid="history-restore"><RotateCcw />恢复此版本</button>
                  )}
                </div>
                {graph ? <Preview key={meta.id} graph={graph} /> : <div className="hprev empty"><LoaderCircle className="spin" aria-hidden="true" /></div>}
                <p className="hfoot muted">预览只读。自动保存的版本保留最近 30 个，手动保存和恢复前备份共保留 20 个；删除画布时一起删除。</p>
              </>
            ) : list?.length ? null : <div className="hprev empty"><span>选择左侧的一个版本查看</span></div>}
          </section>
        </div>
      </div>
    </div>
  )
}
