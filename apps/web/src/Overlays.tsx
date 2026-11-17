import { useEffect, useMemo, useRef } from 'react'
import { useReactFlow } from '@xyflow/react'
import { BookmarkPlus, BoxSelect, Clapperboard, CircleAlert, Contact, Grid3x3, Group as GroupIcon, Ungroup, ClipboardPaste, Copy, CopyPlus, Crosshair, Download, GitCompareArrows, Keyboard, LayoutDashboard, Info, Maximize, Play, Plus, Tags, Trash, Undo2, X } from 'lucide-react'
import { tidyCanvas } from './Chrome'
import { canPaste, copySelection, duplicateSelection, paste } from './clipboard'
import { undo } from './history'
import { CHARACTER_SPLIT_PRESETS, isCharacterSplitPreset, NODE_TYPE_MAP, isGroup, type ModelKind } from '@hzc/core'
import { pickDramaFiles } from './myTemplates'
import { CATEGORY_COLOR, KIND_COLOR, KIND_ICON, KIND_LABEL, NODE_ICON } from './icons'
import { enterOverlay, enterToast } from './motion'
import { preflight, type Issue } from './preflight'
import { useStore } from './store'

/** Escape closes the top-most overlay that registered (latest wins). */
const escStack: (() => void)[] = []
let escBound = false
export function useEscape(onEscape: () => void, active = true) {
  const fn = useRef(onEscape)
  fn.current = onEscape
  useEffect(() => {
    if (!active) return
    if (!escBound) {
      escBound = true
      window.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape' || !escStack.length || e.defaultPrevented) return
        e.preventDefault()
        escStack[escStack.length - 1]!()
      })
    }
    const entry = () => fn.current()
    escStack.push(entry)
    return () => { const i = escStack.lastIndexOf(entry); if (i >= 0) escStack.splice(i, 1) }
  }, [active])
}

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
export const MOD = isMac ? '⌘' : 'Ctrl'

/** Before a run: what would fail, with a fix right there (choose a model, add one, locate the node). */
export function PreflightDialog() {
  // mounted only while a run waits on it: it follows every canvas edit to update live
  const open = useStore((s) => !!s.pendingCheck)
  return open ? <PreflightBody /> : null
}

