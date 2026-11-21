import { findFreeSpot } from './layout'
import { characterHandle } from './characterCanvas'
import type { GraphEdge, GraphNode, ProjectGraph } from './graph'
import { MAX_SUBJECT_IMAGES, SUBJECT_KINDS, subjectsOf, type SubjectImage, type SubjectKind } from './subjects'

export type ServerEdition = 'open' | 'commercial'

export const PACK_FORMAT = 'haizhu-asset-pack' as const
export const PACK_VERSION = 1 as const
export const MAX_PACK_ITEMS = 120

export type PackSource = 'builtin' | 'user' | 'platform'
export type PackPromptTarget = 'image' | 'video' | 'general'

export interface AssetPackSubjectManifest {
  id: string
  name: string
  kind: SubjectKind
  description: string
  /** relative paths inside the zip archive (e.g. "files/linxi-1.png") */
  files?: string[]
}

export interface AssetPackMediaManifest {
  id: string
  name: string
  kind: 'image' | 'video' | 'audio'
  mime: string
  /** relative path inside the zip archive (e.g. "files/rain-alley.png") */
  file: string
}

export interface AssetPackPromptManifest {
  id: string
  title: string
  text: string
  target?: PackPromptTarget
}

export interface AssetPackManifest {
  format: typeof PACK_FORMAT
  version: typeof PACK_VERSION
  id: string
  name: string
  description: string
  author?: string
  license?: string
  /** Media rights notices and source URLs, preserved in portable archives. */
  attribution?: string
  tags?: string[]
  subjects: AssetPackSubjectManifest[]
  assets: AssetPackMediaManifest[]
  prompts: AssetPackPromptManifest[]
}

export interface AssetPackResolvedSubject {
  id: string
  name: string
  kind: SubjectKind
  description: string
  /** resolved file entries (in a workspace asset store or pack file endpoint) */
  files: { file: string; mime: string }[]
}

export interface AssetPackSummary {
  id: string
  name: string
  description: string
  source: PackSource
  author?: string
  license?: string
  tags: string[]
  counts: {
    subjects: number
    assets: number
    prompts: number
  }
  importedAt?: string
  coverFile?: string
}

export interface AssetPackDetail extends AssetPackSummary {
  attribution?: string
  subjects: AssetPackResolvedSubject[]
  assets: AssetPackMediaManifest[]
  prompts: AssetPackPromptManifest[]
}

export class AssetPackError extends Error {}

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const SAFE_FILE_RE = /^files\/[A-Za-z0-9._-]{1,120}$/

