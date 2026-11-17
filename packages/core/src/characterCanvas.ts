import { CHARACTER_SPLIT_PRESETS, isCharacterSplitPreset, type CharacterSplitPresetId } from './characterCards'
import type { RefView } from './drama'
import { GROUP_TYPE, type GraphEdge, type GraphNode, type ProjectGraph } from './graph'
import { gridCells } from './imageTools'
import { findFreeSpot } from './layout'
import { isSubjectName, MAX_SUBJECT_IMAGES, subjectsOf, type SubjectImage } from './subjects'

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

const dedupeRefs = (refs: readonly SubjectImage[]) =>
  refs.filter((r, i, all) => all.findIndex((x) => x.assetId === r.assetId) === i)
    .slice(0, MAX_SUBJECT_IMAGES)
    .map(({ assetId, mime }) => ({ assetId, mime }))

function buildOutputCluster(
  subjectId: string,
  handle: string,
  titleSuffix: string,
  hasRefs: boolean,
  input: Pick<CharacterCanvasInput, 'outputs' | 'anchor' | 'profileId'>,
  at: GraphNode['position'],
  includeSubjectSlot: boolean,
  id: () => string,
) {
  const anchor = hasRefs ? undefined : input.anchor
  const baseCols = includeSubjectSlot ? 1 : 0
  const outputStart = baseCols + (anchor ? 1 : 0)
  // Two output columns are enough to scan the views without an excessively wide board.
  const cols = Math.min(2, input.outputs.length)
  const rows = Math.ceil(input.outputs.length / cols)
  const frame: GraphNode = {
    id: `g_${id()}`, type: GROUP_TYPE, position: at,
    data: { label: `@${handle} · ${titleSuffix}`, size: { w: (outputStart + cols) * 390 + 32, h: rows * 500 + 110 } },
  }
  const makeImage = (view: RefView, col: number, row: number, isAnchor = false): GraphNode => ({
    id: `n_${id()}`, type: 'image-gen', position: { x: at.x + 32 + col * 390, y: at.y + 74 + row * 500 },
    data: {
      label: includeSubjectSlot ? view.label : `@${handle} · ${view.label}`,
      profileId: input.profileId,
      text: view.prompt,
      params: {
        aspect_ratio: view.aspect,
        count: 1,
        negative: view.negative,
        characterSubjectId: subjectId,
        ...(isCharacterSplitPreset(view.id) ? { characterSplitPreset: view.id } : {}),
        ...(isAnchor ? { characterAnchorFor: subjectId } : {}),
      },
    },
  })
  const anchorNode = anchor ? makeImage(anchor, baseCols, 0, true) : undefined
  const source = anchorNode?.id ?? (hasRefs ? subjectId : undefined)
  const outputs = input.outputs.map((view, i) => makeImage(view, outputStart + i % cols, Math.floor(i / cols)))
  const nodes = [frame, ...(anchorNode ? [anchorNode] : []), ...outputs]
  const edges: GraphEdge[] = source
    ? outputs.map((n) => ({ id: `e_${id()}`, source, sourceHandle: 'out', target: n.id, targetHandle: 'ref' }))
    : []
  return {
    frame,
    anchorNode,
    outputs,
    nodes,
    edges,
    initialRun: anchorNode ? [anchorNode.id] : outputs.map((n) => n.id),
  }
}

/** Persist the brief, source images and runnable outputs as ordinary nodes in one undoable insert. */
export function buildCharacterCanvas(input: CharacterCanvasInput, handle: string, at: GraphNode['position'], id: () => string) {
  const subjectId = `n_${id()}`
  const references = dedupeRefs(input.references)
  const subject: GraphNode = {
    id: subjectId, type: 'subject', position: { x: at.x + (input.outputs.length ? 32 : 0), y: at.y + (input.outputs.length ? 74 : 0) },
    data: { label: input.name, text: input.description, params: { name: handle, kind: 'character', images: references } },
  }
  const graph: ProjectGraph = { version: 1, nodes: [subject], edges: [] }
  if (!input.outputs.length) return { graph, subjectId, initialRun: [] as string[] }

  const cluster = buildOutputCluster(subjectId, handle, '角色工坊', references.length > 0, input, at, true, id)
  graph.nodes = [cluster.frame, subject, ...(cluster.anchorNode ? [cluster.anchorNode] : []), ...cluster.outputs]
  graph.edges = cluster.edges
  return { graph, subjectId, anchorNodeId: cluster.anchorNode?.id, outputNodes: cluster.outputs, initialRun: cluster.initialRun }
}

