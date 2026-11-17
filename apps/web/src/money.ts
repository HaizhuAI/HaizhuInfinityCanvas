/** money or platform credits as people read them: ¥0.6, $1.25, EUR 3, 15 积分 (short decimals, no trailing zeros) */
export const formatMoney = (n: number, cur: string) => {
  if (cur === 'CREDITS' || cur === 'PTS') return `${Math.round(n * 100) / 100} 积分`
  return `${cur === 'CNY' ? '¥' : cur === 'USD' ? '$' : cur + ' '}${n.toFixed(n < 1 ? 3 : 2).replace(/0+$/, '').replace(/\.$/, '')}`
}
