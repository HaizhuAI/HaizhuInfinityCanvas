/**
 * Review mode (rc.22): every result a node has made, in a grid, tagged 好 / 待定 / 不要. A tag
 * belongs to the result itself — its file, or its text — so it follows the result from version to
 * version and survives picking one of several.
 */
import type { PortValue } from './exec'

export const RESULT_TAGS = ['good', 'maybe', 'reject'] as const
export type ResultTag = (typeof RESULT_TAGS)[number]
export const RESULT_TAG_LABEL: Record<ResultTag, string> = { good: '好', maybe: '待定', reject: '不要' }
/** number keys in review mode */
export const RESULT_TAG_KEY: Record<ResultTag, string> = { good: '1', maybe: '2', reject: '3' }
export const isResultTag = (v: unknown): v is ResultTag => (RESULT_TAGS as readonly unknown[]).includes(v)

/** cyrb53: a small, stable string hash (same in the browser and on the server) */
function hash53(s: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 2654435761)
    h2 = Math.imul(h2 ^ c, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

/** what a tag is stored under: the file for media, a hash of the content otherwise */
export function resultKey(v: PortValue): string {
  if ('assetId' in v) return `a:${v.assetId}`
  if (v.type === 'text') return `t:${hash53(v.text)}`
  return `s:${hash53(JSON.stringify({ title: v.title, shots: v.shots }))}`
}

/** a result key is short and plain (it comes from the client) */
export const isResultKey = (v: unknown): v is string => typeof v === 'string' && /^[ats]:[\w-]{1,80}$/.test(v)
