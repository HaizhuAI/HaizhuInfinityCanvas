import { useEffect, useRef, useState } from 'react'
import { ChevronRight, Contact, Download, FileUp, FolderArchive, Info, PackagePlus, Plus, Sparkles, Trash } from 'lucide-react'
import { SUBJECT_KIND_LABEL, type AssetPackDetail } from '@hzc/core'
import { api, packFileUrl, packExportUrl } from './api'
import { useStore } from './store'

const SOURCE_BADGE: Record<string, string> = {
  builtin: '内置预设',
  platform: '官方预置',
  user: '我的导入',
}

export function AssetPacksPanel() {
  const packs = useStore((s) => s.packs)
  const canManage = useStore((s) => s.canManagePacks)
  const projectId = useStore((s) => s.projectId)
  const loadPacks = useStore((s) => s.loadPacks)
  const showToast = useStore((s) => s.showToast)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [details, setDetails] = useState<Record<string, AssetPackDetail>>({})
  const [busy, setBusy] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const [packName, setPackName] = useState('')
  const [packDesc, setPackDesc] = useState('')
  const [query, setQuery] = useState('')
  const [theme, setTheme] = useState('')
  const themes = [...new Set(packs.map(p => p.tags[0]).filter(Boolean))]
  const words = query.toLowerCase().trim().split(/\s+/).map(word => word.replace(/^@/, '')).filter(Boolean)
  const shown = packs.filter(p => (!theme || p.tags.includes(theme)) && words.every(word =>
    [p.name, p.description, ...p.tags, SOURCE_BADGE[p.source]].join(' ').toLowerCase().includes(word)))
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    void loadPacks().catch(() => undefined)
  }, [loadPacks])

  async function toggleExpand(id: string) {
    if (expandedId === id) {
      setExpandedId(null)
      return
    }
    setExpandedId(id)
    if (!details[id]) {
      try {
        const d = await api.getPack(id)
        setDetails((prev) => ({ ...prev, [id]: d }))
      } catch (e) {
        showToast(`读取素材包详情失败：${(e as Error).message}`, { tone: 'error' })
      }
    }
  }

  async function onImportFile(file: File | undefined) {
    if (!file) return
    setBusy(true)
    try {
      const imported = await api.importPackFile(file)
      await loadPacks()
      setDetails((prev) => ({ ...prev, [imported.id]: imported }))
      setExpandedId(imported.id)
      showToast(`已导入素材包「${imported.name}」`)
    } catch (e) {
      showToast(`导入失败：${(e as Error).message}`, { tone: 'error' })
    } finally {
      setBusy(false)
    }
  }

  async function onExportWorkspacePack(e: React.FormEvent) {
    e.preventDefault()
    if (!packName.trim() || busy) return
    setBusy(true)
    try {
      const st = useStore.getState()
      const assetIds = st.assets.slice(0, 24).map((a) => a.id)
      const promptIds = st.savedPrompts.slice(0, 24).map((p) => p.id)
      const { blob, filename } = await api.exportWorkspacePack({
        name: packName.trim(),
        description: packDesc.trim() || undefined,
        projectId: st.projectId ?? undefined,
        assetIds,
        promptIds,
      })
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = filename
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(a.href), 2000)
      setExportOpen(false)
      setPackName('')
      setPackDesc('')
      showToast(`已打包导出 ${filename}，可分享给其他创作者导入`)
    } catch (er) {
      showToast(`导出素材包失败：${(er as Error).message}`, { tone: 'error' })
    } finally {
      setBusy(false)
    }
  }

  async function installItem(packId: string, itemKind: 'all' | 'subject' | 'asset' | 'prompt', itemId?: string) {
    setBusy(true)
    const st = useStore.getState()
    try {
      if (st.surface === 'canvas' && projectId) {
        await st.save()
        const current = useStore.getState()
        if (current.projectId !== projectId || current.saveState === 'error') throw new Error('请先保存当前画布，再载入素材包')
      }
      const res = await api.installPack(packId, {
        projectId: st.surface === 'canvas' ? (projectId ?? undefined) : undefined,
        itemKind,
        itemId,
      })
      if (res.installedAssets.length) void st.loadAssets().catch(() => undefined)
      if (res.installedPrompts) void st.loadPrompts().catch(() => undefined)
      if (res.rev && projectId && useStore.getState().projectId === projectId) {
        await st.pullCanvas()
        if (res.addedNodeIds.length) {
          st.showNodes(res.addedNodeIds)
          st.setSurface('canvas')
        }
      }
      if (itemKind === 'subject' && res.subject) {
        showToast(res.rev ? `已将 @${res.subject.handle ?? res.subject.name} 加入当前画布` : `已载入 @${res.subject.name} 参考素材，可在工作台直接写 @${res.subject.name}`)
      } else if (itemKind === 'prompt' && res.promptText) {
        const applied = st.applyPrompt(res.promptText)
        showToast(applied?.ok ? `已填入「${applied.where}」并收藏到提示词库` : '已加入提示词库')
      } else {
        showToast(`已载入素材包内容（新增 ${res.addedNodeIds.length} 个画布节点、${res.installedPrompts} 条提示词）`)
      }
    } catch (e) {
      showToast(`载入失败：${(e as Error).message}`, { tone: 'error' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <div className="lpanel-head" style={{ gap: 6 }}>
        <h2>素材包</h2>
        {canManage && (
          <div style={{ display: 'flex', gap: 4 }}>
            <input
              ref={fileRef}
              type="file"
              accept=".hzpack,.zip,.json,application/zip,application/json"
              hidden
              data-testid="pack-import-input"
              onChange={(e) => { void onImportFile(e.target.files?.[0]); e.target.value = '' }}
            />
            <button className="btn xs" disabled={busy} onClick={() => fileRef.current?.click()} title="导入 .hzpack / .zip / .json 素材包" data-testid="pack-import-btn">
              <FileUp />导入
            </button>
            <button className="btn xs" disabled={busy} onClick={() => setExportOpen((v) => !v)} title="将当前画布角色、素材与提示词打包导出为 .hzpack" data-testid="pack-export-toggle">
              <FolderArchive />打包
            </button>
          </div>
        )}
      </div>

      {exportOpen && canManage && (
        <form onSubmit={(e) => void onExportWorkspacePack(e)} style={{ padding: '10px 12px', borderBottom: '1px solid var(--line)', display: 'flex', flexDirection: 'column', gap: 8, background: 'var(--surface-2)' }}>
          <div style={{ fontSize: 12, fontWeight: 600 }}>打包导出可分享素材包 (.hzpack)</div>
          <input placeholder="素材包名称，如：赛博悬疑角色包" value={packName} onChange={(e) => setPackName(e.target.value)} data-testid="pack-export-name" />
          <input placeholder="简介（可选）" value={packDesc} onChange={(e) => setPackDesc(e.target.value)} />
          <div className="muted" style={{ fontSize: 11.5 }}>将自动收录当前画布中的 `@角色/场景` 主体、素材库文件与收藏提示词。</div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
            <button type="button" className="btn xs ghost" onClick={() => setExportOpen(false)}>取消</button>
            <button type="submit" className="btn xs primary" disabled={!packName.trim() || busy} data-testid="pack-export-submit"><Download />导出 .hzpack</button>
          </div>
        </form>
      )}

      <div className="pack-filters">
        <input type="search" aria-label="搜索素材包" placeholder="搜索场景、主题或主体名" value={query} onChange={e => setQuery(e.target.value)} />
        <div><select aria-label="素材包主题" value={theme} onChange={e => setTheme(e.target.value)}>
          <option value="">全部主题</option>{themes.map(t => <option key={t}>{t}</option>)}
        </select><span className="muted" role="status">{shown.length} 套</span></div>
      </div>
      <div className="lscroll" data-testid="packs-list">
        {!shown.length && <div className="lempty">没有匹配的素材包。<button type="button" className="btn xs" onClick={() => { setQuery(''); setTheme('') }}>重置筛选</button></div>}
        {shown.map((p) => {
          const open = expandedId === p.id
          const detail = details[p.id]
          return (
            <div key={p.id} style={{ borderBottom: '1px solid var(--line)', padding: '10px 12px' }} data-testid={`pack-card-${p.id}`}>
              <button type="button" className="pack-summary" aria-label={p.name} aria-expanded={open} onClick={() => void toggleExpand(p.id)}>
                {p.coverFile && <img className="pack-cover" src={packFileUrl(p.id, p.coverFile)} alt="" loading="lazy" />}
                <span className="pack-summary-line">
                <ChevronRight size={15} style={{ marginTop: 3, transform: open ? 'rotate(90deg)' : 'none', transition: 'transform .15s', flexShrink: 0 }} />
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 13 }}>{p.name}</strong>
                    <span className="tag" style={{ fontSize: 10.5 }}>{SOURCE_BADGE[p.source] ?? p.source}</span>
                  </span>
                  {p.description && <span className="pack-description muted">{p.description}</span>}
                  <span className="muted" style={{ display: 'block', fontSize: 11, marginTop: 4 }}>
                    角色/主体 {p.counts.subjects} · 媒体 {p.counts.assets} · 提示词 {p.counts.prompts}
                  </span>
                </span></span>
              </button>

              <div style={{ display: 'flex', gap: 6, marginTop: 8, paddingLeft: 22 }}>
                <button className="btn xs" disabled={busy} onClick={() => void installItem(p.id, 'all')} data-testid={`pack-install-all-${p.id}`}>
                  <PackagePlus />一键载入画布
                </button>
                {canManage && p.source === 'user' && (
                  <button
                    className="btn xs icon ghost"
                    title="移除该素材包"
                    aria-label={`移除 ${p.name}`}
                    onClick={() => void api.deletePack(p.id).then(() => loadPacks()).then(() => showToast('已移除素材包')).catch((e) => showToast((e as Error).message, { tone: 'error' }))}
                  >
                    <Trash />
                  </button>
                )}
                {canManage && <a href={packExportUrl(p.id)} download={p.id + '.hzpack'} className="btn xs ghost" title="导出这个素材包"><Download />导出</a>}
              </div>

              {open && detail && (
                <div style={{ marginTop: 10, paddingLeft: 22, display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {detail.subjects.length > 0 && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <div className="muted" style={{ fontSize: 11, fontWeight: 600 }}>角色与场景主体（可直接用 @名字 引用）</div>
                      {detail.subjects.map((sub) => (
                        <div key={sub.id} style={{ padding: '7px 9px', borderRadius: 8, background: 'var(--surface-2)', border: '1px solid var(--line)', display: 'flex', alignItems: 'center', gap: 8 }}>
                          {sub.files[0] ? (
                            <img src={packFileUrl(p.id, sub.files[0].file)} alt={sub.name} style={{ width: 32, height: 32, borderRadius: 6, objectFit: 'cover' }} />
                          ) : (
                            <Contact size={16} style={{ flexShrink: 0, opacity: 0.7 }} />
                          )}
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontSize: 12.5, fontWeight: 600 }}>@{sub.name} <span className="muted" style={{ fontWeight: 400 }}>· {SUBJECT_KIND_LABEL[sub.kind]}</span></div>
                            <div className="muted" style={{ fontSize: 11, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{sub.description}</div>
                          </div>
                          <button className="btn xs ghost" disabled={busy} onClick={() => void installItem(p.id, 'subject', sub.id)} title="加入画布主体" data-testid={`pack-sub-${sub.id}`}>
                            <Plus />加入
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  {detail.assets.length > 0 && <section className="pack-media"><strong>媒体素材</strong>
                    {detail.assets.map(a => <div key={a.id} className="pack-media-row">
                      {a.kind === 'image' && <img src={packFileUrl(p.id, a.file)} alt="" loading="lazy" />}
                      <span>{a.name}</span><button type="button" className="btn xs" disabled={busy} onClick={() => void installItem(p.id, 'asset', a.id)}>加入</button>
                    </div>)}
                  </section>}
                  {detail.prompts.length > 0 && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <div className="muted" style={{ fontSize: 11, fontWeight: 600 }}>预设提示词模板</div>
                      {detail.prompts.map((pr) => (
                        <div key={pr.id} style={{ padding: '7px 9px', borderRadius: 8, background: 'var(--surface-2)', border: '1px solid var(--line)', display: 'flex', alignItems: 'center', gap: 8 }}>
                          <Sparkles size={14} style={{ flexShrink: 0, opacity: 0.7 }} />
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontSize: 12, fontWeight: 600 }}>{pr.title}</div>
                            <div className="muted" style={{ fontSize: 11, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{pr.text}</div>
                          </div>
                          <button className="btn xs ghost" disabled={busy} onClick={() => void installItem(p.id, 'prompt', pr.id)}>
                            选用
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  {detail.attribution && <details className="pack-credit"><summary>素材来源与许可</summary><p>{detail.attribution}</p></details>}
                </div>
              )}
            </div>
          )
        })}
      </div>
      <div className="lfoot"><Info aria-hidden="true" />{canManage ? '支持导入导出 .hzpack 素材包跨设备复用' : '直接点选官方预置角色与模板进行创作'}</div>
    </>
  )
}
