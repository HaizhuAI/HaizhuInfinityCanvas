import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Bookmark, Copy, Search, X } from 'lucide-react'
import { CREATIVE_PROMPTS, PROMPT_CATEGORIES, TARGET_NAMES, matchPrompt, promptFields, renderPrompt, type CreativePrompt, type PromptCategory, type PromptTarget } from './creativePrompts'
import { useStore } from './store'
import { useAddNode } from './useAddNode'
import './prompt-picker.css'

export interface PickerStart { id?: string; category?: PromptCategory; query?: string; target?: PromptTarget }
interface Props {
  start: PickerStart; close: () => void
  applyLabel: string; canApply?: boolean; apply: (text: string, card: CreativePrompt) => void | string
  create?: (text: string, card: CreativePrompt) => void; selectedImage?: boolean
}
const referenceHelp = {
  image: '把参考图片接到「参考图」端口；多图模板请按提示词中的顺序连接。',
  first: '把已确认的静帧接到视频节点的「首帧」端口。',
  both: '分别连接首帧和尾帧，并选择支持首尾帧的模型。',
}

/** User text is only interpolated into a string. Browsing, editing, and inserting never run a model. */
export function PromptPicker({ start, close, applyLabel, canApply = true, apply, create, selectedImage }: Props) {
  const modal = useRef<HTMLDialogElement>(null)
  const back = useRef<string | undefined>(undefined)
  const search = useRef<HTMLInputElement>(null)
  const detail = useRef<HTMLHeadingElement>(null)
  const [query, setQuery] = useState(start.query ?? '')
  const [category, setCategory] = useState<PromptCategory | ''>(start.category ?? '')
  const [activeId, choose] = useState(start.id)
  const [drafts, setDrafts] = useState<Record<string, { fields: Record<string,string>; custom?: string }>>({})
  const [message, setMessage] = useState('')
  const [saving, setSaving] = useState(false)
  const list = CREATIVE_PROMPTS.filter(c => (!start.target || c.target === start.target) && (!category || c.category === category) && matchPrompt(c, query))
  const active = CREATIVE_PROMPTS.find(c => c.id === activeId && (!start.target || c.target === start.target))
  const draft = active ? drafts[active.id] : undefined
  const auto = active ? renderPrompt(active, draft?.fields ?? {}) : ''
  const text = (draft?.custom ?? auto).trim()
  const modify = (change: Partial<{ fields: Record<string,string>; custom?: string }>) => {
    if (active) setDrafts(d => ({ ...d, [active.id]: { fields: {}, ...d[active.id], ...change } }))
    setMessage('')
  }
  const select = (id?: string) => { back.current = activeId; choose(id); setMessage('') }
  useLayoutEffect(() => {
    const el = modal.current!, opener = document.activeElement
    el.showModal()
    return () => { el.close(); if (opener instanceof HTMLElement && opener.isConnected) opener.focus() }
  }, [])
  useEffect(() => {
    if (activeId) detail.current?.focus()
    else (modal.current?.querySelector<HTMLElement>(`[data-card="${back.current}"]`) ?? search.current)?.focus()
  }, [activeId])

  async function copy() {
    try { await navigator.clipboard.writeText(text); setMessage('已复制完整提示词') }
    catch { setMessage('无法访问剪贴板，可在「编辑全文」中选中并复制。') }
  }
  async function saveCopy() {
    if (!active || saving) return
    setSaving(true)
    const ok = await useStore.getState().savePrompt(text, active.title)
    setMessage(ok ? '已保存到「我的收藏」' : '收藏失败，请重试')
    setSaving(false)
  }
  return <dialog ref={modal} className="prompt-picker" role="dialog" aria-labelledby="prompt-picker-title" data-testid="prompt-picker"
    onCancel={e => { e.preventDefault(); close() }} onKeyDown={e => e.stopPropagation()} onPaste={e => e.stopPropagation()}>
    <header className="pk-head">
      {active && <button className="btn sm icon" type="button" aria-label="返回模板列表" onClick={() => select()}><ArrowLeft /></button>}
      <h2 id="prompt-picker-title">{active ? '模板详情' : '创作提示词'}</h2>
      <button className="btn sm icon ghost" type="button" onClick={close} aria-label="关闭创作提示词"><X /></button>
    </header>
    {active ? <>
      <div className="pk-body">
        <div className="pk-meta">{active.category} · {TARGET_NAMES[active.target]}{active.aspect ? ' · ' + active.aspect : ''}{active.shots ? ' · ' + active.shots + ' 镜' : ''}</div>
        <h3 tabIndex={-1} ref={detail}>{active.title}</h3><p>{active.brief}</p>
        <div className="pk-meta">海柱原创模板 · 字段留空使用示例，可填入画布上的 @角色名。</div>
        <div className="pk-fields">{promptFields(active).map(([key, fallback]) => <label key={key}>{key}
          <input value={draft?.fields[key] ?? fallback} placeholder={fallback} maxLength={500} disabled={draft?.custom !== undefined} onChange={e => modify({ fields: { ...draft?.fields, [key]: e.target.value } })} />
        </label>)}</div>
        <div className="pk-line"><strong>完整提示词</strong>
          <button className="btn xs ghost" onClick={() => modify({ custom: draft?.custom === undefined ? auto : undefined })}>{draft?.custom === undefined ? '编辑全文' : '恢复按字段生成'}</button>
        </div>
        {draft?.custom === undefined ? <p className="pk-preview" data-testid="pk-preview">{auto}</p>
          : <textarea className="pk-editor" aria-label="自定义完整提示词" rows={6} maxLength={6000} value={draft.custom} onChange={e => modify({ custom: e.target.value })} />}
        {active.reference && <p className="pk-guide">{create ? referenceHelp[active.reference] : '在工作台的参考素材区域添加对应图片；使用首尾帧模板时请分别设置首帧与尾帧。'}</p>}
      </div>
      <footer className="pk-actions">
        <div className="pk-utility"><button type="button" className="btn sm ghost" disabled={!text} onClick={() => void copy()}><Copy />复制</button>
          <button type="button" className="btn sm ghost" disabled={!text || saving} onClick={() => void saveCopy()}><Bookmark />收藏此版本</button></div>
        <div className="pk-submit">
          <button type="button" className={'btn sm' + (create ? '' : ' primary')} disabled={!text || !canApply} onClick={() => { const error = apply(text, active); if (error) setMessage(error) }}>{applyLabel}</button>
          {create && <button type="button" className="btn sm primary" disabled={!text} onClick={() => create(text, active)}>{selectedImage && active.reference ? '用选中图片建' : '新建'}{TARGET_NAMES[active.target]}节点</button>}
        </div>
        {message && <div className="pk-status" role="status">{message}</div>}
      </footer>
    </> : <>
      <div className="pk-filter"><label className="pk-search"><Search aria-hidden="true"/><input ref={search} value={query} onChange={e => setQuery(e.target.value)} aria-label="搜索创作模板" placeholder="搜索用途、动作、关键词…" />{query && <button type="button" className="btn xs ghost icon" onClick={() => { setQuery(''); search.current?.focus() }} aria-label="清空模板搜索"><X /></button>}</label>
        <label>分类 <select aria-label="创作模板分类" value={category} onChange={e => setCategory(e.target.value as PromptCategory | '')}><option value="">全部分类</option>{PROMPT_CATEGORIES.filter(k => CREATIVE_PROMPTS.some(c => c.category === k && (!start.target || c.target === start.target))).map(k => <option key={k}>{k}</option>)}</select></label>
      </div>
      <div className="pk-results" role="status">{start.target ? TARGET_NAMES[start.target] + ' · ' : ''}{list.length} 个模板</div>
      <div className="pk-list">{list.map(c => <button type="button" key={c.id} data-card={c.id} className="pk-card" onClick={() => select(c.id)}>
        <span className="pk-meta">{c.category}{c.aspect ? ' · ' + c.aspect : ''}</span><strong>{c.title}</strong><span>{c.brief}</span><ArrowRight aria-hidden="true"/></button>)}
        {!list.length && <p className="lempty">没有匹配的模板。可换一个关键词或选择全部分类。</p>}
      </div>
    </>}
  </dialog>
}

