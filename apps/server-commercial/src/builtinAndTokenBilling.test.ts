import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BUILTIN_MODEL_CATALOG, computeTokenCredits, isPreferredTextModel } from '@hzc/core'
import { SecretBox, Store } from '@hzc/server'
import { ASYNC_PROVIDERS } from '../../server/src/generation'
import { PlatformStore } from './platform'

const tmpDirs: string[] = []
afterEach(() => {
  while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true })
})

describe('built-in model catalog, 0.1x token/call billing, and OpenAI /v1/videos adapter', () => {
  it('prioritizes Gemini 3.8 Flash #1 and seeds all 25 models across image, video, and text gateways', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hzc-builtin-'))
    tmpDirs.push(dir)
    const secrets = new SecretBox(join(dir, 'master.key'))
    const platform = new PlatformStore(join(dir, 'platform.sqlite'), secrets)
    try {
      const added = platform.seedBuiltinCatalog({
        keys: { image: 'sk-test-img', video: 'sgw-test-vid', text: 'sk-test-txt' },
      })
      expect(added).toBe(BUILTIN_MODEL_CATALOG.length)
      expect(platform.seedBuiltinCatalog()).toBe(0) // idempotent

      const pub = platform.listPublicProfiles()
      expect(pub.length).toBe(BUILTIN_MODEL_CATALOG.length)

      const firstLlm = pub.find((p) => p.kind === 'llm')!
      const firstVlm = pub.find((p) => p.kind === 'vlm')!
      expect(firstLlm.model).toBe('gemini-3.8-flash-high')
      expect(isPreferredTextModel(firstLlm)).toBe(true)
      expect(firstLlm.cost?.billingMode).toBe('per_token')
      expect(firstLlm.cost?.inputPerM).toBe(21.6)
      expect(firstLlm.cost?.outputPerM).toBe(180)
      expect(firstLlm.endpoint).toBe('') // masked in commercial public view

      expect(firstVlm.model).toBe('gemini-3.8-flash-high')
      expect(firstVlm.cost?.billingMode).toBe('per_token')

      const imgModels = pub.filter((p) => p.kind === 'image')
      const vidModels = pub.filter((p) => p.kind === 'video')
      expect(imgModels.some((m) => m.model === 'seedream5.0_pro' && m.cost?.billingMode === 'per_call' && m.cost?.amount === 3)).toBe(true)
      expect(imgModels.some((m) => m.model === 'banana2' && m.cost?.billingMode === 'per_call' && m.cost?.amount === 2.8)).toBe(true)
      expect(vidModels.some((m) => m.model === 'veo-3.1-fast' && m.cost?.billingMode === 'per_call' && m.cost?.amount === 86)).toBe(true)
      expect(vidModels.some((m) => m.model === 'sd-2-lower' && m.cost?.billingMode === 'per_call' && m.cost?.amount === 25)).toBe(true)

      // Open/Desktop Store seeding also works and sets 0.1x CNY cost
      const openStore = new Store(join(dir, 'open.sqlite'), secrets)
      expect(openStore.seedBuiltinProfiles({
        keys: { image: 'sk-test-img', video: 'sgw-test-vid', text: 'sk-test-txt' },
      })).toBe(BUILTIN_MODEL_CATALOG.length)
      expect(openStore.seedBuiltinProfiles()).toBe(0)
      const openProfiles = openStore.listProfiles()
      expect(openProfiles.find((p) => p.kind === 'llm')!.model).toBe('gemini-3.8-flash-high')
      openStore.close()
    } finally {
      platform.close()
    }
  })

  it('settles per-token LLM calls accurately at 0.1x official rates and pre-holds/refunds decimal per-call image credits', () => {
    expect(computeTokenCredits({ promptTokens: 1000, completionTokens: 1000 }, 21.6, 180)).toBe(0.2016)

    const dir = mkdtempSync(join(tmpdir(), 'hzc-token-bill-'))
    tmpDirs.push(dir)
    const secrets = new SecretBox(join(dir, 'master.key'))
    const platform = new PlatformStore(join(dir, 'platform.sqlite'), secrets)
    try {
      platform.seedBuiltinCatalog({
        keys: { image: 'sk-test-img', video: 'sgw-test-vid', text: 'sk-test-txt' },
      })
      const userId = '11111111-2222-3333-4444-555555555555'
      const hooks = platform.billingHooksForUser(userId)

      const gemini = platform.listPublicProfiles().find((p) => p.kind === 'llm' && p.model === 'gemini-3.8-flash-high')!
      const banana2 = platform.listPublicProfiles().find((p) => p.kind === 'image' && p.model === 'banana2')!
      const geminiProf = platform.getProfile(gemini.id)!
      const bananaProf = platform.getProfile(banana2.id)!

      // 0 balance -> refused before upstream call
      expect(() =>
        hooks.beforeCall!({ runId: 'r0', projectId: 'p1', nodeId: 'n1', nodeType: 'llm', profile: geminiProf, count: 1 }),
      ).toThrow(/算力积分不足/)

      // Grant 100 credits
      platform.adjustCredits(userId, 100, 'admin_adjust', { note: 'test init' })

      // 1) Token-billed LLM call: 1,000 prompt + 1,000 completion tokens -> -0.2016 credits -> 99.7984
      const holdLlm = hooks.beforeCall!({ runId: 'r1', projectId: 'p1', nodeId: 'n1', nodeType: 'llm', profile: geminiProf, count: 1 })
      expect(platform.getBalance(userId)).toBe(100) // not over-deducted upfront
      hooks.afterCall!({
        runId: 'r1',
        projectId: 'p1',
        nodeId: 'n1',
        nodeType: 'llm',
        profile: geminiProf,
        count: 1,
        ok: true,
        hold: holdLlm,
        usage: { promptTokens: 1000, completionTokens: 1000, totalTokens: 2000 },
      })
      expect(platform.getBalance(userId)).toBe(99.7984)

      // 2) Per-call decimal image call: Nano Banana 2 (2.8 credits) -> 96.9984, then refunded on failure -> 99.7984
      const holdImg = hooks.beforeCall!({ runId: 'r2', projectId: 'p1', nodeId: 'n2', nodeType: 'image-gen', profile: bananaProf, count: 1 })
      expect(platform.getBalance(userId)).toBe(96.9984)
      hooks.afterCall!({
        runId: 'r2',
        projectId: 'p1',
        nodeId: 'n2',
        nodeType: 'image-gen',
        profile: bananaProf,
        count: 1,
        ok: false,
        hold: holdImg,
      })
      expect(platform.getBalance(userId)).toBe(99.7984)
    } finally {
      platform.close()
    }
  })

  it('submits and polls OpenAI-compatible /v1/videos async tasks cleanly', async () => {
    const prevBlock = process.env.HZC_BLOCK_PRIVATE_NETWORK
    process.env.HZC_BLOCK_PRIVATE_NETWORK = '0'
    let polls = 0
    const srv = createServer((req, res) => {
      if (req.method === 'POST' && req.url === '/v1/videos') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ id: 'video_abc123', status: 'queued' }))
        return
      }
      if (req.method === 'GET' && req.url === '/v1/videos/video_abc123') {
        polls++
        res.writeHead(200, { 'content-type': 'application/json' })
        if (polls === 1) {
          res.end(JSON.stringify({ id: 'video_abc123', status: 'in_progress', progress: 45 }))
        } else {
          res.end(JSON.stringify({ id: 'video_abc123', status: 'completed', url: 'https://cdn.example.com/out.mp4' }))
        }
        return
      }
      res.writeHead(404).end()
    })
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
    const port = (srv.address() as { port: number }).port
    try {
      const provider = ASYNC_PROVIDERS['openai-compat']!
      const profile = {
        id: 'p1',
        name: 'Veo 3.1 Fast',
        kind: 'video' as const,
        adapter: 'openai-compat' as const,
        endpoint: `http://127.0.0.1:${port}/v1`,
        secretRef: 's',
        model: 'veo-3.1-fast',
        defaults: {},
        createdAt: '',
        updatedAt: '',
      }
      const input = provider.input!(profile, {
        want: 'video',
        prompt: 'Cyberpunk rain street dolly shot',
        negative: 'blurry',
        images: [],
        duration: 8,
        aspect: '16:9',
        resolution: '720p',
        extra: {},
      })
      expect(input).toMatchObject({ model: 'veo-3.1-fast', seconds: 8, duration: 8, aspect_ratio: '16:9', resolution: '720p' })
      const submitted = await provider.submit(profile, 'sgw-test', input, new AbortController().signal)
      expect(submitted.remoteId).toBe('video_abc123')

      const p1 = await provider.poll(profile, 'sgw-test', submitted, new AbortController().signal)
      expect(p1).toEqual({ state: 'running', progress: '生成中 45%' })

      const p2 = await provider.poll(profile, 'sgw-test', submitted, new AbortController().signal)
      expect(p2).toEqual({ state: 'succeeded', output: { urls: ['https://cdn.example.com/out.mp4'] } })
    } finally {
      srv.close()
      if (prevBlock === undefined) delete process.env.HZC_BLOCK_PRIVATE_NETWORK
      else process.env.HZC_BLOCK_PRIVATE_NETWORK = prevBlock
    }
  })
})
