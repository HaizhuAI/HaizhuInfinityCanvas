import type { ProjectGraph } from './graph'
import type { Shot } from './storyboard'

/** Build a non-destructive timeline from the measured source ranges, even after a source node is rewired. */
export function sourceCutGraph(shots: Shot[], name: string, mode: 'sequence' | 'individual', vertical: boolean, uid: () => string): ProjectGraph {
  if (!shots.length || shots.some(s => !s.sourceClip || !s.sourceClip.assetId || !s.sourceClip.mime.startsWith('video/') ||
    !Number.isFinite(s.sourceClip.in) || !Number.isFinite(s.sourceClip.out) || s.sourceClip.in < 0 || s.sourceClip.out <= s.sourceClip.in))
    throw new Error('所选镜头缺少原片时间码，请重新运行视频反推后再选。')
  const graph: ProjectGraph = { version: 1, nodes: [], edges: [] }
  const groups = mode === 'individual' ? shots.map(s => [s]) : [shots]
  let y = 0
  for (const group of groups) {
    const target = uid(), order: string[] = [], trims: Record<string, { in: number; out: number }> = {}
    const top = y
    for (const shot of group) {
      const clip = shot.sourceClip!, id = uid()
      order.push(id)
      trims[id] = { in: clip.in, out: clip.out }
      graph.nodes.push({ id, type: 'video', position: { x: 0, y }, data: { assetId: clip.assetId, mime: clip.mime, label: shot.title } })
      graph.edges.push({ id: uid(), source: id, sourceHandle: 'out', target, targetHandle: 'video' })
      y += 460
    }
    const lines = group.map(s => s.dialogue.replace(/\s+/g, ' ').trim())
    if (lines.some(Boolean)) {
      const id = uid()
      graph.nodes.push({ id, type: 'text', position: { x: 370, y: top }, data: { label: '剪辑字幕（每行对应一个镜头）', text: lines.join('\n') } })
      graph.edges.push({ id: uid(), source: id, sourceHandle: 'out', target, targetHandle: 'subs' })
    }
    graph.nodes.push({ id: target, type: 'export', position: { x: 760, y: top }, data: {
      label: '原片剪辑 · ' + (mode === 'individual' ? group[0]!.title : name || '精选镜头'),
      params: { order, trims, fps: 30, ...(vertical ? { size: '720x1280' } : {}) },
    } })
  }
  return graph
}