export function packSlug(raw: string): string {
  const ascii = raw
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  if (ascii && SLUG_RE.test(ascii)) return ascii
  // deterministic readable slug for pure CJK names
  let hash = 2166136261
  for (let i = 0; i < raw.length; i++) {
    hash ^= raw.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return `pack-${(hash >>> 0).toString(36)}`
}

export function isPackSlug(v: unknown): v is string {
  return typeof v === 'string' && v.length >= 2 && v.length <= 64 && SLUG_RE.test(v)
}

export function isSafePackFilePath(p: unknown): p is string {
  return typeof p === 'string' && SAFE_FILE_RE.test(p) && !p.includes('..')
}

export function validateAssetPackManifest(raw: unknown): AssetPackManifest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AssetPackError('素材包清单必须是 JSON 对象')
  }
  const o = raw as Record<string, unknown>
  if (o.format !== PACK_FORMAT || o.version !== PACK_VERSION) {
    throw new AssetPackError(`不是有效的海柱素材包清单（需要 format="${PACK_FORMAT}", version=${PACK_VERSION}）`)
  }
  const name = typeof o.name === 'string' ? o.name.trim().slice(0, 80) : ''
  if (!name) throw new AssetPackError('素材包缺少名称（name）')
  const id = typeof o.id === 'string' && isPackSlug(o.id.trim()) ? o.id.trim() : packSlug(name)
  const description = typeof o.description === 'string' ? o.description.trim().slice(0, 600) : ''
  const author = typeof o.author === 'string' && o.author.trim() ? o.author.trim().slice(0, 80) : undefined
  const license = typeof o.license === 'string' && o.license.trim() ? o.license.trim().slice(0, 60) : undefined
  const tags = Array.isArray(o.tags)
    ? o.tags.filter((t): t is string => typeof t === 'string' && !!t.trim()).map((t) => t.trim().slice(0, 24)).slice(0, 12)
    : []

  const rawSubjects = Array.isArray(o.subjects) ? o.subjects : []
  const rawAssets = Array.isArray(o.assets) ? o.assets : []
  const rawPrompts = Array.isArray(o.prompts) ? o.prompts : []
  if (rawSubjects.length + rawAssets.length + rawPrompts.length > MAX_PACK_ITEMS) {
    throw new AssetPackError(`素材包条目过多（最多 ${MAX_PACK_ITEMS} 项）`)
  }
  if (rawSubjects.length + rawAssets.length + rawPrompts.length === 0) {
    throw new AssetPackError('素材包至少需要包含一个角色/主体、媒体素材或提示词预设')
  }

  const subjects: AssetPackSubjectManifest[] = rawSubjects.map((item, idx) => {
    if (!item || typeof item !== 'object') throw new AssetPackError(`subjects[${idx}] 格式无效`)
    const s = item as Record<string, unknown>
    const rawName = typeof s.name === 'string' ? s.name.trim().replace(/^@+/, '').replace(/\s+/g, '') : ''
    if (!rawName) throw new AssetPackError(`subjects[${idx}] 缺少角色/主体名`)
    const kind = (SUBJECT_KINDS as readonly unknown[]).includes(s.kind) ? (s.kind as SubjectKind) : 'character'
    const desc = typeof s.description === 'string' ? s.description.trim().slice(0, 4000) : ''
    const files = Array.isArray(s.files)
      ? s.files.map((f) => {
          if (!isSafePackFilePath(f)) throw new AssetPackError(`subjects[${idx}] 包含非法文件路径`)
          return f
        }).slice(0, MAX_SUBJECT_IMAGES)
      : []
    return {
      id: typeof s.id === 'string' && s.id.trim() ? s.id.trim().slice(0, 48) : `sub-${idx + 1}`,
      name: rawName.slice(0, 24),
      kind,
      description: desc,
      files,
    }
  })

  const assets: AssetPackMediaManifest[] = rawAssets.map((item, idx) => {
    if (!item || typeof item !== 'object') throw new AssetPackError(`assets[${idx}] 格式无效`)
    const a = item as Record<string, unknown>
    const aName = typeof a.name === 'string' && a.name.trim() ? a.name.trim().slice(0, 120) : `素材 ${idx + 1}`
    const kind = a.kind === 'image' || a.kind === 'video' || a.kind === 'audio' ? a.kind : undefined
    if (!kind) throw new AssetPackError(`assets[${idx}] 类型必须是 image / video / audio`)
    const mime = typeof a.mime === 'string' && a.mime.startsWith(`${kind}/`) ? a.mime : `${kind}/${kind === 'image' ? 'png' : kind === 'video' ? 'mp4' : 'mpeg'}`
    if (!isSafePackFilePath(a.file)) throw new AssetPackError(`assets[${idx}] 包含非法文件路径`)
    return {
      id: typeof a.id === 'string' && a.id.trim() ? a.id.trim().slice(0, 48) : `asset-${idx + 1}`,
      name: aName,
      kind,
      mime,
      file: a.file,
    }
  })

  const prompts: AssetPackPromptManifest[] = rawPrompts.map((item, idx) => {
    if (!item || typeof item !== 'object') throw new AssetPackError(`prompts[${idx}] 格式无效`)
    const p = item as Record<string, unknown>
    const title = typeof p.title === 'string' && p.title.trim() ? p.title.trim().slice(0, 80) : `提示词 ${idx + 1}`
    const text = typeof p.text === 'string' ? p.text.trim().slice(0, 8000) : ''
    if (!text) throw new AssetPackError(`prompts[${idx}] 内容不能为空`)
    const target: PackPromptTarget = p.target === 'image' || p.target === 'video' ? p.target : 'general'
    return {
      id: typeof p.id === 'string' && p.id.trim() ? p.id.trim().slice(0, 48) : `prompt-${idx + 1}`,
      title,
      text,
      target,
    }
  })

  return {
    format: PACK_FORMAT,
    version: PACK_VERSION,
    id,
    name,
    description,
    author,
    license,
    ...(typeof o.attribution === 'string' && o.attribution.trim() ? { attribution: o.attribution.trim().slice(0, 12000) } : {}),
    tags,
    subjects,
    assets,
    prompts,
  }
}

