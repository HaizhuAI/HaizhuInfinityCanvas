import { useEffect, useRef, useState } from 'react'
import { Bot, Check, Copy, Eye, EyeOff, Boxes, ChevronRight, CircleUser, FolderSearch, LogOut, MonitorSmartphone, Palette, Puzzle, ShieldCheck, CircleAlert, CircleCheck, Clapperboard, Cpu, ExternalLink, Download, FileArchive, FileUp, Info, KeyRound, LoaderCircle, Pencil, PlugZap, Plus, RefreshCw, ScanSearch, Trash, X } from 'lucide-react'
import { ADAPTER_LABEL, ADAPTERS, MODEL_KINDS, type AdapterId, type ModelKind, type ModelProfileInput, type ModelProfilePublic, type PluginSummary } from '@hzc/core'
import { GROUP_LABEL, PRESETS, presetOf, type Preset, type PresetGroup, type PresetTarget } from './presets'
import { api, auth, getToken, setToken, type AgentAccessState, type ConnTest, type DiscoveredLocalSkill, type SkillKind, type SkillMeta, diagnosticsUrl } from './api'
import { useEscape } from './Overlays'
import { KIND_COLOR, KIND_ICON, KIND_LABEL } from './icons'
import { enterOverlay, motionEnabled, setMotionEnabled } from './motion'
import { setThemePref, themePref, type ThemePref } from './theme'
import { useStore, type SettingsTab } from './store'

type Tab = SettingsTab
type FormState = Omit<ModelProfileInput, 'defaults' | 'cost'> & { id?: string; defaultsText: string; costAmount: string; costCurrency: string }

const blank = (kind: ModelKind = 'llm'): FormState => ({ name: '', kind, adapter: 'openai-compat', endpoint: '', model: '', apiKey: '', defaultsText: '{}', costAmount: '', costCurrency: 'CNY' })

type TestState = { status: 'idle' | 'busy' } | ConnTest

