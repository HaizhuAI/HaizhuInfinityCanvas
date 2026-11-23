import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  Check,
  Clapperboard,
  Coins,
  Copy,
  Cpu,
  Ellipsis,
  FileUp,
  FolderArchive,
  Link2,
  Pencil,
  PlugZap,
  Plus,
  Puzzle,
  RefreshCw,
  Search,
  ShieldCheck,
  Ticket,
  Trash,
  Users,
  X,
} from 'lucide-react'
import { ADAPTER_LABEL, ADAPTERS, formatCreditAmount, MODEL_KINDS, type AdapterId, type AssetPackSummary, type BillingMode, type ModelKind, type PluginSummary } from '@hzc/core'
import { KIND_LABEL, Mark } from './icons'
import {
  admin,
  api,
  auth,
  type AdminInvite,
  type AdminOverview,
  type AdminUser,
  type CommercialAdminOverview,
  type Me,
  type PlatformModelAdmin,
  type RedeemCodeItem,
  type SignupMode,
  type SkillKind,
  type SkillMeta,
} from './api'
import './admin.css'

const bytes = (n: number) =>
  n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : n >= 1024 ** 2 ? `${(n / 1024 ** 2).toFixed(n < 10 * 1024 ** 2 ? 1 : 0)} MB` : `${Math.ceil(n / 1024)} KB`
const day = (iso?: string) => (iso ? new Date(iso).toLocaleDateString('zh-CN', { year: 'numeric', month: 'numeric', day: 'numeric' }) : '—')
const when = (iso?: string) => (iso ? new Date(iso).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '从未')

const MODES: [SignupMode, string, string][] = [
  ['open', '开放注册', '任何人都可以在 /signup 注册。'],
  ['invite', '仅邀请', '只有拿到邀请链接的人才能注册。'],
  ['closed', '关闭', '不能注册；账号由管理员用命令开通。'],
]

type AdminTab = 'accounts' | 'models' | 'plugins' | 'codes' | 'packs' | 'skills'

type Dialog =
  | { kind: 'password'; email: string; password: string }
  | { kind: 'quota'; user: AdminUser }
  | { kind: 'credits'; user: AdminUser; currentBalance: number }
  | { kind: 'delete'; user: AdminUser }
  | null

interface ModelFormState {
  id?: string
  name: string
  kind: ModelKind
  adapter: AdapterId
  endpoint: string
  model: string
  apiKey: string
  billingMode: BillingMode
  creditCost: number
  inputCreditPerM: number
  outputCreditPerM: number
  enabled: boolean
  defaultsText: string
}

const blankModelForm = (): ModelFormState => ({
  name: '',
  kind: 'image',
  adapter: 'openai-compat',
  endpoint: '',
  model: '',
  apiKey: '',
  billingMode: 'per_call',
  creditCost: 3,
  inputCreditPerM: 21.6,
  outputCreditPerM: 180,
  enabled: true,
  defaultsText: '{}',
})

