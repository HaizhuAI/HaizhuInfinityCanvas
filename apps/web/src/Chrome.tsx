import { useEffect, useRef, useState } from 'react'
import { NodeToolbar, Position, useReactFlow, useStore as useFlowStore } from '@xyflow/react'
import { useShallow } from 'zustand/react/shallow'
import {
  AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignHorizontalDistributeCenter, AlignStartHorizontal, AlignStartVertical, AlignVerticalDistributeCenter,
  Blocks, BookMarked, Camera, Contact, Expand, FolderArchive, Move, ZoomIn, SquarePen, Grid3x3, Grip, Group, Hand, LayoutGrid, Magnet, Map as MapIcon, MousePointer2, ChevronLeft, ChevronRight, Download, Images, LayoutDashboard, Maximize, Minus, Plus, Redo2, Settings as SettingsIcon, Square, Undo2, X,
} from 'lucide-react'
import { isGroup, type ArrangeKind, type NodeOutputs } from '@hzc/core'
import { redo, undo } from './history'
import { MOD } from './Overlays'
import { assetUrl } from './api'
import { enterOverlay } from './motion'
import { useStore } from './store'

/** Left icon rail: switches the left panel; settings at the bottom. */
export function Rail() {
  const panel = useStore((s) => s.leftPanel)
  const setPanel = useStore((s) => s.setLeftPanel)
  const openSettings = useStore((s) => s.setSettingsOpen)
  const btn = (id: 'library' | 'assets' | 'prompts' | 'packs', label: string, Icon: typeof Blocks) => (
    <button className={`rail-btn${panel === id ? ' on' : ''}`} aria-label={label} aria-pressed={panel === id} data-testid={`rail-${id}`}
      onClick={() => setPanel(panel === id ? null : id)}>
      <Icon aria-hidden="true" /><span className="tip" aria-hidden="true">{label}</span>
    </button>
  )
  const openProjects = useStore((s) => s.setProjectsOpen)
  const openCharacterStudio = useStore((s) => s.openCharacterStudio)
  const hasProject = useStore((s) => !!s.projectId)
  return (
    <nav className="rail" aria-label="工作区">
      <button className="rail-btn" aria-label="我的画布" onClick={() => openProjects(true)} data-testid="rail-projects">
        <LayoutGrid aria-hidden="true" /><span className="tip" aria-hidden="true">我的画布</span>
      </button>
      <span className="rail-div" aria-hidden="true" />
      {btn('library', '组件库', Blocks)}
      {btn('assets', '素材库', Images)}
      {btn('prompts', '提示词库', BookMarked)}
      {btn('packs', '素材包', FolderArchive)}
      <button className="rail-btn" aria-label="角色工坊" onClick={() => openCharacterStudio()} disabled={!hasProject} data-testid="rail-character-studio">
        <Contact aria-hidden="true" /><span className="tip" aria-hidden="true">角色工坊</span>
      </button>
      <span className="rail-sep" />
      <button className="rail-btn" aria-label="设置" onClick={() => openSettings(true)} data-testid="rail-settings">
        <SettingsIcon aria-hidden="true" /><span className="tip" aria-hidden="true">设置</span>
      </button>
    </nav>
  )
}

/**
 * Lay the canvas out left to right, then fit it; undo restores the previous arrangement. With two or
 * more nodes selected only those are arranged (from where the selection starts), the rest stay put.
 */
export function tidyCanvas(fitView: (o: { padding: number; maxZoom: number; duration: number; nodes?: { id: string }[] }) => Promise<boolean> | unknown) {
  const st = useStore.getState()
  const sel = st.nodes.filter((n) => n.selected && !isGroup(n))
  const only = sel.length >= 2
  const moved = st.tidy(only)
  if (!moved) { st.showToast('已经很整齐了'); return }
  requestAnimationFrame(() => void fitView({ padding: 0.15, maxZoom: 1, duration: 350, nodes: only ? sel.map((n) => ({ id: n.id })) : undefined }))
  st.showToast(only ? `已整理所选的 ${moved} 个节点` : `已整理 ${moved} 个节点`, { action: { label: '撤销', run: () => void undo() } })
}

