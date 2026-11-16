/**
 * Agent changes (rc.23, the idea from BeefTV's 外部改动记录): every canvas edit an agent makes over MCP
 * is kept with the canvas before and after it, so the page can say what changed ("添加了 3 个节点"),
 * point at those nodes, and undo just that change. Undo is careful with what happened since: a node is
 * put back only while it is still exactly as the agent left it; anything edited afterwards is kept.
 */
import type { GraphEdge, GraphNode, ProjectGraph } from './graph'

export interface GraphDiff {
  addedNodes: string[]
  removedNodes: string[]
  changedNodes: string[]
  addedEdges: number
  removedEdges: number
}

const nodeSig = (n: GraphNode) => JSON.stringify([n.type, n.position, n.data])
const edgeKey = (e: Pick<GraphEdge, 'source' | 'sourceHandle' | 'target' | 'targetHandle'>) => `${e.source}\u0000${e.sourceHandle}\u0000${e.target}\u0000${e.targetHandle}`

export function diffGraphs(before: Pick<ProjectGraph, 'nodes' | 'edges'>, after: Pick<ProjectGraph, 'nodes' | 'edges'>): GraphDiff {
  const b = new Map(before.nodes.map((n) => [n.id, n])), a = new Map(after.nodes.map((n) => [n.id, n]))
  const be = new Set(before.edges.map(edgeKey)), ae = new Set(after.edges.map(edgeKey))
  return {
    addedNodes: [...a.keys()].filter((id) => !b.has(id)),
    removedNodes: [...b.keys()].filter((id) => !a.has(id)),
    changedNodes: [...a.keys()].filter((id) => b.has(id) && nodeSig(b.get(id)!) !== nodeSig(a.get(id)!)),
    addedEdges: [...ae].filter((k) => !be.has(k)).length,
    removedEdges: [...be].filter((k) => !ae.has(k)).length,
  }
}

export const diffIsEmpty = (d: GraphDiff) => !d.addedNodes.length && !d.removedNodes.length && !d.changedNodes.length && !d.addedEdges && !d.removedEdges

/** "添加了 2 个节点、修改了 1 个节点、删除了 1 条连线" */
export function diffSummary(d: GraphDiff): string {
  const parts = [
    d.addedNodes.length && `添加了 ${d.addedNodes.length} 个节点`,
    d.changedNodes.length && `修改了 ${d.changedNodes.length} 个节点`,
    d.removedNodes.length && `删除了 ${d.removedNodes.length} 个节点`,
    d.addedEdges && `连了 ${d.addedEdges} 条线`,
    d.removedEdges && `删除了 ${d.removedEdges} 条连线`,
  ].filter(Boolean)
  return parts.length ? parts.join('、') : '没有改动'
}

/** the nodes a change touched that still exist after it (for "定位") */
export const touchedNodes = (d: GraphDiff) => [...d.addedNodes, ...d.changedNodes]

/**
 * Take one change back out of the canvas as it is now. Returns the new graph, how many nodes went
 * back, and which nodes were left alone because they were edited (or removed) after the change.
 */
export function undoGraphChange<G extends ProjectGraph>(current: G, before: ProjectGraph, after: ProjectGraph): { graph: G; restored: number; kept: string[] } {
  const d = diffGraphs(before, after)
  const b = new Map(before.nodes.map((n) => [n.id, n])), a = new Map(after.nodes.map((n) => [n.id, n]))
  const nodes = new Map(current.nodes.map((n) => [n.id, n]))
  const kept: string[] = []
  let restored = 0
  const untouched = (id: string) => { const c = nodes.get(id); return !!c && nodeSig(c) === nodeSig(a.get(id)!) }
  for (const id of d.addedNodes) {
    if (!nodes.has(id)) continue // already gone
    if (untouched(id)) { nodes.delete(id); restored++ } else kept.push(id)
  }
  for (const id of d.changedNodes) {
    if (!nodes.has(id)) { kept.push(id); continue } // removed since: not brought back
    if (untouched(id)) { nodes.set(id, b.get(id)!); restored++ } else kept.push(id)
  }
  for (const id of d.removedNodes) {
    if (nodes.has(id)) { kept.push(id); continue } // put back already
    nodes.set(id, b.get(id)!); restored++
  }
  // node order: as now, with returned nodes where they were before
  const order = [...current.nodes.map((n) => n.id).filter((id) => nodes.has(id)), ...before.nodes.map((n) => n.id).filter((id) => nodes.has(id) && !current.nodes.some((c) => c.id === id))]
  const be = new Map(before.edges.map((e) => [edgeKey(e), e])), ae = new Set(after.edges.map(edgeKey))
  const added = new Set([...ae].filter((k) => !be.has(k)))
  let edges = current.edges.filter((e) => !added.has(edgeKey(e)))
  const have = new Set(edges.map(edgeKey))
  for (const [k, e] of be) if (!ae.has(k) && !have.has(k)) edges.push(e) // wires the agent removed
  edges = edges.filter((e) => nodes.has(e.source) && nodes.has(e.target))
  return { graph: { ...current, nodes: order.map((id) => nodes.get(id)!), edges }, restored, kept }
}