export function Admin() {
  const [me, setMe] = useState<Me | null | 'none'>(null)
  const [tab, setTab] = useState<AdminTab>('accounts')
  const [ov, setOv] = useState<AdminOverview | null>(null)
  const [comOv, setComOv] = useState<CommercialAdminOverview | null>(null)
  const [users, setUsers] = useState<{ users: AdminUser[]; total: number } | null>(null)
  const [balances, setBalances] = useState<Record<string, number>>({})
  const [invites, setInvites] = useState<AdminInvite[]>([])
  const [models, setModels] = useState<PlatformModelAdmin[]>([])
  const [codes, setCodes] = useState<RedeemCodeItem[]>([])
  const [packs, setPacks] = useState<AssetPackSummary[]>([])
  const [plugins, setPlugins] = useState<PluginSummary[]>([])
  const [skills, setSkills] = useState<SkillMeta[]>([])

  const [q, setQ] = useState('')
  const [menu, setMenu] = useState<string | null>(null)
  const [dialog, setDialog] = useState<Dialog>(null)
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)
  const [made, setMade] = useState<{ link: string; copied: boolean } | null>(null)
  const [inv, setInv] = useState({ maxUses: 1, days: 7, note: '' })

  // Commercial state
  const [modelForm, setModelForm] = useState<ModelFormState | null>(null)
  const [batchJson, setBatchJson] = useState('')
  const [batchOpen, setBatchOpen] = useState(false)
  const [testMsg, setTestMsg] = useState('')
  const [codeForm, setCodeForm] = useState({ count: 5, credits: 100, maxUses: 1, days: 90, note: '' })
  const [generatedCodes, setGeneratedCodes] = useState<{ list: string[]; copied: boolean } | null>(null)
  const [bonusDraft, setBonusDraft] = useState<string>('50')
  const [skillMd, setSkillMd] = useState('')
  const [skillUrl, setSkillUrl] = useState('')
  const [pluginUrl, setPluginUrl] = useState('')
  const [skillKind, setSkillKind] = useState<SkillKind | ''>('')
  const packInputRef = useRef<HTMLInputElement>(null)
  const pluginInputRef = useRef<HTMLInputElement>(null)
  const skillZipRef = useRef<HTMLInputElement>(null)

  const isCommercial = !!comOv

  useEffect(() => {
    document.title = '管理后台 · Haizhu Infinity Canvas'
    void auth.me().then(setMe).catch(() => { location.replace('/login?next=%2Fadmin') })
  }, [])

  const say = (ok: boolean, text: string) => {
    setNote({ ok, text })
    setTimeout(() => setNote((n) => (n?.text === text ? null : n)), 4000)
  }

  const load = useCallback(async () => {
    try {
      const h = await api.health()
      const [o, u, i, co] = await Promise.all([
        admin.overview(),
        admin.users(q),
        admin.invites(),
        h.edition === 'commercial' ? admin.commercialOverview() : Promise.resolve(null),
      ])
      setOv(o)
      setUsers(u)
      setInvites(i)
      if (co) {
        setComOv(co)
        setBonusDraft(String(co.signupBonusCredits))
        const [wRes, mRes, cRes, pRes, plRes, sRes] = await Promise.all([
          u.users.length ? admin.wallets(u.users.map((x) => x.id)) : Promise.resolve({ balances: {} }),
          admin.models(),
          admin.redeemCodes(),
          admin.packs(),
          admin.plugins(),
          admin.skills(),
        ])
        setBalances(wRes.balances)
        setModels(mRes.models)
        setCodes(cRes.codes)
        setPacks(pRes.packs)
        setPlugins(plRes.plugins)
        setSkills(sRes.skills)
      }
    } catch (e) {
      say(false, (e as Error).message)
    }
  }, [q])

  useEffect(() => {
    if (me && me !== 'none' && me.isAdmin) void load()
  }, [me, load])

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setMenu(null)
    try {
      await fn()
      say(true, ok)
      await load()
    } catch (e) {
      say(false, (e as Error).message)
    }
  }

  if (me === null) return <div className="adm" data-testid="admin"><div className="adm-wrap adm-empty">读取中…</div></div>
  if (me === 'none' || !me.isAdmin) {
    return (
      <div className="adm" data-testid="admin">
        <div className="adm-wrap adm-empty">
          <h1>只有管理员可以打开这里</h1>
          <p className="muted">管理员由部署者设置（HZC_ADMIN_EMAILS，或服务器上的 <code>admin promote 邮箱</code> 命令）。</p>
          <a className="btn" href="/"><ArrowLeft />返回工作区</a>
        </div>
      </div>
    )
  }

  async function saveModelForm(e: React.FormEvent) {
    e.preventDefault()
    if (!modelForm) return
    let defaults: Record<string, unknown> = {}
    try {
      const parsed = JSON.parse(modelForm.defaultsText || '{}')
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error()
      defaults = parsed as Record<string, unknown>
    } catch {
      say(false, '默认参数必须是合法 JSON 对象')
      return
    }
    const payload: Record<string, unknown> = {
      name: modelForm.name,
      kind: modelForm.kind,
      adapter: modelForm.adapter,
      endpoint: modelForm.endpoint,
      model: modelForm.model,
      billingMode: modelForm.billingMode,
      creditCost: Number(modelForm.creditCost),
      inputCreditPerM: Number(modelForm.inputCreditPerM),
      outputCreditPerM: Number(modelForm.outputCreditPerM),
      enabled: modelForm.enabled,
      defaults,
      ...(modelForm.apiKey ? { apiKey: modelForm.apiKey } : {}),
    }
    try {
      if (modelForm.id) await admin.updateModel(modelForm.id, payload)
      else await admin.createModel(payload)
      setModelForm(null)
      setTestMsg('')
      say(true, modelForm.id ? '已更新平台模型配置' : '已上架平台模型并加密保存密钥')
      await load()
    } catch (er) {
      say(false, (er as Error).message)
    }
  }

  async function submitBatchModels(e: React.FormEvent) {
    e.preventDefault()
    try {
      const parsed = JSON.parse(batchJson)
      const list = Array.isArray(parsed) ? parsed : parsed?.models
      if (!Array.isArray(list)) throw new Error('请粘贴 JSON 数组格式模型列表')
      const res = await admin.importModels(list)
      setBatchJson('')
      setBatchOpen(false)
      say(true, `成功批量导入 ${res.imported} 个平台模型与密钥`)
      await load()
    } catch (er) {
      say(false, (er as Error).message)
    }
  }

  return (
    <div className="adm" data-testid="admin" onClick={() => setMenu(null)}>
      <header className="adm-bar">
        <div className="adm-wrap adm-bar-row">
          <a className="adm-brand" href="/">
            <Mark size={20} />Haizhu <span>{isCommercial ? '企业级商业平台后台' : '管理后台'}</span>
          </a>
          <span className="adm-me"><ShieldCheck aria-hidden="true" />{me.email}</span>
          <a className="btn sm" href="/"><ArrowLeft />返回{isCommercial ? '工作台' : '画布'}</a>
        </div>
      </header>

      <main className="adm-wrap">
        {note && (
          <div className={`adm-note ${note.ok ? 'ok' : 'bad'}`} role="status" data-testid="admin-note">
            {note.ok ? <Check aria-hidden="true" /> : <X aria-hidden="true" />}{note.text}
          </div>
        )}

        {isCommercial && (
          <nav className="adm-tabs" role="tablist" aria-label="企业后台模块" data-testid="admin-commercial-tabs">
            <button type="button" role="tab" aria-selected={tab === 'accounts'} className={`adm-tab${tab === 'accounts' ? ' on' : ''}`} onClick={() => setTab('accounts')} data-testid="adm-tab-accounts"><Users size={14} />账号与算力调额</button>
            <button type="button" role="tab" aria-selected={tab === 'models'} className={`adm-tab${tab === 'models' ? ' on' : ''}`} onClick={() => setTab('models')} data-testid="adm-tab-models"><Cpu size={14} />平台模型与密钥（{models.length}）</button>
            <button type="button" role="tab" aria-selected={tab === 'plugins'} className={`adm-tab${tab === 'plugins' ? ' on' : ''}`} onClick={() => setTab('plugins')} data-testid="adm-tab-plugins"><Puzzle size={14} />协议与工作流插件（{plugins.length}）</button>
            <button type="button" role="tab" aria-selected={tab === 'codes'} className={`adm-tab${tab === 'codes' ? ' on' : ''}`} onClick={() => setTab('codes')} data-testid="adm-tab-codes"><Ticket size={14} />充值兑换码（{comOv?.activeRedeemCodes ?? 0}）</button>
            <button type="button" role="tab" aria-selected={tab === 'packs'} className={`adm-tab${tab === 'packs' ? ' on' : ''}`} onClick={() => setTab('packs')} data-testid="adm-tab-packs"><FolderArchive size={14} />预置素材包（{packs.length}）</button>
            <button type="button" role="tab" aria-selected={tab === 'skills'} className={`adm-tab${tab === 'skills' ? ' on' : ''}`} onClick={() => setTab('skills')} data-testid="adm-tab-skills"><Clapperboard size={14} />预置 Skill（{skills.length}）</button>
          </nav>
        )}

        {tab === 'accounts' && (
          <>
            <section className="adm-sec">
              <div className="adm-head"><h2>概览</h2><button className="btn sm ghost" onClick={() => void load()}><RefreshCw />刷新</button></div>
              {ov && (
                <dl className="adm-figures" data-testid="admin-overview">
                  <div><dt>账号</dt><dd>{ov.users}</dd></div>
                  <div><dt>近 7 天活跃</dt><dd>{ov.active7d}</dd></div>
                  <div><dt>{comOv ? '上架模型' : '近 7 天新注册'}</dt><dd>{comOv ? `${comOv.enabledModels} / ${comOv.models}` : ov.signups7d}</dd></div>
                  <div><dt>{comOv ? '用户余量积分池' : '已用存储'}</dt><dd>{comOv ? comOv.totalBalanceCredits : bytes(ov.bytes)}</dd></div>
                  <div><dt>{comOv ? '累计消耗积分' : '累计运行'}</dt><dd>{comOv ? comOv.totalSpentCredits : ov.runs}</dd></div>
                </dl>
              )}
              {ov && (
                <p className="adm-meta">
                  管理员 {ov.admins} 个 · 已停用 {ov.disabled} 个 · 已用总存储 {bytes(ov.bytes)} · 默认单账号上限 {ov.defaultQuotaMb ? `${ov.defaultQuotaMb} MB` : '不限'} · 累计运行 {ov.runs} 次
                  {comOv && ` · 在线支付 Webhook ${comOv.paymentWebhookConfigured ? '已启用签名验签' : '未配置密钥'}`}
                </p>
              )}
            </section>

            <section className="adm-sec">
              <div className="adm-head"><h2>注册与商业策略</h2></div>
              <div className="seg2 adm-seg" role="radiogroup" aria-label="注册方式">
                {MODES.map(([m, label]) => (
                  <button key={m} role="radio" aria-checked={ov?.signupMode === m} className={ov?.signupMode === m ? 'on' : ''} data-testid={`signup-${m}`}
                    onClick={() => void act(() => admin.setSignupMode(m), `注册方式已改为「${label}」`)}>{label}</button>
                ))}
              </div>
              <p className="adm-meta">{MODES.find(([m]) => m === ov?.signupMode)?.[2]}</p>

              {comOv && (
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: 14, marginTop: 18 }}>
                  <label className="field" style={{ width: 200 }}>
                    <span>新用户注册赠送积分</span>
                    <input type="number" min={0} max={1000000} value={bonusDraft} onChange={(e) => setBonusDraft(e.target.value)} data-testid="admin-signup-bonus" />
                  </label>
                  <button className="btn sm" onClick={() => void act(() => admin.setCommercialSettings({ signupBonusCredits: Number(bonusDraft) }), '已更新新用户赠送积分')}>
                    保存赠送额度
                  </button>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, height: 32, cursor: 'pointer', marginLeft: 12 }}>
                    <input
                      type="checkbox"
                      checked={comOv.allowAgentAccess}
                      onChange={(e) => void act(() => admin.setCommercialSettings({ allowAgentAccess: e.target.checked }), e.target.checked ? '已开放用户 Agent MCP 接入' : '已关闭外部 Agent MCP 直连')}
                    />
                    <span>允许登录用户开启外部 AI Agent（MCP）调用（仍按账户积分扣费）</span>
                  </label>
                </div>
              )}
            </section>

            <section className="adm-sec">
              <div className="adm-head"><h2>邀请链接</h2></div>
              <form className="adm-invite" onSubmit={(e) => {
                e.preventDefault()
                void (async () => {
                  try {
                    const r = await admin.createInvite({ maxUses: inv.maxUses, days: inv.days, note: inv.note.trim() || undefined })
                    setMade({ link: r.link, copied: false })
                    setInv({ ...inv, note: '' })
                    await load()
                  } catch (err) {
                    say(false, (err as Error).message)
                  }
                })()
              }}>
                <label className="field"><span>可用次数</span><input type="number" min={1} max={1000} value={inv.maxUses} onChange={(e) => setInv({ ...inv, maxUses: Number(e.target.value) || 1 })} /></label>
                <label className="field"><span>有效天数</span><input type="number" min={1} max={365} value={inv.days} onChange={(e) => setInv({ ...inv, days: Number(e.target.value) || 7 })} /></label>
                <label className="field grow"><span>备注（只有管理员看得到）</span><input maxLength={120} value={inv.note} onChange={(e) => setInv({ ...inv, note: e.target.value })} placeholder="例如：VIP 客户 / 内测批次 A" /></label>
                <button className="btn primary" type="submit" data-testid="invite-create"><Link2 />生成邀请链接</button>
              </form>
              {made && (
                <div className="adm-made" data-testid="invite-made">
                  <code>{made.link}</code>
                  <button className="btn sm" onClick={() => { void navigator.clipboard?.writeText(made.link).then(() => setMade({ ...made, copied: true })).catch(() => undefined) }}>
                    {made.copied ? <Check /> : <Copy />}{made.copied ? '已复制' : '复制'}
                  </button>
                  <span className="adm-meta">链接只显示这一次，复制后发给对方。</span>
                </div>
              )}
              {invites.length > 0 && (
                <table className="adm-table" data-testid="invite-list">
                  <thead><tr><th>链接</th><th>备注</th><th>已用</th><th>到期</th><th>状态</th><th aria-label="操作" /></tr></thead>
                  <tbody>
                    {invites.map((i) => (
                      <tr key={i.id}>
                        <td className="mono">{i.label}…</td>
                        <td>{i.note ?? <span className="muted">—</span>}</td>
                        <td className="mono">{i.uses} / {i.maxUses}</td>
                        <td>{day(i.expiresAt)}</td>
                        <td><span className={`adm-state ${i.active ? 'on' : 'off'}`}>{i.revoked ? '已撤销' : i.active ? '可用' : i.uses >= i.maxUses ? '已用完' : '已过期'}</span></td>
                        <td className="act">{i.active && <button className="btn xs" onClick={() => void act(() => admin.revokeInvite(i.id), '邀请已撤销')}>撤销</button>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>

            <section className="adm-sec">
              <div className="adm-head">
                <h2>账号{users ? <span className="muted"> · {users.total}</span> : null}</h2>
                <label className="adm-search"><Search aria-hidden="true" /><input placeholder="按邮箱查找" value={q} onChange={(e) => setQ(e.target.value)} aria-label="按邮箱查找账号" data-testid="admin-search" /></label>
              </div>
              {users && (
                <table className="adm-table" data-testid="admin-users">
                  <thead>
                    <tr>
                      <th>邮箱</th>
                      <th>状态</th>
                      {isCommercial && <th>算力积分</th>}
                      <th>存储</th>
                      <th>运行</th>
                      <th>最近登录</th>
                      <th>注册</th>
                      <th aria-label="操作" />
                    </tr>
                  </thead>
                  <tbody>
                    {users.users.map((u) => {
                      const self = me.email === u.email
                      const limit = u.effectiveQuotaMb ? u.effectiveQuotaMb * 1024 * 1024 : 0
                      const bal = balances[u.id] ?? 0
                      return (
                        <tr key={u.id} data-testid="admin-user-row" data-email={u.email}>
                          <td>{u.email}{u.isAdmin && <span className="tag">管理员</span>}{self && <span className="muted">（你）</span>}</td>
                          <td><span className={`adm-state ${u.disabled ? 'off' : 'on'}`}>{u.disabled ? '已停用' : '正常'}</span></td>
                          {isCommercial && (
                            <td className="mono">
                              <strong>{formatCreditAmount(bal)}</strong> 积分
                              <button className="btn xs ghost" style={{ marginLeft: 8 }} onClick={() => setDialog({ kind: 'credits', user: u, currentBalance: bal })} data-testid="admin-credits-btn">
                                <Coins size={12} />调额
                              </button>
                            </td>
                          )}
                          <td className="mono">
                            {bytes(u.usage.bytes)}{limit ? ` / ${bytes(limit)}` : ''}
                            {limit > 0 && <span className="adm-bar-meter" aria-hidden="true"><span style={{ width: `${Math.min(100, (u.usage.bytes / limit) * 100)}%` }} /></span>}
                          </td>
                          <td className="mono">{u.usage.runs}</td>
                          <td>{when(u.lastLogin)}</td>
                          <td>{day(u.createdAt)}</td>
                          <td className="act">
                            <span className="adm-menu-wrap" onClick={(e) => e.stopPropagation()}>
                              <button className="btn xs icon ghost" aria-label={`${u.email} 的操作`} aria-haspopup="menu" aria-expanded={menu === u.id} onClick={() => setMenu(menu === u.id ? null : u.id)} data-testid="admin-user-menu"><Ellipsis /></button>
                              {menu === u.id && (
                                <span className="menu adm-menu" role="menu">
                                  {isCommercial && (
                                    <button role="menuitem" className="menu-item" onClick={() => { setMenu(null); setDialog({ kind: 'credits', user: u, currentBalance: bal }) }} data-testid="admin-credits">
                                      充值 / 扣减积分…
                                    </button>
                                  )}
                                  {!self && <button role="menuitem" className="menu-item" onClick={() => void act(() => admin.setDisabled(u.id, !u.disabled), u.disabled ? `已恢复 ${u.email}` : `已停用 ${u.email}，所有设备已退出登录`)} data-testid="admin-toggle-disabled">{u.disabled ? '恢复账号' : '停用账号'}</button>}
                                  {!self && <button role="menuitem" className="menu-item" onClick={() => { setMenu(null); void admin.resetPassword(u.id).then((r) => setDialog({ kind: 'password', email: u.email, password: r.password })).catch((e) => say(false, (e as Error).message)) }} data-testid="admin-reset">重置密码…</button>}
                                  <button role="menuitem" className="menu-item" onClick={() => { setMenu(null); setDialog({ kind: 'quota', user: u }) }} data-testid="admin-quota">存储上限…</button>
                                  {!(self && u.isAdmin) && <button role="menuitem" className="menu-item" onClick={() => void act(() => admin.setAdmin(u.id, !u.isAdmin), u.isAdmin ? `${u.email} 不再是管理员` : `${u.email} 现在是管理员`)}>{u.isAdmin ? '取消管理员' : '设为管理员'}</button>}
                                  {!self && <><div className="menu-sep" /><button role="menuitem" className="menu-item danger" onClick={() => { setMenu(null); setDialog({ kind: 'delete', user: u }) }} data-testid="admin-delete">删除账号…</button></>}
                                </span>
                              )}
                            </span>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              )}
            </section>
          </>
        )}

        {isCommercial && tab === 'models' && (
          <section className="adm-sec">
            <div className="adm-head">
              <h2>平台模型与上游 API 密钥管理</h2>
              <button className="btn sm" onClick={() => setBatchOpen((v) => !v)} data-testid="admin-batch-models-btn"><FileUp />JSON 批量导入密钥</button>
              <button className="btn sm primary" onClick={() => { setModelForm(blankModelForm()); setTestMsg('') }} data-testid="admin-add-model-btn"><Plus />新增平台模型</button>
            </div>
            <p className="adm-meta" style={{ marginBottom: 16 }}>
              所有上游服务地址与 API 密钥均使用 AES-256-GCM 密封于独立平台库（<code>platform.sqlite</code>），对普通登录用户完全不可见；默认全系按<strong>官方价格 0.1 倍率（100 积分 = ¥1）</strong>配置，生图/视频支持<strong>按次计费</strong>，文本/视觉对话支持<strong>按实际消耗 Token 精确计费</strong>。
            </p>

            {batchOpen && (
              <form onSubmit={(e) => void submitBatchModels(e)} style={{ padding: 16, borderRadius: 10, border: '1px solid var(--line-2)', background: 'var(--surface)', marginBottom: 18, display: 'flex', flexDirection: 'column', gap: 10 }}>
                <strong>批量导入模型与 API 密钥（JSON 数组）</strong>
                <textarea
                  rows={6}
                  style={{ fontFamily: 'var(--mono)', fontSize: 12 }}
                  placeholder={'[\n  { "name": "Seedance 2.0 官方视频", "kind": "video", "adapter": "ark", "endpoint": "https://ark.cn-beijing.volces.com/api/v3", "model": "doubao-seedance-2-0", "apiKey": "sk-...", "creditCost": 30 }\n]'}
                  value={batchJson}
                  onChange={(e) => setBatchJson(e.target.value)}
                  data-testid="admin-batch-models-textarea"
                />
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                  <button type="button" className="btn sm" onClick={() => setBatchOpen(false)}>取消</button>
                  <button type="submit" className="btn sm primary" disabled={!batchJson.trim()} data-testid="admin-batch-models-submit">确认导入</button>
                </div>
              </form>
            )}

            {modelForm && (
              <form onSubmit={(e) => void saveModelForm(e)} style={{ padding: 16, borderRadius: 10, border: '1px solid var(--line-2)', background: 'var(--surface)', marginBottom: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
                <strong>{modelForm.id ? '编辑平台模型' : '新增平台模型'}</strong>
                <div className="adm-grid2">
                  <label className="field"><span>展示名称</span><input required value={modelForm.name} onChange={(e) => setModelForm({ ...modelForm, name: e.target.value })} placeholder="如：旗舰电影生图 Pro" data-testid="adm-m-name" /></label>
                  <label className="field"><span>能力类型</span>
                    <select value={modelForm.kind} onChange={(e) => setModelForm({ ...modelForm, kind: e.target.value as ModelKind })} data-testid="adm-m-kind">
                      {MODEL_KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
                    </select>
                  </label>
                  <label className="field"><span>适配器协议</span>
                    <select value={modelForm.adapter} onChange={(e) => setModelForm({ ...modelForm, adapter: e.target.value as AdapterId })} data-testid="adm-m-adapter">
                      {ADAPTERS.map((a) => <option key={a} value={a}>{ADAPTER_LABEL[a]} ({a})</option>)}
                    </select>
                  </label>
                  <label className="field"><span>上游模型标识（Model ID）</span><input required value={modelForm.model} onChange={(e) => setModelForm({ ...modelForm, model: e.target.value })} placeholder="如：gpt-image-1 / doubao-seedance-2-0" data-testid="adm-m-model" /></label>
                  <label className="field"><span>上游网关 Endpoint</span><input value={modelForm.endpoint} onChange={(e) => setModelForm({ ...modelForm, endpoint: e.target.value })} placeholder="https://api.openai.com/v1" data-testid="adm-m-endpoint" /></label>
                  <label className="field"><span>上游 API Key{modelForm.id ? '（留空保持原密钥不变）' : ''}</span><input type="password" value={modelForm.apiKey} onChange={(e) => setModelForm({ ...modelForm, apiKey: e.target.value })} placeholder="sk-..." data-testid="adm-m-key" /></label>
                  <label className="field"><span>计费模式</span>
                    <select value={modelForm.billingMode} onChange={(e) => setModelForm({ ...modelForm, billingMode: e.target.value as BillingMode })}>
                      <option value="per_call">按次计费（生图 / 视频 / 语音）</option>
                      <option value="per_token">按 Token 计费（LLM / VLM 对话）</option>
                    </select>
                  </label>
                  {modelForm.billingMode === 'per_token' ? (
                    <>
                      <label className="field"><span>输入单价（积分 / 百万 Token）</span><input type="number" step="0.01" min={0} max={1000000} value={modelForm.inputCreditPerM} onChange={(e) => setModelForm({ ...modelForm, inputCreditPerM: Number(e.target.value) })} /></label>
                      <label className="field"><span>输出单价（积分 / 百万 Token）</span><input type="number" step="0.01" min={0} max={1000000} value={modelForm.outputCreditPerM} onChange={(e) => setModelForm({ ...modelForm, outputCreditPerM: Number(e.target.value) })} /></label>
                    </>
                  ) : (
                    <label className="field"><span>单次调用算力积分定价</span><input type="number" step="0.01" min={0} max={100000} value={modelForm.creditCost} onChange={(e) => setModelForm({ ...modelForm, creditCost: Number(e.target.value) })} data-testid="adm-m-credits" /></label>
                  )}
                  <label className="field"><span>上架状态</span>
                    <select value={modelForm.enabled ? '1' : '0'} onChange={(e) => setModelForm({ ...modelForm, enabled: e.target.value === '1' })}>
                      <option value="1">已上架（用户可见可用）</option>
                      <option value="0">已下架（暂停调用）</option>
                    </select>
                  </label>
                </div>
                <label className="field">
                  <span>默认透传参数 JSON（可选，以下划线开头的内部字段如 <code>_imageRefs</code> 不会向普通用户暴露）</span>
                  <textarea rows={2} style={{ fontFamily: 'var(--mono)', fontSize: 12 }} value={modelForm.defaultsText} onChange={(e) => setModelForm({ ...modelForm, defaultsText: e.target.value })} />
                </label>
                {testMsg && <div className="adm-meta" style={{ margin: 0 }}>{testMsg}</div>}
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => {
                      setTestMsg('正在测试上游连通性…')
                      void admin.testModel({ adapter: modelForm.adapter, endpoint: modelForm.endpoint, apiKey: modelForm.apiKey || undefined, modelId: modelForm.id })
                        .then((r) => setTestMsg(`${r.status === 'ok' ? '✓ 连通正常：' : '× 失败：'}${r.message}`))
                        .catch((er) => setTestMsg(`× ${(er as Error).message}`))
                    }}
                  >
                    <PlugZap />测试连接
                  </button>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button type="button" className="btn sm" onClick={() => setModelForm(null)}>取消</button>
                    <button type="submit" className="btn sm primary" data-testid="adm-m-save">保存平台模型</button>
                  </div>
                </div>
              </form>
            )}

            <table className="adm-table" data-testid="admin-models-table">
              <thead><tr><th>名称</th><th>类型</th><th>协议 / 模型</th><th>算力定价</th><th>密钥</th><th>状态</th><th aria-label="操作" /></tr></thead>
              <tbody>
                {models.map((m) => (
                  <tr key={m.id}>
                    <td><strong>{m.name}</strong><div className="muted" style={{ fontSize: 11.5 }}>{m.endpoint || '默认地址'}</div></td>
                    <td>{KIND_LABEL[m.kind]}</td>
                    <td className="mono">{ADAPTER_LABEL[m.adapter]} · {m.model}</td>
                    <td className="mono">
                      {m.billingMode === 'per_token' ? (
                        <><strong>{formatCreditAmount(m.inputCreditPerM ?? 0)} / {formatCreditAmount(m.outputCreditPerM ?? 0)}</strong> 积分/M</>
                      ) : (
                        <><strong>{formatCreditAmount(m.creditCost)}</strong> 积分/次</>
                      )}
                    </td>
                    <td><span className={`tag${m.hasKey ? ' ok' : ''}`}>{m.hasKey ? '已加密保存' : '未设密钥'}</span></td>
                    <td><span className={`adm-state ${m.enabled ? 'on' : 'off'}`}>{m.enabled ? '已上架' : '已下架'}</span></td>
                    <td className="act">
                      <button
                        className="btn xs ghost"
                        onClick={() => void act(() => admin.updateModel(m.id, { enabled: !m.enabled }), m.enabled ? '已下架模型' : '已重新上架模型')}
                      >
                        {m.enabled ? '下架' : '上架'}
                      </button>
                      <button
                        className="btn xs ghost icon"
                        title="编辑"
                        onClick={() => setModelForm({
                          id: m.id,
                          name: m.name,
                          kind: m.kind,
                          adapter: m.adapter,
                          endpoint: m.endpoint,
                          model: m.model,
                          apiKey: '',
                          billingMode: m.billingMode === 'per_token' ? 'per_token' : 'per_call',
                          creditCost: m.creditCost,
                          inputCreditPerM: m.inputCreditPerM ?? 0,
                          outputCreditPerM: m.outputCreditPerM ?? 0,
                          enabled: m.enabled,
                          defaultsText: JSON.stringify(m.defaults ?? {}, null, 2),
                        })}
                      >
                        <Pencil />
                      </button>
                      <button
                        className="btn xs ghost icon"
                        title="删除"
                        onClick={() => { if (confirm(`确定删除平台模型「${m.name}」吗？`)) void act(() => admin.deleteModel(m.id), '已删除平台模型') }}
                      >
                        <Trash />
                      </button>
                    </td>
                  </tr>
                ))}
                {models.length === 0 && <tr><td colSpan={7} className="muted" style={{ textAlign: 'center', padding: 24 }}>尚未配置平台模型，点击右上角「新增平台模型」或「JSON 批量导入密钥」开始</td></tr>}
              </tbody>
            </table>
          </section>
        )}

        {isCommercial && tab === 'plugins' && (
          <section className="adm-sec" data-testid="adm-plugins-sec">
            <div className="adm-head">
              <h2>第三方协议插件与远端 ComfyUI 工作流插件</h2>
              <input
                ref={pluginInputRef}
                type="file"
                accept=".json,.zip,application/json,application/zip"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  e.target.value = ''
                  if (f) void act(() => admin.uploadPlugin(f), `已导入平台插件「${f.name}」`)
                }}
              />
              <button className="btn sm primary" onClick={() => pluginInputRef.current?.click()} data-testid="adm-upload-plugin"><FileUp />上传插件 / ComfyUI API 工作流 (.json / .zip)</button>
            </div>
            <p className="adm-meta">管理员可导入自定义服务商 HTTP 协议插件或远端算力集群 ComfyUI API 工作流，并一键生成按积分扣费的平台模型供所有用户使用（上游网关地址与密钥对用户完全隐藏）。</p>
            <div style={{ display: 'flex', gap: 8, marginBottom: 16, flexWrap: 'wrap' }}>
              <input
                style={{ flex: '1 1 280px' }}
                placeholder="GitHub 插件或工作流链接，如 https://github.com/owner/repo 或 github:owner/repo#path:/..."
                value={pluginUrl}
                onChange={(e) => setPluginUrl(e.target.value)}
                data-testid="adm-plugin-url"
              />
              <button
                className="btn sm"
                disabled={!pluginUrl.trim()}
                onClick={() => void act(() => admin.importPluginUrl(pluginUrl.trim()), '已从 GitHub 导入平台插件').then(() => setPluginUrl(''))}
                data-testid="adm-plugin-url-btn"
              >
                GitHub 导入
              </button>
            </div>
            <table className="adm-table" data-testid="adm-plugins-table">
              <thead><tr><th>插件名称</th><th>标识 ID</th><th>类型</th><th>来源</th><th aria-label="操作" /></tr></thead>
              <tbody>
                {plugins.map((p) => (
                  <tr key={p.id}>
                    <td><strong>{p.name}</strong><div className="muted" style={{ fontSize: 11.5 }}>{p.description}</div></td>
                    <td className="mono">{p.id}</td>
                    <td>{KIND_LABEL[p.modelKind]} · {p.pluginKind === 'comfy-workflow' ? 'ComfyUI 工作流' : 'HTTP 协议'}</td>
                    <td><span className="tag ok">{p.source === 'platform' ? '管理员上传' : '系统内置'}</span></td>
                    <td className="act">
                      <button
                        className="btn xs"
                        onClick={() => void act(() => admin.createModelFromPlugin(p.id), `已由插件「${p.name}」生成平台计费模型，可在「平台模型与密钥」中填写密钥与积分定价`).then(() => setTab('models'))}
                        data-testid={`adm-plugin-create-model-${p.id}`}
                      >
                        <Plus size={12} />上架为计费模型
                      </button>
                      {p.source === 'platform' && (
                        <button className="btn xs ghost icon" onClick={() => void act(() => admin.deletePlugin(p.id), '已移除平台插件')} title="移除"><Trash /></button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}

        {isCommercial && tab === 'codes' && (
          <section className="adm-sec">
            <div className="adm-head"><h2>充值卡密 / 兑换码管理</h2></div>
            <form
              className="adm-invite"
              onSubmit={(e) => {
                e.preventDefault()
                void (async () => {
                  try {
                    const res = await admin.createRedeemCodes({
                      count: codeForm.count,
                      credits: codeForm.credits,
                      maxUses: codeForm.maxUses,
                      days: codeForm.days,
                      note: codeForm.note.trim() || undefined,
                    })
                    setGeneratedCodes({ list: res.codes, copied: false })
                    setCodeForm({ ...codeForm, note: '' })
                    say(true, `已生成 ${res.codes.length} 枚充值兑换码`)
                    await load()
                  } catch (er) {
                    say(false, (er as Error).message)
                  }
                })()
              }}
            >
              <label className="field"><span>生成数量</span><input type="number" min={1} max={100} value={codeForm.count} onChange={(e) => setCodeForm({ ...codeForm, count: Number(e.target.value) || 1 })} data-testid="adm-code-count" /></label>
              <label className="field"><span>每张面额（积分）</span><input type="number" min={1} max={1000000} value={codeForm.credits} onChange={(e) => setCodeForm({ ...codeForm, credits: Number(e.target.value) || 100 })} data-testid="adm-code-credits" /></label>
              <label className="field"><span>每张可兑人数</span><input type="number" min={1} max={10000} value={codeForm.maxUses} onChange={(e) => setCodeForm({ ...codeForm, maxUses: Number(e.target.value) || 1 })} /></label>
              <label className="field"><span>有效天数</span><input type="number" min={1} max={3650} value={codeForm.days} onChange={(e) => setCodeForm({ ...codeForm, days: Number(e.target.value) || 90 })} /></label>
              <label className="field grow"><span>批次备注</span><input value={codeForm.note} onChange={(e) => setCodeForm({ ...codeForm, note: e.target.value })} placeholder="如：月度会员卡 / 活动发放" /></label>
              <button className="btn primary" type="submit" data-testid="adm-code-generate"><Ticket />批量生成卡密</button>
            </form>

            {generatedCodes && (
              <div className="adm-made" data-testid="adm-codes-made">
                <pre style={{ flex: '1 1 100%', margin: 0, fontFamily: 'var(--mono)', fontSize: 12.5, maxHeight: 160, overflowY: 'auto' }}>{generatedCodes.list.join('\n')}</pre>
                <button
                  className="btn sm"
                  onClick={() => void navigator.clipboard?.writeText(generatedCodes.list.join('\n')).then(() => setGeneratedCodes({ ...generatedCodes, copied: true }))}
                >
                  {generatedCodes.copied ? <Check /> : <Copy />}{generatedCodes.copied ? '已全部复制' : '一键复制全部卡密'}
                </button>
                <span className="adm-meta">出于安全保护，服务端仅保存卡密的 SHA-256 哈希，明文卡密只在此展示一次，请立即复制保存。</span>
              </div>
            )}

            <table className="adm-table" data-testid="adm-codes-table">
              <thead><tr><th>卡密前缀</th><th>积分面额</th><th>已核销</th><th>备注</th><th>到期日</th><th>状态</th><th aria-label="操作" /></tr></thead>
              <tbody>
                {codes.map((c) => (
                  <tr key={c.id}>
                    <td className="mono">{c.label}</td>
                    <td className="mono"><strong>+{c.credits}</strong></td>
                    <td className="mono">{c.uses} / {c.maxUses}</td>
                    <td>{c.note ?? '—'}</td>
                    <td>{day(c.expiresAt)}</td>
                    <td><span className={`adm-state ${c.active ? 'on' : 'off'}`}>{c.revoked ? '已作废' : c.active ? '可兑换' : c.uses >= c.maxUses ? '已兑完' : '已过期'}</span></td>
                    <td className="act">
                      {c.active && <button className="btn xs" onClick={() => void act(() => admin.revokeRedeemCode(c.id), '已作废该兑换码')}>作废</button>}
                    </td>
                  </tr>
                ))}
                {codes.length === 0 && <tr><td colSpan={7} className="muted" style={{ textAlign: 'center', padding: 24 }}>暂无充值兑换码记录</td></tr>}
              </tbody>
            </table>
          </section>
        )}

        {isCommercial && tab === 'packs' && (
          <section className="adm-sec">
            <div className="adm-head">
              <h2>平台预置素材包（全站用户共享）</h2>
              <input
                ref={packInputRef}
                type="file"
                accept=".hzpack,.zip,.json,application/zip,application/json"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  e.target.value = ''
                  if (f) void act(() => admin.uploadPack(f), `已上架平台预置素材包「${f.name}」`)
                }}
              />
              <button className="btn sm primary" onClick={() => packInputRef.current?.click()} data-testid="adm-upload-pack"><FileUp />上传预置素材包 (.hzpack)</button>
            </div>
            <p className="adm-meta">上传后的素材包会自动出现在全平台所有用户的「生图工作台」「视频工作台」与「无限画布左侧素材包栏」中（可在桌面端先打包导出 <code>.hzpack</code> 再上传至此）。</p>
            <table className="adm-table">
              <thead><tr><th>素材包名称</th><th>标识 ID</th><th>来源</th><th>包含内容</th><th aria-label="操作" /></tr></thead>
              <tbody>
                {packs.map((p) => (
                  <tr key={p.id}>
                    <td><strong>{p.name}</strong><div className="muted" style={{ fontSize: 11.5 }}>{p.description}</div></td>
                    <td className="mono">{p.id}</td>
                    <td><span className="tag ok">{p.source === 'platform' ? '管理员上传' : '系统内置'}</span></td>
                    <td>角色/主体 {p.counts.subjects} · 媒体 {p.counts.assets} · 提示词 {p.counts.prompts}</td>
                    <td className="act">
                      {p.source === 'platform' && (
                        <button className="btn xs ghost icon" onClick={() => void act(() => admin.deletePack(p.id), '已移除预置素材包')} title="移除"><Trash /></button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}

        {isCommercial && tab === 'skills' && (
          <section className="adm-sec">
            <div className="adm-head">
              <h2>平台预置 Skill（全站导演 / 反推 / 提示词优化共享）</h2>
              <input
                ref={skillZipRef}
                type="file"
                accept=".zip,application/zip"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  e.target.value = ''
                  if (f) void act(() => admin.importSkillZip(f, skillKind || undefined), '已导入预置 Skill 压缩包')
                }}
              />
              <button className="btn sm" onClick={() => skillZipRef.current?.click()}><FileUp />上传 Skill (.zip)</button>
            </div>

            <div style={{ display: 'flex', gap: 8, marginBottom: 14, flexWrap: 'wrap' }}>
              <input
                style={{ flex: '1 1 280px' }}
                placeholder="从 GitHub 仓库链接导入预置 Skill，如 https://github.com/owner/repo"
                value={skillUrl}
                onChange={(e) => setSkillUrl(e.target.value)}
              />
              <select value={skillKind} onChange={(e) => setSkillKind(e.target.value as SkillKind | '')}>
                <option value="">自动识别用途</option>
                <option value="director">导演分镜</option>
                <option value="image-reverse">图片反推</option>
                <option value="prompt">提示词优化</option>
              </select>
              <button
                className="btn sm primary"
                disabled={!skillUrl.trim()}
                onClick={() => void act(() => admin.importSkillUrl(skillUrl.trim(), skillKind || undefined), '已从 GitHub 导入预置 Skill').then(() => setSkillUrl(''))}
              >
                GitHub 导入
              </button>
            </div>

            <details style={{ marginBottom: 16 }}>
              <summary style={{ cursor: 'pointer', fontSize: 13, fontWeight: 500 }}>直接粘贴 SKILL.md 文本新建预置 Skill</summary>
              <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <textarea
                  rows={5}
                  style={{ fontFamily: 'var(--mono)', fontSize: 12 }}
                  placeholder={'---\nname: studio-film-prompt\ndescription: 官方电影感提示词规范\n---\n编写提示词指令正文...'}
                  value={skillMd}
                  onChange={(e) => setSkillMd(e.target.value)}
                  data-testid="adm-skill-md"
                />
                <div>
                  <button
                    className="btn sm primary"
                    disabled={!skillMd.trim()}
                    onClick={() => void act(() => admin.importSkill(skillMd, skillKind || undefined), '已保存预置 Skill').then(() => setSkillMd(''))}
                    data-testid="adm-skill-save"
                  >
                    保存预置 Skill
                  </button>
                </div>
              </div>
            </details>

            <table className="adm-table">
              <thead><tr><th>名称</th><th>标识</th><th>用途</th><th>来源</th><th aria-label="操作" /></tr></thead>
              <tbody>
                {skills.map((s) => (
                  <tr key={s.name}>
                    <td><strong>{s.label}</strong><div className="muted" style={{ fontSize: 11.5 }}>{s.description}</div></td>
                    <td className="mono">{s.name}</td>
                    <td>
                      {s.source === 'platform' ? (
                        <select
                          value={s.kind ?? ''}
                          onChange={(e) => {
                            const k = e.target.value as SkillKind
                            if (k) void act(() => admin.setSkillKind(s.name, k), '已修改预置 Skill 用途')
                          }}
                        >
                          <option value="director">导演分镜</option>
                          <option value="image-reverse">图片反推</option>
                          <option value="prompt">提示词优化</option>
                        </select>
                      ) : (
                        s.kind ?? '—'
                      )}
                    </td>
                    <td><span className="tag ok">{s.source === 'platform' ? '管理员预置' : '系统内置'}</span></td>
                    <td className="act">
                      {s.source === 'platform' && (
                        <button className="btn xs ghost icon" onClick={() => void act(() => admin.deleteSkill(s.name), '已删除预置 Skill')} title="删除"><Trash /></button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}
      </main>

      {dialog && (
        <AdminDialog
          dialog={dialog}
          onClose={() => setDialog(null)}
          onDone={(text) => { setDialog(null); say(true, text); void load() }}
          onError={(text) => say(false, text)}
        />
      )}
    </div>
  )
}

function AdminDialog({ dialog, onClose, onDone, onError }: { dialog: NonNullable<Dialog>; onClose: () => void; onDone: (text: string) => void; onError: (text: string) => void }) {
  const [quota, setQuota] = useState(dialog.kind === 'quota' && dialog.user.quotaMb ? String(dialog.user.quotaMb) : '')
  const [creditDelta, setCreditDelta] = useState('100')
  const [creditNote, setCreditNote] = useState('')
  const [typed, setTyped] = useState('')
  const [copied, setCopied] = useState(false)
  const first = useRef<HTMLInputElement | HTMLButtonElement>(null)
  useEffect(() => { first.current?.focus() }, [])
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])

  return (
    <div className="modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal confirm" role="dialog" aria-label="账号操作" data-testid="admin-dialog">
        <div className="modal-head">
          <h2>
            {dialog.kind === 'password' ? '新的临时密码' : dialog.kind === 'quota' ? '存储上限' : dialog.kind === 'credits' ? '调整算力积分' : '删除账号'}
          </h2>
          <button className="btn icon ghost" onClick={onClose} aria-label="关闭"><X /></button>
        </div>
        <div className="pane">
          {dialog.kind === 'password' && (
            <>
              <p className="muted">{dialog.email} 的密码已重置，所有设备已退出登录。把下面的临时密码告诉对方，并请对方登录后在「设置 → 账号」里修改。它只显示这一次。</p>
              <div className="adm-made">
                <code data-testid="admin-temp-password">{dialog.password}</code>
                <button ref={first as React.RefObject<HTMLButtonElement>} className="btn sm" onClick={() => { void navigator.clipboard?.writeText(dialog.password).then(() => setCopied(true)).catch(() => undefined) }}>
                  {copied ? <Check /> : <Copy />}{copied ? '已复制' : '复制'}
                </button>
              </div>
            </>
          )}
          {dialog.kind === 'quota' && (
            <label className="field">
              <span>{dialog.user.email} 最多可以存放的素材与生成结果（MB）。留空使用默认值。</span>
              <input ref={first as React.RefObject<HTMLInputElement>} type="number" min={1} value={quota} onChange={(e) => setQuota(e.target.value)} placeholder="默认" data-testid="admin-quota-input" />
            </label>
          )}
          {dialog.kind === 'credits' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <p className="muted" style={{ margin: 0 }}>账号 <strong>{dialog.user.email}</strong> 当前积分余额：<strong>{dialog.currentBalance}</strong></p>
              <label className="field">
                <span>积分增减值（正数为充值，负数为扣减）</span>
                <input ref={first as React.RefObject<HTMLInputElement>} type="number" value={creditDelta} onChange={(e) => setCreditDelta(e.target.value)} data-testid="admin-credits-delta" />
              </label>
              <label className="field">
                <span>账单备注（可选）</span>
                <input value={creditNote} onChange={(e) => setCreditNote(e.target.value)} placeholder="如：企业合同充值 / 补偿退回" data-testid="admin-credits-note" />
              </label>
            </div>
          )}
          {dialog.kind === 'delete' && (
            <>
              <p className="muted">会永久删除 {dialog.user.email} 的账号和全部画布、素材、生成记录与备份，无法恢复。</p>
              <label className="field"><span>输入对方的邮箱以确认</span><input ref={first as React.RefObject<HTMLInputElement>} value={typed} onChange={(e) => setTyped(e.target.value)} data-testid="admin-delete-confirm" /></label>
            </>
          )}
        </div>
        <div className="foot">
          {dialog.kind === 'password' && <button className="btn primary" onClick={onClose}>完成</button>}
          {dialog.kind === 'quota' && (
            <>
              <button className="btn" onClick={onClose}>取消</button>
              <button className="btn primary" data-testid="admin-quota-save" onClick={() => {
                const mb = quota.trim() === '' ? null : Number(quota)
                void admin.setQuota(dialog.user.id, mb).then(() => onDone(mb === null ? '已改回默认存储上限' : `存储上限已设为 ${mb} MB`)).catch((e) => onError((e as Error).message))
              }}>保存</button>
            </>
          )}
          {dialog.kind === 'credits' && (
            <>
              <button className="btn" onClick={onClose}>取消</button>
              <button className="btn primary" data-testid="admin-credits-save" onClick={() => {
                const delta = Number(creditDelta)
                void admin.adjustUserCredits(dialog.user.id, delta, creditNote.trim() || undefined)
                  .then((r) => onDone(`已调整积分，${dialog.user.email} 最新余额 ${r.balance} 积分`))
                  .catch((e) => onError((e as Error).message))
              }}>确认调整</button>
            </>
          )}
          {dialog.kind === 'delete' && (
            <>
              <button className="btn" onClick={onClose}>取消</button>
              <button className="btn danger" disabled={typed.trim().toLowerCase() !== dialog.user.email} data-testid="admin-delete-go"
                onClick={() => { void admin.remove(dialog.user.id).then(() => onDone(`已删除 ${dialog.user.email}`)).catch((e) => onError((e as Error).message)) }}>永久删除</button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
