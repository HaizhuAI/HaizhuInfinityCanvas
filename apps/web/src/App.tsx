import { Component, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Background, BackgroundVariant, MiniMap, ReactFlow, SelectionMode, ReactFlowProvider, useReactFlow, useStore as useFlowStore, type Edge, type NodeMouseHandler, type OnConnectEnd, type OnNodeDrag } from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { ArrowRight, Bot, Check, ChevronDown, Coins, Crosshair, Undo2, Download, Film, FileUp, CircleStop, CloudCheck, History, Image as ImageIcon, Info, LoaderCircle, MessagesSquare, Package, PanelRightOpen, Play, Plus, Sparkles, TriangleExclamationPoint, Keyboard, LayoutGrid, Moon, Sun, X } from 'lucide-react'
import { MAX_DOCUMENT_BYTES, NODE_TYPE_MAP, buildCharacterCanvas, characterHandle, decodeText, findFreeSpot, documentKind, documentTitle, groupMembers, isGroup, normalizeDocumentText, subjectOf, subjectsOf } from '@hzc/core'
import { HzcNode, RUNNABLE } from './CanvasNode'
import { Composer } from './Composer'
import { GroupNode } from './Group'
import { FloatingToolbar, Lightbox, Rail, SelectionBar } from './Chrome'
import { CanvasHelpers, ContextMenu, PreflightDialog, ShortcutsSheet, ToastView, useEscape, type CtxMenu } from './Overlays'
import { copySelection, duplicateSelection, leaveCopies, paste } from './clipboard'
import { initHistory, redo, undo } from './history'
import { CommandPalette } from './CommandPalette'
import { DND_MIME, readDrag } from './dnd'
import { CATEGORY_COLOR, Mark, NODE_ICON, PORT_COLOR } from './icons'
import { Inspector } from './Inspector'
import { Assistant } from './Assistant'
import { Assets, Library, PromptLibrary } from './LeftPanel'
import { AssetPacksPanel } from './AssetPacksPanel'
import { enterMenu, enterOverlay } from './motion'
import { TEMPLATES } from './templates'
import { inspectorPref, setInspectorPref, resolvedTheme, setThemePref } from './theme'
import { useAddNode } from './useAddNode'
import { formatMoney } from './money'
import { defaultProfileFor, frameSize, uid, useStore, type CanvasNode, type State } from './store'
import { useShallow } from 'zustand/react/shallow'
import { api, bundleUrl } from './api'
import type { ProjectGraph } from '@hzc/core'
import type { CharacterStudioExistingSubject, CharacterStudioSubmission } from './CharacterStudio'
import './workbench.css'

const CharacterStudio = lazy(() => import('./CharacterStudio').then(({ CharacterStudio }) => ({ default: CharacterStudio })))
const Settings = lazy(() => import('./Settings').then(({ Settings }) => ({ default: Settings })))
const CreationWorkbench = lazy(() => import('./CreationWorkbench').then(({ CreationWorkbench }) => ({ default: CreationWorkbench })))
const WalletModal = lazy(() => import('./WalletModal').then(({ WalletModal }) => ({ default: WalletModal })))
const StoryboardTable = lazy(() => import('./StoryboardTable').then(({ StoryboardTable }) => ({ default: StoryboardTable })))
const Timeline = lazy(() => import('./Timeline').then(({ Timeline }) => ({ default: Timeline })))
const ImageTools = lazy(() => import('./ImageTools').then(({ ImageTools }) => ({ default: ImageTools })))
import { CompareSetup, CompareView } from './Compare'
const Projects = lazy(() => import('./Projects').then(({ Projects }) => ({ default: Projects })))
const CanvasHistory = lazy(() => import('./CanvasHistory').then(({ CanvasHistory }) => ({ default: CanvasHistory })))
const Review = lazy(() => import('./Review').then(({ Review }) => ({ default: Review })))

export const APP_VERSION = 'v1.0.0-rc.35'

const nodeTypes = {
  ...Object.fromEntries(
    ['text', 'image', 'video', 'audio', 'subject', 'batch', 'llm', 'vlm', 'image-gen', 'video-gen', 'tts', 'image-reverse', 'video-reverse', 'director', 'preview', 'export'].map((t) => [t, HzcNode]),
  ),
  group: GroupNode,
}

const fmt = formatMoney

/** Shown before any run that generates media or has a priced provider call. */
function ConfirmRun() {
  const pending = useStore((s) => s.pendingRun)
  const runNodes = useStore((s) => s.runNodes)
  const dismiss = useStore((s) => s.dismissPendingRun)
  const backRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  useEffect(() => { if (pending) enterOverlay(panelRef.current, backRef.current) }, [pending])
  useEscape(dismiss, !!pending)
  if (!pending) return null
  const { estimate } = pending
  const calls = estimate.items.filter((i) => !i.cached)
  const reused = estimate.items.length - calls.length
  // a node that runs once per batch entry makes (entries − reused) × variations calls
  const timesOf = (i: (typeof calls)[number]) => (i.batch ? i.batch.items - i.batch.cached : 1) * (i.count ?? 1)
  const total = calls.reduce((n, i) => n + timesOf(i), 0)
  const reusedEntries = calls.reduce((n, i) => n + (i.batch?.cached ?? 0), 0)
  const over = calls.filter((i) => i.batch?.over)
  const totals = Object.entries(estimate.totals)
  return (
    <div className="modal-back" ref={backRef} onMouseDown={(e) => { if (e.target === e.currentTarget) dismiss() }}>
      <div className="modal confirm" ref={panelRef} role="dialog" aria-label="确认运行">
        <div className="modal-head"><h2>确认运行</h2><button className="btn icon ghost" onClick={dismiss} aria-label="关闭"><X /></button></div>
        <div className="pane">
          <div className="muted" data-testid="estimate-summary">本次将调用 {total} 次模型服务{reused > 0 ? `，另有 ${reused} 个节点复用已有结果（不再计费）` : ''}{reusedEntries > 0 ? `，批量中 ${reusedEntries} 条复用已有结果` : ''}。</div>
          <div className="est-list">
            {calls.map((i) => (
              <div className="est-row" key={i.nodeId}>
                <div className="txt"><div className="nm">{i.label}</div><div className="ds">{i.profileName ?? '未绑定模型'}{i.generative ? ' · 生成类调用' : ''}
                  {i.batch && !i.batch.over && <span className="est-batch" data-testid="estimate-batch"> · 批量 {i.batch.items} 条{i.batch.cached ? `（复用 ${i.batch.cached}）` : ''}{(i.count ?? 1) > 1 ? ` × 每条 ${i.count} 个` : ''} = {timesOf(i)} 次</span>}
                  {i.batch?.over && <span className="est-over"> · 批量组合超过单次上限，不会运行</span>}
                </div></div>
                <span className="price">{i.cost ? fmt(i.cost.amount, i.cost.currency) : '未设置单价'}</span>
              </div>
            ))}
          </div>
          <div className="est-total"><span>预估费用</span><span className="num" data-testid="estimate-total">{totals.length ? totals.map(([c, n]) => fmt(n, c)).join(' + ') : '—'}</span></div>
          {over.length > 0 && <div className="err" style={{ marginTop: 8 }} data-testid="estimate-over">「{over.map((i) => i.label).join('」「')}」的批量组合超过单次上限：减少条目、调低批量节点的「每次最多」，或在属性面板改用「配对」。其余节点照常运行。</div>}
          {estimate.unpriced > 0 && <div className="hint" style={{ marginTop: 8 }}><Info aria-hidden="true" />{estimate.unpriced} 次调用未设置单价，可在「设置 → 模型档案」为模型填写每次调用的费用。</div>}
        </div>
        <div className="foot">
          <button className="btn" onClick={dismiss} data-testid="confirm-cancel">取消</button>
          <button className="btn primary" onClick={() => void runNodes(pending.nodeIds, pending.force, { confirmed: true, checked: true })} data-testid="confirm-run"><Play />确认运行</button>
        </div>
      </div>
    </div>
  )
}