const ARRANGE: { kind: ArrangeKind; label: string; Icon: typeof Blocks; sep?: boolean }[] = [
  { kind: 'left', label: '左对齐', Icon: AlignStartVertical },
  { kind: 'hcenter', label: '水平居中', Icon: AlignCenterVertical },
  { kind: 'right', label: '右对齐', Icon: AlignEndVertical },
  { kind: 'top', label: '顶对齐', Icon: AlignStartHorizontal, sep: true },
  { kind: 'vcenter', label: '垂直居中', Icon: AlignCenterHorizontal },
  { kind: 'bottom', label: '底对齐', Icon: AlignEndHorizontal },
  { kind: 'hspace', label: '水平等距', Icon: AlignHorizontalDistributeCenter, sep: true },
  { kind: 'vspace', label: '垂直等距', Icon: AlignVerticalDistributeCenter },
  { kind: 'spread', label: '拉开重叠', Icon: Expand, sep: true },
]

/**
 * 多选工具条 (rc.21, after BeefTV's multi-select bar): above two or more selected nodes — align,
 * space evenly, tidy just these, frame them in a group. Each is one undo step.
 */
export function SelectionBar() {
  const ids = useStore(useShallow((s) => s.nodes.filter((n) => n.selected && !isGroup(n)).map((n) => n.id)))
  const dragging = useStore((s) => s.nodes.some((n) => n.dragging))
  const { fitView } = useReactFlow()
  if (ids.length < 2) return null
  const st = useStore.getState()
  const arrange = (kind: ArrangeKind, label: string) => {
    const moved = st.arrange(kind)
    st.showToast(moved ? `${label}：移动了 ${moved} 个节点` : '已经是这样排的了', moved ? { action: { label: '撤销', run: () => void undo() } } : undefined)
  }
  return (
    <NodeToolbar nodeId={ids} isVisible={!dragging} position={Position.Top} offset={16}>
      <div className="selbar" role="toolbar" aria-label="对齐与排列" data-testid="selection-bar">
        <span className="count">{ids.length} 个节点</span>
        {ARRANGE.map(({ kind, label, Icon, sep }) => (
          <span key={kind} className="selbar-item">
            {(sep || kind === 'left') && <span className="sep" />}
            <button className="btn ghost xs icon" onClick={() => arrange(kind, label)} disabled={(kind === 'hspace' || kind === 'vspace') && ids.length < 3} aria-label={label} title={label} data-testid={`arrange-${kind}`}><Icon /></button>
          </span>
        ))}
        <span className="sep" />
        <button className="btn ghost xs icon" onClick={() => tidyCanvas(fitView)} aria-label="整理所选" title="整理所选：按连线从左到右排好" data-testid="tidy-selection"><LayoutDashboard /></button>
        <button className="btn ghost xs icon" onClick={() => { if (st.groupSelection()) st.showToast('已分组：拖动标题栏整组移动，双击标题改名') }} aria-label="分组" title={`分组（${MOD} G）`} data-testid="group-selection"><Group /></button>
        <span className="sep" />
        <button className="btn ghost xs icon" onClick={() => void st.downloadResults(ids)} aria-label="下载所选结果" title="下载所选结果：打包成一个 ZIP，按画布上从上到下、从左到右编号" data-testid="download-selection"><Download /></button>
      </div>
    </NodeToolbar>
  )
}

const GRID_NEXT = { lines: 'dots', dots: 'none', none: 'lines' } as const
const GRID_LABEL = { lines: '网格线', dots: '点阵', none: '无网格' } as const

