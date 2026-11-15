import { describe, expect, it } from 'vitest'
import {
  MAX_BATCH_RUNS, batchAxesInto, batchContents, batchItemKey, csvFirstColumn, planBatches, splitByItem, splitLines, tagValues, untagged,
  type GraphEdge, type GraphNode, type PortValue,
} from './index'

const node = (id: string, type: string, data: GraphNode['data'] = {}, y = 0): GraphNode => ({ id, type, position: { x: 0, y }, data })
const edge = (source: string, target: string, sourceHandle = 'out', targetHandle = 'prompt'): GraphEdge => ({ id: `${source}-${target}-${targetHandle}`, source, sourceHandle, target, targetHandle })

describe('batch entries', () => {
  it('splits lines, trimming and dropping blank ones', () => {
    expect(splitLines(' 猫 \r\n\n狗\n  \n鸟')).toEqual(['猫', '狗', '鸟'])
  })

  it('reads the first CSV column: quotes, commas and newlines inside quotes, header, BOM', () => {
    const csv = '﻿prompt,seed\n"a cat, sitting",1\n"say ""hi""",2\r\nplain,"x\ny"\n,4\nlast'
    expect(csvFirstColumn(csv, true)).toEqual(['a cat, sitting', 'say "hi"', 'plain', 'last'])
    expect(csvFirstColumn('a\nb', false)).toEqual(['a', 'b'])
  })

  it('a batch node: its source, kind, entries and limit', () => {
    const lines = batchContents(node('b', 'batch', { text: '一\n二\n三', params: { limit: 2 } }))
    expect(lines).toMatchObject({ source: 'lines', kind: 'text', limit: 2 })
    expect(lines.entries.map((e) => e.value)).toEqual([{ type: 'text', text: '一' }, { type: 'text', text: '二' }, { type: 'text', text: '三' }])
    const files = batchContents(node('f', 'batch', { params: { source: 'files', files: [
      { assetId: 'a1', mime: 'image/png', name: 'one.png' }, { assetId: 'v1', mime: 'video/mp4' }, { assetId: 'a2', mime: 'image/jpeg' }, { bogus: 1 },
    ] } }))
    expect(files.kind).toBe('image')
    expect(files.entries.map((e) => e.label)).toEqual(['one.png', '第 2 个文件'])
    expect(files.entries[1]!.value).toEqual({ type: 'image', assetId: 'a2', mime: 'image/jpeg' })
    expect(batchContents(node('x', 'batch', { params: { limit: 9999 } })).limit).toBe(100)
  })
})

describe('planBatches', () => {
  it('a node fed by a batch runs once per entry (up to the limit); downstream follows; collectors gather', () => {
    const g = {
      nodes: [node('b', 'batch', { text: 'a\nb\nc', params: { limit: 2 } }), node('img', 'image-gen'), node('vid', 'video-gen'), node('exp', 'export'), node('t', 'text')],
      edges: [edge('b', 'img'), edge('img', 'vid', 'out', 'first'), edge('vid', 'exp', 'out', 'video'), edge('t', 'vid')],
    }
    const plans = planBatches(g)
    expect(plans.get('img')!.items.map((i) => i.label)).toEqual(['a', 'b'])
    expect(plans.get('vid')!.axes).toEqual(['b'])
    expect(plans.has('exp')).toBe(false)
    expect(plans.has('t')).toBe(false)
  })

  it('two batches cross (every combination, top batch first) or pair (in order, the shorter decides)', () => {
    const base = (join?: string) => ({
      nodes: [node('a', 'batch', { text: '猫\n狗' }, 0), node('s', 'batch', { text: '水彩\n油画\n像素' }, 200), node('llm', 'llm', { params: join ? { batchJoin: join } : {} })],
      edges: [edge('a', 'llm', 'out', 'in'), edge('s', 'llm', 'out', 'in')],
    })
    const cross = planBatches(base()).get('llm')!
    expect(cross.items.map((i) => i.label)).toEqual(['猫 × 水彩', '猫 × 油画', '猫 × 像素', '狗 × 水彩', '狗 × 油画', '狗 × 像素'])
    expect(batchItemKey(cross.items[4]!.at, cross.axes)).toBe('a:1|s:1')
    const zip = planBatches(base('zip')).get('llm')!
    expect(zip.items.map((i) => i.label)).toEqual(['猫 × 水彩', '狗 × 油画'])
    expect(batchAxesInto(base(), 'llm')).toBe(2)
  })

  it('the same batch reaching a node by two paths lines up instead of crossing with itself', () => {
    const g = {
      nodes: [node('b', 'batch', { text: '1\n2\n3' }), node('llm', 'llm'), node('img', 'image-gen')],
      edges: [edge('b', 'llm', 'out', 'in'), edge('llm', 'img'), edge('b', 'img', 'out', 'negative')],
    }
    expect(planBatches(g).get('img')!.items.map((i) => i.at)).toEqual([{ b: 0 }, { b: 1 }, { b: 2 }])
  })

  it('refuses a combination with too many runs', () => {
    const many = Array.from({ length: 30 }, (_, i) => `x${i}`).join('\n')
    const g = {
      nodes: [node('a', 'batch', { text: many, params: { limit: 30 } }), node('b', 'batch', { text: many, params: { limit: 30 } }, 100), node('llm', 'llm')],
      edges: [edge('a', 'llm', 'out', 'in'), edge('b', 'llm', 'out', 'in')],
    }
    const p = planBatches(g).get('llm')!
    expect(900).toBeGreaterThan(MAX_BATCH_RUNS)
    expect(p.over).toEqual({ runs: 900 })
    expect(p.items).toEqual([])
  })
})

describe('batch tags', () => {
  it('tags values, strips tags for cache keys, and splits combined outputs back into items', () => {
    const vals: PortValue[] = [{ type: 'text', text: 'x' }]
    const tagged = tagValues(vals, { i: 1, label: 'x' })
    expect(tagged[0]).toEqual({ type: 'text', text: 'x', batch: { i: 1, label: 'x' } })
    const plain = { prompt: vals }
    expect(untagged(plain)).toBe(plain)
    expect(untagged({ prompt: tagged })).toEqual(plain)
    const combined = { out: [...tagValues([{ type: 'image', assetId: 'a', mime: 'image/png' }], { i: 0, label: 'a' }), ...tagValues([{ type: 'image', assetId: 'b', mime: 'image/png' }], { i: 1, label: 'b' })] }
    expect(splitByItem(combined, 2)!.map((o) => o.out!.map((v) => (v as { assetId: string }).assetId))).toEqual([['a'], ['b']])
    expect(splitByItem(combined, 1)).toBeUndefined()
    expect(splitByItem({ out: vals }, 1)).toBeUndefined()
  })
})
