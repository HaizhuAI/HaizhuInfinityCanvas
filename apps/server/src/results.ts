import { readFileSync } from 'node:fs'
import { groupMembers, isGroup, isResultTag, resultKey, storyboardToText, type GraphNode, type NodeOutputs, type PortValue, type ResultTag } from '@hzc/core'
import { MIME_EXT, type AssetStore } from './assets'
import type { Store } from './db'
import type { ZipInput } from './zip'

/**
 * 下载所选结果 (rc.23, the idea from BeefTV's 批量下载素材): the current results of some nodes as one
 * ZIP. Files are numbered in reading order — rows from top to bottom (a node within 48 px of a row's
 * top belongs to that row), then left to right — so "03_" is the third thing you see on the canvas.
 * Names say which node (and batch entry) a file came from; `清单.csv` lists every file with its
 * node, entry and review tag. With `tags`, only results tagged that way are included.
 */

const ROW_BAND = 48
const NAME_PART = 60
/** at most this many files in one download */
export const MAX_RESULT_FILES = 2000

/** nodes in reading order: rows (anchored to their topmost node), then left to right */
export function readingOrder<N extends Pick<GraphNode, 'id' | 'position'>>(nodes: N[]): N[] {
  const byY = [...nodes].sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x)
  const rows: N[][] = []
  for (const n of byY) {
    const row = rows.at(-1)
    if (row && n.position.y - row[0]!.position.y <= ROW_BAND) row.push(n)
    else rows.push([n])
  }
  return rows.flatMap((r) => r.sort((a, b) => a.position.x - b.position.x || a.id.localeCompare(b.id)))
}

/** a file-name part: no path or control characters, no Windows device names, not too long */
export function safeName(v: string, fallback: string): string {
  const s = v.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').replace(/_+/g, '_').trim()
    .slice(0, NAME_PART).replace(/^[_. ]+|[_. ]+$/g, '')
  if (!s) return fallback
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(s) ? `_${s}` : s
}

interface Item { node: GraphNode; v: PortValue; ext: string; data: () => Buffer; size: number }

export interface ResultsZipPlan {
  files: number
  size: number
  entries(): Generator<ZipInput>
}

/**
 * What the ZIP would hold. `nodeIds` may include group frames (their members are taken); none means
 * every node with a result. Returns undefined when the canvas does not exist.
 */
export function planResultsZip(store: Store, assets: AssetStore, projectId: string, opts: { nodeIds?: string[]; tags?: ResultTag[] } = {}): ResultsZipPlan | undefined {
  const p = store.getProject(projectId)
  if (!p) return undefined
  const all = p.graph.nodes
  let picked: GraphNode[]
  if (opts.nodeIds?.length) {
    const want = new Set(opts.nodeIds)
    const ids = new Set<string>()
    for (const n of all) {
      if (!want.has(n.id)) continue
      if (isGroup(n) && n.data.size) for (const m of groupMembers({ position: n.position, size: n.data.size }, all)) ids.add(m.id)
      else if (!isGroup(n)) ids.add(n.id)
    }
    picked = all.filter((n) => ids.has(n.id))
  } else picked = all.filter((n) => !isGroup(n))
  const tags = opts.tags?.filter(isResultTag)

  const items: Item[] = []
  for (const node of readingOrder(picked)) {
    const tagOf = tags?.length ? store.listResultTags(projectId, node.id) : undefined
    let vals: PortValue[] = []
    if ((node.type === 'image' || node.type === 'video' || node.type === 'audio') && node.data.assetId && node.data.mime) {
      vals = [{ type: node.type, assetId: node.data.assetId, mime: node.data.mime }]
    } else if (node.type === 'text') {
      // a script or a note: its own text
      vals = node.data.text?.trim() ? [{ type: 'text', text: node.data.text }] : []
    } else if (node.type === 'batch') {
      vals = [] // a batch's own entries are its inputs; the results are on the nodes it feeds
    } else {
      const out = store.getNodeOutput(projectId, node.id)?.outputs as NodeOutputs | undefined
      if (out) {
        // the main result first (preview: what it shows), then the other ports (export: subtitles, project)
        const main = node.type === 'preview' ? 'in' : 'out'
        vals = [...(out[main] ?? []), ...Object.entries(out).filter(([k]) => k !== main && k !== 'full').flatMap(([, v]) => v)]
      }
    }
    for (const v of vals) {
      if (tagOf && !tags!.includes(tagOf[resultKey(v)]!)) continue
      if ('assetId' in v) {
        const a = assets.get(v.assetId)
        if (!a) continue // a file that is gone is left out, not fatal
        items.push({ node, v, ext: MIME_EXT[a.mime] ?? 'bin', data: () => readFileSync(a.file), size: a.size })
      } else {
        const text = v.type === 'text' ? v.text : storyboardToText(v)
        if (!text.trim()) continue
        const buf = Buffer.from(text, 'utf8')
        items.push({ node, v, ext: 'txt', data: () => buf, size: buf.length })
      }
      if (items.length >= MAX_RESULT_FILES) break
    }
    if (items.length >= MAX_RESULT_FILES) break
  }

  // numbers wide enough for every file; within one node, several results of the same entry get a suffix
  const width = Math.max(2, String(items.length).length)
  const seen = new Map<string, number>()
  const named = items.map((it, i) => {
    // a label that already ends in the file's extension (pic.png) is not given it twice
    const rawLabel = (it.node.data.label ?? it.node.type).replace(new RegExp('\\.' + it.ext + '$', 'i'), '')
    const label = safeName(rawLabel, '结果')
    const entry = it.v.batch ? `_${safeName(it.v.batch.label, `第${it.v.batch.i + 1}条`)}` : ''
    const base = `${label}${entry}`
    const k = `${it.node.id}|${base}`
    const n = (seen.get(k) ?? 0) + 1
    seen.set(k, n)
    return { ...it, name: `${String(i + 1).padStart(width, '0')}_${base}${n > 1 ? `_${n}` : ''}.${it.ext}` }
  })

  const csvCell = (s: string) => (/[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s)
  const tagLabel: Record<string, string> = { good: '好', maybe: '待定', reject: '不要' }
  const manifestRows = named.map((it) => {
    const tag = store.listResultTags(projectId, it.node.id)[resultKey(it.v)]
    return [it.name, it.node.data.label ?? it.node.type, it.v.batch?.label ?? '', tag ? tagLabel[tag]! : ''].map(csvCell).join(',')
  })
  const manifest = Buffer.from(`﻿文件,节点,条目,标签\r\n${manifestRows.join('\r\n')}\r\n`, 'utf8')

  return {
    files: named.length,
    size: named.reduce((s, it) => s + it.size, 0) + manifest.length,
    *entries() {
      for (const it of named) yield { name: it.name, data: it.data }
      yield { name: '清单.csv', data: manifest }
    },
  }
}
