import type { RefView } from './drama'

export const CHARACTER_CARD_ACCEPT = '.json,.txt,.md,.markdown,.png,.apng,.jpg,.jpeg,.webp'
export const CHARACTER_CARD_MAX_IMAGE_BYTES = 20 * 1024 * 1024
export const CHARACTER_DESCRIPTION_LIMIT = 12000
const MAX_TEXT_BYTES = 1024 * 1024

export type CharacterCardSource = 'v1' | 'v2' | 'v3' | 'text' | 'image'
export interface CharacterCard {
  name: string
  description: string
  source: CharacterCardSource
  /** The visible pixels may be reused. Hidden metadata in a PNG is removed before upload. */
  reference?: File
}

const clean = (text: unknown) => typeof text === 'string' ? text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim() : ''
const asName = (text: unknown) => clean(text).replace(/\s+/g, ' ').slice(0, 80).trim()
const asDescription = (text: string) => text.slice(0, CHARACTER_DESCRIPTION_LIMIT).trim()
const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined

export function parseCharacterJson(input: string | Record<string, unknown>): CharacterCard {
  let value: unknown = input
  if (typeof input === 'string') {
    try { value = JSON.parse(input) } catch { throw new Error('角色卡 JSON 格式不正确，请检查文件或重新导出。') }
  }
  const top = record(value)
  const spec = top?.spec
  const source = spec === 'chara_card_v3' ? 'v3' : spec === 'chara_card_v2' ? 'v2' : 'v1'
  if (spec !== undefined && spec !== 'chara_card_v1' && spec !== 'chara_card_v3' && spec !== 'chara_card_v2') {
    throw new Error('暂不支持这个角色卡版本，请导出 Character Card V1、V2 或 V3。')
  }
  const data = spec === undefined ? top : record(top?.data) ?? (spec === 'chara_card_v1' ? top : undefined)
  const name = asName(data?.name)
  if (!name || !data) throw new Error('角色卡没有角色姓名，请检查 JSON 的 name 字段。')

  // Use an allowlist: the editor never imports chat, creator notes, system instructions,
  // remote assets, or lorebooks from a structured role-playing card.
  const bindName = (field: unknown) => clean(field).replace(/\{\{char\}\}|<bot>/gi, () => name)
  const profile = [
    ['职业', data.occupation],
    ['年龄', data.age],
    ['身高', data.height],
    ['外貌', data.appearance],
    ['服装', data.clothing ?? data.outfit],
    ['主色调', data.palette],
    ['气质', data.personality],
  ] as const
  const description = asDescription([
    bindName(data.description),
    ...profile.flatMap(([label, raw]) => {
      const value = typeof raw === 'number' && Number.isFinite(raw) ? String(raw) : bindName(raw)
      return value ? [`${label}：${value}`] : []
    }),
  ].filter(Boolean).join('\n'))
  return { name, description, source }
}

export function parseCharacterText(rawText: string, fallbackName = '未命名角色'): CharacterCard {
  const text = clean(rawText)
  if (!text) throw new Error('角色卡没有内容，请添加至少一条角色设定。')
  const first = text.match(/^[^\S\n]*(?:#+[^\S\n]*|[-*][^\S\n]+)?\**(?:角色名(?:称|字)?|人物(?:名称|姓名|名)|主角是|姓名|character[^\S\n]+name|name)\**[^\S\n]*[：:][^\S\n]*\**(.+?)\**[^\S\n]*$/im)?.[1]
  return { name: asName(first) || asName(fallbackName) || '未命名角色', description: asDescription(text), source: 'text' }
}

const PNG_SIG = [137, 80, 78, 71, 13, 10, 26, 10]
const JPEG_SIG = [255, 216, 255]
const ascii = (bytes: Uint8Array, start: number, length: number) => String.fromCharCode(...bytes.subarray(start, start + length))
const sig = (bytes: Uint8Array, signature: number[]) => signature.every((b, i) => bytes[i] === b)
const PNG_VISUAL_CHUNKS = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'sRGB', 'gAMA', 'cHRM', 'cICP', 'acTL', 'fcTL', 'fdAT'])
const utf8 = new TextDecoder('utf-8', { fatal: true })

