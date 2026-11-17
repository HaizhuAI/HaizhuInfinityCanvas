import { useEffect, useId, useMemo, useRef, useState, type DragEvent } from 'react'
import { BookOpen, Box, Check, FileUp, Grid3X3, Layers, Play, ScanFace, Smile, UserRound, X } from 'lucide-react'
import {
  CHARACTER_CARD_ACCEPT, CHARACTER_DESCRIPTION_LIMIT, CHARACTER_OUTPUTS, CHARACTER_TEMPLATES, MAX_SUBJECT_IMAGES,
  characterAnchor, characterViews, parseCharacterCard, type CharacterOutputId, type CharacterTemplateId, type ModelProfilePublic, type RefView,
} from '@hzc/core'
import { api, assetUrl } from './api'
import { formatMoney } from './money'
import { enterOverlay } from './motion'
import './character-studio.css'

export interface CharacterStudioReference { assetId: string; mime: string; name: string }
export interface CharacterStudioExistingSubject {
  id: string
  handle: string
  name: string
  description: string
  references: CharacterStudioReference[]
}
export interface CharacterStudioSubmission {
  subjectId?: string
  name: string
  description: string
  references: CharacterStudioReference[]
  outputs: RefView[]
  anchor?: RefView
  profileId?: string
}

interface Props {
  profiles: readonly ModelProfilePublic[]
  preferredProfileId?: string
  referencedAssets?: readonly CharacterStudioReference[]
  existingSubjects?: readonly CharacterStudioExistingSubject[]
  initialSubjectId?: string
  running?: boolean
  onClose: () => void
  onOpenSettings: () => void
  onApply: (config: CharacterStudioSubmission, run: boolean) => void | Promise<void>
}

type StagedReference = { key: string; name: string; file?: File; saved?: CharacterStudioReference }
type PromptEdit = { source: string; text: string }
type Action = 'character' | 'nodes' | 'run'
const TEMPLATE_NAMES = { editorial: '杂志角色手册', 'sci-fi': '未来游戏档案', portrait: '半写实 3D 四视图' } as const
const TEMPLATE_CAPTIONS = { editorial: '白底 · 三视图、表情与服装', 'sci-fi': '横版 · 主像、表情与资产拆解', portrait: '横版 · 正脸特写与正侧背' } as const
const OUTPUT_ICONS = {
  sheet: BookOpen, turnaround: Box, expressions: Smile, emotions: ScanFace, details: Layers,
  front: UserRound, side: UserRound, back: UserRound, portrait: ScanFace,
} as const
const ALL_OUTPUT_IDS = CHARACTER_OUTPUTS.map(({ id }) => id)
const INDIVIDUAL_OUTPUTS: ReadonlySet<CharacterOutputId> = new Set(['front', 'side', 'back', 'portrait'])

function mergeSavedReferences(primary: readonly CharacterStudioReference[], extra: readonly CharacterStudioReference[]): StagedReference[] {
  const out: StagedReference[] = []
  const seen = new Set<string>()
  for (const item of [...primary, ...extra]) {
    if (seen.has(item.assetId) || out.length >= MAX_SUBJECT_IMAGES) continue
    seen.add(item.assetId)
    out.push({ key: item.assetId, name: item.name, saved: item })
  }
  return out
}

