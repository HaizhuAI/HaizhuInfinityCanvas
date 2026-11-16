import { describe, expect, it } from 'vitest'
import { arrangeNodes } from './layout'

const n = (id: string, x: number, y: number, w = 100, h = 50) => ({ id, type: 'text', position: { x, y }, measured: { width: w, height: h } })

describe('arrangeNodes (对齐与分布)', () => {
  const nodes = [n('a', 0, 0), n('b', 300, 100, 200, 100), n('c', 120, 400, 60, 20)]
  it('aligns edges and centres to the joint bounds; only moved nodes are returned', () => {
    expect(arrangeNodes(nodes, 'left')).toEqual(new Map([['b', { x: 0, y: 100 }], ['c', { x: 0, y: 400 }]]))
    expect(arrangeNodes(nodes, 'right').get('a')).toEqual({ x: 400, y: 0 })
    expect(arrangeNodes(nodes, 'right').has('b')).toBe(false)
    expect(arrangeNodes(nodes, 'hcenter').get('c')).toEqual({ x: 220, y: 400 })
    expect(arrangeNodes(nodes, 'top').get('c')).toEqual({ x: 120, y: 0 })
    expect(arrangeNodes(nodes, 'vcenter').get('b')).toEqual({ x: 300, y: 160 })
    expect(arrangeNodes(nodes, 'bottom').get('a')).toEqual({ x: 0, y: 370 })
  })
  it('spaces evenly between the first and the last, keeping the first in place', () => {
    const row = [n('a', 0, 0), n('b', 150, 10), n('c', 600, 20)]
    const r = arrangeNodes(row, 'hspace')
    expect(r.has('a')).toBe(false)
    expect(r.get('b')).toEqual({ x: 300, y: 10 }) // gap (700 - 300) / 2 = 200
    expect(r.has('c')).toBe(false)
  })
  it('spreads overlapping nodes out by at least the minimum gap', () => {
    const pile = [n('a', 0, 0), n('b', 10, 5), n('c', 20, 10)]
    const r = arrangeNodes(pile, 'vspace', 40)
    expect(r.get('b')).toEqual({ x: 10, y: 90 })
    expect(r.get('c')).toEqual({ x: 20, y: 180 })
  })
  it('does nothing for fewer than two nodes', () => {
    expect(arrangeNodes([n('a', 5, 5)], 'left').size).toBe(0)
  })
})

describe('拉开重叠 (spread)', () => {
  it('scales the layout out just enough that nothing overlaps; leaves a tidy selection alone', () => {
    const n = (id: string, x: number, y: number) => ({ id, type: 'text', position: { x, y }, measured: { width: 300, height: 200 } })
    const pos = arrangeNodes([n('a', 0, 0), n('b', 150, 50), n('c', 150, 50)], 'spread')
    const box = (id: string, x: number, y: number) => ({ id, ...(pos.get(id) ?? { x, y }) })
    const all = [box('a', 0, 0), box('b', 150, 50), box('c', 150, 50)]
    for (const p of all) for (const q of all) if (p.id < q.id) expect(p.x + 300 + 20 <= q.x || q.x + 300 + 20 <= p.x || p.y + 200 + 20 <= q.y || q.y + 200 + 20 <= p.y).toBe(true)
    expect(pos.has('a')).toBe(false) // the top-left node stays
    expect(all[1]!.x).toBeLessThan(all[2]!.x)  // order kept
    expect(arrangeNodes([n('a', 0, 0), n('b', 400, 0)], 'spread').size).toBe(0)
  })
})