/** Check small metadata chunks before trusting their contents; visual chunk CRCs are unchanged. */
function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function readPng(file: File, bytes: Uint8Array<ArrayBuffer>, name: string): CharacterCard {
  const bit = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const parts: BlobPart[] = [bytes.subarray(0, 8)]
  const chunks = new Map<string, Uint8Array | null>()
  let hasImage = false
  let complete = false
  let visualSize = 8
  let count = 0
  for (let start = 8; start + 12 <= bytes.length;) {
    const size = bit.getUint32(start)
    const type = ascii(bytes, start + 4, 4)
    const data = start + 8
    const end = data + size + 4 // the chunk also has a trailing CRC
    if (++count > 16384 || end > bytes.length || (start === 8 && (type !== 'IHDR' || size !== 13))) break
    if (type === 'IHDR') {
      if (start !== 8) break
      const width = bit.getUint32(data), height = bit.getUint32(data + 4)
      if (!width || !height || width * height > 40_000_000) throw new Error('PNG 图片尺寸无效或超过 4000 万像素，请缩小后重试。')
    }
    if (type === 'tEXt') {
      // CCv3 uses ccv3; SillyTavern's older exports use chara. Both store UTF-8 JSON as base64.
      // https://github.com/kwaroran/character-card-spec-v3/blob/main/SPEC_V3.md
      // https://github.com/SillyTavern/SillyTavern/blob/release/src/character-card-parser.js
      const prefix = ascii(bytes, data, Math.min(size, 5)).toLowerCase()
      if ((prefix === 'ccv3\0' || prefix === 'chara' && size > 5 && bytes[data + 5] === 0)) {
        const key = prefix === 'ccv3\0' ? 'ccv3' : 'chara'
        const payload = size <= MAX_TEXT_BYTES && crc32(bytes.subarray(start + 4, end - 4)) === bit.getUint32(end - 4)
          ? bytes.subarray(data + key.length + 1, end - 4) : null
        if (!chunks.get(key)) chunks.set(key, payload)
      }
    }
    if (PNG_VISUAL_CHUNKS.has(type)) {
      parts.push(bytes.subarray(start, end))
      visualSize += end - start
    }
    if (type === 'IDAT' && size > 0) hasImage = true
    if (type === 'IEND') { complete = size === 0 && hasImage; break }
    start = end
  }
  if (!complete) throw new Error('PNG 文件不完整或已损坏，请重新导出。')

  // Preserve the original pixel data and appearance. Discard text, EXIF, private chunks and
  // data appended after IEND before creating a preview or sharing the image with a model.
  const reference = visualSize === bytes.length && file.type === 'image/png' ? file
    : new File(parts, file.name, { type: 'image/png', lastModified: file.lastModified })
  for (const key of ['ccv3', 'chara']) {
    const payload = chunks.get(key)
    if (!payload) continue
    try {
      const decoded = atob(utf8.decode(payload))
      const card = parseCharacterJson(utf8.decode(Uint8Array.from(decoded, c => c.charCodeAt(0))))
      if (key === 'ccv3' && card.source !== 'v3') continue
      return { ...card, reference }
    } catch { /* An older, valid fallback chunk can still be imported. */ }
  }
  if (chunks.size) throw new Error('无法读取 PNG 内嵌的角色卡，请重新导出，或使用 JSON 角色卡。')
  return { name, description: '', source: 'image', reference }
}

function readText(bytes: Uint8Array): string {
  try {
    // Notepad and other editors can export a BOM-tagged UTF-16 document.
    if (sig(bytes, [255, 254])) return new TextDecoder('utf-16le', { fatal: true }).decode(bytes)
    if (sig(bytes, [254, 255])) return new TextDecoder('utf-16be', { fatal: true }).decode(bytes)
    return utf8.decode(bytes)
  } catch {
    throw new Error('无法读取文本编码，请另存为 UTF-8 后重试。')
  }
}