/** Built-in starter packs available out-of-the-box in both Open/Desktop and Commercial editions. */
export const BUILTIN_STARTER_PACKS: readonly AssetPackManifest[] = [
  {
    format: PACK_FORMAT,
    version: PACK_VERSION,
    id: 'starter-short-drama',
    name: '短剧与漫剧核心预设包',
    description: '内含都市悬疑与国风奇幻常用角色主体设定、场景基底与分镜级生图/视频提示词模板，即点即用。',
    author: 'Haizhu Studio',
    license: 'MIT',
    tags: ['短剧', '角色设定', '分镜运镜'],
    subjects: [
      {
        id: 'char-linxi',
        name: '林夕',
        kind: 'character',
        description: '24岁青年女调查记者，齐肩冷茶色短发，清冷克制的眼神，深灰廓形风衣配白衬衫，斜挎旧相机包，电影感写实光影。',
        files: [],
      },
      {
        id: 'char-shenye',
        name: '沈夜',
        kind: 'character',
        description: '28岁古籍修复师，黑框细边眼镜，温润沉静，藏青色立领长衫外搭深棕羊毛大衣，指节分明。',
        files: [],
      },
      {
        id: 'scene-rain-neon',
        name: '霓虹雨巷',
        kind: 'scene',
        description: '潮湿反光的青石老街夜晚，暖黄面馆招牌与冷蓝霓虹灯牌交错倒映在积水中，薄雾弥漫，浅景深电影构图。',
        files: [],
      },
    ],
    assets: [],
    prompts: [
      {
        id: 'p-char-anchor',
        title: '电影感角色定妆标准照',
        text: '@林夕 站立在柔和戏剧侧逆光中，中近景平视镜头，服饰纹理清晰，眼神聚焦，35mm定焦镜头，胶片颗粒质感，纯净暗调背景。',
        target: 'image',
      },
      {
        id: 'p-rain-dialogue',
        title: '雨夜街角双人对峙运镜',
        text: '@林夕 与 @沈夜 在 @霓虹雨巷 屋檐下相对而立，雨水顺着伞沿滴落，镜头从侧面中景缓慢推进至人物特写，呼吸白雾清晰可见，无字幕无水印。',
        target: 'video',
      },
      {
        id: 'p-anime-action',
        title: '高燃漫剧高速跟拍镜头',
        text: '日式剧场版动画质感，主角在飞檐上疾驰跃起，披风随狂风猎猎作响，低角度广角手持高速跟拍，闪电照亮夜空轮廓，单镜头流畅运动。',
        target: 'video',
      },
    ],
  },
  {
    format: PACK_FORMAT,
    version: PACK_VERSION,
    id: 'starter-commercial-product',
    name: '商业视觉与电商质感包',
    description: '面向品牌海报、产品棚拍与商业短视频的光影材质主体及高转化运镜模板。',
    author: 'Haizhu Studio',
    license: 'MIT',
    tags: ['电商海报', '产品摄影', '商业视频'],
    subjects: [
      {
        id: 'prod-perfume',
        name: '琥珀香水瓶',
        kind: 'product',
        description: '极简几何切割透明玻璃瓶身，琥珀色液体，哑光黑磁吸瓶盖，正面烫金极简徽标，边缘折射细腻焦散光斑。',
        files: [],
      },
      {
        id: 'scene-stone-studio',
        name: '微水泥光影展台',
        kind: 'scene',
        description: '暖灰微水泥几何阶梯展台，一束柔和百叶窗晨光斜射在台面，点缀干枯尤加利枝叶投影，高级极简商业静物布光。',
        files: [],
      },
    ],
    assets: [],
    prompts: [
      {
        id: 'p-product-kv',
        title: '高级商业静物主视觉 KV',
        text: '@琥珀香水瓶 置于 @微水泥光影展台 中央，微距平视构图，玻璃焦散光影晶莹剔透，哈苏中画幅商业摄影，8K超高解析度，干净留白便于排版。',
        target: 'image',
      },
      {
        id: 'p-product-orbit',
        title: '产品微距环绕流光展示',
        text: '@琥珀香水瓶 在 @微水泥光影展台 上静置，一束暖金光线缓缓扫过瓶身折射出流动焦散，镜头平滑环绕推进，水面泛起细微涟漪，高级商业广告质感。',
        target: 'video',
      },
    ],
  },
]

/** Insert a subject from an Asset Pack onto a canvas without colliding with existing nodes or breaking handles. */
export function placePackSubjectOnCanvas(
  existing: ProjectGraph,
  subject: { name: string; kind: SubjectKind; description: string; images: SubjectImage[] },
  at: { x: number; y: number } | undefined,
  id: () => string,
): { graph: ProjectGraph; nodeId: string; handle: string } {
  const inUse = new Set(subjectsOf(existing).map((s) => s.name))
  const handle = characterHandle(subject.name, inUse)
  const spot = findFreeSpot(existing.nodes, at ?? { x: 80, y: 80 }, { w: 320, h: 380 })
  const node: GraphNode = {
    id: `n_${id()}`,
    type: 'subject',
    position: spot,
    data: {
      label: `@${handle}`,
      text: subject.description,
      params: {
        name: handle,
        kind: subject.kind,
        images: subject.images.slice(0, MAX_SUBJECT_IMAGES),
      },
    },
  }
  return {
    graph: {
      version: 1,
      nodes: [...existing.nodes, node],
      edges: existing.edges,
    },
    nodeId: node.id,
    handle,
  }
}