function PreflightBody() {
  const pending = useStore((s) => s.pendingCheck)
  const nodes = useStore((s) => s.nodes)
  const edges = useStore((s) => s.edges)
  const profiles = useStore((s) => s.profiles)
  const ffmpegOk = useStore((s) => s.ffmpegOk)
  const { dismissCheck, runNodes, setNodeData, openSettings, focusNode } = useStore.getState()
  const issues = useMemo(() => (pending ? preflight({ nodes, edges, profiles, ffmpegOk }, pending.nodeIds) : []), [pending, nodes, edges, profiles, ffmpegOk])
  const backRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  useEffect(() => { if (pending) enterOverlay(panelRef.current, backRef.current) }, [pending])
  useEscape(dismissCheck, !!pending)
  if (!pending) return null
  // missing models are grouped by kind (one choice fixes every node of that kind); the rest per node
  const modelGroups = new Map<ModelKind, string[]>()
  const byNode = new Map<string, Issue[]>()
  for (const i of issues) {
    if (i.type === 'model' && i.kind) modelGroups.set(i.kind, [...(modelGroups.get(i.kind) ?? []), i.nodeId])
    else byNode.set(i.nodeId, [...(byNode.get(i.nodeId) ?? []), i])
  }
  const affected = new Set(issues.map((i) => i.nodeId)).size
  const go = () => void runNodes(pending.nodeIds, pending.force, { checked: true })
  const locate = (id: string) => { dismissCheck(); focusNode(id) }
  const nameOf = (id: string) => { const n = nodes.find((x) => x.id === id); return n ? n.data.label ?? NODE_TYPE_MAP[n.type ?? '']?.label ?? '节点' : '节点' }

  return (
    <div className="modal-back" ref={backRef} onMouseDown={(e) => { if (e.target === e.currentTarget) dismissCheck() }}>
      <div className="modal confirm" ref={panelRef} role="dialog" aria-label="运行前检查" data-testid="preflight">
        <div className="modal-head"><h2>{issues.length ? '运行前还差几步' : '都准备好了'}</h2><button className="btn icon ghost" onClick={dismissCheck} aria-label="关闭"><X /></button></div>
        <div className="pane">
          <div className="muted">{issues.length
            ? `有 ${affected} 个节点现在运行会失败。在这里直接处理，或者先运行其余部分。`
            : '问题都处理好了，可以开始运行。'}</div>
          <div className="est-list">
            {[...modelGroups.entries()].map(([kind, ids]) => {
              const KIcon = KIND_ICON[kind]
              const options = profiles.filter((p) => p.kind === kind)
              const names = ids.slice(0, 3).map(nameOf).join('、') + (ids.length > 3 ? ` 等 ${ids.length} 个` : '')
              return (
                <div className="check-row" key={kind} data-testid="preflight-model-group">
                  <span className="chip-ico sm" style={{ '--c': KIND_COLOR[kind] } as React.CSSProperties} aria-hidden="true"><KIcon /></span>
                  <div className="txt">
                    <div className="nm">{ids.length > 1 ? `${ids.length} 个节点需要${KIND_LABEL[kind]}` : `「${names}」需要${KIND_LABEL[kind]}`}</div>
                    <div className="ds"><CircleAlert aria-hidden="true" />{options.length ? '还没有选择模型' : `还没有${KIND_LABEL[kind]}档案`}{ids.length > 1 ? `：${names}` : ''}</div>
                  </div>
                  <div className="fix">
                    {options.length
                      ? <select aria-label={`为这些节点选择${KIND_LABEL[kind]}`} value="" data-testid="preflight-pick"
                          onChange={(e) => { const v = e.target.value; if (v) ids.forEach((id) => setNodeData(id, { profileId: v })) }}>
                          <option value="">{ids.length > 1 ? `全部使用…` : `选择${KIND_LABEL[kind]}…`}</option>
                          {options.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.model}</option>)}
                        </select>
                      : <button className="btn sm" onClick={() => openSettings({ addKind: kind })} data-testid="preflight-add-model"><Plus />添加{KIND_LABEL[kind]}</button>}
                  </div>
                </div>
              )
            })}
            {[...byNode.entries()].map(([id, list]) => {
              const n = nodes.find((x) => x.id === id)
              if (!n) return null
              const def = NODE_TYPE_MAP[n.type ?? '']!
              const Icon = NODE_ICON[def.type]!
              return (
                <div className="check-row" key={id} data-testid="preflight-row">
                  <span className="chip-ico sm" style={{ '--c': CATEGORY_COLOR[def.category] } as React.CSSProperties} aria-hidden="true"><Icon /></span>
                  <div className="txt">
                    <div className="nm">{n.data.label ?? def.label}</div>
                    {list.map((i, k) => <div className="ds" key={k}><CircleAlert aria-hidden="true" />{i.text}</div>)}
                  </div>
                  <div className="fix">
                    {list.some((i) => i.type === 'ffmpeg') && <button className="btn sm" onClick={() => openSettings({ tab: 'about' })}><Download />安装方法</button>}
                    {list.some((i) => i.type === 'media' || i.type === 'input') && <button className="btn sm ghost" onClick={() => locate(id)} data-testid="preflight-locate"><Crosshair />定位</button>}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
        <div className="foot">
          <button className="btn" onClick={dismissCheck} data-testid="preflight-cancel">取消</button>
          {issues.length
            ? <button className="btn" onClick={go} data-testid="preflight-run-anyway"><Play />仍然运行</button>
            : <button className="btn primary" onClick={go} data-testid="preflight-run"><Play />开始运行</button>}
        </div>
      </div>
    </div>
  )
}

const SHORTCUTS: [string, [string, string[]][]][] = [
  ['添加与编辑', [['快速添加 / 查找节点', ['/']], ['在某处添加', ['双击空白处']], ['从连线添加', ['连线拖到空白处']], ['撤销', [MOD, 'Z']], ['重做', [MOD, 'Shift', 'Z']], ['复制 / 粘贴', [MOD, 'C', '/', 'V']], ['创建副本', [MOD, 'D']], ['拖动复制', ['Alt', '拖动']], ['全选', [MOD, 'A']], ['取消选择', ['Esc']], ['微移选中 1px', ['←', '↑', '→', '↓']], ['微移 10px', ['Shift', '方向键']], ['删除选中', ['Delete']], ['保存', [MOD, 'S']]]],
  ['运行与结果', [['运行全部', [MOD, 'Enter']], ['运行选中的节点', ['Enter']], ['运行单个节点', ['节点上的 ▶']], ['生成栏：生成 / 换行', ['Enter', '/', 'Shift Enter']], ['选用多个结果中的一个', ['悬停 →「选用」']], ['从最后一帧接着生成', ['悬停视频 → ⏭']], ['切换版本', ['节点上的 ‹ ›']], ['预览中切换版本', ['←', '/', '→']], ['拖出结果', ['悬停 → 拖动 ⠿']], ['复核：网格看全部结果、打标签、选用', ['R']], ['复核中：好 / 待定 / 不要', ['1', '2', '3']], ['多模型对比', ['右键节点']], ['并排比较结果', ['选中 2–4 个 → 右键']], ['画布助手', ['顶栏「助手」']]]],
  ['画布', [['适应画布', ['Shift', '1']], ['放大查看选中', ['F']], ['整理画布（选中 2 个以上只整理所选）', ['工具条 ▦']], ['选择工具：拖动空白处框选', ['V']], ['抓手工具：拖动空白处平移', ['H']], ['平移（任何工具）', ['空格', '拖动', '/', '中键']], ['缩放', ['滚轮', '/', MOD, '滚轮']], ['滚轮改为平移（触控板）', ['工具条 ⤧']], ['框选（抓手工具）', ['Shift', '拖动']], ['多选', [MOD, '点击']], ['对齐、等距、分组', ['选中 2 个以上 → 上方工具条']], ['批量：每条运行一次', ['/ 搜「批量」']]]],
  ['其他', [['版本记录：回到之前的画布', ['顶栏 ⟲']], ['预览视频', ['鼠标停在视频上']], ['粘贴图片 / 视频', [MOD, 'V']], ['拖入文件', ['拖到画布上']], ['右键菜单', ['右键']], ['关闭弹窗', ['Esc']], ['快捷键', ['?']]]],
]

export function ShortcutsSheet() {
  const open = useStore((s) => s.shortcutsOpen)
  const close = () => useStore.getState().setShortcutsOpen(false)
  const backRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  useEffect(() => { if (open) enterOverlay(panelRef.current, backRef.current) }, [open])
  useEscape(close, open)
  if (!open) return null
  return (
    <div className="modal-back" ref={backRef} onMouseDown={(e) => { if (e.target === e.currentTarget) close() }}>
      <div className="modal confirm shortcuts" ref={panelRef} role="dialog" aria-label="快捷键" data-testid="shortcuts">
        <div className="modal-head"><Keyboard aria-hidden="true" /><h2>快捷键</h2><button className="btn icon ghost" onClick={close} aria-label="关闭"><X /></button></div>
        <div className="pane sc-grid">
          {SHORTCUTS.map(([group, rows]) => (
            <section key={group}>
              <h3>{group}</h3>
              {rows.map(([label, keys]) => (
                <div className="sc-row" key={label}><span>{label}</span><span className="keys">{keys.map((k, i) => (k === '/' && keys.length > 1 ? <i key={i}>/</i> : <kbd key={i}>{k}</kbd>))}</span></div>
              ))}
            </section>
          ))}
        </div>
      </div>
    </div>
  )
}

/** Toast with an optional action (e.g. "查看原因" jumps to the failed node). */
export function ToastView() {
  const toast = useStore((s) => s.toast)
  const dismiss = useStore((s) => s.dismissToast)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => { if (toast) enterToast(ref.current) }, [toast?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!toast) return null
  return (
    <div className={`toast${toast.tone === 'error' ? ' error' : ''}`} role="status" ref={ref} data-testid="toast">
      {toast.tone === 'error' ? <CircleAlert aria-hidden="true" /> : <Info aria-hidden="true" />}
      <span>{toast.text}</span>
      {toast.action && <button className="btn sm" onClick={() => { toast.action!.run(); dismiss() }} data-testid="toast-action">{toast.action.label}</button>}
      {toast.action && <button className="btn xs icon ghost" onClick={dismiss} aria-label="关闭提示"><X /></button>}
    </div>
  )
}

/** Inside the React Flow provider: bring requested nodes into view; Shift+1 fits the canvas. */
export function CanvasHelpers() {
  const req = useStore((s) => s.focusRequest)
  const { fitView, setViewport } = useReactFlow()
  useEffect(() => {
    // two frames: nodes added in the same tick must be measured first. Never zoom out so far that the
    // nodes' text and buttons stop being drawn (below 40 %).
    if (!req) return
    const minZoom = req.ids.length > 1 ? 0.42 : 0.5
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const ns = req.ids.flatMap((id) => useStore.getState().nodes.filter((n) => n.id === id))
      const box = document.querySelector('.react-flow')?.getBoundingClientRect()
      // too big to fit at a readable zoom (an imported drama, a long storyboard): start at its top-left,
      // where it begins, instead of somewhere in its middle
      if (box && ns.length > 1) {
        const size = (n: (typeof ns)[number]) => n.measured?.width ? { w: n.measured.width, h: n.measured.height ?? 240 } : (n.data as { size?: { w: number; h: number } }).size ?? { w: 320, h: 300 }
        const x0 = Math.min(...ns.map((n) => n.position.x)), y0 = Math.min(...ns.map((n) => n.position.y))
        const x1 = Math.max(...ns.map((n) => n.position.x + size(n).w)), y1 = Math.max(...ns.map((n) => n.position.y + size(n).h))
        const pad = 48
        if (Math.min((box.width - pad * 2) / Math.max(1, x1 - x0), (box.height - pad * 2) / Math.max(1, y1 - y0)) < minZoom) {
          void setViewport({ x: pad - x0 * minZoom, y: pad - y0 * minZoom, zoom: minZoom }, { duration: 400 })
          return
        }
      }
      void fitView({ nodes: req.ids.map((id) => ({ id })), maxZoom: 1, minZoom, padding: req.ids.length > 1 ? 0.12 : 0.6, duration: 400 })
    }))
  }, [req, fitView, setViewport])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      if ((e.target as HTMLElement).closest('input, textarea, select, [contenteditable="true"]')) return
      const st = useStore.getState()
      if (st.settingsOpen || st.palette.open || st.pendingCheck || st.pendingRun || st.shortcutsOpen || st.projectsOpen || st.historyOpen || st.lightbox || st.compareSetup || st.compareView || st.reviewNode) return
      if (e.shiftKey && (e.code === 'Digit1' || e.key === '!')) { e.preventDefault(); void fitView({ padding: 0.2, maxZoom: 1, duration: 300 }); return }
      if (!e.shiftKey && e.key.toLowerCase() === 'f') {
        // zoom to the selection (or everything)
        const sel = st.nodes.filter((n) => n.selected)
        e.preventDefault()
        void fitView({ nodes: sel.length ? sel.map((n) => ({ id: n.id })) : undefined, padding: 0.3, maxZoom: 1.6, duration: 300 })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [fitView])
  return null
}