export async function parseCharacterCard(file: File): Promise<CharacterCard> {
  const ext = file.name.match(/\.([^.]+)$/)?.[1]?.toLowerCase() ?? ''
  const fallback = asName(ext ? file.name.slice(0, -(ext.length + 1)) : file.name) || '未命名角色'
  if (ext === 'json' || ext === 'txt' || ext === 'md' || ext === 'markdown') {
    if (file.size > MAX_TEXT_BYTES) throw new Error('角色卡文本文件不能超过 1 MB。')
    const text = clean(readText(new Uint8Array(await file.arrayBuffer())))
    if (ext === 'json') return parseCharacterJson(text)
    return parseCharacterText(text, fallback)
  }

  if (!['png', 'apng', 'jpg', 'jpeg', 'webp'].includes(ext)) {
    throw new Error('请选择 JSON、TXT、Markdown 角色卡，或 PNG、JPEG、WebP 参考图。')
  }
  if (file.size > CHARACTER_CARD_MAX_IMAGE_BYTES) throw new Error('角色参考图不能超过 20 MB。')
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (ext === 'png' || ext === 'apng') {
    if (!sig(bytes, PNG_SIG)) throw new Error('文件内容与 PNG 格式不符，请重新导出。')
    return readPng(file, bytes, fallback)
  }
  const mime = ext === 'webp' ? 'image/webp' : 'image/jpeg'
  const valid = ext === 'webp' ? bytes.length > 12 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP' : sig(bytes, JPEG_SIG)
  if (!valid) throw new Error('参考图的内容与文件格式不符，请重新导出。')
  return { name: fallback, description: '', source: 'image', reference: file.type === mime ? file : new File([bytes], file.name, { type: mime, lastModified: file.lastModified }) }
}

export const CHARACTER_TEMPLATES = [
  { id: 'editorial', label: '杂志风角色档案', aspect: '3:4', description: '白底竖版，薄线网格与精致衬线字，像官方美术设定集。' },
  { id: 'sci-fi', label: '未来游戏资产档案', aspect: '16:9', description: '横版三栏，人物主视觉、表情与服装拆解、标准三视图。' },
  { id: 'portrait', label: '半写实 3D 四视图', aspect: '16:9', description: '左侧正脸胸像，右侧全身三视图，突出真实皮肤与材质。' },
] as const
export type CharacterTemplateId = (typeof CHARACTER_TEMPLATES)[number]['id']

export const CHARACTER_OUTPUTS = [
  { id: 'sheet', label: '角色设定档案', description: '按模板排版完整档案，整合视图、表情或细节。' },
  { id: 'turnaround', label: '全身三视图', description: '正面、90° 侧面、180° 背面，同尺度对齐。' },
  { id: 'front', label: '正面全身', description: '只出一张正面全身照，可单独用作参考。' },
  { id: 'side', label: '侧面全身', description: '只出一张标准 90° 侧面全身照。' },
  { id: 'back', label: '背面全身', description: '只出一张标准 180° 背面全身照。' },
  { id: 'portrait', label: '正脸特写', description: '单张标准正脸胸像，保留发型、五官和妆容。' },
  { id: 'expressions', label: '面部表情', description: '六宫格正脸：平静、微笑、眨眼、认真、惊讶、思考。' },
  { id: 'emotions', label: '情绪演绎', description: '用目光、面部与姿态表现六种情绪和强度。' },
  { id: 'details', label: '服装与材质', description: '服装拆分、配饰、面料、发妆和色板。' },
] as const
export type CharacterOutputId = (typeof CHARACTER_OUTPUTS)[number]['id']

/** Presets for slicing multi-panel character sheets into single-view reference nodes. */
export const CHARACTER_SPLIT_PRESETS = {
  turnaround: {
    id: 'turnaround',
    label: '三视图 1×3',
    actionLabel: '切分三视图',
    groupTitle: '三视图切分',
    rows: 1,
    cols: 3,
    cells: ['正面全身', '侧面全身', '背面全身'],
  },
  expressions: {
    id: 'expressions',
    label: '六表情 2×3',
    actionLabel: '切分表情',
    groupTitle: '面部表情切分',
    rows: 2,
    cols: 3,
    cells: ['表情 · 平静', '表情 · 温柔微笑', '表情 · 俏皮眨眼', '表情 · 认真专注', '表情 · 轻微惊讶', '表情 · 安静思考'],
  },
  emotions: {
    id: 'emotions',
    label: '六情绪 2×3',
    actionLabel: '切分情绪',
    groupTitle: '情绪演绎切分',
    rows: 2,
    cols: 3,
    cells: ['情绪 · 从容', '情绪 · 喜悦', '情绪 · 担忧', '情绪 · 悲伤', '情绪 · 克制愤怒', '情绪 · 惊讶'],
  },
} as const
export type CharacterSplitPresetId = keyof typeof CHARACTER_SPLIT_PRESETS
export const isCharacterSplitPreset = (value: unknown): value is CharacterSplitPresetId =>
  typeof value === 'string' && Object.prototype.hasOwnProperty.call(CHARACTER_SPLIT_PRESETS, value)

