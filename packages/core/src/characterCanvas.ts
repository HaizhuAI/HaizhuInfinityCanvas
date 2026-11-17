import type { RefView } from './drama'
import { GROUP_TYPE, type GraphNode, type ProjectGraph } from './graph'
import { MAX_SUBJECT_IMAGES, type SubjectImage } from './subjects'

export interface CharacterCanvasInput {
  name: string
  description: string
  references: SubjectImage[]
  outputs: RefView[]
  anchor?: RefView
  profileId?: string
}

/** Keep the display name in the brief, and allocate an unambiguous handle for the canvas. */
export function characterHandle(name: string, inUse: ReadonlySet<string>): string {
  const base = name.trim().replace(/[@＠]+/g, '').replace(/\s+/g, '_').slice(0, 24) || '角色'
  let handle = base
  for (let i = 2; inUse.has(handle); i++) {
    const suffix = `_${i}`
    handle = `${base.slice(0, 24 - suffix.length)}${suffix}`
  }
  return handle
}

/** Persist the brief, source images and runnable outputs as ordinary nodes in one undoable insert. */
export function buildCharacterCanvas(input: CharacterCanvasInput, handle: string, at: GraphNode['position'], id: () => string) {
  const subjectId = `n_${id()}`
  const references = input.references.filter((r, i, all) => all.findIndex((x) => x.assetId === r.assetId) === i).slice(0, MAX_SUBJECT_IMAGES)
    .map(({ assetId, mime }) => ({ assetId, mime }))
  const subject: GraphNode = {
    id: subjectId, type: 'subject', position: { x: at.x + (input.outputs.length ? 32 : 0), y: at.y + (input.outputs.length ? 74 : 0) },
    data: { label: input.name, text: input.description, params: { name: handle, kind: 'character', images: references } },
  }
  const graph: ProjectGraph = { version: 1, nodes: [subject], edges: [] }
  if (!input.outputs.length) return { graph, subjectId, initialRun: [] }

  const anchor = references.length ? undefined : input.anchor
  const outputStart = anchor ? 2 : 1
  // Two output columns are enough to scan the views without an excessively wide board.
  const cols = Math.min(2, input.outputs.length)
  const rows = Math.ceil(input.outputs.length / cols)
  const frame: GraphNode = {
    id: `g_${id()}`, type: GROUP_TYPE, position: at,
    data: { label: `@${handle} · 角色工坊`, size: { w: (outputStart + cols) * 390 + 32, h: rows * 500 + 110 } },
  }
  graph.nodes.unshift(frame)
  const makeImage = (view: RefView, col: number, row: number, isAnchor = false): GraphNode => ({
    id: `n_${id()}`, type: 'image-gen', position: { x: at.x + 32 + col * 390, y: at.y + 74 + row * 500 },
    data: {
      label: view.label, profileId: input.profileId, text: view.prompt,
      params: { aspect_ratio: view.aspect, count: 1, negative: view.negative, ...(isAnchor ? { characterAnchorFor: subjectId } : {}) },
    },
  })
  const anchorNode = anchor ? makeImage(anchor, 1, 0, true) : undefined
  if (anchorNode) graph.nodes.push(anchorNode)
  const source = anchorNode?.id ?? (references.length ? subjectId : undefined)
  const outputs = input.outputs.map((view, i) => makeImage(view, outputStart + i % cols, Math.floor(i / cols)))
  graph.nodes.push(...outputs)
  if (source) graph.edges = outputs.map((n) => ({ id: `e_${id()}`, source, sourceHandle: 'out', target: n.id, targetHandle: 'ref' }))
  return { graph, subjectId, initialRun: anchorNode ? [anchorNode.id] : outputs.map((n) => n.id) }
}

/** Keep a generated identity anchor once; manually removing it from the subject stays respected. */
export function withCharacterAnchor(subject: GraphNode, image: SubjectImage): GraphNode['data'] | undefined {
  if (subject.type !== 'subject') return undefined
  const p = subject.data.params
  const last = p?.characterLastAnchor
  if (last === image.assetId) return undefined
  const images: unknown[] = Array.isArray(p?.images) ? p.images : []
  const others = images.filter((x) => x && typeof x === 'object' && 'assetId' in x && x.assetId !== last && x.assetId !== image.assetId)
  return { ...subject.data, params: { ...p, images: [image, ...others].slice(0, MAX_SUBJECT_IMAGES), characterLastAnchor: image.assetId } }
}

/** Forking a canvas fragment must not update the original subject when the copied anchor runs. */
export function remapCharacterAnchor<T extends GraphNode['data']>(data: T, ids: ReadonlyMap<string, string>): T {
  if (typeof data.params?.characterAnchorFor !== 'string') return data
  const { characterAnchorFor, ...params } = data.params
  const target = ids.get(characterAnchorFor as string)
  return { ...data, params: target ? { ...params, characterAnchorFor: target } : params }
}
