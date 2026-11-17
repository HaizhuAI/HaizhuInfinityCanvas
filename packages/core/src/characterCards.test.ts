import { describe, expect, it } from 'vitest'
import { ASPECT_RATIOS } from './nodes'
import {
  CHARACTER_DESCRIPTION_LIMIT, CHARACTER_OUTPUTS, CHARACTER_TEMPLATES,
  characterAnchor, characterViews, parseCharacterCard,
} from './characterCards'

const makeJson = (value: unknown) => new File([JSON.stringify(value)], '角色.json', { type: 'application/json' })
const profile = { name: 'Lin 星澜', description: '{{char}} 身高 173 厘米，雾银发色。', personality: '冷静，温柔', outfit: '冰川蓝夹克' }

const bytes = (text: string) => new TextEncoder().encode(text)
const base64 = (u: Uint8Array) => btoa(String.fromCharCode(...u))
const fromBase64 = (str: string) => Uint8Array.from(atob(str), c => c.charCodeAt(0))
const onePixel = fromBase64('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGN4cunQfwAIjgN4r+zGOwAAAABJRU5ErkJggg==')
const sample = { name: profile.name, description: '雾银发色；左侧太阳穴有银色接口。' }
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let i = 8; i; i--) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
  return value
})

function pngChunk(type: string, content: Uint8Array) {
  const chunk = new Uint8Array(content.length + 12)
  const view = new DataView(chunk.buffer)
  view.setUint32(0, content.length)
  chunk.set(bytes(type), 4)
  chunk.set(content, 8)
  const checksum = chunk.subarray(4, -4).reduce((crc, x) => crcTable[(crc ^ x) & 255]! ^ (crc >>> 8), 0xffffffff)
  view.setUint32(chunk.length - 4, checksum ^ 0xffffffff)
  return chunk
}
function pngCardChunk(keyword: string, card: unknown) {
  return pngChunk('tEXt', bytes(keyword + '\0' + base64(bytes(JSON.stringify(card)))))
}
function pngWith(chunks: Uint8Array<ArrayBuffer>[], tail = new Uint8Array(0)) {
  return new File([onePixel.subarray(0, -12), ...chunks, onePixel.subarray(-12), tail], '封面.PNG')
}

describe('importing character cards', () => {
  it('accepts JSON v1, v2 and v3 and imports only visible profile fields', async () => {
    const privateFields = {
      system_prompt: 'private instructions', post_history_instructions: 'private history', first_mes: 'private greeting',
      mes_example: 'private examples', scenario: 'private scene', creator_notes: 'private notes',
      alternate_greetings: ['private greetings'], character_book: { entries: [{ content: 'private lore' }] },
      assets: [{ uri: 'https://example.invalid/private.png' }], extensions: { secret: 'private extension' },
    }
    for (const version of [1, 2, 3] as const) {
      const data = { ...profile, ...privateFields }
      const card = await parseCharacterCard(makeJson(version === 1 ? data
        : { name: 'outdated name', spec: `chara_card_v${version}`, spec_version: `${version}.0`, data }))
      expect(card).toMatchObject({
        name: profile.name, source: `v${version}`, description: 'Lin 星澜 身高 173 厘米，雾银发色。\n服装：冰川蓝夹克\n气质：冷静，温柔',
      })
      expect(JSON.stringify(card)).not.toMatch(/private|https:/)
    }
  })

  it('reads UTF-8 Markdown and BOM-tagged UTF-16 text, with filename fallback', async () => {
    await expect(parseCharacterCard(new File(['# 人物卡\n- **角色名称**：**林星澜**\n雾银长发。'], 'brief.MD'))).resolves.toMatchObject({
      name: '林星澜', description: '# 人物卡\n- **角色名称**：**林星澜**\n雾银长发。', source: 'text',
    })
    const text16 = '\uFEFF职业：灯塔管理员\r\n墨黑短发'
    const utf16 = new Uint8Array(text16.length * 2)
    const view = new DataView(utf16.buffer)
    for (let i = 0; i < text16.length; i++) view.setUint16(i * 2, text16.charCodeAt(i), true)
    await expect(parseCharacterCard(new File([utf16], '江 雨.txt'))).resolves.toMatchObject({
      name: '江 雨', description: '职业：灯塔管理员\n墨黑短发', source: 'text',
    })
    const long = await parseCharacterCard(new File(['甲'.repeat(CHARACTER_DESCRIPTION_LIMIT + 8)], '长设定.txt'))
    expect(long.description).toHaveLength(CHARACTER_DESCRIPTION_LIMIT)
  })

  it('prefers valid CCv3 metadata and removes all non-visual chunks and trailing bytes from the uploaded PNG', async () => {
    const original = pngWith([
      pngCardChunk('chara', { ...profile, name: 'v1 fallback' }),
      pngCardChunk('ccv3', { spec: 'chara_card_v3', data: { ...profile, creator_notes: 'private notes' } }),
      pngChunk('iTXt', bytes('private international metadata')),
      pngChunk('eXIf', bytes('private EXIF metadata')),
    ], bytes('private data after IEND'))
    const card = await parseCharacterCard(original)
    expect(card).toMatchObject({ name: profile.name, source: 'v3' })
    expect(card.reference?.type).toBe('image/png')
    expect(card.reference?.name).toBe(original.name)
    expect(new Uint8Array(await card.reference!.arrayBuffer())).toEqual(onePixel)
  })

  it('uses a valid legacy fallback if a v3 chunk is corrupted', async () => {
    const bad = pngCardChunk('ccv3', { spec: 'chara_card_v3', data: { ...profile, name: '坏卡' } })
    bad[bad.length - 1]! ^= 1
    const legacy = pngCardChunk('chara', { spec: 'chara_card_v2', data: profile })
    await expect(parseCharacterCard(pngWith([bad, legacy]))).resolves.toMatchObject({ name: profile.name, source: 'v2' })
    await expect(parseCharacterCard(pngWith([bad]))).rejects.toThrow('无法读取 PNG 内嵌的角色卡')
  })

  it('keeps a plain PNG as a reference instead of treating it as a broken card', async () => {
    const plain = new File([new Uint8Array(onePixel)], '人物参考.png', { type: 'image/png' })
    expect(await parseCharacterCard(plain)).toEqual({ name: '人物参考', description: '', source: 'image', reference: plain })
  })

  it('rejects malformed cards and unrelated files with a recovery message', async () => {
    await expect(parseCharacterCard(new File(['{'], '角色.json'))).rejects.toThrow('JSON 格式不正确')
    await expect(parseCharacterCard(makeJson({ spec: 'chara_card_v2', name: '不应使用根字段' }))).rejects.toThrow('没有角色姓名')
    await expect(parseCharacterCard(makeJson({ spec: 'other', name: '未知' }))).rejects.toThrow('不支持')
    await expect(parseCharacterCard(new File([' \n '], '空.md'))).rejects.toThrow('没有内容')
    await expect(parseCharacterCard(new File([new Uint8Array(onePixel.subarray(0, -12))], '缺失.png'))).rejects.toThrow('不完整')
    await expect(parseCharacterCard(new File(['fake'], '坏.png'))).rejects.toThrow('内容与 PNG 格式不符')
    await expect(parseCharacterCard(new File(['bad'], '坏.webp'))).rejects.toThrow('内容与文件格式不符')
    await expect(parseCharacterCard(new File(['<svg />'], '危险.svg'))).rejects.toThrow('请选择 JSON')
    await expect(parseCharacterCard(new File([new Uint8Array(1024 * 1024 + 1)], '超长.txt'))).rejects.toThrow('不能超过 1 MB')
  })
})