const THREE_VIEWS = '从左到右依次为全身正面 0°、标准 90° 侧面、全身背面 180°。三者使用正交或长焦近似正交的视角，固定机位高度与人物尺度，头顶对齐、鞋底落在同一基线。全身从头发最高点到鞋底完整入镜，双臂自然下垂、双腿自然站立。侧面头部与身体同朝一侧，背面不露五官；服装接缝、发长及各配件的位置在正、侧、背面互相对应。'
const SINGLE_BODY = '画幅 3:4，仅一张完整全身图。正交或长焦近似正交，从头发最高点到鞋底完整入镜，头顶和鞋底均留白。双臂自然下垂、双腿自然站立、人物居中，浅色无缝影棚背景，无文字。'
const FRONT = SINGLE_BODY + ' 标准 0° 正面；眼睛平视，头、肩、髋、足都正对镜头。'
const SIX_FACES = '两行三列，按顺序呈现平静、温柔微笑、俏皮眨眼、认真专注、轻微惊讶、安静思考。锁定构图、镜头、发型、妆容、光线、服装和五官；仅调整眉眼、嘴角与细微面部肌肉。保留完整头顶与肩颈。'
const NO_ARTIFACTS = '不同人物身份，年龄漂移，五官变形，过度磨皮，蜡质皮肤，五官不对称失真，多余肢体，手指变形，服装或配色漂移，错误比例，杂乱背景，遮挡，低清晰度，过度饱和，Q版，儿童卡通风，水印'
const STYLE: Record<CharacterTemplateId, string> = {
  editorial: '高级美术设定集、半写实拟人 3D CG，白色无缝背景，柔和摄影棚灯光，自然精细的皮肤、布料和发丝，质感像高端时装目录。',
  'sci-fi': '电影级写实 3D CG 游戏资产提案，清透冷色影棚光、PBR 材质、精密接缝、真实皮肤细纹。保持角色资料中的职业、服装和配色，仅采用未来感版式，不自行增添装甲或改造角色。',
  portrait: '高精度半写实 3D CG，融合国漫的精致轮廓与 BJD 的细腻五官，保留真实人体骨骼比例、毛孔和皮肤次表面散射、自然眼球湿润度、清晰发丝和 PBR 衣料。浅灰影棚背景，左上柔和主光，右侧弱补光。',
}
const LAYOUT: Record<CharacterTemplateId, string> = {
  editorial: '画幅 3:4，竖版白底，留白充足。顶部大号角色名和短标语；左栏为基础资料，中间为全身三视图，右栏为 2×3 表情头像；底部为服装与配件拆解、材料特写、色板、角色简介、关键词和签名区。细分栏、精致衬线字、有呼吸感。文字简短；无法正确排字时以有节奏的版面和栏位完整为先。',
  'sci-fi': '画幅 16:9，顶部 10%–12% 放「人物设定档案」、角色姓名、资料中明确提供的角色编号或徽章。下方三栏：左 30% 为正脸或胸像和少量身份标签；中 27% 为 2×3 表情头像、服饰配件拆解及色卡；右 43% 为三个占该区高度约 72%–78% 的全身视图。从头顶到鞋底都要可见，三个区域互不遮盖。',
  portrait: '画幅 16:9，浅灰底四视图。左侧 40% 展示大幅正脸胸像：双眼平视，头部居中端正，完整显示发型、五官、妆容、发饰、耳饰和肩颈细节；右侧 60% 并排显示同一角色的三个标准全身视图。发饰、色彩、材质与服装图案在胸像和全身中完全对应。不放装饰性文字或标签。',
}