/** Floating zoom / fit / quick-add bar (replaces React Flow's default controls). */
export function FloatingToolbar() {
  const { zoomIn, zoomOut, fitView, zoomTo } = useReactFlow()
  const zoomPct = useFlowStore((s) => Math.round(s.transform[2] * 100))
  const openPalette = useStore((s) => s.openPalette)
  const canUndo = useStore((s) => s.canUndo)
  const canRedo = useStore((s) => s.canRedo)
  const minimap = useStore((s) => s.minimap)
  const snap = useStore((s) => s.snap)
  const toggleView = useStore((s) => s.toggleView)
  const composerOpen = useStore((s) => s.composerOpen)
  const setComposerOpen = useStore((s) => s.setComposerOpen)
  const tool = useStore((s) => s.canvasTool)
  const setTool = useStore((s) => s.setCanvasTool)
  const grid = useStore((s) => s.gridStyle)
  const setGrid = useStore((s) => s.setGridStyle)
  const GridIcon = grid === 'lines' ? Grid3x3 : grid === 'dots' ? Grip : Square
  const wheel = useStore((s) => s.wheelMode)
  const setWheel = useStore((s) => s.setWheelMode)
  return (
    <div className="ftoolbar" role="toolbar" aria-label="画布工具">
      <div className="toolseg" role="radiogroup" aria-label="拖动空白处">
        <button className={`btn ghost sm icon${tool === 'select' ? ' on' : ''}`} role="radio" aria-checked={tool === 'select'} onClick={() => setTool('select')} aria-label="选择" title="选择（V）：拖动空白处框选；按住空格或中键拖动画布" data-testid="tool-select"><MousePointer2 /></button>
        <button className={`btn ghost sm icon${tool === 'hand' ? ' on' : ''}`} role="radio" aria-checked={tool === 'hand'} onClick={() => setTool('hand')} aria-label="抓手" title="抓手（H）：拖动空白处移动画布；Shift 拖动框选" data-testid="tool-hand"><Hand /></button>
      </div>
      <span className="sep" />
      <button className={`btn ghost sm icon${minimap ? ' on' : ''}`} onClick={() => toggleView('minimap')} aria-pressed={minimap} aria-label="小地图" title={minimap ? '隐藏小地图' : '显示小地图'} data-testid="toggle-minimap"><MapIcon /></button>
      <button className={`btn ghost sm icon${snap ? ' on' : ''}`} onClick={() => toggleView('snap')} aria-pressed={snap} aria-label="网格吸附" title={snap ? '关闭网格吸附' : '开启网格吸附：拖动时对齐网格'} data-testid="toggle-snap"><Magnet /></button>
      <button className="btn ghost sm icon" onClick={() => setGrid(GRID_NEXT[grid])} aria-label={`背景：${GRID_LABEL[grid]}`} title={`背景：${GRID_LABEL[grid]}（点击换成${GRID_LABEL[GRID_NEXT[grid]]}）`} data-testid="grid-style" data-grid={grid}><GridIcon /></button>
      <button className="btn ghost sm icon" onClick={() => setWheel(wheel === 'zoom' ? 'pan' : 'zoom')} aria-label={`滚轮：${wheel === 'zoom' ? '缩放' : '平移'}`}
        title={wheel === 'zoom' ? '滚轮：缩放（点击改为平移，适合触控板；按住 Ctrl / ⌘ 滚动仍是缩放）' : '滚轮：平移（按住 Ctrl / ⌘ 滚动缩放；点击改为缩放）'} data-testid="wheel-mode" data-wheel={wheel}>{wheel === 'zoom' ? <ZoomIn /> : <Move />}</button>
      <span className="sep" />
      <button className="btn ghost sm icon" onClick={() => undo()} disabled={!canUndo} aria-label="撤销" title={`撤销（${MOD} Z）`} data-testid="undo"><Undo2 /></button>
      <button className="btn ghost sm icon" onClick={() => redo()} disabled={!canRedo} aria-label="重做" title={`重做（${MOD} Shift Z）`} data-testid="redo"><Redo2 /></button>
      <span className="sep" />
      <button className="btn ghost sm icon" onClick={() => void zoomOut({ duration: 160 })} aria-label="缩小"><Minus /></button>
      <button className="zoom-label" onClick={() => void zoomTo(1, { duration: 200 })} title="恢复 100%" aria-label={`当前缩放 ${zoomPct}%，点击恢复 100%`}>{zoomPct}%</button>
      <button className="btn ghost sm icon" onClick={() => void zoomIn({ duration: 160 })} aria-label="放大"><Plus /></button>
      <span className="sep" />
      <button className="btn ghost sm icon" onClick={() => void fitView({ padding: 0.2, maxZoom: 1, duration: 300 })} aria-label="适应画布" title="适应画布（Shift 1）" data-testid="fit-view"><Maximize /></button>
      <button className="btn ghost sm icon" onClick={() => tidyCanvas(fitView)} aria-label="整理画布" title="整理画布：从左到右排好（可撤销）" data-testid="tidy"><LayoutDashboard /></button>
      <span className="sep" />
      <button className="btn ghost sm" onClick={() => openPalette()} aria-label="快速添加"><Plus />添加 <kbd>/</kbd></button>
      <span className="sep" />
      <button className={`btn ghost sm${composerOpen ? ' on' : ''}`} onClick={() => setComposerOpen(!composerOpen)} aria-pressed={composerOpen} title={composerOpen ? '收起生成栏' : '打开生成栏：写一句话直接生成'} data-testid="toggle-composer"><SquarePen />生成栏</button>
    </div>
  )
}