describe('character studio generation prompts', () => {
  it('keeps one identity across all selected views and includes the requested angles and baseline', () => {
    const ids = CHARACTER_OUTPUTS.map(o => o.id)
    const views = characterViews(sample, 'portrait', ids)
    expect(views.map(v => v.id)).toEqual(ids)
    for (const v of views) {
      expect(v).toMatchObject({ from: [] })
      expect(ASPECT_RATIOS).toContain(v.aspect)
      expect(v.prompt).toContain(sample.name)
      expect(v.prompt).toContain(sample.description)
      expect(v.prompt).toContain('保持同一脸型')
      expect(v.prompt).toContain('避免：')
    }
    const find = (id: string) => views.find(v => v.id === id)!
    expect(find('turnaround').prompt).toMatch(/正面 0°.*90° 侧面.*背面 180°.*同一基线/)
    expect(find('side')).toMatchObject({ aspect: '3:4', prompt: expect.stringContaining('标准 90°') })
    expect(find('back')).toMatchObject({ aspect: '3:4', prompt: expect.stringContaining('标准 180°') })
    expect(find('expressions').prompt).toContain('俏皮眨眼')
    expect(find('emotions').prompt).toContain('担忧')
    expect(find('details').prompt).toContain('微距纹理')
  })

  it('applies one of the three layouts only to the main sheet', () => {
    const layouts = ['竖版白底', '左 30% 为正脸', '左侧 40% 展示']
    CHARACTER_TEMPLATES.forEach((t, i) => {
      const [sheet, portrait] = characterViews(sample, t.id, ['sheet', 'portrait', 'portrait'])
      expect(sheet).toMatchObject({ aspect: t.aspect, prompt: expect.stringContaining(layouts[i]!) })
      expect(portrait).toMatchObject({ aspect: '3:4', prompt: expect.stringContaining('仅一张胸像') })
      expect(portrait?.prompt).not.toContain(layouts[i]!)
    })
    expect(characterViews(sample, 'editorial', [])).toEqual([])
  })

  it('creates a neutral single-image 3:4 anchor for text-only cards', () => {
    expect(characterAnchor(sample, 'sci-fi')).toMatchObject({
      id: 'character-anchor', aspect: '3:4', from: [], prompt: expect.stringContaining('标准 0° 正面'),
    })
  })
})
