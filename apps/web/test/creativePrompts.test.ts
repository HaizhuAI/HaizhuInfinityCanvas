import { describe, expect, it } from 'vitest'
import { CREATOR_POSTS } from '../src/promptCollections/creatorSources'
import { ASPECT_RATIOS, checkConnection } from '@hzc/core'
import { CREATIVE_PROMPTS as cards, makePromptPair, matchPrompt, promptFields, renderPrompt } from '../src/creativePrompts'

describe('offline prompt collection', () => {
  it('covers all thirteen recommendations and distinguishes licensed originals from editorial adaptations', () => {
    const sourced = cards.filter(c => c.origin)
    expect(sourced).toHaveLength(95)
    expect(new Set(sourced.map(c => c.origin!.post))).toEqual(new Set(Object.values(CREATOR_POSTS)))
    const licensed = sourced.filter(c => c.origin!.original)
    expect(licensed).toHaveLength(47)
    expect(licensed.filter(c => c.origin!.credit?.includes('NanmiCoder'))).toHaveLength(39)
    for (const c of licensed) {
      expect(c.origin!.original!.trim().length).toBeGreaterThan(20)
      expect(c.origin!.upstream).toMatch(/^https:\/\/github\.com\/[^/]+\/[^/]+\/blob\/[0-9a-f]{40}\//)
      expect(c.origin!.original).not.toMatch(/\{\{/)
    }
    for (const c of sourced) {
      expect(matchPrompt(c, '@' + c.origin!.via)).toBe(true)
      expect(['director','llm','image-gen','video-gen']).toContain(c.target)
    }
    expect(cards.filter(c => c.category === '官网设计')).toHaveLength(6)
  })
  it('keeps IDs, titles and authored prompt bodies distinct; every field renders a usable default', () => {
    for (const prop of ['id','title','body'] as const) expect(new Set(cards.map(c => c[prop])).size).toBe(cards.length)
    for (const c of cards) {
      const fields = promptFields(c)
      expect(fields.length, c.id).toBeGreaterThan(0)
      expect(fields.every(([name, value]) => !!name.trim() && !!value.trim()), c.id).toBe(true)
      expect(renderPrompt(c, {}), c.id).not.toMatch(/\{\{|\}\}/)
      if (c.aspect) expect(ASPECT_RATIOS).toContain(c.aspect)
    }
  })

  it('builds a valid first-frame wire for each pair, preserving user-edited text and shared fields', () => {
    const frames = cards.filter(c => c.companionId && c.target === 'image-gen')
    expect(frames).toHaveLength(52)
    for (const frame of frames) {
      const motion = cards.find(c => c.id === frame.companionId)!
      expect(motion.companionId).toBe(frame.id)
      expect(promptFields(frame)).toEqual(promptFields(motion))
      const values = Object.fromEntries(promptFields(frame).map(([k]) => [k, '@测试主体']))
      const still = renderPrompt(frame, values), moving = renderPrompt(motion, values)
      expect(still).toContain('@测试主体')
      expect(moving).toContain('@测试主体')
      let seq = 0
      const graph = makePromptPair(frame, still + ' 保留左肩徽章。', motion, moving, () => String(++seq))
      expect(graph.nodes.map(n => n.data.text)).toEqual([still + ' 保留左肩徽章。', moving])
      expect(checkConnection(graph.nodes, [], graph.edges[0]!)).toEqual({ ok:true })
    }
  })

  it('finds Muse stills and motion separately and routes comic scripts to the comic director', () => {
    expect(cards.filter(c => matchPrompt(c, 'muse 真实感 生图'))).toHaveLength(20)
    expect(cards.filter(c => matchPrompt(c, 'Muse 电影镜头'))).toHaveLength(20)
    const directors = cards.filter(c => c.category === '漫剧导演')
    expect(directors).toHaveLength(16)
    expect(directors.every(c => c.target === 'director' && c.directorSkill === 'motion-comic-storyboard' && c.shots! >= 3 && c.shots! <= 12)).toBe(true)
  })
})
