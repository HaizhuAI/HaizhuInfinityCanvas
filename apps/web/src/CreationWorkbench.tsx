import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeftRight,
  ArrowUpRight,
  CircleStop,
  Download,
  Expand,
  Film,
  FolderPlus,
  Image as ImageIcon,
  LoaderCircle,
  Plus,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Trash,
  Upload,
  Video,
  WandSparkles,
  X,
} from 'lucide-react'
import { ASPECT_RATIOS, durationOptions, subjectsOf, videoCaps, type AssetPackDetail } from '@hzc/core'
import { ApiError, api, assetUrl, type WorkbenchItem } from './api'
import { formatMoney } from './money'
import { defaultProfileFor, useStore } from './store'
import './workbench.css'
import { PromptPicker } from './PromptPicker'

const CAMERA_CHIPS = ['镜头缓慢推进', '平滑环绕跟拍', '低角度手持跟拍', '中近景固定特写', '拉远展现全景']
const COUNTS = [1, 2, 4] as const

export function CreationWorkbench({ kind }: { kind: 'image' | 'video' }) {
  const profiles = useStore((s) => s.profiles)
  const skills = useStore((s) => s.skills)
  const packs = useStore((s) => s.packs)
  const nodes = useStore((s) => s.nodes)
  const projectId = useStore((s) => s.projectId)
  const projectName = useStore((s) => s.projectName)
  const items = useStore((s) => s.workbenchItems)
  const edition = useStore((s) => s.edition)
  const account = useStore((s) => s.account)
  const loadWorkbench = useStore((s) => s.loadWorkbench)
  const showToast = useStore((s) => s.showToast)
  const openLightbox = useStore((s) => s.openLightbox)

  const kindProfiles = useMemo(() => profiles.filter((p) => p.kind === kind), [profiles, kind])
  const llmProfiles = useMemo(() => profiles.filter((p) => p.kind === 'llm' || p.kind === 'vlm'), [profiles])
  const promptSkills = useMemo(() => skills.filter((s) => s.kind === 'prompt'), [skills])

  const [profileId, setProfileId] = useState('')
  const [videoMode, setVideoMode] = useState<'text' | 'first-last' | 'refs'>('text')
  const [prompt, setPrompt] = useState('')
  const [picker, setPicker] = useState(false)
  const [negativePrompt, setNegativePrompt] = useState('')
  const [aspect, setAspect] = useState<string>('16:9')
  const [count, setCount] = useState<number>(1)
  const [duration, setDuration] = useState<number>(5)
  const [resolution, setResolution] = useState<string>('')
  const [generateAudio, setGenerateAudio] = useState<boolean>(false)
  const [firstFrame, setFirstFrame] = useState<{ assetId: string; mime: string; name?: string } | null>(null)
  const [lastFrame, setLastFrame] = useState<{ assetId: string; mime: string; name?: string } | null>(null)
  const [refs, setRefs] = useState<{ assetId: string; mime: string; name?: string }[]>([])
  const [selectedSkill, setSelectedSkill] = useState<string>('')
  const [optimizing, setOptimizing] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [filterAll, setFilterAll] = useState(false)
  const [chosenPack, setChosenPack] = useState('')
  const packId = packs.some(p => p.id === chosenPack) ? chosenPack : packs[0]?.id
  const [loadedPack, setLoadedPack] = useState<AssetPackDetail | null>(null)
  const [packError, setPackError] = useState('')
  const currentPack = loadedPack?.id === packId ? loadedPack : null
  const packSubjects = (currentPack?.subjects ?? []).map(sub => ({
    handle: sub.name, packName: currentPack!.name,
    promptSample: currentPack!.prompts.find(pr => pr.target === kind && pr.text.includes('@' + sub.name))?.text,
  }))

  const firstInputRef = useRef<HTMLInputElement>(null)
  const lastInputRef = useRef<HTMLInputElement>(null)
  const refInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const preferred = defaultProfileFor(kind === 'image' ? 'image-gen' : 'video-gen', profiles)
    setProfileId((cur) => (cur && kindProfiles.some((p) => p.id === cur) ? cur : preferred ?? kindProfiles[0]?.id ?? ''))
  }, [kind, kindProfiles, profiles])

  const activeProfile = useMemo(() => kindProfiles.find((p) => p.id === profileId), [kindProfiles, profileId])
  const caps = useMemo(() => videoCaps(activeProfile), [activeProfile])
  const durations = useMemo(() => durationOptions(activeProfile, duration), [activeProfile, duration])

  useEffect(() => {
    if (kind !== 'video') return
    if (!caps.durations.includes(duration)) setDuration(caps.durations[0] ?? 5)
    if (caps.resolutions?.length) {
      if (!resolution || !caps.resolutions.includes(resolution)) setResolution(caps.resolutions[0]!)
    } else {
      setResolution('')
    }
    if (!caps.audio) setGenerateAudio(false)
  }, [kind, caps, duration, resolution])

  // Load quick-insert @handles from starter/platform/user Asset Packs
  useEffect(() => {
    let alive = true
    setPackError('')
    if (packId) void api.getPack(packId).then(d => { if (alive) setLoadedPack(d) }).catch(() => { if (alive) { setLoadedPack(null); setPackError('暂时无法读取所选素材包') } })
    return () => { alive = false }
  }, [packs, packId])

  // Poll while any workbench item is running (in addition to SSE)
  const hasRunning = items.some((i) => i.status === 'running')
  useEffect(() => {
    if (!hasRunning) return
    const timer = setInterval(() => {
      void loadWorkbench().catch(() => undefined)
    }, 1800)
    return () => clearInterval(timer)
  }, [hasRunning, loadWorkbench])

  const canvasSubjects = useMemo(
    () => subjectsOf({ nodes: nodes.map((n) => ({ id: n.id, type: n.type ?? '', position: n.position, data: n.data })) }),
    [nodes],
  )

  const unitCost = activeProfile?.cost
  const estimatedText = unitCost ? formatMoney(unitCost.amount * count, unitCost.currency) : null

  async function uploadOneImage(file: File | undefined): Promise<{ assetId: string; mime: string; name: string } | null> {
    if (!file) return null
    if (!file.type.startsWith('image/')) {
      showToast('请上传图片文件（PNG / JPG / WebP）', { tone: 'error' })
      return null
    }
    try {
      const up = await api.uploadAsset(file)
      void useStore.getState().loadAssets().catch(() => undefined)
      return { assetId: up.id, mime: up.mime, name: file.name }
    } catch (e) {
      showToast(`上传失败：${(e as Error).message}`, { tone: 'error' })
      return null
    }
  }

  async function handleOptimizePrompt() {
    if (!prompt.trim()) {
      showToast('请先写一句创作想法，再使用 AI 优化')
      return
    }
    const llm = llmProfiles[0]
    if (!llm) {
      showToast(edition === 'commercial' ? '平台暂未配置文本优化模型' : '请先在「设置 → 模型档案」接入一个文本模型（LLM）', { tone: 'error' })
      return
    }
    setOptimizing(true)
    try {
      const refIds = [
        ...(firstFrame ? [firstFrame.assetId] : []),
        ...refs.map((r) => r.assetId),
      ].slice(0, 4)
      const res = await api.optimizePrompt({
        profileId: llm.id,
        prompt: prompt.trim(),
        target: { profileId: activeProfile?.id, kind },
        fromImage: kind === 'video' && videoMode === 'first-last' && !!firstFrame,
        imageIds: refIds,
        skill: selectedSkill || undefined,
      })
      setPrompt(res.prompt)
      if (edition === 'commercial') void useStore.getState().refreshWallet()
      showToast(`已按「${res.skill ?? res.familyLabel}」写法优化提示词`)
    } catch (e) {
      if (e instanceof ApiError && e.status === 402) {
        showToast(e.message.replace(/^402\s+/, ''), { tone: 'error', action: { label: '积分充值', run: () => useStore.getState().setWalletOpen(true) } })
      } else {
        showToast(`优化失败：${(e as Error).message.replace(/^\d{3}\s+/, '')}`, { tone: 'error' })
      }
    } finally {
      setOptimizing(false)
    }
  }

  async function handleGenerate() {
    if (!activeProfile) {
      showToast('请先选择生成模型', { tone: 'error' })
      return
    }
    if (!prompt.trim()) {
      showToast('请输入画面或镜头提示词', { tone: 'error' })
      return
    }
    setSubmitting(true)
    try {
      const modeToUse: 'text' | 'refs' | 'first-last' =
        kind === 'video' ? videoMode : refs.length > 0 ? 'refs' : 'text'
      const params: Record<string, unknown> = {
        aspect_ratio: aspect,
        count,
        ...(kind === 'video' ? { duration } : {}),
        ...(kind === 'video' && resolution ? { resolution } : {}),
        ...(kind === 'video' && caps.audio ? { audio: generateAudio } : {}),
      }
      const { item } = await api.generateWorkbench({
        kind,
        mode: modeToUse,
        profileId: activeProfile.id,
        prompt: prompt.trim(),
        negativePrompt: negativePrompt.trim() || undefined,
        params,
        firstFrameAssetId: kind === 'video' && videoMode === 'first-last' ? firstFrame?.assetId : undefined,
        lastFrameAssetId: kind === 'video' && videoMode === 'first-last' ? lastFrame?.assetId : undefined,
        referenceAssetIds: (kind === 'image' || videoMode === 'refs') ? refs.map((r) => r.assetId) : undefined,
        projectId: projectId ?? undefined,
      })
      useStore.setState((s) => ({ workbenchItems: [item, ...s.workbenchItems.filter((x) => x.id !== item.id)] }))
      if (edition === 'commercial') void useStore.getState().refreshWallet()
      showToast('已提交创作任务，生成期间可继续输入下一条')
    } catch (e) {
      if (e instanceof ApiError && e.status === 402) {
        showToast(e.message.replace(/^402\s+/, ''), {
          tone: 'error',
          ms: 8000,
          action: { label: '兑换充值码', run: () => useStore.getState().setWalletOpen(true) },
        })
      } else {
        showToast(`提交失败：${(e as Error).message.replace(/^\d{3}\s+/, '')}`, { tone: 'error' })
      }
    } finally {
      setSubmitting(false)
    }
  }

  async function sendToCanvas(item: WorkbenchItem, createNew: boolean) {
    const st = useStore.getState()
    try {
      if (!createNew && st.saveState === 'dirty') await st.save()
      const res = await api.workbenchToCanvas(item.id, createNew ? {} : { projectId: projectId ?? undefined })
      useStore.setState({ projects: await api.listProjects() })
      await st.openProject(res.projectId)
      st.setSurface('canvas')
      requestAnimationFrame(() => {
        st.selectNode(res.generatorNodeId)
        st.showNodes(res.addedNodeIds)
      })
      showToast(`已导入到画布「${res.projectName}」：可直接在画布上连线、拆镜头或切分宫格`)
    } catch (e) {
      showToast(`导入画布失败：${(e as Error).message.replace(/^\d{3}\s+/, '')}`, { tone: 'error' })
    }
  }

  function sendImageToVideoStudio(assetId: string, mime: string, sourcePrompt: string) {
    setFirstFrame({ assetId, mime, name: '生图结果首帧' })
    setVideoMode('first-last')
    if (!prompt.trim()) setPrompt(sourcePrompt)
    useStore.getState().setSurface('video')
    showToast('已将该图片设为视频工作台「首帧」，写下镜头运动即可生成视频')
  }

  const shownItems = useMemo(
    () => (filterAll ? items : items.filter((i) => i.kind === kind)),
    [items, filterAll, kind],
  )

  return (
    <div className="wb-root" data-testid={`workbench-${kind}`}>
      <aside className="wb-dock" aria-label={kind === 'image' ? '生图工作台参数栏' : '视频工作台参数栏'}>
        <div className="wb-dock-head">
          <h2>
            {kind === 'image' ? <ImageIcon size={17} /> : <Film size={17} />}
            {kind === 'image' ? 'AI 生图创作台' : 'AI 视频创作台'}
          </h2>
          <button className="btn xs ghost" onClick={() => useStore.getState().setSurface('canvas')} title="切换到无限画布自由编排">
            进入无限画布 <ArrowUpRight size={13} />
          </button>
        </div>

        <div className="wb-dock-scroll">
          <div className="wb-sec">
            <span className="wb-sec-lbl">
              <span>选择{kind === 'image' ? '生图' : '视频'}模型</span>
              {estimatedText && <span style={{ color: 'var(--accent)', fontWeight: 600 }}>单次预计 {estimatedText}</span>}
            </span>
            {kindProfiles.length > 0 ? (
              <select value={profileId} onChange={(e) => setProfileId(e.target.value)} aria-label="工作台模型" data-testid="wb-model-select">
                {kindProfiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} · {p.model}{p.cost ? `（${formatMoney(p.cost.amount, p.cost.currency)}）` : ''}
                  </option>
                ))}
              </select>
            ) : (
              <div className="hint" style={{ margin: 0, justifyContent: 'space-between' }}>
                <span>{edition === 'commercial' ? '管理员暂未上架该类型模型' : `尚未接入${kind === 'image' ? '生图' : '视频'}模型`}</span>
                {edition === 'open' ? (
                  <button className="btn xs primary" onClick={() => useStore.getState().openSettings({ addKind: kind })} data-testid="wb-add-model">
                    <Plus />去接入 API
                  </button>
                ) : account?.isAdmin ? (
                  <a className="btn xs primary" href="/admin">前往管理后台</a>
                ) : null}
              </div>
            )}
          </div>

          {kind === 'video' && (
            <div className="wb-sec">
              <span className="wb-sec-lbl">视频生成方式</span>
              <div className="seg" role="radiogroup" aria-label="视频生成方式">
                <button type="button" className={videoMode === 'text' ? 'on' : ''} onClick={() => setVideoMode('text')} data-testid="wb-vmode-text">文生视频</button>
                <button type="button" className={videoMode === 'first-last' ? 'on' : ''} onClick={() => setVideoMode('first-last')} data-testid="wb-vmode-frames">首尾帧</button>
                <button type="button" className={videoMode === 'refs' ? 'on' : ''} onClick={() => setVideoMode('refs')} data-testid="wb-vmode-refs">多图参考</button>
              </div>
            </div>
          )}

          {kind === 'video' && videoMode === 'first-last' && (
            <div className="wb-sec">
              <span className="wb-sec-lbl">首帧与尾帧控制</span>
              <input ref={firstInputRef} type="file" accept="image/*" hidden onChange={(e) => { void uploadOneImage(e.target.files?.[0]).then((r) => r && setFirstFrame(r)); e.target.value = '' }} />
              <input ref={lastInputRef} type="file" accept="image/*" hidden onChange={(e) => { void uploadOneImage(e.target.files?.[0]).then((r) => r && setLastFrame(r)); e.target.value = '' }} />
              <div className="wb-frames">
                <div className="wb-frame-slot" onClick={() => !firstFrame && firstInputRef.current?.click()} data-testid="wb-first-frame">
                  {firstFrame ? (
                    <>
                      <img src={assetUrl(firstFrame.assetId)} alt="首帧" />
                      <button type="button" className="wb-frame-clear" onClick={(e) => { e.stopPropagation(); setFirstFrame(null) }} aria-label="移除首帧"><X size={12} /></button>
                    </>
                  ) : (
                    <><Upload size={16} /><span>上传首帧</span></>
                  )}
                </div>
                <button
                  type="button"
                  className="btn xs icon ghost"
                  title="互换首尾帧"
                  disabled={!firstFrame && !lastFrame}
                  onClick={() => { setFirstFrame(lastFrame); setLastFrame(firstFrame) }}
                >
                  <ArrowLeftRight size={15} />
                </button>
                <div className="wb-frame-slot" onClick={() => !lastFrame && lastInputRef.current?.click()} data-testid="wb-last-frame">
                  {lastFrame ? (
                    <>
                      <img src={assetUrl(lastFrame.assetId)} alt="尾帧" />
                      <button type="button" className="wb-frame-clear" onClick={(e) => { e.stopPropagation(); setLastFrame(null) }} aria-label="移除尾帧"><X size={12} /></button>
                    </>
                  ) : (
                    <><Upload size={16} /><span>上传尾帧（可选）</span></>
                  )}
                </div>
              </div>
            </div>
          )}

          {(kind === 'image' || videoMode === 'refs') && (
            <div className="wb-sec">
              <span className="wb-sec-lbl">
                <span>参考图（可选，最多 {kind === 'video' ? (caps.maxRefs ?? 4) : 4} 张）</span>
                {refs.length > 0 && <button type="button" className="link" onClick={() => setRefs([])}>清空</button>}
              </span>
              <input
                ref={refInputRef}
                type="file"
                accept="image/*"
                multiple
                hidden
                onChange={(e) => {
                  const list = Array.from(e.target.files ?? []).slice(0, (kind === 'video' ? (caps.maxRefs ?? 4) : 4) - refs.length)
                  void Promise.all(list.map(uploadOneImage)).then((added) => setRefs((prev) => [...prev, ...added.filter((x): x is NonNullable<typeof x> => !!x)]))
                  e.target.value = ''
                }}
              />
              <div className="wb-refs-grid">
                {refs.map((r, idx) => (
                  <div key={`${r.assetId}-${idx}`} className="wb-ref-thumb">
                    <img src={assetUrl(r.assetId)} alt={r.name ?? '参考图'} />
                    <button type="button" className="wb-frame-clear" onClick={() => setRefs((prev) => prev.filter((_, j) => j !== idx))} aria-label="移除参考图"><X size={11} /></button>
                  </div>
                ))}
                {refs.length < (kind === 'video' ? (caps.maxRefs ?? 4) : 4) && (
                  <button type="button" className="wb-ref-add" onClick={() => refInputRef.current?.click()} title="上传参考图" data-testid="wb-add-ref">
                    <Plus size={18} />
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="wb-sec">
            <div className="wb-sec-lbl">
              <span>创作提示词（支持直接输入 @角色名 调用设定与参考图）</span>
              <button type="button" className="btn xs" onClick={() => setPicker(true)}>选择创作模板</button>
              <button
                type="button"
                className="btn xs ghost"
                disabled={optimizing || !prompt.trim()}
                onClick={() => void handleOptimizePrompt()}
                title="按当前所选模型的官方提示词结构智能改写"
                data-testid="wb-optimize-btn"
              >
                <WandSparkles size={13} />{optimizing ? '优化中…' : 'AI 优化'}
              </button>
            </div>
            <textarea
              rows={5}
              placeholder={kind === 'image' ? '描述画面主体、场景光影、构图与质感…（可点下方 @角色 快速插入）' : '描述主体动作、镜头运动与光影氛围…（接了首帧时只需写动作与运镜）'}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              data-testid="wb-prompt"
            />
            {picker && <PromptPicker start={{ target: kind === 'image' ? 'image-gen' : 'video-gen' }} close={() => setPicker(false)}
              applyLabel="加入工作台提示词" apply={(text) => { setPrompt(cur => cur.trim() ? cur.trimEnd() + '\n\n' + text : text); setPicker(false) }} />}
            {promptSkills.length > 0 && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5 }}>
                <span className="muted">提示词 Skill：</span>
                <select value={selectedSkill} onChange={(e) => setSelectedSkill(e.target.value)} style={{ flex: 1, padding: '3px 6px', fontSize: 11.5 }}>
                  <option value="">内置模型官方规范</option>
                  {promptSkills.map((sk) => (
                    <option key={sk.name} value={sk.name}>{sk.label}{sk.source === 'platform' ? '（官方预置）' : ''}</option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {(canvasSubjects.length > 0 || packs.length > 0) && (
            <div className="wb-sec">
              <span className="wb-sec-lbl">一键插入角色与素材包主体</span>
              {!!packs.length && <select aria-label="选择素材包" value={packId ?? ''} onChange={e => setChosenPack(e.target.value)}>
                {packs.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>}
              {packError && <span className="muted" role="status">{packError}</span>}
              <div className="wb-chips">
                {canvasSubjects.map((s) => (
                  <button
                    type="button"
                    key={`canvas-${s.name}`}
                    className="wb-chip"
                    title={`来自当前画布：${s.description}`}
                    onClick={() => setPrompt((cur) => (cur.includes(`@${s.name}`) ? cur : `${cur ? `${cur} ` : ''}@${s.name} `))}
                  >
                    @{s.name}
                  </button>
                ))}
                {packSubjects
                  .filter((ps) => !canvasSubjects.some((cs) => cs.name === ps.handle))
                  .map((ps) => (
                    <button
                      type="button"
                      key={`pack-${ps.handle}`}
                      className="wb-chip"
                      title={`来自素材包「${ps.packName}」`}
                      onClick={() => setPrompt((cur) => (cur.trim() ? (cur.includes(`@${ps.handle}`) ? cur : `${cur} @${ps.handle} `) : (ps.promptSample ?? `@${ps.handle} `)))}
                      data-testid={`wb-pack-chip-${ps.handle}`}
                    >
                      @{ps.handle}
                    </button>
                  ))}
              </div>
            </div>
          )}

          {kind === 'video' && (
            <div className="wb-sec">
              <span className="wb-sec-lbl">常用镜头运动</span>
              <div className="wb-chips">
                {CAMERA_CHIPS.map((cam) => (
                  <button
                    type="button"
                    key={cam}
                    className="wb-chip"
                    onClick={() => setPrompt((cur) => (cur.trim() ? `${cur.replace(/[，,。.\s]+$/, '')}，${cam}` : cam))}
                  >
                    + {cam}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="wb-sec">
            <span className="wb-sec-lbl">画面比例</span>
            <div className="wb-chips" role="radiogroup" aria-label="画面比例">
              {ASPECT_RATIOS.map((ar) => (
                <button
                  type="button"
                  key={ar}
                  className={`wb-chip${aspect === ar ? ' on' : ''}`}
                  onClick={() => setAspect(ar)}
                  data-testid={`wb-aspect-${ar}`}
                >
                  {ar}
                </button>
              ))}
            </div>
          </div>

          {kind === 'video' && (
            <div style={{ display: 'grid', gridTemplateColumns: caps.resolutions?.length ? '1fr 1fr' : '1fr', gap: 10 }}>
              <label className="wb-sec">
                <span className="wb-sec-lbl">时长（秒）</span>
                <select value={duration} onChange={(e) => setDuration(Number(e.target.value))} data-testid="wb-duration">
                  {durations.map((d) => <option key={d} value={d}>{d} 秒</option>)}
                </select>
              </label>
              {caps.resolutions?.length ? (
                <label className="wb-sec">
                  <span className="wb-sec-lbl">清晰度</span>
                  <select value={resolution} onChange={(e) => setResolution(e.target.value)} data-testid="wb-resolution">
                    {caps.resolutions.map((r) => <option key={r} value={r}>{r}</option>)}
                  </select>
                </label>
              ) : null}
            </div>
          )}

          {kind === 'video' && caps.audio && (
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, cursor: 'pointer' }}>
              <input type="checkbox" checked={generateAudio} onChange={(e) => setGenerateAudio(e.target.checked)} data-testid="wb-audio-toggle" />
              <span>同时生成原生音效 / 环境声（{caps.label ?? '当前模型'} 支持）</span>
            </label>
          )}

          <div className="wb-sec">
            <span className="wb-sec-lbl">单次生成数量</span>
            <div className="wb-chips">
              {COUNTS.map((n) => (
                <button type="button" key={n} className={`wb-chip${count === n ? ' on' : ''}`} onClick={() => setCount(n)} data-testid={`wb-count-${n}`}>
                  {n} {kind === 'image' ? '张' : '条'}
                </button>
              ))}
            </div>
          </div>

          <details>
            <summary className="muted" style={{ fontSize: 12, cursor: 'pointer' }}>高级选项（负面提示词）</summary>
            <div style={{ marginTop: 8 }}>
              <input
                placeholder="不希望出现的元素，如：水印、字幕、畸形手指、模糊"
                value={negativePrompt}
                onChange={(e) => setNegativePrompt(e.target.value)}
                data-testid="wb-negative"
              />
            </div>
          </details>
        </div>

        <div className="wb-dock-foot">
          <button
            type="button"
            className="btn primary"
            style={{ width: '100%', justifyContent: 'center', height: 38, fontSize: 13.5 }}
            disabled={submitting || !activeProfile || !prompt.trim()}
            onClick={() => void handleGenerate()}
            data-testid="wb-generate-btn"
          >
            <Sparkles size={15} />
            {submitting ? '正在提交…' : `开始生成${kind === 'image' ? '图片' : '视频'}${estimatedText ? ` · ${estimatedText}` : ''}`}
          </button>
        </div>
      </aside>

      <section className="wb-feed" aria-label="工作台创作记录">
        <div className="wb-feed-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <strong style={{ fontSize: 13.5 }}>{filterAll ? '全部工作台作品' : kind === 'image' ? '生图作品流' : '视频作品流'}</strong>
            <span className="muted" style={{ fontSize: 12 }}>共 {shownItems.length} 条 · 任一作品均可一键导入无限画布继续分镜/拉片/合成</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button type="button" className={`wb-chip${!filterAll ? ' on' : ''}`} onClick={() => setFilterAll(false)}>仅看{kind === 'image' ? '生图' : '视频'}</button>
            <button type="button" className={`wb-chip${filterAll ? ' on' : ''}`} onClick={() => setFilterAll(true)}>全部记录</button>
            <button type="button" className="btn xs ghost icon" onClick={() => void loadWorkbench()} title="刷新列表"><RefreshCw size={14} /></button>
          </div>
        </div>

        <div className="wb-feed-scroll">
          {shownItems.length === 0 ? (
            <div className="canvas-empty" style={{ position: 'relative', minHeight: 360 }}>
              <div className="empty-card">
                <h2>{kind === 'image' ? '在左侧输入灵感，即刻出图' : '在左侧设定镜头，即刻成片'}</h2>
                <p>支持直接输入 <code>@角色名</code> 引用素材包或画布角色设定；生成满意后可一键送入「{projectName || '无限画布'}」做宫格切分、多镜头拉片与时间线合成。</p>
              </div>
            </div>
          ) : (
            <div className="wb-grid" data-testid="wb-results-grid">
              {shownItems.map((item) => (
                <article key={item.id} className="wb-card" data-testid="wb-item-card" data-status={item.status}>
                  <div className={`wb-card-media${item.outputs.length > 1 ? ' multi' : ''}`}>
                    {item.status === 'running' ? (
                      <div style={{ padding: 32, textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
                        <LoaderCircle className="spin" size={24} />
                        <span className="muted" style={{ fontSize: 12.5 }}>正在通过 {item.profileName ?? '模型'} 生成…</span>
                        <button className="btn xs ghost" onClick={() => void api.cancelWorkbenchItem(item.id).then(() => loadWorkbench())}>
                          <CircleStop size={12} />取消
                        </button>
                      </div>
                    ) : item.outputs.length > 0 ? (
                      item.outputs.map((out, idx) =>
                        item.kind === 'image' ? (
                          <img
                            key={out.assetId}
                            src={assetUrl(out.assetId)}
                            alt={`${item.prompt.slice(0, 24)} #${idx + 1}`}
                            loading="lazy"
                            onClick={() => openLightbox({ assetId: out.assetId, mime: out.mime, name: item.prompt.slice(0, 24) })}
                          />
                        ) : (
                          <video
                            key={out.assetId}
                            src={assetUrl(out.assetId)}
                            controls
                            preload="metadata"
                            playsInline
                          />
                        ),
                      )
                    ) : (
                      <div style={{ padding: 24, textAlign: 'center' }} className="err">
                        <div>{item.error ?? '生成未完成'}</div>
                        {edition === 'commercial' && <div className="muted" style={{ fontSize: 11.5, marginTop: 4 }}>预扣算力积分已自动全额退回</div>}
                      </div>
                    )}
                  </div>

                  <div className="wb-card-body">
                    <div className="wb-card-prompt" title={item.prompt}>{item.prompt}</div>
                    <div className="wb-card-meta">
                      <span>{item.profileName ?? (item.kind === 'image' ? '生图' : '视频')} · {String(item.params?.aspect_ratio ?? '16:9')}</span>
                      {item.cost && <span>{formatMoney(item.cost.amount, item.cost.currency)}</span>}
                    </div>

                    <div className="wb-card-actions">
                      <button
                        type="button"
                        className="btn xs primary"
                        onClick={() => void sendToCanvas(item, false)}
                        title={`作为可编辑节点导入到当前画布「${projectName || '未命名画布'}」`}
                        data-testid="wb-to-current-canvas"
                      >
                        <ArrowUpRight size={13} />送入当前画布
                      </button>
                      <button
                        type="button"
                        className="btn xs"
                        onClick={() => void sendToCanvas(item, true)}
                        title="以此作品新建一块无限画布继续编排"
                        data-testid="wb-to-new-canvas"
                      >
                        <FolderPlus size={13} />新建画布精修
                      </button>
                      {item.kind === 'image' && item.outputs[0] && (
                        <button
                          type="button"
                          className="btn xs ghost"
                          onClick={() => sendImageToVideoStudio(item.outputs[0]!.assetId, item.outputs[0]!.mime, item.prompt)}
                          title="将这张图作为首帧送往视频工作台生成动态镜头"
                          data-testid="wb-image-to-video"
                        >
                          <Video size={13} />转图生视频
                        </button>
                      )}
                      {item.outputs[0] && (
                        <>
                          <button
                            type="button"
                            className="btn xs ghost icon"
                            onClick={() => openLightbox({ assetId: item.outputs[0]!.assetId, mime: item.outputs[0]!.mime, name: item.prompt.slice(0, 24) })}
                            title="全屏预览"
                          >
                            <Expand size={13} />
                          </button>
                          <a
                            className="btn xs ghost icon"
                            href={assetUrl(item.outputs[0]!.assetId)}
                            download={`${item.kind}-${item.id.slice(0, 6)}.${item.kind === 'image' ? 'png' : 'mp4'}`}
                            title="下载到本地"
                          >
                            <Download size={13} />
                          </a>
                        </>
                      )}
                      <button
                        type="button"
                        className="btn xs ghost icon"
                        onClick={() => {
                          setPrompt(item.prompt)
                          setNegativePrompt(item.negativePrompt ?? '')
                          if (typeof item.params?.aspect_ratio === 'string') setAspect(item.params.aspect_ratio)
                          showToast('已将提示词与参数填入左侧工作台')
                        }}
                        title="复用提示词与参数"
                      >
                        <RotateCcw size={13} />
                      </button>
                      <button
                        type="button"
                        className="btn xs ghost icon"
                        onClick={() => void api.deleteWorkbenchItem(item.id).then(() => loadWorkbench())}
                        title="删除这条记录"
                      >
                        <Trash size={13} />
                      </button>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  )
}