export interface WorkbenchCanvasTransfer {
  kind: 'image' | 'video'
  prompt: string
  negativePrompt?: string
  profileId?: string
  params?: Record<string, unknown>
  /** generated media assets (if already generated in the workbench) */
  outputs?: { assetId: string; mime: string }[]
  /** optional upstream reference media connected to the generator node */
  firstFrame?: { assetId: string; mime: string; name?: string }
  lastFrame?: { assetId: string; mime: string; name?: string }
  references?: { assetId: string; mime: string; name?: string }[]
}

/**
 * Materialise an Image/Video Workbench creation onto an Infinite Canvas as standard editable nodes:
 * creates upstream reference image nodes (if any), wires them into an `image-gen` / `video-gen` node,
 * and optionally places standalone output media nodes beside it for immediate shot-splitting / slicing.
 */
export function workbenchToCanvasGraph(
  existing: ProjectGraph,
  item: WorkbenchCanvasTransfer,
  at: { x: number; y: number } | undefined,
  id: () => string,
): {
  graph: ProjectGraph
  generatorNodeId: string
  outputNodeIds: string[]
  addedNodeIds: string[]
} {
  const refs = [
    ...(item.firstFrame ? [{ role: 'first' as const, ...item.firstFrame }] : []),
    ...(item.lastFrame ? [{ role: 'last' as const, ...item.lastFrame }] : []),
    ...(item.references ?? []).map((r) => ({ role: 'ref' as const, ...r })),
  ]
  const outputs = item.outputs ?? []
  const cols = (refs.length ? 1 : 0) + 1 + (outputs.length > 1 ? 1 : 0)
  const rows = Math.max(1, refs.length, outputs.length > 1 ? outputs.length : 1)
  const base = findFreeSpot(existing.nodes, at ?? { x: 120, y: 120 }, { w: cols * 390, h: rows * 380 })

  const addedNodes: GraphNode[] = []
  const addedEdges: GraphEdge[] = []
  const genX = refs.length ? base.x + 390 : base.x
  const genY = base.y

  refs.forEach((ref, idx) => {
    const refNodeId = `n_${id()}`
    addedNodes.push({
      id: refNodeId,
      type: 'image',
      position: { x: base.x, y: base.y + idx * 360 },
      data: {
        label: ref.name ?? (ref.role === 'first' ? '首帧参考' : ref.role === 'last' ? '尾帧参考' : `参考图 ${idx + 1}`),
        assetId: ref.assetId,
        mime: ref.mime,
      },
    })
    const targetHandle = item.kind === 'video'
      ? (ref.role === 'first' ? 'first' : ref.role === 'last' ? 'last' : 'ref')
      : 'ref'
    addedEdges.push({
      id: `e_${id()}`,
      source: refNodeId,
      sourceHandle: 'out',
      target: '__GEN__',
      targetHandle,
    })
  })

  const genNodeId = `n_${id()}`
  for (const e of addedEdges) {
    if (e.target === '__GEN__') e.target = genNodeId
  }

  const cleanParams: Record<string, unknown> = { ...(item.params ?? {}) }
  if (item.negativePrompt?.trim()) cleanParams.negative_prompt = item.negativePrompt.trim()

  const shortPrompt = item.prompt.trim().replace(/\s+/g, ' ').slice(0, 24)
  addedNodes.push({
    id: genNodeId,
    type: item.kind === 'image' ? 'image-gen' : 'video-gen',
    position: { x: genX, y: genY },
    data: {
      label: shortPrompt ? `${item.kind === 'image' ? '生图' : '视频'} · ${shortPrompt}` : (item.kind === 'image' ? '工作台生图' : '工作台视频'),
      text: item.prompt,
      ...(item.profileId ? { profileId: item.profileId } : {}),
      params: cleanParams,
    },
  })

  const outputNodeIds: string[] = []
  outputs.forEach((out, idx) => {
    const outNodeId = `n_${id()}`
    outputNodeIds.push(outNodeId)
    addedNodes.push({
      id: outNodeId,
      type: item.kind,
      position: { x: genX + 390, y: base.y + idx * 360 },
      data: {
        label: outputs.length > 1
          ? `${shortPrompt || (item.kind === 'image' ? '工作台图片' : '工作台视频')} #${idx + 1}`
          : `${shortPrompt || (item.kind === 'image' ? '工作台图片' : '工作台视频')}`,
        assetId: out.assetId,
        mime: out.mime,
      },
    })
  })

  return {
    graph: {
      version: 1,
      nodes: [...existing.nodes, ...addedNodes],
      edges: [...existing.edges, ...addedEdges],
    },
    generatorNodeId: genNodeId,
    outputNodeIds,
    addedNodeIds: addedNodes.map((n) => n.id),
  }
}
