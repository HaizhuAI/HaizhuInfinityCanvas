/** money as people read it: ¥0.6, $1.25, EUR 3 (short decimals, no trailing zeros) */
export const formatMoney = (n: number, cur: string) => `${cur === 'CNY' ? '¥' : cur === 'USD' ? '$' : cur + ' '}${n.toFixed(n < 1 ? 3 : 2).replace(/0+$/, '').replace(/\.$/, '')}`