/** first image/video in a set of outputs (the main result shown for a version) */
function firstMedia(outputs: NodeOutputs | undefined): { assetId: string; mime: string } | undefined {
  for (const v of Object.values(outputs ?? {}).flat()) if ((v.type === 'image' || v.type === 'video') && 'assetId' in v) return { assetId: v.assetId, mime: v.mime }
  return undefined
}

/** Full-screen preview of an image or video. Esc closes; ← / → browse the node's versions. */
export function Lightbox() {
  const lb = useStore((s) => s.lightbox)
  const close = useStore((s) => s.openLightbox)
  const nodeId = lb?.nodeId
  const count = useStore((s) => (nodeId ? s.runStates[nodeId]?.versions ?? 0 : 0))
  const list = useStore((s) => (nodeId ? s.versionLists[nodeId] : undefined))
  const current = useStore((s) => (nodeId ? s.runStates[nodeId]?.outputs : undefined))
  const running = useStore((s) => s.runId !== null)
  const loadVersions = useStore((s) => s.loadVersions)
  const switchTo = useStore((s) => s.useVersion)
  const showToast = useStore((s) => s.showToast)
  const [idx, setIdx] = useState<number | null>(null) // null = the version in use
  const ref = useRef<HTMLDivElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const saveFrame = useStore((s) => s.saveFrame)
  const asc = list && count >= 2 ? [...list].reverse() : undefined
  const curIdx = asc ? asc.findIndex((v) => JSON.stringify(v.outputs) === JSON.stringify(current)) : -1
  const shownIdx = idx ?? curIdx
  const step = (d: number) => { if (asc) setIdx(Math.min(asc.length - 1, Math.max(0, (idx ?? curIdx) + d))) }
  useEffect(() => { setIdx(null) }, [lb])
  useEffect(() => { if (nodeId && count >= 2 && !list) void loadVersions(nodeId).catch(() => undefined) }, [nodeId, count, list, loadVersions])
  useEffect(() => {
    if (!lb) return
    enterOverlay(ref.current)
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close(null)
      if (e.key === 'ArrowLeft') step(-1)
      if (e.key === 'ArrowRight') step(1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [lb, close, asc?.length, idx, curIdx]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!lb) return null
  const shown = (asc && shownIdx >= 0 ? firstMedia(asc[shownIdx]!.outputs) : undefined) ?? { assetId: lb.assetId, mime: lb.mime }
  const url = assetUrl(shown.assetId)
  return (
    <div className="lightbox" ref={ref} role="dialog" aria-label="预览" data-testid="lightbox" onMouseDown={(e) => { if (e.target === e.currentTarget) close(null) }}>
      <div className="lightbox-bar">
        <span className="nm">{lb.name ?? (shown.mime.startsWith('video/') ? '视频' : '图片')}</span>
        {asc && shownIdx >= 0 && (
          <span className="lb-versions" data-testid="lightbox-versions">
            <button className="btn sm" onClick={() => step(-1)} disabled={shownIdx <= 0} aria-label="上一版（←）"><ChevronLeft /></button>
            第 {shownIdx + 1} / {asc.length} 版{shownIdx === curIdx ? '（当前）' : ''}
            <button className="btn sm" onClick={() => step(1)} disabled={shownIdx >= asc.length - 1} aria-label="下一版（→）"><ChevronRight /></button>
          </span>
        )}
        {asc && shownIdx >= 0 && shownIdx !== curIdx && (
          <button className="btn sm primary" disabled={running} data-testid="lightbox-use"
            onClick={() => { const v = asc[shownIdx]!; void switchTo(nodeId!, v.seq).then(() => { setIdx(null); showToast(`已切换到第 ${shownIdx + 1} 版`) }) }}>使用这一版</button>
        )}
        {shown.mime.startsWith('video/') && (
          <button className="btn sm" data-testid="lightbox-save-frame" title="把暂停处的画面保存成图片节点（可以作首帧、参考图）"
            onClick={() => { const t = videoRef.current?.currentTime ?? 0; videoRef.current?.pause(); void saveFrame(shown.assetId, t, nodeId) }}><Camera />保存这一帧</button>
        )}
        <a className="btn sm" href={url} download={lb.name ?? true}><Download />下载</a>
        <button className="btn sm icon" onClick={() => close(null)} aria-label="关闭预览"><X /></button>
      </div>
      <div className="lightbox-stage" onMouseDown={(e) => { if (e.target === e.currentTarget) close(null) }}>
        {shown.mime.startsWith('video/') ? <video ref={videoRef} key={url} src={url} controls autoPlay /> : <img src={url} alt={lb.name ?? ''} />}
      </div>
    </div>
  )
}