export function CanvasPromptPicker({ start, close }: { start: PickerStart; close: () => void }) {
  const { addAt } = useAddNode()
  const writable = useStore(s => s.nodes.filter(n => n.selected && ['text','image-gen','video-gen','director','llm','tts'].includes(n.type ?? '')).length === 1)
  const imageId = useStore(s => {
    const picked = s.nodes.filter(n => n.selected)
    if (picked.length !== 1) return undefined
    const n = picked[0]!
    return (n.type === 'image' && n.data.assetId) || (n.type === 'image-gen' && s.runStates[n.id]?.outputs?.out?.some(v => v.type === 'image')) ? n.id : undefined
  })
  return <PromptPicker start={start} close={close} selectedImage={!!imageId} canApply={writable} applyLabel="追加到选中节点" apply={text => {
    const st = useStore.getState(), result = st.applyPrompt(text, 'paragraph')
    if (result?.ok) { close(); st.showToast(`已追加到「${result.where}」`) }
    else return result && !result.ok ? result.reason : '请先选中一个可写提示词的节点'
  }} create={(text, c) => {
    const st = useStore.getState()
    const id = addAt({ type: c.target }, undefined, { text, label: c.title, params: { ...(c.aspect ? { aspect_ratio: c.aspect } : {}), ...(c.shots ? { shots: c.shots, skill: c.id === 'product-proof' ? 'director-product-ad' : 'director-short-film' } : {}) } })
    if (!id) return
    if (imageId && c.reference) st.onConnect({ source: imageId, sourceHandle: 'out', target: id, targetHandle: c.target === 'video-gen' ? 'first' : 'ref' })
    close(); st.focusNode(id); st.showToast(`已创建「${c.title}」${imageId && c.reference ? '，选中图片已连线' : ''}`)
  }} />
}

export function NodePromptButton({ target }: { target: PromptTarget }) {
  const [open, setOpen] = useState(false)
  return <><button className="btn sm" type="button" onClick={() => setOpen(true)}>选择创作模板</button>
    {open && <CanvasPromptPicker start={{ target }} close={() => setOpen(false)} />}</>
}