export function characterViews(
  character: { name: string; description: string },
  templateId: CharacterTemplateId,
  selectedOutputIds: readonly CharacterOutputId[],
): RefView[] {
  const template = CHARACTER_TEMPLATES.find(t => t.id === templateId) ?? CHARACTER_TEMPLATES[0]
  const selected = new Set(selectedOutputIds)
  const tasks: Record<CharacterOutputId, { aspect: string; layout: string; negative: string }> = {
    sheet: { aspect: template.aspect, layout: [LAYOUT[template.id], THREE_VIEWS, template.id === 'portrait' ? '' : SIX_FACES].filter(Boolean).join('\n'), negative: '栏目重叠，满版海报，标题遮挡角色，重复栏位' },
    turnaround: { aspect: '16:9', layout: `画幅 16:9，仅呈现三张并排标准全身图，干净的中性影棚背景，无文字。\n${THREE_VIEWS}`, negative: '头顶或鞋底出框，三分之四角度，透视夸张，人物高低不齐，侧面看向镜头' },
    front: { aspect: '3:4', layout: FRONT, negative: '脚底出框，头顶出框，三分之四角度，歪头，重心偏移，多格排版' },
    side: { aspect: '3:4', layout: SINGLE_BODY + ' 标准 90° 侧面朝画面右边；头部、躯干和脚尖朝同一方向，只见近侧单眼。保留原始配饰的左右位置。', negative: '脚底出框，头顶出框，能看见双眼，三分之四角度，转头看镜头，多格排版' },
    back: { aspect: '3:4', layout: SINGLE_BODY + ' 标准 180° 背向镜头；不露五官，完整显示后脑、发长、服装背部接缝、配件背部和鞋跟。', negative: '脚底出框，头顶出框，露出五官，回头，三分之四角度，多格排版' },
    portrait: { aspect: '3:4', layout: '画幅 3:4，仅一张胸像正脸特写。端正平视镜头、头部不偏转，保留从头顶到锁骨下沿，明确呈现发际线、瞳孔、真实皮肤、妆容、发饰、耳饰和肩颈服装。浅色无缝影棚背景，无文字。', negative: '头顶出框，歪头，仰拍或俯拍，张嘴夸大表情，多格排版' },
    expressions: { aspect: '4:3', layout: `画幅 4:3，六张同尺寸的正脸肩像，无文字，纯色影棚背景。\n${SIX_FACES}`, negative: '夸张搞怪五官，头部转向或倾斜，六格之间出现妆发或年龄变化' },
    emotions: { aspect: '4:3', layout: '画幅 4:3，两行三列胸像，无文字，镜头和光线固定。顺序为：从容（放松肩颈）、喜悦（眼角与嘴角自然上提）、担忧（收拢眉头与肩部）、悲伤（眼神下沉、嘴角微垂）、克制愤怒（视线集中、轻收下颌）、惊讶（睁大双眼、肩颈轻扬）。用眼神、面部肌肉与细微姿态区分情绪，保留真实的过渡幅度和自然皮肤褶皱。', negative: '同一种神情，恐怖扭曲，夸张漫画符号，光线或造型变化' },
    details: { aspect: '16:9', layout: '画幅 16:9，横版资产细节板。独立分格展示角色原有服装的结构与正背面细节、原有配件、发妆与皮肤细节、衣料与五金的微距纹理和从设定提取的色板。保留纹样、接缝位置与材料厚度；不凭空加配饰、换衣或改色。用留白隔开所有小组。', negative: '凭空出现的道具，无关服装，悬空或熔融的结构，颜色和质地失真' },
  }
  const name = asName(character.name)
  const description = asDescription(clean(character.description))
  return CHARACTER_OUTPUTS.filter(o => selected.has(o.id)).map(o => {
    const task = tasks[o.id]
    return {
      id: o.id,
      label: o.label,
      aspect: task.aspect,
      from: [],
      negative: `${NO_ARTIFACTS}，${task.negative}`,
      prompt: [
        `【出图任务】${o.label} · ${name}`,
        task.layout,
        '',
        '【固定角色】',
        `角色姓名：${name}`,
        description || '以已附的参考图为准；未提供参考图时，先确定统一外形，所有格子严格复用。',
        '',
        '【身份与渲染规则】',
        '如果附有参考图，以原始角色参考图锁定身份。保持同一脸型、年龄、肤色、身材比例、发型发色、妆容、服装结构、标记及配件侧别；不得镜像配件或重设角色。角色资料用于确定身份与外观；画幅、机位与排版以本任务为准。',
        STYLE[template.id],
        '避免：' + NO_ARTIFACTS + '，' + task.negative + '。',
      ].join('\n'),
    }
  })
}


/** An editable, neutral source image for a text-only card. Branch every other output from it. */
export function characterAnchor(character: { name: string; description: string }, templateId: CharacterTemplateId): RefView {
  const front = characterViews(character, templateId, ['front'])[0]!
  return { ...front, id: 'character-anchor', label: '身份锚点 · 正面全身' }
}