export type CtxMenu = { x: number; y: number; nodeId?: string; at?: { x: number; y: number } } | null

/** Right-click menu: the same actions as the shortcuts, for mouse users (shortcut shown on the right). */
export function ContextMenu({ menu, onClose }: { menu: NonNullable<CtxMenu>; onClose: () => void }) {
  const { fitView, deleteElements } = useReactFlow()
  const ref = useRef<HTMLDivElement>(null)
  useEscape(onClose)
  useEffect(() => {
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onClose() }
    window.addEventListener('mousedown', away, true)
    window.addEventListener('wheel', onClose, { passive: true })
    return () => { window.removeEventListener('mousedown', away, true); window.removeEventListener('wheel', onClose) }
  }, [onClose])
  const st = useStore.getState()
  const selected = st.nodes.filter((n) => n.selected)
  const item = (label: string, Icon: typeof Copy, run: () => void, keys?: string, opts?: { disabled?: boolean; danger?: boolean; testid?: string }) => (
    <button role="menuitem" className={`menu-item${opts?.danger ? ' danger' : ''}`} disabled={opts?.disabled} data-testid={opts?.testid}
      onClick={() => { onClose(); run() }}>
      <Icon aria-hidden="true" /><span className="grow">{label}</span>{keys && <kbd>{keys}</kbd>}
    </button>
  )
  // keep the menu inside the window
  const target = menu.nodeId ? st.nodes.find((n) => n.id === menu.nodeId) : undefined
  const isCharSubject = target?.type === 'subject' && (target.data.params?.kind ?? 'character') === 'character' && selected.length <= 1
  const charSplitPreset = target && selected.length <= 1 && isCharacterSplitPreset(target.data.params?.characterSplitPreset)
    ? target.data.params.characterSplitPreset
    : undefined
  const charSplitAsset = charSplitPreset && target
    ? (target.type === 'image' ? target.data.assetId : st.runStates[target.id]?.outputs?.out?.find((v) => v.type === 'image')?.assetId)
    : undefined
  const canCompare = !!target && !!NODE_TYPE_MAP[target.type ?? '']?.modelKind && selected.length <= 1
  // 2–4 selected nodes with results: look at them side by side
  const withResults = selected.filter((n) => Object.values(st.runStates[n.id]?.outputs ?? {}).some((v) => v?.length))
  const canView = selected.length >= 2 && selected.length <= 4 && withResults.length === selected.length
  const group = target?.data.compare
  const groupIds = group && selected.length <= 1 ? st.nodes.filter((n) => n.data.compare === group).map((n) => n.id) : []
  const left = Math.min(menu.x, window.innerWidth - 230), top = Math.min(menu.y, window.innerHeight - (menu.nodeId ? 270 : 230))
  return (
    <div className="menu ctx" role="menu" ref={ref} style={{ left, top }} data-testid="context-menu" onContextMenu={(e) => e.preventDefault()}>
      {menu.nodeId ? (
        <>
          {target && isGroup(target)
            ? item('运行这一组', Play, () => void st.runNodes(st.groupMemberIds(target.id)), undefined, { testid: 'ctx-run' })
            : item(selected.length > 1 ? `运行这 ${selected.length} 个节点` : '运行到这里', Play, () => void st.runNodes(selected.length ? selected.filter((n) => !isGroup(n)).map((n) => n.id) : [menu.nodeId!]), undefined, { testid: 'ctx-run' })}
          {isCharSubject && target && item('在角色工坊中编辑与扩充…', Contact, () => st.openCharacterStudio({ subjectId: target.id }), undefined, { testid: 'ctx-character-studio' })}
          {charSplitPreset && charSplitAsset && target && item(`${CHARACTER_SPLIT_PRESETS[charSplitPreset].actionLabel}并复用`, Grid3x3, () => {
            const p = CHARACTER_SPLIT_PRESETS[charSplitPreset]
            void st.gridSplit(target.id, charSplitAsset, p.rows, p.cols, target.data.label, { preset: charSplitPreset }).then((res) => {
              st.showToast(res.synced && res.handle ? `已切分 ${res.count} 张单图节点，并自动补入 @${res.handle} 的 ${res.synced} 张参考图` : `已切分 ${res.count} 张独立单图节点`)
            }).catch((err: Error) => st.showToast(`切分失败：${err.message}`, { tone: 'error' }))
          }, undefined, { testid: 'ctx-character-split' })}
          {canCompare && item(group ? '再加一个模型对比…' : '多模型对比…', GitCompareArrows, () => st.openCompareSetup(menu.nodeId!), undefined, { testid: 'ctx-compare' })}
          {target && !isGroup(target) && selected.length <= 1 && st.runStates[target.id]?.outputs && item('复核结果…', Tags, () => st.openReview(target.id), 'R', { testid: 'ctx-review' })}
          {groupIds.length >= 2 && item('并排查看对比', GitCompareArrows, () => st.openCompareView(groupIds), undefined, { testid: 'ctx-compare-group' })}
          {canView && item(`并排比较这 ${selected.length} 个结果`, GitCompareArrows, () => st.openCompareView(selected.map((n) => n.id)), undefined, { testid: 'ctx-compare-view' })}
          <div className="menu-sep" />
          {target && isGroup(target) ? (
            <>
              {item('存为模板', BookmarkPlus, () => { const t = st.saveGroupTemplate(target.id); st.showToast(t ? `已存为模板「${t.name}」：按 / 搜索即可插入` : '保存模板失败') }, undefined, { testid: 'ctx-group-save' })}
              {item('解散分组', Ungroup, () => { st.ungroup([target.id]) }, `${MOD} Shift G`, { testid: 'ctx-ungroup' })}
            </>
          ) : selected.filter((n) => !isGroup(n)).length > 0 && item(`分组${selected.length > 1 ? ` ${selected.length} 个节点` : ''}`, GroupIcon, () => { st.groupSelection() }, `${MOD} G`, { testid: 'ctx-group' })}
          {item(selected.length > 1 ? `下载 ${selected.length} 个节点的结果` : '下载结果', Download, () => void st.downloadResults(selected.length ? selected.map((n) => n.id) : [menu.nodeId!]), undefined, { testid: 'ctx-download' })}
          <div className="menu-sep" />
          {item('创建副本', CopyPlus, () => { duplicateSelection() }, `${MOD} D`, { testid: 'ctx-duplicate' })}
          {item('复制', Copy, () => { const n = copySelection(); if (n) st.showToast(`已复制 ${n} 个节点`) }, `${MOD} C`, { testid: 'ctx-copy' })}
          <div className="menu-sep" />
          {item(selected.length > 1 ? `删除 ${selected.length} 个节点` : '删除', Trash, () => void deleteElements({ nodes: (selected.length ? selected : [{ id: menu.nodeId! }]).map((n) => ({ id: n.id })) }), 'Delete', { danger: true, testid: 'ctx-delete' })}
        </>
      ) : (
        <>
          {item('在这里添加节点…', Plus, () => st.openPalette(menu.at), '/', { testid: 'ctx-add' })}
          {item('粘贴到这里', ClipboardPaste, () => { const n = paste(menu.at && { x: menu.at.x + 150, y: menu.at.y + 40 }); if (n) st.showToast(`已粘贴 ${n} 个节点`) }, `${MOD} V`, { disabled: !canPaste(), testid: 'ctx-paste' })}
          <div className="menu-sep" />
          {item('全选', BoxSelect, () => useStore.setState({ nodes: st.nodes.map((n) => (n.selected ? n : { ...n, selected: true })) }), `${MOD} A`, { disabled: !st.nodes.length })}
          {item('适应画布', Maximize, () => void fitView({ padding: 0.2, maxZoom: 1, duration: 300 }), 'Shift 1', { disabled: !st.nodes.length })}
          {item('整理画布', LayoutDashboard, () => tidyCanvas(fitView), undefined, { disabled: st.nodes.length < 2, testid: 'ctx-tidy' })}
          {item('撤销', Undo2, () => { undo() }, `${MOD} Z`, { disabled: !st.canUndo })}
          <div className="menu-sep" />
          {item('导入短剧工程（shuohao-skills）…', Clapperboard, () => pickDramaFiles((files) => void st.importDrama(files)), undefined, { testid: 'ctx-import-drama' })}
        </>
      )}
    </div>
  )
}