function ReferenceTile({ reference, disabled, onRemove }: { reference: StagedReference; disabled: boolean; onRemove: () => void }) {
  const [preview, setPreview] = useState<string>()
  useEffect(() => {
    if (!reference.file) return
    const url = URL.createObjectURL(reference.file)
    setPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [reference.file])
  const src = reference.saved ? assetUrl(reference.saved.assetId) : preview
  return (
    <li className="cs-ref" data-testid="character-reference">
      {src && <img src={src} alt="" />}
      <span title={reference.name}>{reference.name}</span>
      <button type="button" className="btn icon xs" aria-label={`移除参考图 ${reference.name}`} title="移除参考图" disabled={disabled} onClick={onRemove}><X aria-hidden="true" /></button>
    </li>
  )
}

function TemplateSketch({ template }: { template: CharacterTemplateId }) {
  // A layout thumbnail drawn from the panel arrangement, not a promise about model output.
  return (
    <span className={`cs-sketch ${template}`} aria-hidden="true">
      <span className="cs-sketch-title" />
      <span className="cs-sketch-head"><UserRound /></span>
      <span className="cs-sketch-views"><i /><i /><i /></span>
      <span className="cs-sketch-grid"><Grid3X3 /></span>
      <span className="cs-sketch-detail"><i /><i /><i /></span>
    </span>
  )
}

export function CharacterStudio({
  profiles, preferredProfileId, referencedAssets = [], existingSubjects = [], initialSubjectId, running, onClose, onOpenSettings, onApply,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  const descInput = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const importButton = useRef<HTMLButtonElement>(null)
  const keepEditing = useRef<HTMLButtonElement>(null)
  const dismissButton = useRef<HTMLButtonElement>(null)
  const settingsButton = useRef<HTMLButtonElement>(null)
  const busyRef = useRef(false)
  const nextKey = useRef(0)
  const id = useId()
  const initialSubject = existingSubjects.find((item) => item.id === initialSubjectId)
  const [targetSubjectId, setTargetSubjectId] = useState(() => initialSubject?.id ?? '')
  const activeSubject = existingSubjects.find((item) => item.id === targetSubjectId)
  const [name, setName] = useState(() => initialSubject?.name ?? '')
  const [description, setDescription] = useState(() => initialSubject?.description ?? '')
  const [source, setSource] = useState('')
  const [template, setTemplate] = useState<CharacterTemplateId>('editorial')
  const [selected, setSelected] = useState<CharacterOutputId[]>(() => initialSubject ? ['turnaround', 'expressions', 'emotions'] : ['sheet', 'turnaround', 'expressions'])
  const [previewId, setPreviewId] = useState<CharacterOutputId | 'anchor'>(() => initialSubject ? 'turnaround' : 'sheet')
  const [edits, setEdits] = useState<Partial<Record<CharacterOutputId | 'anchor', PromptEdit>>>({})
  const [references, setReferences] = useState<StagedReference[]>(() =>
    initialSubject ? mergeSavedReferences(initialSubject.references, referencedAssets) : mergeSavedReferences(referencedAssets, []),
  )
  const models = profiles.filter(({ kind }) => kind === 'image')
  const [modelId, setModelId] = useState(() => models.find(({ id: key }) => key === preferredProfileId)?.id ?? models[0]?.id ?? '')
  const model = models.find(({ id: key }) => key === modelId)
  const [busy, setBusy] = useState('')
  const [errors, setErrors] = useState<{ message: string; field?: 'name' | 'description' }>({ message: '' })
  const [over, setOver] = useState(false)
  const [confirmClose, setConfirmClose] = useState<'close' | 'settings' | null>(null)
  const defaultViews = useMemo(() => characterViews({ name: name.trim(), description: description.trim() }, template, ALL_OUTPUT_IDS), [name, description, template])
  const anchorView = useMemo(() => characterAnchor({ name: name.trim(), description: description.trim() }, template), [name, description, template])
  const preview = previewId === 'anchor' && references.length ? (selected[0] ?? 'sheet') : previewId
  const view = preview === 'anchor' ? anchorView : defaultViews.find(({ id: key }) => key === preview)
  const edit = edits[preview]
  const activePreset = CHARACTER_TEMPLATES.find(({ id: key }) => key === template)

  const baselineRefs = activeSubject
    ? mergeSavedReferences(activeSubject.references, activeSubject.id === initialSubjectId ? referencedAssets : [])
    : mergeSavedReferences(referencedAssets, [])
  const baselineRefKeys = baselineRefs.map((r) => r.saved?.assetId ?? r.key).join(',')
  const currentRefKeys = references.map((r) => r.saved?.assetId ?? r.key).join(',')
  const dirty = !!(
    name !== (activeSubject?.name ?? '') ||
    description !== (activeSubject?.description ?? '') ||
    source ||
    references.some(({ file }) => file) ||
    currentRefKeys !== baselineRefKeys ||
    Object.keys(edits).length
  )

  useEffect(() => {
    const el = dialog.current
    if (!el) return
    const opener = document.activeElement
    el.showModal()
    importButton.current?.focus()
    enterOverlay(el)
    return () => {
      el.close()
      const target = opener instanceof HTMLElement && opener !== document.body && opener.isConnected
        ? opener : document.querySelector<HTMLElement>('[data-testid="rail-character-studio"]')
      target?.focus()
    }
  }, [])

  useEffect(() => {
    if (body.current) body.current.inert = !!confirmClose
    if (confirmClose) keepEditing.current?.focus()
  }, [confirmClose])

  function switchTargetSubject(nextId: string) {
    setTargetSubjectId(nextId)
    setSource('')
    setEdits({})
    setErrors({ message: '' })
    const found = existingSubjects.find((item) => item.id === nextId)
    if (found) {
      setName(found.name)
      setDescription(found.description)
      setReferences(mergeSavedReferences(found.references, found.id === initialSubjectId ? referencedAssets : []))
      if (selected.length === 3 && selected[0] === 'sheet') {
        setSelected(['turnaround', 'expressions', 'emotions'])
        setPreviewId('turnaround')
      }
    } else {
      setName('')
      setDescription('')
      setReferences(mergeSavedReferences(referencedAssets, []))
    }
  }

  function requestClose(reason: 'close' | 'settings' = 'close') {
    if (busyRef.current) return
    if (dirty) setConfirmClose(reason)
    else if (reason === 'settings') onOpenSettings()
    else onClose()
  }

  function dismissConfirmation() {
    const target = confirmClose === 'settings' ? settingsButton : dismissButton
    setConfirmClose(null)
    requestAnimationFrame(() => target.current?.focus())
  }

  function handleEscape() {
    if (confirmClose) dismissConfirmation()
    else requestClose()
  }

  async function importFiles(files: File[]) {
    if (!files.length || busyRef.current) return
    busyRef.current = true
    setBusy('正在读取本地文件…')
    setErrors({ message: '' })
    const messages: string[] = []
    const more: StagedReference[] = []
    let cardRead = false
    for (const file of files.slice(0, MAX_SUBJECT_IMAGES + 1)) {
      try {
        const imported = await parseCharacterCard(file)
        if (imported.source !== 'image' && cardRead) { messages.push(`已跳过「${file.name}」：一次可导入一份角色设定。`); continue }
        if (imported.source !== 'image') {
          cardRead = true
          if (imported.name) setName(imported.name)
          if (imported.description) setDescription(imported.description)
          setSource(file.name)
        } else if (!name && !cardRead && !more.length && imported.name) setName(imported.name)
        if (imported.reference) {
          if (references.length + more.length >= MAX_SUBJECT_IMAGES) { messages.push(`未加入「${file.name}」：最多保留 ${MAX_SUBJECT_IMAGES} 张参考图。`); continue }
          more.push({ key: `file-${++nextKey.current}`, name: file.name, file: imported.reference })
        }
      } catch (error) { messages.push(`「${file.name}」：${(error as Error).message}`) }
    }
    if (files.length > MAX_SUBJECT_IMAGES + 1) messages.push(`其余 ${files.length - MAX_SUBJECT_IMAGES - 1} 个文件未读取。`)
    setReferences((previous) => [...previous, ...more])
    setErrors({ message: messages.join('\n') })
    setBusy('')
    busyRef.current = false
  }

  function onDrop(event: DragEvent) {
    if (!event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    event.stopPropagation()
    setOver(false)
    void importFiles(Array.from(event.dataTransfer.files))
  }

  function toggleOutput(output: CharacterOutputId) {
    const next = selected.includes(output) ? selected.filter((key) => key !== output) : [...selected, output]
    setSelected(next)
    if (next.includes(output)) setPreviewId(output)
    else if (previewId === output && next[0]) setPreviewId(next[0])
  }

  async function apply(action: Action) {
    if (busyRef.current || (action === 'run' && (running || !model))) return
    if (!name.trim()) {
      setErrors({ field: 'name', message: '填写角色名称，画布就能为角色创建引用。' })
      nameInput.current?.focus()
      return
    }
    if (action !== 'character' && !description.trim() && !references.length) {
      setErrors({ field: 'description', message: '补充角色描述或添加一张参考图，让模型知道要画谁。' })
      descInput.current?.focus()
      return
    }
    const outputs = action === 'character' ? [] : defaultViews.filter(({ id: key }) => selected.includes(key as CharacterOutputId)).map((item) => {
      const custom = edits[item.id as CharacterOutputId]
      return { ...item, prompt: custom?.text.trim() || item.prompt }
    })
    if (action !== 'character' && !outputs.length) return
    busyRef.current = true
    setErrors({ message: '' })
    setConfirmClose(null)
    setBusy(activeSubject ? '正在更新角色…' : '正在加入画布…')
    let currentFile = ''
    try {
      const uploaded: CharacterStudioReference[] = []
      for (const [i, reference] of references.entries()) {
        if (reference.saved) {
          if (!uploaded.some(({ assetId }) => assetId === reference.saved?.assetId)) uploaded.push(reference.saved)
          continue
        }
        if (!reference.file) continue
        currentFile = reference.name
        setBusy(`正在保存参考图 ${i + 1} / ${references.length}…`)
        const asset = await api.uploadAsset(reference.file)
        const saved = { assetId: asset.id, mime: asset.mime, name: reference.name }
        if (!uploaded.some(({ assetId }) => assetId === saved.assetId)) uploaded.push(saved)
        setReferences((previous) => previous.map((item) => item.key === reference.key ? { ...item, saved } : item))
      }
      currentFile = ''
      setBusy(activeSubject ? '正在更新画布…' : '正在加入画布…')
      const anchor = outputs.length && !uploaded.length ? { ...anchorView, prompt: edits.anchor?.text.trim() || anchorView.prompt } : undefined
      await onApply(
        {
          subjectId: activeSubject?.id,
          name: name.trim(),
          description: description.trim(),
          references: uploaded,
          outputs,
          anchor,
          profileId: model?.id,
        },
        action === 'run',
      )
    } catch (error) {
      setErrors({ message: `${currentFile ? `无法保存「${currentFile}」` : '无法加入画布'}：${(error as Error).message}。请重试。` })
    } finally {
      setBusy('')
      busyRef.current = false
    }
  }

  function outputChoice(item: (typeof CHARACTER_OUTPUTS)[number]) {
    const Icon = OUTPUT_ICONS[item.id]
    return <label className="cs-output" key={item.id} title={item.description}>
      <input type="checkbox" checked={selected.includes(item.id)} onChange={() => toggleOutput(item.id)} data-testid={`character-output-${item.id}`} />
      <Icon aria-hidden="true" />{item.label}
    </label>
  }

  return (
    <dialog className="modal character-studio" role="dialog" ref={dialog} aria-labelledby={`${id}-heading`} data-testid="character-studio"
      onCancel={(event) => { event.preventDefault(); handleEscape() }}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.preventDefault()
          handleEscape()
        }
      }}
      onPaste={(event) => {
        event.stopPropagation()
        const files = Array.from(event.clipboardData.files)
        if (files.length) { event.preventDefault(); void importFiles(files) }
      }}>
      <header className="modal-head cs-head">
        <div className="cs-mark"><ScanFace aria-hidden="true" /></div>
        <div>
          <h2 id={`${id}-heading`}>{activeSubject ? `角色工坊 · @${activeSubject.handle}` : '角色工坊'}</h2>
          <p>{activeSubject ? '编辑已有角色设定，或继续补全三视图、表情与情绪资产。' : '为同一个角色制作可以在画布上反复使用的参考图。'}</p>
        </div>
        <button type="button" ref={dismissButton} className="btn icon ghost" aria-label="关闭角色工坊" disabled={!!busy || !!confirmClose} onClick={() => requestClose()}><X aria-hidden="true" /></button>
      </header>

      <div className="cs-body" ref={body}>
        <section className="cs-identity" aria-labelledby={`${id}-identity`}>
          <div className="cs-heading"><span aria-hidden="true">01</span><h3 id={`${id}-identity`}>角色档案</h3></div>
          {existingSubjects.length > 0 && (
            <div className="cs-field">
              <label htmlFor={`${id}-target`}>目标角色</label>
              <select id={`${id}-target`} value={targetSubjectId} disabled={!!busy} data-testid="character-target"
                onChange={(e) => switchTargetSubject(e.target.value)}>
                <option value="">新建角色主体</option>
                {existingSubjects.map((item) => (
                  <option key={item.id} value={item.id}>
                    编辑扩充 @{item.handle}{item.name && item.name !== `@${item.handle}` && item.name !== item.handle ? `（${item.name}）` : ''}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className={`cs-drop${over ? ' is-over' : ''}`} onDragOver={(event) => {
            if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); event.stopPropagation(); setOver(true) }
          }} onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false) }} onDrop={onDrop}>
            <button type="button" ref={importButton} className="btn" data-testid="character-import" disabled={!!busy} onClick={() => picker.current?.click()}><FileUp aria-hidden="true" />导入角色卡或参考图</button>
            <input ref={picker} type="file" accept={CHARACTER_CARD_ACCEPT} multiple hidden data-testid="character-import-input" onChange={(event) => {
              void importFiles(Array.from(event.currentTarget.files ?? [])); event.currentTarget.value = ''
            }} />
            <p>支持 JSON、Markdown、TXT 和图片；也可拖入文件。</p>
            {source && <p className="cs-source" role="status"><Check aria-hidden="true" />已读取角色卡：{source}</p>}
          </div>
          <div className="cs-field">
            <label htmlFor={`${id}-name`}>角色名称</label>
            <input ref={nameInput} id={`${id}-name`} value={name} maxLength={120} placeholder="例如：林星澜" disabled={!!busy} data-testid="character-name"
              aria-invalid={errors.field === 'name' || undefined} aria-describedby={errors.field === 'name' ? `${id}-error` : undefined}
              onChange={(e) => { setName(e.target.value); if (errors.field === 'name') setErrors({ message: '' }) }} />
          </div>
          <div className="cs-field">
            <label htmlFor={`${id}-description`}>角色描述</label>
            <textarea className="resize-none" ref={descInput} id={`${id}-description`} rows={6} value={description} maxLength={CHARACTER_DESCRIPTION_LIMIT} disabled={!!busy} data-testid="character-description"
              aria-invalid={errors.field === 'description' || undefined} aria-describedby={errors.field === 'description' ? `${id}-error` : `${id}-description-help`}
              onChange={(e) => { setDescription(e.target.value); if (errors.field === 'description') setErrors({ message: '' }) }}
              placeholder="写下脸型、发型、身形、服装和配色，或在导入后补充。" />
            <p id={`${id}-description-help`}>
              {activeSubject
                ? <>保存后会同步更新 <code>@{activeSubject.handle}</code>，原有引用名保持不变。</>
                : <>所有输出沿用这份描述。在画布提示词里输入 <code>@</code> 即可引用角色。</>}
            </p>
          </div>
          <section className="cs-ref-section" aria-label="参考图">
            <div className="cs-ref-heading"><h4>参考图</h4><span>{references.length} / {MAX_SUBJECT_IMAGES}</span></div>
            {references.length ? <ul className="cs-refs">
              {references.map((reference) => <ReferenceTile key={reference.key} reference={reference} disabled={!!busy} onRemove={() => setReferences((previous) => previous.filter(({ key }) => key !== reference.key))} />)}
            </ul> : <p>可以使用正脸照片、全身图或现有角色设定图；没有参考图时，先生成一张角色基准图。</p>}
          </section>
        </section>

        <section className="cs-production" aria-labelledby={`${id}-production`}>
          <div className="cs-heading"><span aria-hidden="true">02</span><h3 id={`${id}-production`}>出图设置</h3></div>
          <fieldset className="cs-set" disabled={!!busy}>
            <legend>设定版式</legend>
            <div className="cs-templates">
              {CHARACTER_TEMPLATES.map((item) => <label className="cs-template" key={item.id}>
                <input type="radio" name={`${id}-template`} value={item.id} checked={item.id === template} onChange={() => setTemplate(item.id)} data-testid={`character-template-${item.id}`} />
                <TemplateSketch template={item.id} />
                <strong>{TEMPLATE_NAMES[item.id]}</strong><small>{TEMPLATE_CAPTIONS[item.id]}</small>
              </label>)}
            </div>
          </fieldset>
          <fieldset className="cs-set" disabled={!!busy}>
            <legend>输出内容 <span>已选 {selected.length} 项</span></legend>
            <div className="cs-outputs">{CHARACTER_OUTPUTS.filter((item) => !INDIVIDUAL_OUTPUTS.has(item.id)).map(outputChoice)}</div>
            <details className="cs-individual">
              <summary>单独出图 <span>正面、侧面、背面、正脸</span></summary>
              <div className="cs-outputs">{CHARACTER_OUTPUTS.filter((item) => INDIVIDUAL_OUTPUTS.has(item.id)).map(outputChoice)}</div>
            </details>
          </fieldset>
          <div className="cs-field">
            {models.length ? <>
              <label htmlFor={`${id}-model`}>生图模型</label>
              <select id={`${id}-model`} value={model?.id ?? ''} onChange={(e) => setModelId(e.target.value)} disabled={!!busy} data-testid="character-model">
                <option value="">稍后在画布上选择</option>
                {models.map((item) => <option key={item.id} value={item.id}>{item.name}{item.cost ? ` · ${formatMoney(item.cost.amount, item.cost.currency)} / 次` : ''}</option>)}
              </select>
              <p>{references.length ? '建议选择支持参考图的模型，以保留角色的脸型、发型和服装。' : '基准图完成后会作为后续出图的参考。建议选择支持参考图的模型。'}</p>
            </> : <><span>生图模型</span><div className="cs-model-empty">
              <p>尚未配置生图模型。你仍可先把角色或生成节点放进画布。</p>
              <button type="button" ref={settingsButton} className="btn sm" disabled={!!busy} onClick={() => requestClose('settings')}>配置模型</button>
            </div></>}
          </div>
          <details className="cs-prompt">
            <summary>预览和编辑提示词 <span>{activePreset?.aspect}</span></summary>
            <div className="cs-prompt-body">
              <label className="cs-field"><span>预览输出</span>
              <select value={preview} disabled={!!busy} onChange={(e) => setPreviewId(e.target.value as CharacterOutputId | 'anchor')} data-testid="character-prompt-output">
                  {!references.length && <option value="anchor">角色基准图 · {anchorView.aspect}</option>}
                  {CHARACTER_OUTPUTS.map((item) => <option key={item.id} value={item.id}>{item.label} · {defaultViews.find(({ id: key }) => key === item.id)?.aspect}{selected.includes(item.id) ? '' : '（未选）'}</option>)}
                </select>
              </label>
              {view && <>
                <label className="cs-field"><span>出图提示词</span>
                  <textarea className="resize-none" rows={7} value={edit?.text ?? view.prompt} disabled={!!busy} data-testid="character-prompt"
                    onChange={(e) => setEdits((previous) => ({ ...previous, [preview]: { source: edit?.source ?? view.prompt, text: e.target.value } }))} />
                </label>
                <p>负面约束：{view.negative}</p>
                {edit && <div className="cs-prompt-edited">
                  <p>{edit.source !== view.prompt ? '角色档案或版式已变化；当前仍保留你的手动编辑。' : '已编辑此输出的提示词。'}</p>
                  <button type="button" className="btn sm" disabled={!!busy} onClick={() => setEdits(({ [preview]: _old, ...rest }) => rest)}>恢复模板提示词</button>
                </div>}
              </>}
            </div>
          </details>
        </section>
      </div>

      <footer className="cs-foot">
        {errors.message && <div className="cs-error" role="alert" id={`${id}-error`} data-testid="character-error">{errors.message}</div>}
        {confirmClose ? <div className="cs-dismiss">
          <p>{confirmClose === 'settings' ? '打开设置前需要关闭角色工坊。未加入画布的角色编辑将丢失。' : '关闭后会丢弃尚未加入画布的角色编辑。'}</p>
          <div className="cs-actions">
            <button type="button" className="btn" ref={keepEditing} onClick={dismissConfirmation}>继续编辑</button>
            <button type="button" className="btn primary" onClick={confirmClose === 'settings' ? onOpenSettings : onClose}>{confirmClose === 'settings' ? '放弃编辑并打开设置' : '放弃编辑并关闭'}</button>
          </div>
        </div> : <>
          <p className="cs-status" role="status" aria-live="polite">{busy || (running ? '画布正在运行，你仍可保存角色或添加节点。' : selected.length ? (references.length ? '三视图与表情宫格生成后，可在结果上一键切分复用。' : '没有导入参考图时，会先生成一张角色基准图。') : (activeSubject ? '选择要补充的输出，或只保存角色修改。' : '选择至少一种输出，或只添加角色。'))}</p>
          <div className="cs-actions">
            <button type="button" className="btn" disabled={!!busy} onClick={() => void apply('character')} data-testid="character-add-only">{activeSubject ? '仅保存角色' : '仅添加角色'}</button>
            <button type="button" className="btn" disabled={!!busy || !selected.length} onClick={() => void apply('nodes')} data-testid="character-add">{activeSubject ? '保存并加节点' : '添加生成节点'}</button>
            <button type="button" className="btn primary" disabled={!!busy || running || !selected.length || !model} onClick={() => void apply('run')} data-testid="character-generate"><Play aria-hidden="true" />{activeSubject ? '保存并生成' : '添加并生成'}</button>
          </div>
        </>}
      </footer>
    </dialog>
  )
}