function ProfileForm({ initial, onDone }: { initial: FormState; onDone: (created?: ModelProfilePublic) => void }) {
  const { loadProfiles, showToast } = useStore()
  const [form, setForm] = useState<FormState>(initial)
  const [err, setErr] = useState('')
  const [test, setTest] = useState<TestState>({ status: 'idle' })
  const match = presetOf(form)
  const preset = match?.preset
  const [advanced, setAdvanced] = useState(!!initial.id && !presetOf(initial))
  const set = (patch: Partial<FormState>) => setForm((f) => ({ ...f, ...patch }))
  useEscape(() => onDone())
  const presets = PRESETS.filter((p) => p.kinds[form.kind])
  const groups = (['cn', 'global', 'local'] as PresetGroup[]).map((g) => [g, presets.filter((p) => p.group === g)] as const).filter(([, list]) => list.length)

  /** the provider's own default params replace the previous provider's, never the user's edits */
  function defaultsFor(target: PresetTarget, from: FormState) {
    const prev = presetOf(from)?.target.defaults
    const untouched = !from.defaultsText.trim() || from.defaultsText.trim() === '{}' || (prev && from.defaultsText === JSON.stringify(prev, null, 2))
    if (!untouched) return from.defaultsText
    return target.defaults ? JSON.stringify(target.defaults, null, 2) : '{}'
  }

  function apply(p: Preset, kind: ModelKind, from: FormState): Partial<FormState> {
    const target = p.kinds[kind]!
    const autoName = !from.name || PRESETS.some((x) => from.name.startsWith(x.label))
    return { kind, adapter: target.adapter, endpoint: target.endpoint, defaultsText: defaultsFor(target, from), name: autoName ? `${p.label} · ${KIND_LABEL[kind]}` : from.name }
  }

  function choosePreset(p: Preset | null) {
    setTest({ status: 'idle' })
    if (!p) { setAdvanced(true); set({ adapter: 'openai-compat', endpoint: '' }); return }
    set(apply(p, form.kind, form))
  }

  /** switching the kind keeps the provider when it offers that kind too */
  function chooseKind(k: ModelKind) {
    setTest({ status: 'idle' })
    if (preset?.kinds[k]) { set(apply(preset, k, form)); return }
    set(preset ? { kind: k, adapter: 'openai-compat', endpoint: '', defaultsText: defaultsFor({ adapter: 'openai-compat', endpoint: '' }, form) } : { kind: k })
  }

  async function runTest() {
    setTest({ status: 'busy' })
    try {
      let pluginId: string | undefined
      try {
        const d = JSON.parse(form.defaultsText || '{}') as { _plugin?: unknown }
        if (typeof d?._plugin === 'string') pluginId = d._plugin
      } catch { /* ignore */ }
      setTest(await api.testProfile({ adapter: form.adapter, endpoint: form.endpoint, apiKey: form.apiKey || undefined, profileId: form.id, pluginId }))
    } catch (e) { setTest({ status: 'error', message: (e as Error).message }) }
  }

  async function submit() {
    setErr('')
    let defaults: Record<string, unknown>
    try {
      const parsed = JSON.parse(form.defaultsText || '{}') as unknown
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error()
      defaults = parsed as Record<string, unknown>
    } catch { setAdvanced(true); setErr('高级设置里的默认参数必须是 JSON 对象，例如 {"temperature": 0.7}'); return }
    let cost: ModelProfileInput['cost'] = null
    if (form.costAmount.trim()) {
      const amount = Number(form.costAmount)
      if (!Number.isFinite(amount) || amount < 0) { setErr('单次费用必须是不小于 0 的数字'); return }
      cost = { amount, currency: form.costCurrency }
    }
    const { id, defaultsText: _d, costAmount: _a, costCurrency: _c, ...rest } = form
    const input: ModelProfileInput = { ...rest, defaults, cost }
    if (!id && !input.apiKey) delete input.apiKey // create without key
    try {
      const saved = id ? await api.updateProfile(id, input) : await api.createProfile(input)
      await loadProfiles()
      if (id) showToast('模型档案已更新')
      onDone(id ? undefined : saved)
    } catch (e) { setErr((e as Error).message) }
  }

  const models = test.status === 'ok' ? test.models : []
  const q = form.model.trim().toLowerCase()
  const suggestions = models.filter((m) => !q || m.toLowerCase().includes(q)).slice(0, 10)
  const common = !models.length ? match?.target.models ?? [] : []

  return (
    <form className="form" onSubmit={(e) => { e.preventDefault(); void submit() }}>
      <div>
        <h3>{form.id ? '编辑模型档案' : '添加模型'}</h3>
        <div className="muted">选好类型和服务商，填上模型和 Key 即可。保存后它会出现在左侧「我的模型」里。</div>
      </div>

      <div className="field"><span>类型</span>
        <div className="seg" role="radiogroup" aria-label="类型">
          {MODEL_KINDS.map((k) => {
            const Icon = KIND_ICON[k]
            return (
              <button type="button" key={k} role="radio" aria-checked={form.kind === k} className={form.kind === k ? 'on' : ''}
                style={{ '--c': KIND_COLOR[k] } as React.CSSProperties} onClick={() => chooseKind(k)} data-testid={`kind-${k}`}>
                <Icon />{KIND_LABEL[k]}
              </button>
            )
          })}
        </div>
      </div>

      <div className="field"><span>服务商</span>
        <div className="pgroups" role="radiogroup" aria-label="服务商">
          {groups.map(([g, list]) => (
            <div className="pgroup" key={g}>
              <span className="pgroup-label">{GROUP_LABEL[g]}</span>
              <div className="pchips">
                {list.map((p) => (
                  <button type="button" key={p.id} role="radio" aria-checked={preset?.id === p.id} className={`pchip${preset?.id === p.id ? ' on' : ''}`} onClick={() => choosePreset(p)} data-testid={`preset-${p.id}`}>
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
          ))}
          <div className="pgroup">
            <span className="pgroup-label" />
            <div className="pchips">
              <button type="button" role="radio" aria-checked={!preset} className={`pchip${!preset ? ' on' : ''}`} onClick={() => choosePreset(null)} data-testid="preset-custom">其他（自定义地址）</button>
            </div>
          </div>
        </div>
      </div>

      <div className="row2">
        <label className="field"><span>名称</span>
          <input required value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder="如：通义视觉、Kling 视频" data-testid="pf-name" />
        </label>
        <label className="field"><span>模型 ID</span>
          <input required value={form.model} onChange={(e) => set({ model: e.target.value })} placeholder={models.length ? '从下方列表选择，或输入' : '按服务商文档填写，或先测试连接获取列表'} list="pf-models" data-testid="pf-model" />
          <datalist id="pf-models">{models.map((m) => <option key={m} value={m} />)}</datalist>
        </label>
      </div>

      <label className="field"><span>API Key{preset?.keyUrl && <a className="link inline" href={preset.keyUrl} target="_blank" rel="noreferrer">获取 Key<ExternalLink aria-hidden="true" /></a>}</span>
        <input type="password" autoComplete="off" value={form.apiKey ?? ''} onChange={(e) => { set({ apiKey: e.target.value }); setTest({ status: 'idle' }) }}
          placeholder={form.id ? '留空 = 保持不变' : preset?.local ? '本机模型不需要 Key' : '粘贴服务商提供的 Key'} data-testid="pf-key" />
        <span className="help">只保存在本机（加密），不会再回传到浏览器。</span>
      </label>

      <div className="test-row">
        <button type="button" className="btn sm" onClick={() => void runTest()} disabled={test.status === 'busy' || !form.adapter} data-testid="pf-test">
          {test.status === 'busy' ? <LoaderCircle className="spin" /> : <PlugZap />}测试连接
        </button>
        {test.status === 'ok' && <span className="test-msg ok" data-testid="pf-test-result"><CircleCheck aria-hidden="true" />{test.message}</span>}
        {test.status === 'error' && <span className="test-msg bad" data-testid="pf-test-result"><CircleAlert aria-hidden="true" />{test.message}</span>}
        {test.status === 'skipped' && <span className="test-msg" data-testid="pf-test-result"><Info aria-hidden="true" />{test.message}</span>}
        {test.status === 'idle' && <span className="test-msg">只读取模型列表或账号信息，不会产生费用。</span>}
      </div>
      {common.length > 0 && (
        <div className="pchips models" aria-label="常用模型">
          <span className="more">常用</span>
          {common.map((m) => <button type="button" key={m} className={`pchip mono${form.model === m ? ' on' : ''}`} onClick={() => set({ model: m })} data-testid="pf-common-model">{m}</button>)}
        </div>
      )}
      {suggestions.length > 0 && (
        <div className="pchips models" aria-label="可用模型">
          {suggestions.map((m) => <button type="button" key={m} className={`pchip mono${form.model === m ? ' on' : ''}`} onClick={() => set({ model: m })} data-testid="pf-model-chip">{m}</button>)}
          {models.length > suggestions.length && <span className="more">共 {models.length} 个，输入关键字筛选</span>}
        </div>
      )}

      <div className="row2">
        <label className="field"><span>单次调用费用（可选）</span>
          <input inputMode="decimal" value={form.costAmount} onChange={(e) => set({ costAmount: e.target.value })} placeholder="如 0.3" data-testid="pf-cost" />
        </label>
        <label className="field"><span>币种</span>
          <select value={form.costCurrency} onChange={(e) => set({ costCurrency: e.target.value })}>
            <option value="CNY">人民币 CNY</option><option value="USD">美元 USD</option>
          </select>
        </label>
      </div>
      <span className="help" style={{ marginTop: -8 }}>运行前用它估算费用。按你在服务商处的实际价格填写；不填则只提示调用次数。</span>

      <div className="advanced">
        <button type="button" className="adv-toggle" aria-expanded={advanced} onClick={() => setAdvanced((a) => !a)} data-testid="pf-advanced">
          <ChevronRight aria-hidden="true" />高级设置<span className="muted">{ADAPTER_LABEL[form.adapter] ?? form.adapter}{form.endpoint ? ` · ${form.endpoint}` : ''}</span>
        </button>
        {advanced && (
          <div className="adv-body">
            <div className="row2">
              <label className="field"><span>适配器</span>
                <select value={form.adapter} onChange={(e) => { set({ adapter: e.target.value as AdapterId }); setTest({ status: 'idle' }) }} data-testid="pf-adapter">
                  {ADAPTERS.map((a) => <option key={a} value={a}>{ADAPTER_LABEL[a]}{ADAPTER_LABEL[a] === a ? '' : ` (${a})`}</option>)}
                </select>
              </label>
              <label className="field"><span>接口地址</span>
                <input value={form.endpoint} onChange={(e) => { set({ endpoint: e.target.value }); setTest({ status: 'idle' }) }} placeholder="https://…/v1" data-testid="pf-endpoint" />
              </label>
            </div>
            {(() => {
              // 同时运行 lives in the defaults JSON as _concurrency (a canvas setting, never sent to the provider)
              let obj: Record<string, unknown> | null = null
              try { const v = JSON.parse(form.defaultsText || '{}') as unknown; if (v && typeof v === 'object' && !Array.isArray(v)) obj = v as Record<string, unknown> } catch { /* invalid JSON: edit it below */ }
              const cur = obj && typeof obj._concurrency === 'number' ? String(obj._concurrency) : ''
              const local = form.adapter === 'ollama' || form.adapter === 'comfyui'
              return (
                <label className="field"><span>同时运行</span>
                  <select value={cur} disabled={!obj} data-testid="pf-concurrency"
                    onChange={(e) => { const next = { ...obj! }; if (e.target.value) next._concurrency = Number(e.target.value); else delete next._concurrency; set({ defaultsText: JSON.stringify(next, null, 2) }) }}>
                    <option value="">自动（{local ? '本机模型一次 1 个' : '最多 3 个'}）</option>
                    {[1, 2, 3, 4, 6, 8].map((n) => <option key={n} value={n}>{n === 1 ? '一次 1 个（逐个运行）' : `最多 ${n} 个`}</option>)}
                  </select>
                  <span className="help">画布上互不依赖的节点会同时运行（例如分镜的各个镜头）。服务商提示请求过于频繁（429）时调小；{local ? '本机显卡通常一次只能跑一个任务。' : '额度充足时可以调大。'}所有模型合计最多同时 {useStore.getState().maxParallel} 个。</span>
                </label>
              )
            })()}
            <label className="field"><span>默认参数（JSON，可选）</span>
              <textarea value={form.defaultsText} onChange={(e) => set({ defaultsText: e.target.value })} spellCheck={false} data-testid="pf-defaults" />
              <span className="help">
                会合并进每次请求，例如 {'{"temperature": 0.7}'}。以 _ 开头的键是适配器配置、不会发给服务商：
                {' '}<code>_fields</code> 映射输入字段名（如 {'{"_fields": {"image": "input_image", "first": "start_image"}}'}），
                {' '}<code>_timeoutSec</code> 设置最长等待秒数，<code>_concurrency</code> 即上面的「同时运行」。
              </span>
            </label>
          </div>
        )}
      </div>

      {err && <div className="form-err" role="alert">{err}</div>}
      <div className="form-actions">
        <button type="submit" className="btn primary" data-testid="pf-save">保存</button>
        <button type="button" className="btn" onClick={() => onDone()}>取消</button>
      </div>
    </form>
  )
}

function ProfilesPane({ addKind }: { addKind?: ModelKind }) {
  const { profiles, loadProfiles, bindUnbound, showToast, settingsIntent, setSettingsOpen, edition, account } = useStore()
  const [form, setForm] = useState<FormState | null>(addKind && edition === 'open' ? blank(addKind) : null)
  const done = (created?: ModelProfilePublic) => {
    setForm(null)
    if (!created) return
    // put the new model to work: nodes of its kind that have none (or a deleted one) now use it
    const n = bindUnbound(created.kind, created.id)
    showToast(n ? `已添加「${created.name}」，画布上 ${n} 个节点已选用它` : `已添加「${created.name}」，可以从左侧拖入画布`)
    if (settingsIntent?.addKind) setSettingsOpen(false) // opened from a node or the pre-run check: go back there
  }
  if (form && edition === 'open') return <ProfileForm initial={form} onDone={done} />

  async function remove(p: ModelProfilePublic) {
    if (!confirm(`删除模型档案「${p.name}」？画布上绑定它的节点会提示缺失。`)) return
    await api.deleteProfile(p.id)
    await loadProfiles()
  }

  return (
    <>
      <h3>{edition === 'commercial' ? '平台授权模型' : '模型档案'}</h3>
      <p className="muted">
        {edition === 'commercial'
          ? '以下模型由平台统一托管并按算力积分计费，可直接拖入画布或在生图/视频工作台选用。'
          : '每个档案对应一个可拖入画布的模型智能体。所有模型请求都由本机服务端发出。'}
      </p>
      <div className="pcard-list">
        {profiles.map((p) => {
          const Icon = KIND_ICON[p.kind]
          return (
            <div className="pcard" key={p.id} data-testid={`pcard-${p.name}`}>
              <span className="chip-ico" style={{ '--c': KIND_COLOR[p.kind] } as React.CSSProperties}><Icon /></span>
              <div className="txt">
                <div className="nm">{p.name}</div>
                <div className="ds">
                  {KIND_LABEL[p.kind]} · {p.adapter} · {p.model}
                  {p.cost ? (
                    p.cost.billingMode === 'per_token' && ((p.cost.inputPerM ?? 0) > 0 || (p.cost.outputPerM ?? 0) > 0)
                      ? ` · 按Token：输入 ${p.cost.currency === 'CNY' ? '¥' : ''}${p.cost.inputPerM ?? 0} / 输出 ${p.cost.currency === 'CNY' ? '¥' : ''}${p.cost.outputPerM ?? 0}${p.cost.currency === 'CREDITS' ? ' 积分' : ''}/百万`
                      : ` · ${p.cost.currency === 'CREDITS' ? `${p.cost.amount} 积分` : `${p.cost.currency === 'CNY' ? '¥' : p.cost.currency === 'USD' ? '$' : p.cost.currency + ' '}${p.cost.amount}`}/次`
                  ) : ''}
                </div>
              </div>
              <span className={`tag${p.hasKey ? ' ok' : ''}`} data-testid="pcard-key">{edition === 'commercial' ? '官方托管' : (p.hasKey ? '已设置 Key' : '无 Key')}</span>
              {edition === 'open' && (
                <>
                  <button className="btn sm icon ghost" title="编辑" aria-label={`编辑 ${p.name}`}
                    onClick={() => setForm({ id: p.id, name: p.name, kind: p.kind, adapter: p.adapter, endpoint: p.endpoint, model: p.model, apiKey: undefined, defaultsText: JSON.stringify(p.defaults ?? {}, null, 2), costAmount: p.cost ? String(p.cost.amount) : '', costCurrency: p.cost?.currency ?? 'CNY' })}><Pencil /></button>
                  <button className="btn sm icon ghost" title="删除" aria-label={`删除 ${p.name}`} onClick={() => void remove(p)}><Trash /></button>
                </>
              )}
            </div>
          )
        })}
        {profiles.length === 0 && <div className="sb-empty">{edition === 'commercial' ? '平台暂未上架模型' : '还没有模型档案'}</div>}
      </div>
      {edition === 'open' ? (
        <button className="btn primary" onClick={() => setForm(blank())} data-testid="add-profile"><Plus />添加模型</button>
      ) : account?.isAdmin ? (
        <a className="btn primary" href="/admin"><ShieldCheck />前往企业管理后台配置模型与密钥</a>
      ) : null}
    </>
  )
}

function PluginsPane({ onSwitchProfiles }: { onSwitchProfiles: () => void }) {
  const { plugins, canManagePlugins, loadPlugins, loadProfiles, bindUnbound, showToast, edition } = useStore()
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => { void loadPlugins().catch(() => undefined) }, [loadPlugins])

  async function handleUpload(f: File) {
    setErr(''); setBusy('upload')
    try {
      const res = await api.importPluginFile(f)
      await loadPlugins()
      showToast(res.count > 1 ? `已批量导入 ${res.count} 个插件/工作流` : `已导入插件「${res.plugin.name}」`)
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  async function handleImportUrl() {
    if (!url.trim()) return
    setErr(''); setBusy('url')
    try {
      const res = await api.importPluginUrl(url.trim())
      await loadPlugins()
      setUrl('')
      showToast(res.count > 1 ? `已从 GitHub 导入 ${res.count} 个插件/工作流` : `已从 GitHub 导入「${res.plugin.name}」`)
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  async function usePlugin(p: PluginSummary) {
    setErr(''); setBusy(`use:${p.id}`)
    try {
      const created = await api.createProfileFromPlugin(p.id)
      await loadProfiles()
      const bound = bindUnbound(created.kind, created.id)
      showToast(
        p.pluginKind === 'comfy-workflow'
          ? `已创建本机工作流模型「${created.name}」${bound ? `，并绑定 ${bound} 个节点` : ''}`
          : `已创建插件模型「${created.name}」，请在模型档案中补填 API Key`,
      )
      onSwitchProfiles()
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  async function removePlugin(p: PluginSummary) {
    if (!confirm(`确定移除自定义插件「${p.name}」吗？已创建的模型档案需改选其他插件。`)) return
    try {
      await api.deletePlugin(p.id)
      await loadPlugins()
      showToast(`已移除插件「${p.name}」`)
    } catch (e) {
      showToast((e as Error).message, { tone: 'error' })
    }
  }

  const providerPlugins = plugins.filter((p) => p.pluginKind === 'provider')
  const comfyPlugins = plugins.filter((p) => p.pluginKind === 'comfy-workflow')

  return (
    <div data-testid="plugins-pane">
      <h3>{edition === 'commercial' ? '平台协议与工作流插件' : '插件生态（第三方协议 & ComfyUI 工作流）'}</h3>
      <p className="muted">
        无需修改源码即可扩展生图、视频、配音与配乐渠道：支持声明式 HTTP 服务商协议插件（<code>.json</code>），也支持直接拖入或上传 ComfyUI 导出的 <code>Save (API Format)</code> 工作流 JSON 自动转为画布生图/视频节点模型。零脚本执行，全部请求受安全沙箱保护。
      </p>

      {canManagePlugins && edition === 'open' && (
        <div className="skill-import" data-testid="plugin-import">
          <div className="si-row">
            <input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="GitHub 插件或工作流仓库，支持 https://github.com/owner/repo 或 github:owner/repo#path:/..."
              aria-label="插件 GitHub 链接"
              data-testid="plugin-url"
              onKeyDown={(e) => { if (e.key === 'Enter' && url.trim()) void handleImportUrl() }}
            />
            <button className="btn primary" disabled={!url.trim() || !!busy} onClick={() => void handleImportUrl()} data-testid="plugin-url-import">
              {busy === 'url' ? <LoaderCircle className="spin" /> : <Download />}从 GitHub 导入
            </button>
          </div>
          <div className="si-row">
            <input
              ref={fileRef}
              type="file"
              accept=".json,.zip,application/json,application/zip"
              hidden
              data-testid="plugin-file-input"
              onChange={(e) => {
                const f = e.target.files?.[0]
                e.target.value = ''
                if (f) void handleUpload(f)
              }}
            />
            <button className="btn" disabled={!!busy} onClick={() => fileRef.current?.click()} data-testid="plugin-upload">
              {busy === 'upload' ? <LoaderCircle className="spin" /> : <FileUp />}导入插件 / ComfyUI API 工作流 (.json / .zip)
            </button>
            <span className="muted si-hint">ComfyUI 中开启 Dev Mode 后点击「Save (API Format)」导出的 JSON 可直接导入。</span>
          </div>
          {err && <div className="form-err" role="alert" data-testid="plugin-error">{err}</div>}
        </div>
      )}

      {[
        ['ComfyUI 本地与远端工作流插件', comfyPlugins],
        ['第三方服务商协议插件（Vidu / Gemini / Veo / Fish Audio / Suno…）', providerPlugins],
      ].map(([groupTitle, list]) => (list as PluginSummary[]).length > 0 && (
        <section key={groupTitle as string} className="skill-group">
          <h4>{groupTitle as string}</h4>
          <div className="pcard-list">
            {(list as PluginSummary[]).map((p) => {
              const Icon = KIND_ICON[p.modelKind]
              return (
                <div className="pcard" key={p.id} data-testid={`plugin-card-${p.id}`}>
                  <span className="chip-ico" style={{ '--c': KIND_COLOR[p.modelKind] } as React.CSSProperties}><Icon /></span>
                  <div className="txt">
                    <div className="nm">
                      {p.name} <span className="muted skill-src">{p.id}</span>
                    </div>
                    <div className="ds" title={p.description}>{p.description}</div>
                    <div className="pmeta">
                      <span>{KIND_LABEL[p.modelKind]}</span>
                      <span>{p.pluginKind === 'comfy-workflow' ? 'ComfyUI 工作流' : 'HTTP 协议'}</span>
                      {p.tags.slice(0, 3).map((tg) => <span key={tg} className="lic">{tg}</span>)}
                      {p.homepage && <a href={p.homepage} target="_blank" rel="noreferrer"><ExternalLink />官网</a>}
                    </div>
                  </div>
                  <span className="tag ok">{p.source === 'builtin' ? '内置' : p.source === 'platform' ? '平台预置' : '已导入'}</span>
                  {edition === 'open' && (
                    <button
                      className="btn sm"
                      disabled={!!busy}
                      onClick={() => void usePlugin(p)}
                      data-testid={`plugin-use-${p.id}`}
                    >
                      {busy === `use:${p.id}` ? <LoaderCircle className="spin" /> : <Plus />}以此创建模型
                    </button>
                  )}
                  {p.source === 'user' && canManagePlugins && edition === 'open' && (
                    <button className="btn sm icon ghost" title="删除插件" aria-label={`删除 ${p.name}`} onClick={() => void removePlugin(p)} data-testid={`plugin-del-${p.id}`}>
                      <Trash />
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        </section>
      ))}
    </div>
  )
}

function AccessPane() {
  const { showToast, loadProfiles } = useStore()
  const [token, setTok] = useState(getToken())
  return (
    <div className="form">
      <div>
        <h3>访问口令</h3>
        <div className="muted">仅在把 WebUI 部署到局域网或服务器（设置了 HZC_TOKEN）时需要。桌面版会自动处理。</div>
      </div>
      <label className="field"><span>口令</span>
        <input type="password" placeholder="HZC_TOKEN" value={token} onChange={(e) => setTok(e.target.value)} />
      </label>
      <div className="form-actions">
        <button className="btn primary" onClick={() => { setToken(token); showToast('口令已保存到本浏览器'); void loadProfiles() }}>保存</button>
      </div>
    </div>
  )
}

/** a command or config to paste somewhere, with a copy button; `shown` is what is on screen (key masked) */
function CopyBlock({ text, shown, testid }: { text: string; shown?: string; testid: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="copy-block">
      <pre data-testid={testid}>{shown ?? text}</pre>
      <button className="btn xs" onClick={() => { void navigator.clipboard?.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500) }).catch(() => undefined) }} data-testid={`${testid}-copy`}>
        {copied ? <Check /> : <Copy />}{copied ? '已复制' : '复制'}
      </button>
    </div>
  )
}

const MCP_NAME = 'haizhu-canvas'

/** 教 Agent 用画布 (rc.20): a SKILL.md for Claude Code's skills folder, next to the MCP connection */
function AgentSkillBlock() {
  const showToast = useStore((s) => s.showToast)
  const [text, setText] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [zipping, setZipping] = useState(false)
  useEffect(() => { void api.agentSkill().then(setText).catch(() => setText(null)) }, [])
  const download = () => {
    if (!text) return
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/markdown' }))
    a.download = 'SKILL.md'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }
  const downloadBundle = async () => {
    setZipping(true)
    try {
      const blob = await api.downloadAgentPluginZip()
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = 'haizhu-canvas-agent-plugin.zip'
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 1000)
      showToast('已下载便携式 Agent 插件包（含 .mcp.json、plugin.json 与 SKILL.md）')
    } catch (e) {
      showToast((e as Error).message, { tone: 'error' })
    } finally {
      setZipping(false)
    }
  }
  return (
    <div className="field" data-testid="agent-skill"><span>教 Claude Code / Codex / Cursor 用这块画布（标准 Agent 插件包）</span>
      <div className="muted">可单独复制 <code>SKILL.md</code> 放进 <code>~/.claude/skills/{MCP_NAME}/SKILL.md</code>，或一键下载完整便携式 Agent Plugin 压缩包（内置 <code>plugin.json</code>、<code>.codex-plugin/plugin.json</code>、<code>.mcp.json</code> 与 <code>skills/haizhu-canvas/SKILL.md</code>）。</div>
      <div className="row-actions">
        <button className="btn sm primary" disabled={zipping} onClick={() => void downloadBundle()} data-testid="agent-plugin-zip">{zipping ? <LoaderCircle className="spin" /> : <FileArchive />}下载完整 Agent 插件包 (.zip)</button>
        <button className="btn sm" disabled={!text} onClick={() => { if (text) void navigator.clipboard?.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500) }).catch(() => undefined) }} data-testid="agent-skill-copy">{copied ? <Check /> : <Copy />}{copied ? '已复制' : '复制 SKILL.md'}</button>
        <button className="btn sm ghost" disabled={!text} onClick={download} data-testid="agent-skill-download"><Download />下载 SKILL.md</button>
      </div>
    </div>
  )
}
const q = (s: string) => `"${s.replace(/"/g, '\\"')}"`

/** 设置 → Agent 接入: let Claude Code (or any MCP client) build and run workflows on this canvas */
function AgentPane() {
  const showToast = useStore((s) => s.showToast)
  const [st, setSt] = useState<AgentAccessState | null>(null)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [reveal, setReveal] = useState(false)
  useEffect(() => { void api.agentAccess().then(setSt).catch((e) => setErr((e as Error).message)) }, [])
  const act = async (fn: () => Promise<AgentAccessState | void>, done?: string) => {
    setBusy(true)
    try { const r = await fn(); setSt(r ?? (await api.agentAccess())); if (done) showToast(done) } catch (e) { showToast((e as Error).message, { tone: 'error' }) } finally { setBusy(false) }
  }
  if (err) return <div className="form"><h3>Agent 接入</h3><div className="muted">{err}</div></div>
  if (!st) return <div className="form"><h3>Agent 接入</h3><div className="muted">读取中…</div></div>
  const key = st.token ?? ''
  const mask = (t: string) => (reveal || !key ? t : t.split(key).join(`${key.slice(0, 8)}••••••••`))
  const url = `${location.origin}/mcp`
  const http = `claude mcp add --transport http --scope user ${MCP_NAME} ${url} --header ${q(`Authorization: Bearer ${key}`)}`
  const d = st.desktop
  const stdio = d ? `claude mcp add --env ELECTRON_RUN_AS_NODE=1 --transport stdio --scope user ${MCP_NAME} -- ${q(d.exe)} ${q(d.bridge)}` : ''
  const json = d
    ? JSON.stringify({ mcpServers: { [MCP_NAME]: { type: 'stdio', command: d.exe, args: [d.bridge], env: { ELECTRON_RUN_AS_NODE: '1' } } } }, null, 2)
    : JSON.stringify({ mcpServers: { [MCP_NAME]: { type: 'http', url, headers: { Authorization: `Bearer ${key}` } } } }, null, 2)
  return (
    <div className="form" data-testid="agent-pane">
      <div>
        <h3>Agent 接入（MCP）</h3>
        <div className="muted">让 Claude Code 等支持 MCP 的 Agent 直接在你的画布上搭节点、写提示词、预估费用、运行并查看结果。画布会实时显示 Agent 的改动，你可以同时编辑。</div>
      </div>
      {st.mode === 'local' ? (
        <label className="switch">
          <input type="checkbox" checked={st.enabled} disabled={busy} onChange={(e) => void act(() => (e.target.checked ? api.setAgentAccess('enable') : api.disableAgentAccess()), e.target.checked ? '已允许 Agent 访问' : '已关闭 Agent 访问')} data-testid="agent-switch" />
          <span className="track"><span className="knob" /></span>
          <span>允许 Agent 访问这台电脑上的画布</span>
        </label>
      ) : (
        <div className="field"><span>访问密钥</span>
          <div className="row-actions">
            <button className="btn sm" disabled={busy} onClick={() => void act(() => api.setAgentAccess('rotate'), st.enabled ? '已生成新密钥，旧密钥失效' : '已生成密钥')} data-testid="agent-make-key"><KeyRound />{st.enabled ? '重新生成' : '生成密钥'}</button>
            {st.enabled && <button className="btn sm ghost" disabled={busy} onClick={() => void act(() => api.disableAgentAccess(), '已停用密钥')}>停用</button>}
          </div>
          {st.enabled && !key && <div className="hint"><Info aria-hidden="true" /><span>已有密钥（生成于 {new Date(st.createdAt!).toLocaleString('zh-CN')}{st.lastUsed ? `，最近使用 ${new Date(st.lastUsed).toLocaleString('zh-CN')}` : '，还没有用过'}）。密钥只在生成时显示一次；忘了就重新生成。</span></div>}
        </div>
      )}
      {st.enabled && key && (
        <>
          {d && (
            <div className="field"><span>添加到 Claude Code（推荐：随 Claude Code 启动，应用没开时会自动打开）</span>
              <CopyBlock text={stdio} testid="agent-cmd-desktop" />
              {d.kind === 'portable' && <div className="hint warn"><CircleAlert aria-hidden="true" /><span>便携版每次启动都会解压到新的临时目录，这个路径下次会失效。接入 Claude Code 请使用安装版。</span></div>}
              {d.kind === 'appimage' && <div className="hint"><Info aria-hidden="true" /><span>命令里是 AppImage 文件的位置；移动或改名后需要重新复制。</span></div>}
            </div>
          )}
          {!d && (
            <div className="field"><span>添加到 Claude Code</span>
              <CopyBlock text={http} shown={mask(http)} testid="agent-cmd-http" />
            </div>
          )}
          <div className="field"><span>{d ? '或写进项目的 .mcp.json' : '或写进项目的 .mcp.json（不要把密钥提交到代码仓库）'}</span>
            <CopyBlock text={json} shown={mask(json)} testid="agent-json" />
          </div>
          {!d && (
            <div className="field"><span>密钥</span>
              <div className="row-actions">
                <code className="key-code" data-testid="agent-key">{reveal ? key : `${key.slice(0, 8)}••••••••••••`}</code>
                <button className="btn xs ghost" onClick={() => setReveal(!reveal)} aria-label={reveal ? '隐藏' : '显示'}>{reveal ? <EyeOff /> : <Eye />}</button>
                {st.mode === 'local' && <button className="btn xs ghost" disabled={busy} onClick={() => void act(() => api.setAgentAccess('rotate'), '已更换密钥：已接入的 Agent 需要用新命令重新添加')} data-testid="agent-rotate"><RefreshCw />更换</button>}
              </div>
            </div>
          )}
          {d && <div className="hint"><Info aria-hidden="true" /><span>桌面版每次启动端口都会变，所以不要直接填 HTTP 地址；上面的命令会自动找到正在运行的应用。<button className="link-btn" disabled={busy} onClick={() => void act(() => api.setAgentAccess('rotate'), '已更换密钥')} data-testid="agent-rotate">更换密钥</button></span></div>}
          <div className="hint"><Bot aria-hidden="true" /><span>添加后在 Claude Code 里直接说，例如「在海柱画布里新建一个画布，用 Seedance 做一条 5 秒的橘猫短片」。Claude 会先预估费用，得到你同意后才会调用付费模型。{st.localFiles ? '它也能直接使用你电脑上的图片和视频文件。' : ''}</span></div>
        </>
      )}
      {st.enabled && <AgentSkillBlock />}
    </div>
  )
}

const mb = (n: number) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : n >= 1024 ** 2 ? `${(n / 1024 ** 2).toFixed(n < 10 * 1024 ** 2 ? 1 : 0)} MB` : `${Math.ceil(Math.max(0, n) / 1024)} KB`)

/** Accounts mode: who is signed in, storage, password, sign out, delete the account. */
function AccountPane() {
  const account = useStore((s) => s.account)
  const showToast = useStore((s) => s.showToast)
  const [storage, setStorage] = useState<{ used: number; quota?: number } | null>(null)
  const [cur, setCur] = useState('')
  const [next, setNext] = useState('')
  const [busy, setBusy] = useState<'' | 'pw' | 'others' | 'out' | 'delete'>('')
  const [pwMsg, setPwMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [delPw, setDelPw] = useState('')
  const [delTyped, setDelTyped] = useState('')
  const [delErr, setDelErr] = useState('')
  useEffect(() => { void api.system().then((s) => setStorage(s.storage ?? null)).catch(() => undefined) }, [])
  const pct = storage?.quota ? Math.min(100, Math.round((storage.used / storage.quota) * 100)) : 0

  async function changePw() {
    setBusy('pw'); setPwMsg(null)
    try { await auth.changePassword(cur, next); setCur(''); setNext(''); setPwMsg({ ok: true, text: '密码已修改，其他设备已退出登录' }) }
    catch (e) { setPwMsg({ ok: false, text: (e as Error).message }) }
    finally { setBusy('') }
  }
  async function signOut() {
    setBusy('out')
    useStore.getState().keepDraft() // unsaved edits stay in this browser for next time
    try { await auth.logout() } finally { location.replace('/welcome') }
  }
  async function deleteAccount() {
    setBusy('delete'); setDelErr('')
    try { await auth.deleteAccount(delPw); location.replace('/welcome') }
    catch (e) { setDelErr((e as Error).message); setBusy('') }
  }
  return (
    <div className="form" data-testid="account-pane">
      <div>
        <h3>账号</h3>
        <div className="muted">{account ? <>已登录 <b data-testid="account-email">{account.email}</b> · 注册于 {new Date(account.createdAt).toLocaleDateString('zh-CN')}</> : '读取中…'}</div>
      </div>
      {account?.isAdmin && (
        <div className="field"><span>你是这个网站的管理员</span>
          <div><a className="btn" href="/admin" data-testid="open-admin"><ShieldCheck />打开管理后台</a></div>
          <span className="help">管理账号、注册方式、邀请链接和每个账号的存储上限。</span>
        </div>
      )}
      {storage && (
        <div className="field"><span>存储空间（素材与生成结果）</span>
          <div className="meter" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="已用存储空间" style={{ '--p': `${pct}%`, '--c': pct > 90 ? 'var(--danger)' : pct > 75 ? 'var(--warn)' : 'var(--accent)' } as React.CSSProperties}><span /></div>
          <span className="help" data-testid="account-storage">已用 {mb(storage.used)}{storage.quota ? ` / ${mb(storage.quota)}` : ''}。空间不够时，在左侧「素材库」里删除不用的文件。</span>
        </div>
      )}
      <div className="field"><span>修改密码</span>
        <div className="row2">
          <input type="password" autoComplete="current-password" placeholder="当前密码" value={cur} onChange={(e) => setCur(e.target.value)} aria-label="当前密码" />
          <input type="password" autoComplete="new-password" placeholder="新密码（至少 8 位）" value={next} onChange={(e) => setNext(e.target.value)} aria-label="新密码" />
        </div>
        {pwMsg && <span className={pwMsg.ok ? 'help ok' : 'warn'} role="status">{pwMsg.text}</span>}
      </div>
      <div className="form-actions">
        <button className="btn primary" disabled={!cur || !next || busy !== ''} onClick={() => void changePw()}>修改密码</button>
        <button className="btn" disabled={busy !== ''} onClick={() => { setBusy('others'); void auth.logoutOthers().then(() => showToast('其他设备已退出登录')).catch((e) => showToast((e as Error).message, { tone: 'error' })).finally(() => setBusy('')) }}><MonitorSmartphone />退出其他设备</button>
        <button className="btn" disabled={busy !== ''} onClick={() => void signOut()} data-testid="sign-out"><LogOut />退出登录</button>
      </div>
      <details className="danger-zone">
        <summary>删除账号</summary>
        <p className="help">会永久删除你的全部画布、模型档案（含 API Key）、素材、生成记录和备份，无法恢复。需要保留的画布请先在「我的画布」里导出项目包。</p>
        <div className="row2">
          <input type="password" autoComplete="current-password" placeholder="密码" value={delPw} onChange={(e) => setDelPw(e.target.value)} aria-label="确认密码" />
          <input placeholder="输入「删除」确认" value={delTyped} onChange={(e) => setDelTyped(e.target.value)} aria-label="输入删除确认" />
        </div>
        {delErr && <span className="warn" role="alert">{delErr}</span>}
        <div className="form-actions"><button className="btn danger" disabled={!delPw || delTyped.trim() !== '删除' || busy !== ''} onClick={() => void deleteAccount()}>永久删除账号</button></div>
      </details>
    </div>
  )
}

const SKILL_TEMPLATE = `---
name: my-director
description: 我的导演风格。说明它做什么、什么时候用。
metadata:
  hzc-kind: director
  hzc-label: 我的导演
---

# 我的导演

在这里写给模型的导演指令：镜头结构、景别与运镜偏好、角色一致性要求、提示词写法……
`

const KIND_NAME: Record<SkillKind, string> = { 'image-reverse': '图片反推', director: '导演分镜', prompt: '提示词写法' }

function SkillsPane() {
  const { skills, loadSkills, showToast, edition } = useStore()
  const [importing, setImporting] = useState(false)
  const [text, setText] = useState(SKILL_TEMPLATE)
  const [err, setErr] = useState('')
  const [url, setUrl] = useState('')
  const [kind, setKind] = useState<SkillKind | ''>('')
  const [busy, setBusy] = useState<string | null>(null)
  const [localSkills, setLocalSkills] = useState<DiscoveredLocalSkill[]>([])
  const [localAvailable, setLocalAvailable] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const zipRef = useRef<HTMLInputElement>(null)

  const refreshLocal = () => {
    if (edition !== 'open') return
    void api.discoverLocalSkills()
      .then((r) => { setLocalAvailable(r.available); setLocalSkills(r.skills) })
      .catch(() => undefined)
  }
  useEffect(() => { refreshLocal() }, [edition])

  const done = async (s: SkillMeta) => {
    await loadSkills()
    refreshLocal()
    if (s.count && s.count > 1 && s.imported) {
      showToast(`已批量导入 ${s.count} 个 Skill：${s.imported.map((x) => x.label).join('、')}`)
      return
    }
    const bits = [s.kind ? KIND_NAME[s.kind] : '用途未定', s.license, s.references.length ? `${s.references.length} 份参考文件` : ''].filter(Boolean)
    showToast(`已导入「${s.label}」（${bits.join(' · ')}）`)
  }
  async function attempt(key: string, fn: () => Promise<SkillMeta>) {
    setErr(''); setBusy(key)
    try { await done(await fn()); return true } catch (e) { setErr((e as Error).message); return false } finally { setBusy(null) }
  }

  async function save() {
    if (await attempt('paste', () => api.importSkill(text, kind || undefined))) { setImporting(false); setText(SKILL_TEMPLATE) }
  }

  async function remove(s: SkillMeta) {
    const uses = s.kind === 'image-reverse' ? '用它的反推节点' : s.kind === 'prompt' ? '选了它的「优化提示词」' : '用它的导演节点'
    if (!confirm(`删除 Skill「${s.label}」？${uses}会提示找不到 Skill。`)) return
    try { await api.deleteSkill(s.name); await loadSkills() } catch (e) { showToast((e as Error).message) }
  }

  if (importing) return (
    <div className="form import-box">
      <div>
        <h3>粘贴 SKILL.md</h3>
        <div className="muted">粘贴一个 SKILL.md（Agent Skills 开放格式），或选择文件。带参考文件的 Skill 请用 GitHub 链接或压缩包导入。</div>
      </div>
      <input ref={fileRef} type="file" accept=".md,text/markdown,text/plain" hidden onChange={async (e) => { const f = e.target.files?.[0]; if (f) setText(await f.text()) }} />
      <div><button className="btn" onClick={() => fileRef.current?.click()}><FileUp />选择 SKILL.md 文件</button></div>
      <textarea value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} data-testid="skill-text" />
      {err && <div className="form-err" role="alert">{err}</div>}
      <div className="form-actions">
        <button className="btn primary" disabled={!!busy} onClick={() => void save()} data-testid="skill-save">导入</button>
        <button className="btn" onClick={() => { setImporting(false); setErr('') }}>取消</button>
      </div>
    </div>
  )

  const groups: [string, SkillMeta[]][] = [
    ['图片反推 Skill', skills.filter((s) => s.kind === 'image-reverse')],
    ['导演 Skill', skills.filter((s) => s.kind === 'director')],
    ['提示词 Skill', skills.filter((s) => s.kind === 'prompt')],
    ['其他 Skill', skills.filter((s) => !s.kind)],
  ]
  return (
    <>
      <h3>Skill</h3>
      <p className="muted">Skill 是给模型的一套专业指令（Agent Skills 开放格式，SKILL.md + 参考文件）。图片反推节点可以用它把参考图反推成提示词，导演节点用它把创意拆成分镜，「优化提示词」可以用它代替内置的写法。只使用其中的文字说明，不会执行或保存任何脚本。</p>

      {edition === 'open' && <div className="skill-import" data-testid="skill-import">
        <div className="si-row">
          <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="GitHub 链接或 github:作者/仓库#path:/子目录（支持多 Skill 仓库批量导入）" aria-label="Skill 的 GitHub 链接" data-testid="skill-url"
            onKeyDown={(e) => { if (e.key === 'Enter' && url.trim()) void attempt('url', () => api.importSkillUrl(url.trim(), kind || undefined)).then((ok) => ok && setUrl('')) }} />
          <select value={kind} onChange={(e) => setKind(e.target.value as SkillKind | '')} aria-label="用途" data-testid="skill-kind">
            <option value="">用途：自动判断</option><option value="image-reverse">用于图片反推</option><option value="director">用于导演分镜</option><option value="prompt">用于优化提示词</option>
          </select>
          <button className="btn primary" disabled={!url.trim() || !!busy} data-testid="skill-url-import"
            onClick={() => void attempt('url', () => api.importSkillUrl(url.trim(), kind || undefined)).then((ok) => ok && setUrl(''))}>
            {busy === 'url' ? <LoaderCircle className="spin" /> : <Download />}从 GitHub 导入
          </button>
        </div>
        <div className="si-row">
          <input ref={zipRef} type="file" accept=".zip,application/zip" hidden data-testid="skill-zip-input"
            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void attempt('zip', () => api.importSkillZip(f, kind || undefined)) }} />
          <button className="btn" disabled={!!busy} onClick={() => zipRef.current?.click()} data-testid="skill-zip">{busy === 'zip' ? <LoaderCircle className="spin" /> : <FileArchive />}上传压缩包（.zip）</button>
          <button className="btn" onClick={() => { setImporting(true); setErr('') }} data-testid="import-skill"><Plus />粘贴 SKILL.md</button>
          <span className="muted si-hint">连不上 GitHub 时：在仓库页面点 Code → Download ZIP，再上传。</span>
        </div>
        {err && <div className="form-err" role="alert" data-testid="skill-error">{err}</div>}
        <div className="hint"><Info aria-hidden="true" /><span>兼容社区第三方 Skill（自动修复 YAML 冒号语法、支持多 Skill 压缩包批量导入、支持 <code>aid-skill.json</code> 与伴随参考文档；绝不执行任何脚本）。</span></div>
      </div>}

      {edition === 'open' && localAvailable && localSkills.length > 0 && (
        <section className="skill-group" data-testid="local-skills-discovery">
          <h4><FolderSearch size={14} style={{ verticalAlign: '-2px', marginRight: 6 }} />本机已安装的 Agent Skill 自动发现（{localSkills.length}）</h4>
          <div className="pcard-list">
            {localSkills.map((sk) => (
              <div className="pcard" key={`${sk.sourceTool}:${sk.dir}`} data-testid={`local-skill-${sk.name}`}>
                <span className="chip-ico" style={{ '--c': 'var(--c-tool)' } as React.CSSProperties}><Clapperboard /></span>
                <div className="txt">
                  <div className="nm">{sk.label} <span className="muted skill-src">{sk.sourceTool} · {sk.name}</span></div>
                  <div className="ds" title={sk.description}>{sk.description}</div>
                </div>
                {sk.installed ? (
                  <span className="tag ok">已接入</span>
                ) : (
                  <button
                    className="btn sm"
                    disabled={!!busy}
                    onClick={() => void attempt(`local:${sk.dir}`, () => api.importLocalSkill(sk.dir, kind || sk.kind))}
                    data-testid={`import-local-skill-${sk.name}`}
                  >
                    {busy === `local:${sk.dir}` ? <LoaderCircle className="spin" /> : <Download />}一键接入
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {groups.map(([title, list]) => list.length > 0 && (
        <section key={title} className="skill-group">
          <h4>{title}</h4>
          <div className="pcard-list">
            {list.map((s) => (
              <div className="pcard" key={s.name} data-testid={`skill-${s.name}`}>
                <span className="chip-ico" style={{ '--c': 'var(--c-tool)' } as React.CSSProperties}>{s.kind === 'image-reverse' ? <ScanSearch /> : <Clapperboard />}</span>
                <div className="txt">
                  <div className="nm">{s.label} <span className="muted skill-src">{s.name}</span></div>
                  <div className="ds" title={s.description}>{s.description}</div>
                  <div className="pmeta">
                    {s.license && <span className="lic" title="这个 Skill 的许可证">{s.license}</span>}
                    {s.references.length > 0 && <span>{s.references.length} 份参考文件</span>}
                    {s.sourceUrl && <a href={s.sourceUrl} target="_blank" rel="noreferrer"><ExternalLink />来源</a>}
                  </div>
                </div>
                {s.source === 'user' && edition === 'open' ? (
                  <select className="kind-pick" value={s.kind ?? ''} aria-label={`${s.label} 的用途`} data-testid={`skill-kind-${s.name}`}
                    onChange={(e) => { const k = e.target.value as SkillKind; if (k) void api.setSkillKind(s.name, k).then(() => loadSkills(), (er: Error) => showToast(er.message)) }}>
                    {!s.kind && <option value="">选择用途…</option>}
                    <option value="image-reverse">图片反推</option><option value="director">导演分镜</option><option value="prompt">提示词写法</option>
                  </select>
                ) : <span className="tag ok">{s.source === 'platform' ? '官方预置' : '内置'}</span>}
                {s.sourceUrl && edition === 'open' && (
                  <button className="btn sm icon ghost" title="从 GitHub 重新导入最新版" aria-label={`更新 ${s.label}`} disabled={!!busy} data-testid={`skill-update-${s.name}`}
                    onClick={() => void attempt(`up:${s.name}`, () => api.importSkillUrl(s.sourceUrl!, s.kind))}>
                    {busy === `up:${s.name}` ? <LoaderCircle className="spin" /> : <RefreshCw />}
                  </button>
                )}
                {s.source === 'user' && edition === 'open' && <button className="btn sm icon ghost" title="删除" aria-label={`删除 ${s.name}`} onClick={() => void remove(s)}><Trash /></button>}
              </div>
            ))}
          </div>
        </section>
      ))}
    </>
  )
}

function AppearancePane() {
  const [on, setOn] = useState(motionEnabled())
  const [theme, setTheme] = useState<ThemePref>(themePref())
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  return (
    <div className="form">
      <div>
        <h3>外观与动效</h3>
        <div className="muted">界面用不带色偏的石墨灰，画布上唯一的颜色来自你的图片和视频。</div>
      </div>
      <div className="field"><span>主题</span>
        <div className="seg2" role="radiogroup" aria-label="主题" style={{ maxWidth: 320 }}>
          {([['system', '跟随系统'], ['dark', '深色'], ['light', '浅色']] as [ThemePref, string][]).map(([v, l]) => (
            <button key={v} role="radio" aria-checked={theme === v} className={theme === v ? 'on' : ''} onClick={() => { setThemePref(v); setTheme(v) }} data-testid={`theme-${v}`}>{l}</button>
          ))}
        </div>
      </div>
      <label className="switch">
        <input type="checkbox" checked={on} disabled={reduced} onChange={(e) => { setMotionEnabled(e.target.checked); setOn(motionEnabled()) }} data-testid="motion-switch" />
        <span className="track"><span className="knob" /></span>
        <span>界面动效</span>
      </label>
      {reduced && <div className="hint"><Info aria-hidden="true" />系统开启了「减少动态效果」，动效已自动关闭。</div>}
    </div>
  )
}

function AboutPane() {
  const [sys, setSys] = useState<Awaited<ReturnType<typeof api.system>> | null>(null)
  const [busy, setBusy] = useState(false)
  const [backing, setBacking] = useState<'idle' | 'busy' | 'done' | 'error'>('idle')
  const load = (refresh = false) => { setBusy(true); void api.system(refresh).then(setSys).catch(() => setSys(null)).finally(() => setBusy(false)) }
  useEffect(() => { load() }, [])
  const backupNow = () => {
    setBacking('busy')
    void api.backupNow().then(() => { setBacking('done'); load() }).catch(() => setBacking('error'))
  }
  const f = sys?.ffmpeg
  const b = sys?.backups
  const r = sys?.recovery
  const when = (iso?: string) => (iso ? new Date(iso).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '')
  return (
    <div className="form">
      <div>
        <h3>Haizhu Infinity Canvas</h3>
        <div className="muted">面向图像与视频创作者的无限画布。当前版本 v{sys?.version ?? '1.0.0-rc.34'}。</div>
      </div>
      <div className="field"><span>诊断包（反馈问题时附上）</span>
        <div className="status-line">
          <a className="btn xs" href={diagnosticsUrl()} download={`haizhu-诊断包-${new Date().toISOString().slice(0, 10)}.zip`} data-testid="download-diagnostics"><Download />导出诊断包</a>
        </div>
        <span className="help">包含版本、系统、FFmpeg、数据库检查、模型档案（只有类型、模型名和服务地址的域名）和最近的服务商任务；不含 API Key、口令、提示词和画布内容，错误信息里像密钥的内容已替换为 ***。</span>
      </div>
      <div className="field"><span>FFmpeg（视频镜头反推、导出成片需要）</span>
        <div className="status-line" data-testid="ffmpeg-status" style={{ '--c': f?.ok ? 'var(--ok)' : 'var(--warn)' } as React.CSSProperties}>
          <span className="dot" aria-hidden="true" />
          {sys == null ? '检测中…' : f?.ok ? `已就绪 · ${f.version ?? ''}${f.h264 ? ' · H.264' : ' · 无 H.264 编码器'}` : '未找到'}
          <button className="btn xs" disabled={busy} onClick={() => load(true)}>重新检测</button>
        </div>
        {sys && !f?.ok && (
          <span className="help">
            安装后重启应用即可：Windows <code>winget install ffmpeg</code>，macOS <code>brew install ffmpeg</code>，Ubuntu/Debian <code>sudo apt install ffmpeg</code>。
            也可以用环境变量 <code>HZC_FFMPEG</code> / <code>HZC_FFPROBE</code> 指定可执行文件路径。
          </span>
        )}
      </div>
      {b && (
        <div className="field"><span>数据备份（画布、模型档案、生成记录）</span>
          <div className="status-line" data-testid="backup-status" style={{ '--c': b.count ? 'var(--ok)' : 'var(--warn)' } as React.CSSProperties}>
            <span className="dot" aria-hidden="true" />
            {b.count ? `自动备份 · 每 ${b.everyHours} 小时 · 保留最近 ${b.keep} 份 · 最近一次 ${when(b.latest)}` : '还没有备份'}
            <button className="btn xs" disabled={backing === 'busy'} onClick={backupNow} data-testid="backup-now">{backing === 'busy' ? '备份中…' : '立即备份'}</button>
          </div>
          <span className="help">{backing === 'error' ? (sys?.accounts ? '备份失败，请稍后再试。' : '备份失败，请检查数据目录的磁盘空间。') : (sys?.accounts ? '备份保存在服务器上你的空间里。数据文件损坏时，会自动换成最近一份完好的备份。' : '备份在数据目录的 backups 文件夹里。数据文件损坏时，下次启动会自动换成最近一份完好的备份。')}</span>
        </div>
      )}
      {r && (
        <div className="hint warn" data-testid="recovery-note" role="alert">
          <CircleAlert aria-hidden="true" />
          <span>
            {when(r.at)} 启动时发现数据文件损坏（{r.problem}），
            {r.restoredFrom ? `已自动从备份 ${r.restoredFrom} 恢复；那之后的修改没有包含在内。` : '没有可用的备份，已用空数据启动。'}
            {r.keptAs && `损坏的文件保留为 ${r.keptAs}，可交给技术支持尝试找回。`}
          </span>
        </div>
      )}
      {sys?.node && <dl className="meta-list"><dt>运行环境</dt><dd>Node {sys.node} · {sys.platform}</dd></dl>}
      <div className="hint"><Info aria-hidden="true" /><span>{sys?.accounts ? '你的画布、模型档案与素材保存在服务器上只属于你的独立空间里，并自动备份；模型由你自带 API 提供。' : '项目与素材保存在本机数据目录；模型由你自带 API 或本地服务提供。'}</span></div>
    </div>
  )
}

export function Settings() {
  const setSettingsOpen = useStore((s) => s.setSettingsOpen)
  const intent = useStore((s) => s.settingsIntent)
  const [tab, setTab] = useState<Tab>(intent?.tab ?? 'profiles')
  useEscape(() => setSettingsOpen(false))
  const backRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  useEffect(() => { enterOverlay(panelRef.current, backRef.current) }, [])
  const accounts = useStore((s) => s.accounts)
  const edition = useStore((s) => s.edition)
  const allowAgentAccess = useStore((s) => s.allowAgentAccess)
  // signed-in deployments have accounts instead of the shared access token
  const TABS: { id: Tab; label: string; Icon: typeof Cpu }[] = [
    { id: 'profiles', label: edition === 'commercial' ? '平台模型' : '模型档案', Icon: Cpu },
    { id: 'plugins', label: edition === 'commercial' ? '协议与工作流插件' : '插件生态', Icon: Puzzle },
    { id: 'skills', label: edition === 'commercial' ? '预置 Skill' : 'Skill', Icon: Clapperboard },
    { id: 'appearance', label: '外观与动效', Icon: Palette },
    accounts ? { id: 'account', label: '账号', Icon: CircleUser } : { id: 'access', label: '访问口令', Icon: KeyRound },
    ...(edition === 'open' || allowAgentAccess ? [{ id: 'agent' as Tab, label: 'Agent 接入', Icon: Bot }] : []),
    { id: 'about', label: '关于', Icon: Boxes },
  ]
  return (
    <div className="modal-back" ref={backRef} onMouseDown={(e) => { if (e.target === e.currentTarget) setSettingsOpen(false) }}>
      <div className="modal" ref={panelRef} role="dialog" aria-label="设置">
        <div className="modal-head">
          <h2>设置</h2>
          <button className="btn icon ghost" onClick={() => setSettingsOpen(false)} aria-label="关闭"><X /></button>
        </div>
        <div className="modal-body">
          <nav className="tabs">
            {TABS.map((t) => (
              <button key={t.id} className={`tab${tab === t.id ? ' active' : ''}`} onClick={() => setTab(t.id)} data-testid={`settings-tab-${t.id}`}><t.Icon />{t.label}</button>
            ))}
          </nav>
          <div className="pane">
            {tab === 'profiles' && <ProfilesPane addKind={intent?.addKind} />}
            {tab === 'plugins' && <PluginsPane onSwitchProfiles={() => setTab('profiles')} />}
            {tab === 'access' && <AccessPane />}
            {tab === 'account' && <AccountPane />}
            {tab === 'agent' && <AgentPane />}
            {tab === 'skills' && <SkillsPane />}
            {tab === 'appearance' && <AppearancePane />}
            {tab === 'about' && <AboutPane />}
          </div>
        </div>
      </div>
    </div>
  )
}
