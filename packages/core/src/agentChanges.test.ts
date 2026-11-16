import { describe, expect, it } from 'vitest'
import { diffGraphs, diffIsEmpty, diffSummary, undoGraphChange, type GraphNode, type ProjectGraph } from './index'

const n = (id: string, text = '', x = 0): GraphNode => ({ id, type: 'text', position: { x, y: 0 }, data: { text } })
const e = (s: string, t: string) => ({ id: `${s}-${t}`, source: s, sourceHandle: 'out', target: t, targetHandle: 'in' })
const g = (nodes: GraphNode[], edges: ReturnType<typeof e>[] = []): ProjectGraph => ({ version: 1, nodes, edges })

describe('agent changes', () => {
  const before = g([n('a', 'A'), n('b', 'B'), n('c', 'C')], [e('a', 'b'), e('b', 'c')])
  const after = g([n('a', 'A2'), n('b', 'B'), n('d', 'D')], [e('a', 'b'), e('a', 'd')])

  it('says what changed', () => {
    const d = diffGraphs(before, after)
    expect(d).toEqual({ addedNodes: ['d'], removedNodes: ['c'], changedNodes: ['a'], addedEdges: 1, removedEdges: 1 })
    expect(diffSummary(d)).toBe('添加了 1 个节点、修改了 1 个节点、删除了 1 个节点、连了 1 条线、删除了 1 条连线')
    expect(diffIsEmpty(diffGraphs(before, before))).toBe(true)
  })

  it('undo puts the canvas back when nothing happened since', () => {
    const r = undoGraphChange(after, before, after)
    expect(r.restored).toBe(3)
    expect(r.kept).toEqual([])
    expect(r.graph.nodes.map((x) => [x.id, x.data.text])).toEqual([['a', 'A'], ['b', 'B'], ['c', 'C']])
    expect(r.graph.edges.map((x) => x.id).sort()).toEqual(['a-b', 'b-c'])
  })

  it('undo keeps what you changed afterwards and your own new nodes', () => {
    // since the agent's change: you edited the node it added, and added a node of your own
    const now = g([n('a', 'A2'), n('b', 'B'), n('d', 'D by me'), n('mine', 'M')], [e('a', 'b'), e('a', 'd'), e('mine', 'b')])
    const r = undoGraphChange(now, before, after)
    expect(r.kept).toEqual(['d'])
    expect(r.restored).toBe(2)
    expect(r.graph.nodes.map((x) => x.id)).toEqual(['a', 'b', 'd', 'mine', 'c'])
    expect(r.graph.nodes.find((x) => x.id === 'a')!.data.text).toBe('A')
    // the agent's new wire goes, the one it removed comes back, yours stays
    expect(r.graph.edges.map((x) => x.id).sort()).toEqual(['a-b', 'b-c', 'mine-b'])
  })
})
