import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, Coins, RefreshCw, Sparkles, Ticket, X } from 'lucide-react'
import { formatCreditAmount } from '@hzc/core'
import { api, type WalletInfo } from './api'
import { enterOverlay } from './motion'
import { useEscape } from './Overlays'
import { useStore } from './store'

const KIND_LABEL: Record<string, string> = {
  signup_bonus: '注册赠送',
  admin_adjust: '后台调额',
  redeem_code: '卡密兑换',
  run_hold: '创作消耗',
  run_refund: '未成功自动退回',
  payment_webhook: '在线充值',
}

export function WalletModal() {
  const open = useStore((s) => s.walletOpen)
  const close = () => useStore.getState().setWalletOpen(false)
  const showToast = useStore((s) => s.showToast)
  const backRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const [wallet, setWallet] = useState<WalletInfo | null>(null)
  const [loading, setLoading] = useState(false)
  const [code, setCode] = useState('')
  const [redeeming, setRedeeming] = useState(false)
  const [err, setErr] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const w = await api.wallet()
      setWallet(w)
      useStore.setState({ creditBalance: w.balance })
    } catch (e) {
      setErr((e as Error).message.replace(/^\d{3}\s+/, ''))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!open) return
    setErr('')
    enterOverlay(panelRef.current, backRef.current)
    void load()
  }, [open, load])

  useEscape(close, open)
  if (!open) return null

  async function onRedeem(e: React.FormEvent) {
    e.preventDefault()
    if (!code.trim() || redeeming) return
    setRedeeming(true)
    setErr('')
    try {
      const res = await api.redeemCode(code.trim())
      setCode('')
      useStore.setState({ creditBalance: res.balance })
      showToast(`兑换成功：+${res.creditsAdded} 积分，当前可用 ${res.balance} 积分`)
      await load()
    } catch (er) {
      setErr((er as Error).message.replace(/^\d{3}\s+/, ''))
    } finally {
      setRedeeming(false)
    }
  }

  return (
    <div className="modal-back" ref={backRef} onMouseDown={(e) => { if (e.target === e.currentTarget) close() }}>
      <div className="modal" style={{ width: 'min(560px, 94vw)' }} ref={panelRef} role="dialog" aria-label="算力积分钱包" data-testid="wallet-modal">
        <div className="modal-head">
          <h2 style={{ display: 'flex', alignItems: 'center', gap: 8 }}><Coins size={18} />算力积分钱包</h2>
          <div style={{ display: 'flex', gap: 6 }}>
            <button className="btn icon ghost sm" onClick={() => void load()} aria-label="刷新余额" title="刷新"><RefreshCw /></button>
            <button className="btn icon ghost" onClick={close} aria-label="关闭"><X /></button>
          </div>
        </div>

        <div className="pane" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10 }}>
            <div style={{ padding: '12px 14px', borderRadius: 10, background: 'var(--surface-2)', border: '1px solid var(--line)' }}>
              <div className="muted" style={{ fontSize: 12 }}>当前可用积分（100积分=¥1）</div>
              <div style={{ fontSize: 24, fontWeight: 700, marginTop: 4, color: 'var(--accent)' }} data-testid="wallet-balance">
                {wallet ? formatCreditAmount(wallet.balance) : '—'}
              </div>
            </div>
            <div style={{ padding: '12px 14px', borderRadius: 10, background: 'var(--surface-2)', border: '1px solid var(--line)' }}>
              <div className="muted" style={{ fontSize: 12 }}>累计获得</div>
              <div style={{ fontSize: 18, fontWeight: 600, marginTop: 6 }}>{wallet ? formatCreditAmount(wallet.totalRecharged) : '—'}</div>
            </div>
            <div style={{ padding: '12px 14px', borderRadius: 10, background: 'var(--surface-2)', border: '1px solid var(--line)' }}>
              <div className="muted" style={{ fontSize: 12 }}>累计消耗</div>
              <div style={{ fontSize: 18, fontWeight: 600, marginTop: 6 }}>{wallet ? formatCreditAmount(wallet.totalSpent) : '—'}</div>
            </div>
          </div>

          <form onSubmit={(e) => void onRedeem(e)} style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}>
            <label className="field" style={{ flex: 1, margin: 0 }}>
              <span><Ticket size={13} style={{ verticalAlign: '-2px', marginRight: 4 }} />使用充值兑换码（卡密）</span>
              <input
                placeholder="输入如 HZC-XXXX-XXXX-XXXX"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                data-testid="redeem-code-input"
              />
            </label>
            <button className="btn primary" type="submit" disabled={!code.trim() || redeeming} data-testid="redeem-code-submit">
              <Check />{redeeming ? '核销中…' : '立即兑换'}
            </button>
          </form>

          {err && <div className="err" data-testid="wallet-error">{err}</div>}

          <div className="hint" style={{ margin: 0 }}>
            <Sparkles aria-hidden="true" />
            <span>全系模型按<strong>官方价格 0.1 倍率</strong>计费：生图/视频按次扣费（失败或取消<strong>自动全额退回</strong>），文本/视觉对话按实际消耗 Token 精确结算。</span>
          </div>

          <div>
            <div className="muted" style={{ fontSize: 12, marginBottom: 8 }}>最近积分明细</div>
            <div style={{ maxHeight: 240, overflowY: 'auto', border: '1px solid var(--line)', borderRadius: 8 }}>
              {loading && !wallet ? (
                <div className="muted" style={{ padding: 16, textAlign: 'center' }}>加载中…</div>
              ) : !wallet?.ledger.length ? (
                <div className="muted" style={{ padding: 16, textAlign: 'center' }}>暂无积分变动记录</div>
              ) : (
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
                  <tbody>
                    {wallet.ledger.map((item) => (
                      <tr key={item.id} style={{ borderBottom: '1px solid var(--line)' }}>
                        <td style={{ padding: '8px 10px' }}>
                          <div style={{ fontWeight: 500 }}>{KIND_LABEL[item.kind] ?? item.kind}</div>
                          {item.note && <div className="muted" style={{ fontSize: 11.5 }}>{item.note}</div>}
                        </td>
                        <td style={{ padding: '8px 10px', textAlign: 'right', fontFamily: 'var(--mono)', fontWeight: 600, color: item.delta > 0 ? '#22c55e' : 'var(--fg)' }}>
                          {item.delta > 0 ? `+${formatCreditAmount(item.delta)}` : formatCreditAmount(item.delta)}
                        </td>
                        <td className="muted" style={{ padding: '8px 10px', textAlign: 'right', fontSize: 11.5 }}>
                          余 {formatCreditAmount(item.balanceAfter)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