/** Centre of the top bar: the canvas name (inline rename) with a menu to switch or create canvases. */
function ProjectMenu() {
  const { projects, projectId, projectName } = useStore(useShallow((s) => ({ projects: s.projects, projectId: s.projectId, projectName: s.projectName })))
  const { openProject, newProject, renameProject } = useStore.getState()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (!open) return
    enterMenu(menuRef.current)
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open])
  return (
    <div className="project" ref={ref}>
      <input className="pname" value={projectName} onChange={(e) => renameProject(e.target.value)} aria-label="画布名称" title="点击重命名" />
      <input ref={fileRef} type="file" accept=".hzc,.zip,.json,application/json,application/zip" hidden data-testid="import-file" onChange={(e) => { const f = e.target.files?.[0]; setOpen(false); if (f) void importCanvas(f); e.target.value = '' }} />
      <button className="btn ghost xs icon" onClick={() => setOpen((o) => !o)} aria-label="切换或新建画布" aria-expanded={open} data-testid="project-menu"><ChevronDown /></button>
      {open && (
        <div className="menu" role="menu" ref={menuRef}>
          <div className="menu-label">我的画布</div>
          {projects.map((p) => (
            <button key={p.id} role="menuitem" className={`menu-item${p.id === projectId ? ' on' : ''}`} onClick={() => { setOpen(false); if (p.id !== projectId) void openProject(p.id) }}>
              <span className="grow">{p.id === projectId ? projectName : p.name}</span>{p.id === projectId && <Check aria-hidden="true" />}
            </button>
          ))}
          <div className="menu-sep" />
          <button role="menuitem" className="menu-item" onClick={() => { setOpen(false); void newProject() }} data-testid="new-project"><Plus aria-hidden="true" />新建画布</button>
          <button role="menuitem" className="menu-item" onClick={() => { setOpen(false); useStore.getState().setProjectsOpen(true) }} data-testid="manage-projects"><LayoutGrid aria-hidden="true" />管理全部画布…</button>
          <button role="menuitem" className="menu-item" onClick={() => { setOpen(false); useStore.getState().setHistoryOpen(true) }} data-testid="menu-history"><History aria-hidden="true" />版本记录…</button>
          <div className="menu-sep" />
          <div className="menu-label">备份与分享</div>
          <button role="menuitem" className="menu-item" onClick={() => { setOpen(false); void exportBundle() }} data-testid="export-bundle"><Package aria-hidden="true" /><span className="grow">导出项目包<small>.hzc · 含素材与生成结果</small></span></button>
          <button role="menuitem" className="menu-item" onClick={() => { setOpen(false); exportCanvas() }} data-testid="export-canvas"><Download aria-hidden="true" /><span className="grow">仅导出画布结构<small>.json · 不含素材，适合当模板</small></span></button>
          <button role="menuitem" className="menu-item" onClick={() => fileRef.current?.click()} data-testid="import-canvas"><FileUp aria-hidden="true" />导入项目包或画布文件…</button>
        </div>
      )}
    </div>
  )
}

/** Keeps a rendering fault from blanking the window: shows what happened and a way back. */
class ErrorBoundary extends Component<{ children: ReactNode }, { error?: Error }> {
  state: { error?: Error } = {}
  static getDerivedStateFromError(error: Error) { return { error } }
  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="canvas-empty" role="alert" style={{ position: 'relative' }}>
        <div className="empty-card">
          <h2>界面遇到了一个问题</h2>
          <p>你的画布已经自动保存在本机。重新加载即可继续；如果反复出现，请把下面这行信息告诉我们。</p>
          <pre className="err" style={{ marginBottom: 16 }}>{this.state.error.message}</pre>
          <button className="btn primary" onClick={() => location.reload()}>重新加载</button>
        </div>
      </div>
    )
  }
}