/** Update an existing character subject in place and optionally append a new cluster of generation nodes beside it. */
export function expandCharacterCanvas(
  existing: ProjectGraph,
  subjectId: string,
  input: CharacterCanvasInput,
  at: GraphNode['position'] | undefined,
  id: () => string,
) {
  const subject = existing.nodes.find((n) => n.id === subjectId && n.type === 'subject')
  if (!subject) throw new Error('画布上已找不到该角色主体节点，请重新打开角色工坊。')
  const currentHandle = typeof subject.data.params?.name === 'string' ? subject.data.params.name.trim() : ''
  const otherHandles = new Set(
    subjectsOf({ nodes: existing.nodes.filter((n) => n.id !== subjectId) }).map((s) => s.name),
  )
  const handle = isSubjectName(currentHandle) && !otherHandles.has(currentHandle)
    ? currentHandle
    : characterHandle(input.name || currentHandle, otherHandles)
  const references = dedupeRefs(input.references)
  const updatedSubject: GraphNode = {
    ...subject,
    data: {
      ...subject.data,
      label: input.name.trim() || subject.data.label || `@${handle}`,
      text: input.description,
      params: { ...subject.data.params, name: handle, kind: 'character', images: references },
    },
  }
  const baseNodes = existing.nodes.map((n) => (n.id === subjectId ? updatedSubject : n))
  if (!input.outputs.length) {
    const nextGraph: ProjectGraph = { version: 1, nodes: baseNodes, edges: existing.edges }
    return {
      graph: nextGraph,
      subjectId,
      handle,
      addedNodes: [] as GraphNode[],
      addedEdges: [] as GraphEdge[],
      anchorNodeId: undefined as string | undefined,
      outputNodes: [] as GraphNode[],
      initialRun: [] as string[],
    }
  }

  const anchor = references.length ? undefined : input.anchor
  const cols = (anchor ? 1 : 0) + Math.min(2, input.outputs.length)
  const rows = Math.ceil(input.outputs.length / Math.min(2, input.outputs.length))
  const size = { w: cols * 390 + 32, h: rows * 500 + 110 }
  const desired = at ?? { x: subject.position.x + 420, y: subject.position.y }
  const spot = findFreeSpot(baseNodes, desired, size)
  const cluster = buildOutputCluster(subjectId, handle, '角色扩充', references.length > 0, input, spot, false, id)
  const nextGraph: ProjectGraph = {
    version: 1,
    nodes: [cluster.frame, ...baseNodes, ...(cluster.anchorNode ? [cluster.anchorNode] : []), ...cluster.outputs],
    edges: [...existing.edges, ...cluster.edges],
  }
  return {
    graph: nextGraph,
    subjectId,
    handle,
    addedNodes: cluster.nodes,
    addedEdges: cluster.edges,
    anchorNodeId: cluster.anchorNode?.id,
    outputNodes: cluster.outputs,
    initialRun: cluster.initialRun,
  }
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

/** Append newly sliced or imported reference pictures into a subject without overwriting existing slots. */
export function appendSubjectReferences(subject: GraphNode, incoming: readonly SubjectImage[]): { data?: GraphNode['data']; added: number } {
  if (subject.type !== 'subject' || !incoming.length) return { added: 0 }
  const p = subject.data.params ?? {}
  const existing = (Array.isArray(p.images) ? p.images : []).filter(
    (x): x is SubjectImage => !!x && typeof x === 'object' && typeof (x as SubjectImage).assetId === 'string' && typeof (x as SubjectImage).mime === 'string',
  )
  const room = Math.max(0, MAX_SUBJECT_IMAGES - existing.length)
  if (!room) return { added: 0 }
  const seen = new Set(existing.map((x) => x.assetId))
  const picked: SubjectImage[] = []
  for (const item of incoming) {
    if (!seen.has(item.assetId) && picked.length < room) {
      seen.add(item.assetId)
      picked.push({ assetId: item.assetId, mime: item.mime })
    }
  }
  if (!picked.length) return { added: 0 }
  return {
    data: { ...subject.data, params: { ...p, images: [...existing, ...picked] } },
    added: picked.length,
  }
}

export interface CharacterSplitCell {
  row: number
  col: number
  x: number
  y: number
  w: number
  h: number
  label: string
  fileStem: string
}

/** Build grid coordinates and semantic labels for turnaround / expression / emotion or custom grids. */
export function characterSplitCells(
  presetOrGrid: CharacterSplitPresetId | { rows: number; cols: number },
  options: { handle?: string; sourceLabel?: string } = {},
): { rows: number; cols: number; groupLabel: string; cells: CharacterSplitCell[] } {
  const handle = options.handle?.trim().replace(/^@+/, '')
  const prefix = handle ? `@${handle} · ` : ''
  const fallbackName = (options.sourceLabel?.trim() || '图片').slice(0, 20)
  if (typeof presetOrGrid === 'string') {
    const preset = CHARACTER_SPLIT_PRESETS[presetOrGrid]
    const cells = gridCells(preset.rows, preset.cols).map((c, i) => {
      const part = preset.cells[i] ?? `格 ${c.row + 1}-${c.col + 1}`
      return {
        ...c,
        label: `${prefix}${part}`,
        fileStem: `${handle || fallbackName}-${part.replace(/\s*·\s*/g, '-')}`,
      }
    })
    return {
      rows: preset.rows,
      cols: preset.cols,
      groupLabel: `${prefix}${preset.groupTitle}`,
      cells,
    }
  }
  const cells = gridCells(presetOrGrid.rows, presetOrGrid.cols)
  const rows = Math.max(...cells.map((c) => c.row)) + 1
  const cols = Math.max(...cells.map((c) => c.col)) + 1
  return {
    rows,
    cols,
    groupLabel: handle ? `@${handle} · 宫格切分 ${rows}×${cols}` : `宫格切分 ${rows}×${cols} · ${fallbackName}`,
    cells: cells.map((c) => ({
      ...c,
      label: prefix ? `${prefix}格 ${c.row + 1}-${c.col + 1}` : `格 ${c.row + 1}-${c.col + 1}`,
      fileStem: `${handle || fallbackName}-${c.row + 1}-${c.col + 1}`,
    })),
  }
}

/** Place sliced image nodes in a group beside the source node, optionally backfilling subject references. */
export function placeSplitNodes(
  existing: ProjectGraph,
  sourceNodeId: string,
  split: {
    groupLabel: string
    rows: number
    cols: number
    width: number
    height: number
    items: { row: number; col: number; label: string; assetId: string; mime: string }[]
  },
  options: { subjectId?: string; sourceSize?: { w: number; h: number } } = {},
  id: () => string,
) {
  const src = existing.nodes.find((n) => n.id === sourceNodeId)
  const COL = 360, PAD = 32, HEAD = 48
  const cellW = Math.max(1, split.width / Math.max(1, split.cols))
  const cellH = Math.max(1, split.height / Math.max(1, split.rows))
  const rowH = Math.min(300, Math.round(300 * (cellH / cellW))) + 150 + 40
  const size = { w: PAD * 2 + split.cols * COL - 40, h: HEAD + PAD * 2 + split.rows * rowH - 40 }
  const desired = { x: (src?.position.x ?? 0) + (options.sourceSize?.w ?? 320) + 100, y: src?.position.y ?? 0 }
  const { x: x0, y: y0 } = findFreeSpot(existing.nodes, desired, size)
  const groupNode: GraphNode = {
    id: `g_${id()}`,
    type: GROUP_TYPE,
    position: { x: x0, y: y0 },
    data: { label: split.groupLabel, size },
  }
  const imageNodes: GraphNode[] = split.items.map((item) => ({
    id: `n_${id()}`,
    type: 'image',
    position: { x: x0 + PAD + item.col * COL, y: y0 + HEAD + PAD + item.row * rowH },
    data: { label: item.label, assetId: item.assetId, mime: item.mime },
  }))
  let syncedReferences = 0
  const baseNodes = existing.nodes.map((n) => {
    if (!options.subjectId || n.id !== options.subjectId || n.type !== 'subject') return n
    const appended = appendSubjectReferences(n, split.items.map(({ assetId, mime }) => ({ assetId, mime })))
    if (!appended.data) return n
    syncedReferences = appended.added
    return { ...n, data: appended.data }
  })
  return {
    graph: {
      ...existing,
      nodes: [groupNode, ...baseNodes, ...imageNodes],
    },
    groupNode,
    imageNodes,
    syncedReferences,
  }
}

/** Forking a canvas fragment must not update the original subject when the copied anchor or split runs. */
export function remapCharacterAnchor<T extends GraphNode['data']>(data: T, ids: ReadonlyMap<string, string>): T {
  const rawAnchor = data.params?.characterAnchorFor
  const rawSubject = data.params?.characterSubjectId
  if (typeof rawAnchor !== 'string' && typeof rawSubject !== 'string') return data
  const { characterAnchorFor: _a, characterSubjectId: _s, ...params } = data.params ?? {}
  const nextAnchor = typeof rawAnchor === 'string' ? ids.get(rawAnchor) : undefined
  const nextSubject = typeof rawSubject === 'string' ? ids.get(rawSubject) : undefined
  return {
    ...data,
    params: {
      ...params,
      ...(nextAnchor ? { characterAnchorFor: nextAnchor } : {}),
      ...(nextSubject ? { characterSubjectId: nextSubject } : {}),
    },
  }
}
