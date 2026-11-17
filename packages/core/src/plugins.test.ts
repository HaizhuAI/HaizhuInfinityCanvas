import { describe, expect, it } from 'vitest'
import {
  BUILTIN_PLUGINS,
  isComfyApiWorkflow,
  parsePluginManifest,
  profileInputFromPlugin,
  readByPath,
  renderPluginTemplate,
} from './plugins'

describe('plugins (@hzc/core)', () => {
  it('validates all built-in plugins cleanly', () => {
    expect(BUILTIN_PLUGINS.length).toBeGreaterThanOrEqual(7)
    for (const bp of BUILTIN_PLUGINS) {
      const parsed = parsePluginManifest(bp)
      expect(parsed.id).toBe(bp.id)
      const prof = profileInputFromPlugin(parsed)
      expect(prof.adapter).toBe(bp.pluginKind === 'comfy-workflow' ? 'comfyui' : 'custom-http')
      expect(prof.defaults).toEqual({ _plugin: bp.id })
    }
  })

  it('auto-detects and wraps raw ComfyUI Save (API Format) workflow JSON', () => {
    const rawComfy = {
      '3': {
        class_type: 'KSampler',
        inputs: { seed: 123, steps: 20, cfg: 8, model: ['4', 0], positive: ['6', 0], negative: ['7', 0], latent_image: ['5', 0] },
      },
      '4': {
        class_type: 'CheckpointLoaderSimple',
        inputs: { ckpt_name: 'dreamshaperXL.safetensors' },
      },
      '5': {
        class_type: 'EmptyLatentImage',
        inputs: { width: 1024, height: 1024, batch_size: 1 },
      },
      '6': {
        class_type: 'CLIPTextEncode',
        inputs: { text: 'a cat', clip: ['4', 1] },
        _meta: { title: 'Positive' },
      },
      '7': {
        class_type: 'CLIPTextEncode',
        inputs: { text: 'blurry', clip: ['4', 1] },
        _meta: { title: 'Negative' },
      },
      '8': {
        class_type: 'SaveImage',
        inputs: { filename_prefix: 'ComfyUI', images: ['3', 0] },
      },
    }
    expect(isComfyApiWorkflow(rawComfy)).toBe(true)
    const plugin = parsePluginManifest(rawComfy, 'Anime XL Portrait.api.json')
    expect(plugin.pluginKind).toBe('comfy-workflow')
    expect(plugin.modelKind).toBe('image')
    expect(plugin.recommendedModels).toEqual(['dreamshaperXL.safetensors'])
    expect(plugin.bindings?.modelNode).toBe('4')
    expect(plugin.bindings?.promptNode).toBe('6')
    expect(plugin.bindings?.negativeNode).toBe('7')
    expect(plugin.bindings?.samplerNode).toBe('3')
  })

  it('renders templates without eval and extracts nested wildcard paths', () => {
    const tpl = {
      model: '{{model}}',
      prompt: ' Draw: {{prompt}} ',
      duration: '{{duration}}',
      optional: '{{unused}}',
      arr: ['{{first_frame}}', '{{last_frame}}'],
    }
    const rendered = renderPluginTemplate(tpl, {
      model: 'viduq1',
      prompt: 'rainy alley',
      duration: 5,
      first_frame: 'data:image/png;base64,AAA',
    })
    expect(rendered).toEqual({
      model: 'viduq1',
      prompt: ' Draw: rainy alley ',
      duration: 5,
      arr: ['data:image/png;base64,AAA'],
    })

    const apiResp = {
      candidates: [
        {
          content: {
            parts: [{ text: 'ok' }, { inlineData: { data: 'BASE64_IMG_1' } }, { inlineData: { data: 'BASE64_IMG_2' } }],
          },
        },
      ],
    }
    expect(readByPath(apiResp, 'candidates.*.content.parts.*.inlineData.data')).toEqual(['BASE64_IMG_1', 'BASE64_IMG_2'])
  })
})