/** A portable copy of the current canvas (graph only — media stays in the local asset store). */
function exportCanvas() {
  const { projectName, nodes, edges } = useStore.getState()
  const graph: ProjectGraph = {
    version: 1,
    nodes: nodes.map((n) => ({ id: n.id, type: n.type ?? 'text', position: n.position, data: n.data })),
    edges: edges.map((e) => ({ id: e.id, source: e.source, sourceHandle: e.sourceHandle ?? 'out', target: e.target, targetHandle: e.targetHandle ?? 'in' })),
  }
  const blob = new Blob([JSON.stringify({ format: 'haizhu-canvas', version: 1, name: projectName, exportedAt: new Date().toISOString(), graph }, null, 2)], { type: 'application/json' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `${projectName || 'canvas'}.haizhu.json`
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 2000)
}

/** Saves first (the server bundles the saved graph), then lets the browser download the .hzc. */
async function exportBundle() {
  const s = useStore.getState()
  if (!s.projectId) return
  await s.save()
  if (useStore.getState().saveState === 'error') return
  const a = document.createElement('a')
  a.href = bundleUrl(s.projectId)
  a.download = `${s.projectName || 'canvas'}.hzc`
  document.body.appendChild(a)
  a.click()
  a.remove()
}

async function importCanvas(file: File) {
  const s = useStore.getState()
  try {
    const head = new Uint8Array(await file.slice(0, 2).arrayBuffer())
    if (head[0] === 0x50 && head[1] === 0x4b) { // "PK": a project bundle
      s.showToast('正在导入项目包…')
      const r = await api.importBundle(file)
      useStore.setState({ projects: await api.listProjects() })
      await s.openProject(r.project.id)
      void s.loadAssets()
      s.showToast(`已导入：${r.assets} 个素材、${r.results} 个生成结果${r.missing ? `；${r.missing} 个文件无法导入` : ''}`)
      return
    }
    const j = JSON.parse(await file.text()) as { format?: string; name?: string; graph?: ProjectGraph }
    if (j.format !== 'haizhu-canvas' || j.graph?.version !== 1 || !Array.isArray(j.graph.nodes) || !Array.isArray(j.graph.edges)) throw new Error('不是 Haizhu 画布文件')
    const p = await api.createProject(`${j.name ?? '导入的画布'}（导入）`, j.graph)
    useStore.setState({ projects: await api.listProjects() })
    await s.openProject(p.id)
    s.showToast('已导入画布。素材文件需要在本机素材库中存在才能显示。')
  } catch (e) { s.showToast(`导入失败：${(e as Error).message}`) }
}

const MOD_LABEL = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'
/** dropped files are laid out in cells this big: a wide node (336 px) with a picture fits without touching the next */
const DROP_CELL = { w: 380, h: 440 }

/**
 * Files dropped on the canvas (or pasted): media become input nodes (one per file); documents
 * (rc.23) become nodes too — .txt / .md / .docx a text node titled after the file, .csv a batch node.
 */
async function addMediaFiles(files: File[], at?: { x: number; y: number }) {
  const s = useStore.getState()
  const media = files.filter((f) => /^(image|video|audio)\//.test(f.type)).slice(0, 12)
  const docs = files.filter((f) => documentKind(f)).slice(0, 12)
  if (!media.length && !docs.length) {
    s.showToast(files.some((f) => /\.doc$/i.test(f.name)) ? '旧的 .doc 文件请先在 Word 里另存为 .docx' : '可以放入图片、视频、音频，或 .txt / .md / .docx / .csv 文档', { tone: 'error' })
    return
  }
  const el = document.querySelector('.react-flow__viewport') as HTMLElement | null
  // without a drop point, place near the top-left of the visible canvas
  const m = el ? new DOMMatrixReadOnly(getComputedStyle(el).transform) : new DOMMatrixReadOnly()
  const want = at ?? { x: (80 - m.e) / (m.a || 1), y: (80 - m.f) / (m.a || 1) }
  const total = media.length + docs.length
  const base = findFreeSpot(s.nodes, want, { w: Math.min(4, total) * DROP_CELL.w, h: Math.ceil(total / 4) * DROP_CELL.h })
  let i = 0
  let made = 0
  for (const f of docs) {
    const kind = documentKind(f)!
    if (f.size > MAX_DOCUMENT_BYTES) { s.showToast(`「${f.name}」太大（最多 10 MB）`, { tone: 'error' }); continue }
    try {
      const raw = kind === 'docx' ? await api.docxText(f) : decodeText(new Uint8Array(await f.arrayBuffer()))
      const text = kind === 'csv' ? raw.replace(/^\uFEFF/, '') : normalizeDocumentText(raw)
      if (!text.trim()) { s.showToast(`「${f.name}」里没有文字`, { tone: 'error' }); continue }
      const pos = { x: base.x + (i % 4) * DROP_CELL.w, y: base.y + Math.floor(i / 4) * DROP_CELL.h }
      const label = documentTitle(f.name, text)
      // a CSV is a list: each row's first column is one entry of a batch
      if (kind === 'csv') s.addNode('batch', pos, undefined, { text, label, params: { source: 'csv' } })
      else s.addNode('text', pos, undefined, { text, label })
      i++; made++
    } catch (e) { s.showToast(`读取「${f.name}」失败：${(e as Error).message}`, { tone: 'error' }) }
  }
  if (made && !media.length) { s.showToast(docs.length === 1 && documentKind(docs[0]!) === 'csv' ? '已把 CSV 放进一个批量节点：每行的第一列是一条' : `已添加 ${made} 个文档节点`); return }
  if (media.length) s.showToast(`正在上传 ${media.length} 个文件…`)
  for (const f of media) {
    try {
      const a = await api.uploadAsset(f)
      const kind = f.type.split('/')[0]!
      s.addNode(kind, { x: base.x + (i % 4) * DROP_CELL.w, y: base.y + Math.floor(i / 4) * DROP_CELL.h }, undefined, { assetId: a.id, mime: a.mime, label: f.name || '粘贴的' + ({ image: '图片', video: '视频', audio: '音频' }[kind] ?? '文件') })
      i++
    } catch (e) { s.showToast(`上传失败：${(e as Error).message}`, { tone: 'error' }) }
  }
  if (i > made) { void s.loadAssets(); s.showToast(made ? `已添加 ${i - made} 个素材节点和 ${made} 个文档节点` : `已添加 ${i} 个素材节点`) }
}

/** the latest change an agent (Claude Code …) made to this canvas: what changed, 定位, 撤销 (rc.23) */
function AgentChangeBar() {
  const c = useStore((s) => s.agentChange)
  const present = useStore((s) => (c ? c.nodeIds.filter((id) => s.nodes.some((n) => n.id === id)) : []).join(','))
  if (!c) return null
  const ids = present ? present.split(',') : []
  return (
    <div className="agent-bar" role="status" data-testid="agent-change">
      <Bot aria-hidden="true" />
      <span className="txt" title={`${c.client}：${c.summary}`}><b>{c.client}</b>：{c.summary}</span>
      {ids.length > 0 && <button className="btn xs ghost" onClick={() => { const st = useStore.getState(); useStore.setState({ nodes: st.nodes.map((n) => ({ ...n, selected: ids.includes(n.id) })) }); st.showNodes(ids) }} data-testid="agent-change-locate"><Crosshair />定位</button>}
      <button className="btn xs ghost" onClick={() => void useStore.getState().undoAgentChange()} title="只还原这次改动：之后你改过的节点保持不动" data-testid="agent-change-undo"><Undo2 />撤销</button>
      <button className="btn xs ghost icon" onClick={() => useStore.getState().dismissAgentChange()} aria-label="知道了"><X /></button>
    </div>
  )
}

/** quick light / dark switch (Settings › 外观 still offers "follow the system") */
function ThemeToggle() {
  const [theme, setTheme] = useState(resolvedTheme())
  useEffect(() => { const on = (e: Event) => setTheme((e as CustomEvent<'dark' | 'light'>).detail); window.addEventListener('hzc:theme', on); return () => window.removeEventListener('hzc:theme', on) }, [])
  const next = theme === 'dark' ? 'light' : 'dark'
  return (
    <button className="btn ghost sm icon" onClick={() => setThemePref(next)} aria-label={next === 'light' ? '切换到浅色' : '切换到深色'} title={next === 'light' ? '切换到浅色' : '切换到深色'} data-testid="theme-toggle">
      {theme === 'dark' ? <Sun /> : <Moon />}
    </button>
  )
}

/** "运行中 2 / 5" while a run is in progress */
function RunProgress() {
  const ids = useStore((s) => s.runNodeIds)
  const done = useStore((s) => ids.filter((id) => ['done', 'cached', 'error', 'skipped', 'cancelled'].includes(s.runStates[id]?.status ?? '')).length)
  // independent nodes run at the same time: say how many are going right now
  const active = useStore((s) => ids.filter((id) => s.runStates[id]?.status === 'running').length)
  if (!ids.length) return null
  return (
    <span className="run-progress" role="status" data-testid="run-progress" title={active > 1 ? `${active} 个节点正在同时运行` : undefined}>
      <span className="bar" style={{ '--p': `${Math.round((done / ids.length) * 100)}%` } as React.CSSProperties} aria-hidden="true" />
      运行中 {done} / {ids.length}{active > 1 && <span className="par" data-testid="run-parallel">· 同时 {active} 个</span>}
    </span>
  )
}

function SaveIndicator() {
  const state = useStore((s) => s.saveState)
  const blocked = useStore((s) => s.saveBlocked)
  const label = { idle: '', dirty: '未保存', saving: '保存中…', saved: '已保存', error: blocked ? '保存失败' : '保存失败 · 自动重试' }[state]
  return (
    <span className={`save ${state}`} data-testid="save-state" role="status" title={state === 'error' ? '修改已保存在本浏览器；服务恢复后会自动保存' : undefined}>
      {state === 'saving' && <LoaderCircle className="spin" aria-hidden="true" />}
      {state === 'saved' && <CloudCheck aria-hidden="true" />}
      {state === 'error' && <TriangleExclamationPoint aria-hidden="true" />}
      {label}
    </span>
  )
}

function EmptyState() {
  const openSettings = useStore((s) => s.openSettings)
  const openPalette = useStore((s) => s.openPalette)
  const hasProfiles = useStore((s) => s.profiles.length > 0)
  const edition = useStore((s) => s.edition)
  const setSurface = useStore((s) => s.setSurface)
  const { addTemplate } = useAddNode()
  return (
    <div className="canvas-empty">
      <div className="empty-card">
        <h2>从模板开始一条流程</h2>
        <p>每个模板是一组连好的节点，选上你接入的模型就能运行。也可以从左侧拖入单个节点，或切换到独立生图 / 视频工作台快速创作。</p>
        <div className="tpl-grid">
          {TEMPLATES.filter((t) => t.featured).map((t) => (
            <button key={t.id} className="tpl" onClick={() => addTemplate(t.graph())} data-testid={`template-${t.id}`}>
              <span className="flow" aria-hidden="true">
                {t.flow.map((type, i) => {
                  const Icon = NODE_ICON[type]!
                  const d = NODE_TYPE_MAP[type]!
                  return (
                    <span key={i} style={{ display: 'contents' }}>
                      {i > 0 && <ArrowRight />}
                      <span className="chip-ico sm" style={{ '--c': CATEGORY_COLOR[d.category] } as React.CSSProperties}><Icon /></span>
                    </span>
                  )
                })}
              </span>
              <span className="nm">{t.name}</span>
              <span className="ds">{t.description}</span>
            </button>
          ))}
        </div>
        <div className="empty-actions">
          {!hasProfiles && edition === 'open' && <button className="btn primary" onClick={() => openSettings({ addKind: 'llm' })} data-testid="empty-add-model"><Plus />接入第一个模型</button>}
          <button className="btn" onClick={() => openPalette()}><LayoutGrid />浏览全部节点 <kbd>/</kbd></button>
          <button className="btn ghost" onClick={() => setSurface('image')}><Sparkles />去生图工作台</button>
          <span>或从左侧拖入 · 双击空白处添加</span>
        </div>
      </div>
    </div>
  )
}

/** ids of running nodes as one string (a stable selector value): their incoming wires animate */
const runningKey = (st: State) => Object.keys(st.runStates).filter((id) => st.runStates[id]!.status === 'running').sort().join(',')
/** minimap: the layout in quiet greys, the selected node in the accent (inline style, so tokens work) */
const miniColor = (n: { selected?: boolean }) => (n.selected ? 'var(--accent)' : 'var(--surface-3)')
const MINIMAP_STYLE = { width: 168, height: 112 }
const FAR_ZOOM = 0.4
const FIT_ON_OPEN = { maxZoom: 1, minZoom: 0.6, padding: 0.12 }
const SNAP_GRID: [number, number] = [24, 24]
// hand: a left drag on empty canvas pans (Shift drag selects); select: it draws a selection box and
// the middle button (or holding Space) pans
const PAN_BUTTONS = [0, 1]
const PAN_BUTTONS_SELECT = [1]
const DELETE_KEYS = ['Backspace', 'Delete']
const PRO_OPTIONS = { hideAttribution: true }
type StyledEdge = { src: Edge; stroke?: string; animated: boolean; out: Edge }

function Canvas() {
  // subscribe to what the canvas draws, not the whole store: typing in a node must not re-render the app
  const nodes = useStore((st) => st.nodes)
  const rawEdges = useStore((st) => st.edges)
  const snap = useStore((st) => st.snap)
  const minimap = useStore((st) => st.minimap)
  const tool = useStore((st) => st.canvasTool)
  const grid = useStore((st) => st.gridStyle)
  const wheel = useStore((st) => st.wheelMode)
  const running = useStore(runningKey)
  const s = useStore.getState() // actions only (they never change)
  // zoomed far out the text is unreadable: skip painting it (layout unchanged, so nothing moves)
  const far = useFlowStore((st) => st.transform[2] < FAR_ZOOM)
  const { screenToFlowPosition } = useReactFlow()
  const [fitOnOpen] = useState(() => useStore.getState().nodes.length > 0)
  const [ctx, setCtx] = useState<CtxMenu>(null)
  const closeCtx = useCallback(() => setCtx(null), [])

  const onDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    const pos = screenToFlowPosition({ x: e.clientX, y: e.clientY })
    if (e.dataTransfer.files.length && !e.dataTransfer.types.includes(DND_MIME)) { void addMediaFiles(Array.from(e.dataTransfer.files), pos); return }
    const p = readDrag(e)
    if (!p) return
    if ('assetId' in p) s.addNode(p.type, pos, undefined, { assetId: p.assetId, mime: p.mime, label: p.name })
    else if ('text' in p) s.addNode('text', pos, undefined, { text: p.text, label: p.label ?? '提示词' })
    else s.addNode(p.type, pos, p.profileId)
  }, [s, screenToFlowPosition])

  // Handlers passed to React Flow must keep their identity: some (e.g. onNodeContextMenu) are handed to
  // every node, and a new function each render would re-render all nodes on every keystroke.
  const onConnectEnd = useCallback<OnConnectEnd>((e, c) => {
    // a wire dropped on empty canvas: offer the nodes that fit, connect the one picked
    if (c.toNode || !c.fromNode || !c.fromHandle) return
    const p = 'changedTouches' in e ? e.changedTouches[0]! : e
    const at = screenToFlowPosition({ x: p.clientX, y: p.clientY })
    const out = c.fromHandle.type === 'source'
    useStore.getState().openPalette({ x: out ? at.x + 10 : at.x - 310, y: at.y - 60 }, { nodeId: c.fromNode.id, handleId: c.fromHandle.id ?? (out ? 'out' : 'in'), handleType: c.fromHandle.type })
  }, [screenToFlowPosition])
  const onNodeContextMenu = useCallback<NodeMouseHandler<CanvasNode>>((e, node) => {
    e.preventDefault()
    if (!node.selected) useStore.getState().selectNode(node.id)
    setCtx({ x: e.clientX, y: e.clientY, nodeId: node.id })
  }, [])
  const onPaneContextMenu = useCallback((e: MouseEvent | React.MouseEvent) => {
    e.preventDefault()
    setCtx({ x: e.clientX, y: e.clientY, at: screenToFlowPosition({ x: e.clientX - 150, y: e.clientY - 40 }) })
  }, [screenToFlowPosition])
  // dragging a group frame takes the nodes inside it along (those not dragged themselves)
  const groupDrag = useRef<{ start: Map<string, { x: number; y: number }>; members: Map<string, { x: number; y: number; frame: string }> } | null>(null)
  const onNodeDragStart = useCallback<OnNodeDrag<CanvasNode>>((e, _n, dragged) => {
    if (e.altKey && leaveCopies(dragged.map((d) => d.id))) useStore.getState().showToast('已复制（按住 Alt 拖动）', { action: { label: '撤销', run: () => void undo() } })
    const frames = dragged.filter((d) => isGroup(d))
    groupDrag.current = null
    if (!frames.length) return
    const moving = new Set(dragged.map((d) => d.id))
    const all = useStore.getState().nodes
    const members = new Map<string, { x: number; y: number; frame: string }>()
    for (const f of frames) for (const m of groupMembers({ position: f.position, size: frameSize(f) }, all)) if (!moving.has(m.id) && !members.has(m.id)) members.set(m.id, { ...m.position, frame: f.id })
    if (members.size) groupDrag.current = { start: new Map(frames.map((f) => [f.id, { ...f.position }])), members }
  }, [])
  const moveMembers = (dragged: CanvasNode[]) => {
    const g = groupDrag.current
    if (!g) return
    // where the frames are now (the store has the latest position; `dragged` may lag a frame behind)
    const live = new Map(useStore.getState().nodes.filter((n) => g.start.has(n.id)).map((n) => [n.id, n.position]))
    for (const d of dragged) if (!live.has(d.id) && g.start.has(d.id)) live.set(d.id, d.position)
    useStore.setState((st) => ({
      nodes: st.nodes.map((n) => {
        const m = g.members.get(n.id)
        const from = m && g.start.get(m.frame), to = m && live.get(m.frame)
        return m && from && to ? { ...n, position: { x: m.x + to.x - from.x, y: m.y + to.y - from.y } } : n
      }),
    }))
  }
  const onNodeDrag = useCallback<OnNodeDrag<CanvasNode>>((_e, _n, dragged) => moveMembers(dragged), []) // eslint-disable-line react-hooks/exhaustive-deps
  const onNodeDragStop = useCallback<OnNodeDrag<CanvasNode>>((_e, _n, dragged) => {
    if (!groupDrag.current) return
    // the last pointer move may come after the last drag event: settle on the final position
    moveMembers(dragged)
    requestAnimationFrame(() => { moveMembers(dragged); groupDrag.current = null; useStore.setState({ saveState: 'dirty' }) })
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // colour each edge by its source port's data type; animate it while its target runs.
  // Depend on `nodeTypesKey` rather than `nodes`, so dragging nodes or typing prompts never recomputes edges.
  const nodeTypesCache = useRef<{ nodes: CanvasNode[]; key: string }>({ nodes: [], key: '' })
  const nodeTypesKey = useStore((st) => {
    const prev = nodeTypesCache.current
    if (prev.nodes === st.nodes) return prev.key
    if (prev.nodes.length === st.nodes.length) {
      let same = true
      for (let i = 0; i < st.nodes.length; i++) {
        if (prev.nodes[i]!.id !== st.nodes[i]!.id || prev.nodes[i]!.type !== st.nodes[i]!.type) { same = false; break }
      }
      if (same) { prev.nodes = st.nodes; return prev.key }
    }
    const key = st.nodes.map((n) => `${n.id}:${n.type ?? ''}`).join('|')
    nodeTypesCache.current = { nodes: st.nodes, key }
    return key
  })
  const edgeCache = useRef(new Map<string, StyledEdge>())
  const edges = useMemo<Edge[]>(() => {
    const types = new Map(nodeTypesKey ? nodeTypesKey.split('|').map((pair) => { const idx = pair.indexOf(':'); return [pair.slice(0, idx), pair.slice(idx + 1)] as const }) : [])
    const live = new Set(running ? running.split(',') : [])
    const next = new Map<string, StyledEdge>()
    const out = rawEdges.map((e) => {
      const def = NODE_TYPE_MAP[types.get(e.source) ?? '']
      const port = def?.outputs.find((p) => p.id === (e.sourceHandle ?? 'out'))
      const stroke = port ? PORT_COLOR[port.type] : undefined
      const animated = live.has(e.target)
      const c = edgeCache.current.get(e.id)
      const hit = c && c.src === e && c.stroke === stroke && c.animated === animated
        ? c : { src: e, stroke, animated, out: { ...e, animated, style: stroke ? { stroke, strokeOpacity: 0.8 } : undefined } }
      next.set(e.id, hit)
      return hit.out
    })
    edgeCache.current = next
    return out
  }, [rawEdges, nodeTypesKey, running])

  return (
    <div className={`canvas${far ? ' far' : ''} tool-${tool}`} onDrop={onDrop} onDragOver={(e) => { if (e.dataTransfer.types.includes(DND_MIME) || e.dataTransfer.types.includes('Files')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy' } }}
      onDoubleClick={(e) => {
        if (!(e.target as HTMLElement).classList.contains('react-flow__pane')) return
        s.openPalette(screenToFlowPosition({ x: e.clientX - 150, y: e.clientY - 40 }))
      }}>
      <ReactFlow
        nodes={nodes} edges={edges} nodeTypes={nodeTypes}
        onNodesChange={s.onNodesChange} onEdgesChange={s.onEdgesChange}
        onConnect={s.onConnect} isValidConnection={s.isValidConnection}
        onConnectEnd={onConnectEnd} onNodeContextMenu={onNodeContextMenu} onPaneContextMenu={onPaneContextMenu}
         onNodeDragStart={onNodeDragStart} onNodeDrag={onNodeDrag} onNodeDragStop={onNodeDragStop}
        fitView={fitOnOpen} fitViewOptions={FIT_ON_OPEN}
        zoomOnDoubleClick={false} onlyRenderVisibleElements={nodes.length > 24}
        snapToGrid={snap} snapGrid={SNAP_GRID} panOnDrag={tool === 'select' ? PAN_BUTTONS_SELECT : PAN_BUTTONS}
        selectionOnDrag={tool === 'select'} selectionMode={tool === 'select' ? SelectionMode.Partial : SelectionMode.Full}
        deleteKeyCode={DELETE_KEYS} minZoom={0.1} maxZoom={2}
        zoomOnScroll={wheel === 'zoom'} panOnScroll={wheel === 'pan'}
        colorMode="system" proOptions={PRO_OPTIONS}
      >
        {/* grid — after Uiverse.io "curvy-earwig" by adamgiebl (MIT): fine lines, a stronger line every 5 cells */}
        {!far && grid === 'lines' && <Background id="minor" variant={BackgroundVariant.Lines} gap={24} lineWidth={1} color="var(--dot)" />}
        {grid === 'lines' && <Background id="major" variant={BackgroundVariant.Lines} gap={120} lineWidth={1} color="var(--grid-major)" />}
        {grid === 'dots' && <Background id="dots" variant={BackgroundVariant.Dots} gap={24} size={1.6} color="var(--grid-dot)" />}
        <SelectionBar />
        {nodes.length > 0 && minimap && <MiniMap pannable zoomable nodeBorderRadius={8} style={MINIMAP_STYLE} nodeColor={miniColor} />}
      </ReactFlow>
      {nodes.length > 0 && <FloatingToolbar />}
      <Composer />
      {ctx && <ContextMenu menu={ctx} onClose={closeCtx} />}
      {nodes.length === 0 && <EmptyState />}
    </div>
  )
}

/** Right side: the selected node's properties, or the canvas assistant. */
function RightPanel({ onClose }: { onClose: () => void }) {
  const tab = useStore((s) => s.rightTab)
  const setTab = useStore((s) => s.setRightTab)
  const busy = useStore((s) => s.assistantBusy)
  return (
    <div className="rpanel">
      <div className="rtabs" role="tablist" aria-label="右侧面板">
        <button role="tab" aria-selected={tab === 'inspector'} className={tab === 'inspector' ? 'on' : ''} onClick={() => setTab('inspector')} data-testid="tab-inspector">属性</button>
        <button role="tab" aria-selected={tab === 'assistant'} className={tab === 'assistant' ? 'on' : ''} onClick={() => setTab('assistant')} data-testid="tab-assistant">
          {busy ? <span className="orbit" style={{ '--s': '12px' } as React.CSSProperties} aria-hidden="true" /> : <MessagesSquare aria-hidden="true" />}助手
        </button>
      </div>
      {tab === 'inspector' ? <Inspector onClose={onClose} /> : <Assistant />}
    </div>
  )
}

/** Fresh React Flow instance (and viewport) per opened project; panels and palette share it. */
function ProjectWorkspace({ inspector, setInspector }: { inspector: boolean; setInspector: (v: boolean) => void }) {
  const projectId = useStore((s) => s.projectId)
  const leftPanel = useStore((s) => s.leftPanel)
  return (
    <ReactFlowProvider key={projectId ?? 'none'}>
      <div className="workspace" style={{ gridTemplateColumns: `52px ${leftPanel ? 'auto' : '0'} 1fr ${inspector ? 'auto' : '0'}` }}>
        <Rail />
        <div style={{ display: 'contents' }}>
          {leftPanel && (
            <aside className="lpanel" aria-label={leftPanel === 'assets' ? '素材库' : leftPanel === 'prompts' ? '提示词库' : leftPanel === 'packs' ? '素材包' : '组件库'}>
              {leftPanel === 'assets' ? <Assets /> : leftPanel === 'prompts' ? <PromptLibrary /> : leftPanel === 'packs' ? <AssetPacksPanel /> : <Library />}
            </aside>
          )}
          {!leftPanel && <span />}
        </div>
        <Canvas />
        {inspector ? <RightPanel onClose={() => setInspector(false)} /> : <span />}
      </div>
      <CommandPalette />
      <CanvasHelpers />
      <CharacterStudioOverlay />
    </ReactFlowProvider>
  )
}

function CharacterStudioOverlay() {
  const entry = useStore((s) => s.characterStudio)
  return entry ? <Suspense fallback={null}><CharacterStudioBody at={entry.at} subjectId={entry.subjectId} /></Suspense> : null
}

function CharacterStudioBody({ at, subjectId: initialSubjectId }: { at?: CanvasNode['position']; subjectId?: string }) {
  const { freeSpot } = useAddNode()
  const profiles = useStore((s) => s.profiles)
  const running = useStore((s) => !!(s.runId || s.pendingCheck || s.pendingRun))
  const [projectId] = useState(() => useStore.getState().projectId)
  const [existingSubjects] = useState<CharacterStudioExistingSubject[]>(() => {
    const s = useStore.getState()
    return s.nodes.flatMap((n) => {
      const sub = subjectOf({ id: n.id, type: n.type ?? '', data: n.data })
      if (!sub || sub.kind !== 'character') return []
      const rawLabel = (n.data.label ?? '').trim()
      const displayName = rawLabel && rawLabel !== '主体' ? rawLabel.replace(/^@+/, '') : sub.name
      return [{
        id: sub.nodeId,
        handle: sub.name,
        name: displayName,
        description: sub.description,
        references: sub.images.map((im, i) => ({ assetId: im.assetId, mime: im.mime, name: `@${sub.name} 参考图 ${i + 1}` })),
      }]
    })
  })
  const [references] = useState(() => {
    const s = useStore.getState()
    return s.nodes.flatMap((n) => {
      if (!n.selected || (n.type !== 'image' && n.type !== 'image-gen')) return []
      const result = s.runStates[n.id]?.outputs?.out?.find((v) => v.type === 'image')
      const image = n.type === 'image' ? n.data : result?.type === 'image' ? result : undefined
      return image?.assetId && image.mime ? [{ assetId: image.assetId, mime: image.mime, name: n.data.label ?? '画布参考图' }] : []
    })
  })
  const onApply = (input: CharacterStudioSubmission, run: boolean) => {
    const s = useStore.getState()
    if (!projectId || s.projectId !== projectId) throw new Error('画布已切换，请在当前画布里重新打开角色工坊。')
    if (run && (s.runId || s.pendingCheck || s.pendingRun)) throw new Error('画布正在运行。可先添加节点，或等这次运行结束。')
    if (run && !s.profiles.some((p) => p.kind === 'image' && p.id === input.profileId)) throw new Error('请选择可用的图片模型。')
    if (input.subjectId) {
      const expanded = s.expandCharacterSubject(input.subjectId, input, at)
      s.closeCharacterStudio()
      s.selectNode(input.subjectId)
      s.showNodes([input.subjectId, ...expanded.addedIds])
      if (input.references.length) void s.loadAssets().catch(() => {})
      if (run && expanded.initialRun.length) void s.runNodes(expanded.initialRun)
      else s.showToast(`已更新 @${expanded.handle}${expanded.outputCount ? ` 并添加 ${expanded.outputCount} 项角色资产` : ''}`)
      return
    }
    const names = new Set(subjectsOf({ nodes: s.nodes.map((n) => ({ ...n, type: n.type ?? '' })) }).map((n) => n.name))
    const handle = characterHandle(input.name, names)
    const { graph, subjectId, initialRun } = buildCharacterCanvas(input, handle, at ?? freeSpot(), uid)
    const origin = graph.nodes[0]!.position
    const spot = findFreeSpot(s.nodes, origin, graph.nodes[0]!.data.size ?? { w: 320, h: 370 })
    const nodes: CanvasNode[] = graph.nodes.map((n) => ({ ...n, position: { x: n.position.x + spot.x - origin.x, y: n.position.y + spot.y - origin.y } }))
    s.insertGraph(nodes, graph.edges, false)
    s.closeCharacterStudio()
    s.selectNode(subjectId)
    s.showNodes(nodes.map((n) => n.id))
    if (input.references.length) void s.loadAssets().catch(() => {})
    if (run && initialRun.length) void s.runNodes(initialRun)
    else s.showToast(`已添加 @${handle}${input.outputs.length ? ` 和 ${input.outputs.length} 项角色资产` : ''}`)
  }
  const st = useStore.getState()
  return <CharacterStudio profiles={profiles} preferredProfileId={defaultProfileFor('image-gen', profiles)}
    referencedAssets={references} existingSubjects={existingSubjects} initialSubjectId={initialSubjectId} running={running}
    onClose={st.closeCharacterStudio} onOpenSettings={() => { st.closeCharacterStudio(); st.openSettings({ tab: 'profiles', addKind: 'image' }) }} onApply={onApply} />
}

/** pauses between automatic save retries after failures (then every 60 s) */
const SAVE_RETRY_S = [2, 5, 10, 20, 30, 60]

/**
 * Save 0.8 s after the last edit (subscribes outside React: edits must not re-render the app).
 * A failed save is retried with growing pauses, and at once when the network comes back; until one
 * succeeds the canvas is also kept in this browser (see draft.ts). Closing the page with unsaved
 * edits keeps them too, and asks first.
 */
function useAutosave() {
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined
    const unsub = useStore.subscribe((st, prev) => {
      if (st.saveState === prev.saveState && st.nodes === prev.nodes && st.edges === prev.edges && st.projectName === prev.projectName) return
      if (st.saveState === 'error' && prev.saveState === 'error') return // already scheduled
      clearTimeout(t)
      if (st.saveState === 'dirty') t = setTimeout(() => void useStore.getState().save(), 800)
      else if (st.saveState === 'error' && !st.saveBlocked) {
        const wait = SAVE_RETRY_S[Math.min(st.saveFailures, SAVE_RETRY_S.length) - 1] ?? 60
        t = setTimeout(() => { if (useStore.getState().saveState === 'error') void useStore.getState().save() }, wait * 1000)
      }
    })
    const online = () => { const st = useStore.getState(); if (st.saveState === 'error' && !st.saveBlocked) { clearTimeout(t); void st.save() } }
    const leaving = (e: BeforeUnloadEvent) => {
      const st = useStore.getState()
      if (st.saveState !== 'dirty' && st.saveState !== 'saving' && st.saveState !== 'error') return
      st.keepDraft()
      e.preventDefault()
      e.returnValue = '' // older browsers need this to ask
    }
    window.addEventListener('online', online)
    window.addEventListener('beforeunload', leaving)
    return () => { clearTimeout(t); unsub(); window.removeEventListener('online', online); window.removeEventListener('beforeunload', leaving) }
  }, [])
}

function SurfaceSwitcher() {
  const surface = useStore((s) => s.surface)
  const setSurface = useStore((s) => s.setSurface)
  return (
    <div className="surface-tabs" role="tablist" aria-label="创作模式切换" data-testid="surface-tabs">
      <button type="button" role="tab" aria-selected={surface === 'canvas'} className={`surface-tab${surface === 'canvas' ? ' on' : ''}`} onClick={() => setSurface('canvas')} data-testid="surface-canvas">
        <LayoutGrid size={13} />无限画布
      </button>
      <button type="button" role="tab" aria-selected={surface === 'image'} className={`surface-tab${surface === 'image' ? ' on' : ''}`} onClick={() => setSurface('image')} data-testid="surface-image">
        <ImageIcon size={13} />生图工作台
      </button>
      <button type="button" role="tab" aria-selected={surface === 'video'} className={`surface-tab${surface === 'video' ? ' on' : ''}`} onClick={() => setSurface('video')} data-testid="surface-video">
        <Film size={13} />视频工作台
      </button>
    </div>
  )
}

function LazyModals() {
  const settingsOpen = useStore((st) => st.settingsOpen)
  const walletOpen = useStore((st) => st.walletOpen)
  const projectsOpen = useStore((st) => st.projectsOpen)
  const historyOpen = useStore((st) => st.historyOpen)
  const imageTools = useStore((st) => !!st.imageTools)
  const compareSetup = useStore((st) => !!st.compareSetup)
  const compareView = useStore((st) => !!st.compareView)
  const storyboardEdit = useStore((st) => !!st.storyboardEdit)
  const timelineEdit = useStore((st) => !!st.timelineEdit)
  const reviewNode = useStore((st) => !!st.reviewNode)
  return (
    <Suspense fallback={null}>
      {settingsOpen && <Settings />}
      {walletOpen && <WalletModal />}
      {projectsOpen && <Projects />}
      {historyOpen && <CanvasHistory />}
      {imageTools && <ImageTools />}
      {compareSetup && <CompareSetup />}
      {compareView && <CompareView />}
      {storyboardEdit && <StoryboardTable />}
      {timelineEdit && <Timeline />}
      {reviewNode && <Review />}
    </Suspense>
  )
}

export function App() {
  const runId = useStore((st) => st.runId)
  const hasNodes = useStore((st) => st.nodes.length > 0)
  const rightTab = useStore((st) => st.rightTab)
  const account = useStore((st) => st.account)
  const surface = useStore((st) => st.surface)
  const edition = useStore((st) => st.edition)
  const creditBalance = useStore((st) => st.creditBalance)
  const s = useStore.getState() // actions only
  const [inspector, setInspectorState] = useState(inspectorPref())
  const setInspector = (v: boolean) => { setInspectorState(v); setInspectorPref(v) }

  useEffect(() => { void s.init().catch((e) => s.showToast(`连接服务失败：${(e as Error).message}`)) }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useAutosave()

  useEffect(() => {
    initHistory()
    const pasteNodes = () => {
      const n = paste()
      if (n) useStore.getState().showToast(`已粘贴 ${n} 个节点`, { action: { label: '撤销', run: () => void undo() } })
      return n
    }
    // Ctrl+V normally arrives as a paste event (which can carry files); if none follows, paste nodes
    let pasteSeen = false
    const onKey = (e: KeyboardEvent) => {
      const st = useStore.getState()
      if (st.surface !== 'canvas') return
      const editing = !!(e.target as HTMLElement).closest('input, textarea, select, [contenteditable="true"]')
      if (st.characterStudio) return
      const overlay = st.settingsOpen || st.palette.open || !!st.pendingRun || !!st.pendingCheck || st.shortcutsOpen || !!st.lightbox || st.projectsOpen || st.historyOpen || !!st.compareSetup || !!st.compareView || !!st.storyboardEdit || !!st.timelineEdit || !!st.reviewNode
      const mod = e.metaKey || e.ctrlKey
      if (mod && e.key === 'Enter' && !overlay) { e.preventDefault(); if (!st.runId && st.nodes.length) void st.runNodes(); return }
      if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); void st.save().then(() => { if (useStore.getState().saveState === 'saved') st.showToast('已保存') }); return }
      if (editing || overlay || e.altKey) return
      if (e.key === 'Escape' && !mod) { if (st.nodes.some((n) => n.selected)) useStore.setState({ nodes: st.nodes.map((n) => (n.selected ? { ...n, selected: false } : n)) }); return }
      if (e.key === '/' && !mod) { e.preventDefault(); st.openPalette(); return }
      // Enter runs the selected nodes (and what they need); Ctrl/⌘ Enter runs everything
      if (e.key === 'Enter' && !mod && !e.shiftKey) {
        const sel = st.nodes.filter((n) => n.selected && RUNNABLE.has(n.type ?? '')).map((n) => n.id)
        if (sel.length) { e.preventDefault(); if (!st.runId) void st.runNodes(sel); else st.showToast('正在运行：等它结束，或用生成栏排队') }
        return
      }
      if (e.key === '?' && !mod) { e.preventDefault(); st.setShortcutsOpen(true); return }
      // R: 复核 the selected node's results (rc.22)
      if ((e.key === 'r' || e.key === 'R') && !mod && !e.shiftKey) {
        const sel = st.nodes.filter((n) => n.selected && !isGroup(n))
        if (sel.length === 1 && st.runStates[sel[0]!.id]?.outputs) { e.preventDefault(); st.openReview(sel[0]!.id) }
        else if (sel.length === 1) st.showToast('这个节点还没有结果：运行后再复核')
        return
      }
      if (!mod && !e.shiftKey && (e.key === 'v' || e.key === 'V' || e.key === 'h' || e.key === 'H')) {
        const t = e.key.toLowerCase() === 'v' ? 'select' : 'hand'
        if (st.canvasTool !== t) { st.setCanvasTool(t); st.showToast(t === 'select' ? '选择：拖动空白处框选（按住空格拖动画布）' : '抓手：拖动空白处移动画布（Shift 拖动框选）') }
        return
      }
      if (!mod) return
      const k = e.key.toLowerCase()
      if (k === 'z' && !e.shiftKey) { e.preventDefault(); if (!undo()) st.showToast('没有可以撤销的操作'); return }
      if ((k === 'z' && e.shiftKey) || k === 'y') { e.preventDefault(); if (!redo()) st.showToast('没有可以重做的操作'); return }
      if (k === 'c') {
        if (window.getSelection()?.toString()) return // copying selected text: leave it to the browser
        const n = copySelection()
        if (n) { e.preventDefault(); st.showToast(`已复制 ${n} 个节点，${MOD_LABEL} V 粘贴`) }
        return
      }
      if (k === 'v') { pasteSeen = false; setTimeout(() => { if (!pasteSeen) pasteNodes() }, 80); return }
      if (k === 'd') { e.preventDefault(); const n = duplicateSelection(); if (n) st.showToast(`已创建 ${n} 个副本`, { action: { label: '撤销', run: () => void undo() } }); return }
      if (k === 'a') { e.preventDefault(); useStore.setState({ nodes: st.nodes.map((n) => (n.selected ? n : { ...n, selected: true })) }) }
      // Ctrl G frames the selection in a group; Ctrl Shift G removes the selected frames (nodes stay)
      if (k === 'g' && !e.shiftKey) { e.preventDefault(); if (st.groupSelection()) st.showToast('已分组：拖动标题栏整组移动，双击标题改名'); else st.showToast('先选中要分组的节点'); return }
      if (k === 'g' && e.shiftKey) { e.preventDefault(); const n = st.ungroup(st.nodes.filter((x) => x.selected && isGroup(x)).map((x) => x.id)); if (n) st.showToast(`已解散 ${n} 个分组`); return }
    }
    // paste: media files from the system clipboard become nodes; otherwise copied nodes are pasted
    const onPaste = (e: ClipboardEvent) => {
      pasteSeen = true
      const st = useStore.getState()
      if ((e.target as HTMLElement).closest?.('input, textarea, select, [contenteditable="true"]') || st.settingsOpen || st.palette.open || st.characterStudio) return
      const files = Array.from(e.clipboardData?.files ?? []).filter((f) => /^(image|video|audio)\//.test(f.type))
      if (files.length) { e.preventDefault(); void addMediaFiles(files); return }
      if (pasteNodes()) e.preventDefault()
    }
    // arrow keys nudge the selection: 1 px, Shift 10 px, one grid step while snapping. Captured on the
    // window so the canvas's own (focused-node-only, 5 px) arrow handling doesn't move it a second time.
    const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
    const onArrow = (e: KeyboardEvent) => {
      const dir = ARROWS[e.key]
      if (!dir || e.metaKey || e.ctrlKey || e.altKey) return
      const st = useStore.getState()
      if ((e.target as HTMLElement).closest?.('input, textarea, select, [contenteditable="true"], [role="dialog"], .assistant, .lpanel, [role="menu"]')) return
      if (st.settingsOpen || st.palette.open || st.pendingRun || st.pendingCheck || st.shortcutsOpen || st.lightbox || st.projectsOpen || st.historyOpen || st.compareSetup || st.compareView || st.storyboardEdit || st.timelineEdit || st.reviewNode || st.characterStudio) return
      const step = st.snap ? 24 : e.shiftKey ? 10 : 1
      if (st.nudge(dir[0] * step, dir[1] * step)) { e.preventDefault(); e.stopPropagation() }
    }
    window.addEventListener('keydown', onArrow, true)
    window.addEventListener('keydown', onKey)
    window.addEventListener('paste', onPaste)
    return () => { window.removeEventListener('keydown', onArrow, true); window.removeEventListener('keydown', onKey); window.removeEventListener('paste', onPaste) }
  }, [])

  return (
    <>
      <div className="app">
        <header className="topbar">
          <div className="tb-left" style={{ gap: 12 }}>
            <div className="brand">
              <span className="logo" aria-hidden="true"><Mark /></span>
              <span className="brand-name">Haizhu <span>Infinity Canvas</span></span>
            </div>
            <SurfaceSwitcher />
          </div>
          {surface === 'canvas' ? <ProjectMenu /> : <span />}
          <div className="tb-right">
            {surface === 'canvas' && (
              <>
                <AgentChangeBar />
                <SaveIndicator />
                {runId && <RunProgress />}
                {runId
                  ? <button className="btn danger running sm" onClick={() => void s.cancelRun()} data-testid="stop-run"><CircleStop />停止</button>
                  : <button className="btn primary sm" onClick={() => void s.runNodes()} disabled={!hasNodes} data-testid="run-all"><Play />运行全部</button>}
                <button className="btn ghost sm icon" onClick={() => s.setHistoryOpen(true)} aria-label="版本记录" title="版本记录：回到之前的画布" data-testid="open-history"><History /></button>
                <button className="btn ghost sm icon" onClick={() => setInspector(!inspector)} aria-label={inspector ? '收起属性面板' : '打开属性面板'} aria-pressed={inspector} data-testid="toggle-inspector"><PanelRightOpen /></button>
                <button className={`btn sm${inspector && rightTab === 'assistant' ? ' on' : ''}`} onClick={() => { if (inspector && rightTab === 'assistant') setInspector(false); else { setInspector(true); s.setRightTab('assistant') } }} aria-pressed={inspector && rightTab === 'assistant'} title="画布助手：一句话搭节点" data-testid="open-assistant"><MessagesSquare />助手</button>
              </>
            )}
            {edition === 'commercial' && (
              <button className="wallet-pill" onClick={() => s.setWalletOpen(true)} title="算力积分钱包（100 积分 = ¥1 · 官方 0.1 倍率）" data-testid="wallet-button">
                <Coins size={13} />{creditBalance !== undefined && creditBalance !== null ? (Number.isInteger(creditBalance) ? creditBalance : Number(creditBalance.toFixed(4))) : '—'} 积分
              </button>
            )}
            <ThemeToggle />
            <button className="btn ghost sm icon" onClick={() => s.setShortcutsOpen(true)} aria-label="快捷键" title="快捷键（?）" data-testid="open-shortcuts"><Keyboard /></button>
            <button className="btn ghost sm" onClick={() => s.setSettingsOpen(true)} data-testid="open-settings">设置</button>
            {account && <button className="avatar" onClick={() => s.openSettings({ tab: 'account' })} title={account.email} aria-label={`账号：${account.email}`} data-testid="account-button">{account.email[0]!.toUpperCase()}</button>}
          </div>
        </header>
        <ErrorBoundary>
          {surface === 'canvas' ? (
            <ProjectWorkspace inspector={inspector} setInspector={setInspector} />
          ) : (
            <Suspense fallback={<div className="canvas-empty"><div className="muted">正在进入工作台…</div></div>}>
              <CreationWorkbench kind={surface} />
            </Suspense>
          )}
        </ErrorBoundary>
        <PreflightDialog />
        <ConfirmRun />
        <ShortcutsSheet />
        <Lightbox />
        <LazyModals />
        <ToastView />
      </div>
    </>
  )
}

export default function Root() {
  return <App />
}
