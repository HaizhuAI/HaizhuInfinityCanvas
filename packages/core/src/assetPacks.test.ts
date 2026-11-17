import { describe, expect, it } from 'vitest'
import { EMPTY_GRAPH } from './graph'
import {
  AssetPackError,
  BUILTIN_STARTER_PACKS,
  PACK_FORMAT,
  PACK_VERSION,
  packSlug,
  placePackSubjectOnCanvas,
  validateAssetPackManifest,
  workbenchToCanvasGraph,
} from './assetPacks'

describe('assetPacks & workbenchToCanvasGraph', () => {
  it('validates built-in starter packs and rejects path traversal', () => {
    for (const pack of BUILTIN_STARTER_PACKS) {
      const parsed = validateAssetPackManifest(pack)
      expect(parsed.id).toBe(pack.id)
      expect(parsed.subjects.length + parsed.prompts.length).toBeGreaterThan(0)
    }

    expect(() =>
      validateAssetPackManifest({
        format: PACK_FORMAT,
        version: PACK_VERSION,
        name: 'Bad Pack',
        subjects: [],
        assets: [{ id: 'a1', name: 'Leak', kind: 'image', mime: 'image/png', file: 'files/../../secret.png' }],
        prompts: [],
      }),
    ).toThrow(AssetPackError)
  })

  it('generates deterministic slugs for CJK and ASCII names', () => {
    expect(packSlug('Cyber Neon 2077!')).toBe('cyber-neon-2077')
    expect(packSlug('国风奇幻角色包')).toMatch(/^pack-[a-z0-9]+$/)
  })

  it('places a pack subject on canvas and avoids duplicate handles', () => {
    let seq = 0
    const nextId = () => `t${++seq}`
    const first = placePackSubjectOnCanvas(
      EMPTY_GRAPH,
      { name: '林夕', kind: 'character', description: '女记者', images: [{ assetId: 'a1', mime: 'image/png' }] },
      { x: 100, y: 100 },
      nextId,
    )
    expect(first.handle).toBe('林夕')
    expect(first.graph.nodes).toHaveLength(1)

    const second = placePackSubjectOnCanvas(
      first.graph,
      { name: '林夕', kind: 'character', description: '另一版设定', images: [] },
      { x: 100, y: 100 },
      nextId,
    )
    expect(second.handle).toBe('林夕_2')
    expect(second.graph.nodes).toHaveLength(2)
  })

  it('converts a video workbench generation with first/last frames and output into wired canvas nodes', () => {
    let seq = 0
    const res = workbenchToCanvasGraph(
      EMPTY_GRAPH,
      {
        kind: 'video',
        prompt: '主角推门走入霓虹雨夜，缓慢推进',
        negativePrompt: '模糊，水印',
        profileId: 'prof_seedance',
        params: { aspect_ratio: '16:9', duration: 5 },
        firstFrame: { assetId: 'img_first', mime: 'image/png', name: '首帧' },
        lastFrame: { assetId: 'img_last', mime: 'image/png', name: '尾帧' },
        outputs: [{ assetId: 'vid_out_1', mime: 'video/mp4' }],
      },
      { x: 80, y: 80 },
      () => `id${++seq}`,
    )

    expect(res.graph.nodes).toHaveLength(4) // 2 frame nodes + 1 video-gen + 1 video result node
    expect(res.graph.edges).toHaveLength(2)
    expect(res.graph.edges.map((e) => e.targetHandle).sort()).toEqual(['first', 'last'])
    const gen = res.graph.nodes.find((n) => n.id === res.generatorNodeId)!
    expect(gen.type).toBe('video-gen')
    expect(gen.data.profileId).toBe('prof_seedance')
    expect(gen.data.params?.negative_prompt).toBe('模糊，水印')
    expect(res.outputNodeIds).toHaveLength(1)
  })
})
