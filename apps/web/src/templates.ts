import type { ProjectGraph } from '@hzc/core'
import { CREATIVE_PROMPTS, renderPrompt } from './creativePrompts'

export interface Template {
  id: string; name: string; description: string
  /** node types shown as the card's pipeline */
  flow: string[]
  /** shown on the empty canvas (the rest are in the "/" palette) */
  featured?: boolean
  graph: () => ProjectGraph
}

const id = (p: string) => `${p}_${Math.random().toString(36).slice(2, 8)}`

function recipe(key: string, values: Record<string, string>) {
  const card = CREATIVE_PROMPTS.find(c => c.id === key)
  if (!card) throw new Error(`找不到创作模板：${key}`)
  return renderPrompt(card, values)
}

export const PROMPT_CHAINS: Template[] = [
  {
    id: 'prompt-character-film', name: '定妆图 → 场景首帧 → 视频', description: '角色定妆、场景空镜、双参考合成首帧，再让角色完成一个动作。每个节点都可以编辑或单独运行。',
    flow: ['image-gen', 'image-gen', 'video-gen'],
    graph: () => {
      const cast = id('cast'), set = id('set'), still = id('still'), clip = id('clip')
      const who = '穿灰色针织背心的成年钟表修复师', room = '清晨的旧钟表铺'
      return { version: 1, nodes: [
        { id: cast, type: 'image-gen', position: { x: 0, y: 0 }, data: { label: '角色定妆', text: recipe('casting', { 角色: who, 识别点: '圆框眼镜、右侧分缝和左肩一处补丁' }), params: { aspect_ratio: '3:4' } } },
        { id: set, type: 'image-gen', position: { x: 0, y: 440 }, data: { label: '场景空镜', text: `${room}，无人。平视镜头，窗在左侧，工作台在右侧，后墙挂着三座木钟。保留人物站位和柔和侧光。`, params: { aspect_ratio: '16:9' } } },
        { id: still, type: 'image-gen', position: { x: 420, y: 160 }, data: { label: '角色与场景首帧', text: recipe('two-ref', { 角色: who, 位置: '右侧工作台旁，身体面向左窗' }), params: { aspect_ratio: '16:9' } } },
        { id: clip, type: 'video-gen', position: { x: 840, y: 160 }, data: { label: '首帧微动', text: recipe('first-frame', { 动作: '停下手中的工作，抬眼看向墙上的钟', 次要运动: '窗边的薄纱缓慢鼓起' }), params: { aspect_ratio: '16:9' } } },
      ], edges: [
        { id: id('e'), source: cast, sourceHandle: 'out', target: still, targetHandle: 'ref' },
        { id: id('e'), source: set, sourceHandle: 'out', target: still, targetHandle: 'ref' },
        { id: id('e'), source: still, sourceHandle: 'out', target: clip, targetHandle: 'first' },
      ] }
    },
  },
  {
    id: 'prompt-product-demo', name: '产品主图 → 动作演示', description: '先确认产品结构和布光，再把主图作为首帧制作竖屏演示。',
    flow: ['image-gen', 'video-gen'],
    graph: () => {
      const still = id('still'), clip = id('clip'), product = '带铝合金转轴的折叠台灯'
      return { version: 1, nodes: [
        { id: still, type: 'image-gen', position: { x: 0, y: 0 }, data: { label: '折叠台灯主图', text: recipe('metal', { 商品: product, 背景: '暖灰桌面，台灯处于折叠状态，转轴清楚可见' }), params: { aspect_ratio: '9:16' } } },
        { id: clip, type: 'video-gen', position: { x: 420, y: 0 }, data: { label: '展开动作演示', text: recipe('mechanism', { 商品: product, 活动部件: '灯臂转轴' }), params: { aspect_ratio: '9:16' } } },
      ], edges: [{ id: id('e'), source: still, sourceHandle: 'out', target: clip, targetHandle: 'first' }] }
    },
  },
]

/** Starter graphs offered on an empty canvas. Model nodes are left unbound on purpose. */
export const TEMPLATES: Template[] = [
  ...PROMPT_CHAINS,
  {
    id: 'keyword-product-short',
    name: '关键词 → 产品短片',
    description: '把商品、卖点和使用场景写成竖屏分镜，可在分镜表套用镜头配方，再展开配音、字幕与成片节点',
    flow: ['text', 'director', 'video-gen', 'export'],
    graph: () => {
      const topic = id('txt'), director = id('dir')
      return {
        version: 1,
        nodes: [
          { id: topic, type: 'text', position: { x: 0, y: 40 }, data: { label: '产品与卖点', text: '折叠露营灯。受众：周末露营者。卖点：展开后可以挂在帐篷内。场景：从收纳袋取出、展开、挂起、夜间阅读。' } },
          { id: director, type: 'director', position: { x: 380, y: 0 }, data: { label: '产品短片分镜', params: { skill: 'ecommerce-marketing-director', shots: 4, aspect_ratio: '9:16' } } },
        ],
        edges: [{ id: id('e'), source: topic, sourceHandle: 'out', target: director, targetHandle: 'in' }],
      }
    },
  },
  {
    id: 'text-to-video',
    featured: true,
    name: '文生图 → 图生视频',
    description: '写一段画面描述生成图片，再以它为首帧生成视频；不满意就重新生成，每一版都会保留',
    flow: ['text', 'image-gen', 'video-gen'],
    graph: () => {
      const a = id('txt'), b = id('img'), c = id('vid')
      return {
        version: 1,
        nodes: [
          { id: a, type: 'text', position: { x: 0, y: 40 }, data: { label: '画面描述', text: '雨夜的霓虹街头，一只银色机械猫蹲在积水边，倒影里闪着粉色和青色的招牌光，电影感，浅景深' } },
          { id: b, type: 'image-gen', position: { x: 380, y: 0 }, data: { label: '首帧', params: { aspect_ratio: '16:9' } } },
          { id: c, type: 'video-gen', position: { x: 780, y: 0 }, data: { label: '视频', text: '镜头缓慢推近，机械猫抬头，雨滴在积水上泛起涟漪，霓虹灯轻轻闪烁', params: { aspect_ratio: '16:9', duration: 5 } } },
        ],
        edges: [
          { id: id('e'), source: a, sourceHandle: 'out', target: b, targetHandle: 'prompt' },
          { id: id('e'), source: b, sourceHandle: 'out', target: c, targetHandle: 'first' },
        ],
      }
    },
  },
  {
    id: 'director',
    featured: true,
    name: '创意 → 导演分镜',
    description: '一句创意交给导演 Skill，拆成可直接生成的分镜，再一键展开成镜头节点',
    flow: ['text', 'director', 'image-gen', 'video-gen'],
    graph: () => {
      const a = id('txt'), b = id('dir')
      return {
        version: 1,
        nodes: [
          { id: a, type: 'text', position: { x: 0, y: 40 }, data: { label: '创意', text: '雨夜的霓虹街头，一只机械猫在寻找回家的路，最后在一扇亮着灯的窗前停下。' } },
          { id: b, type: 'director', position: { x: 380, y: 0 }, data: { params: { skill: 'director-short-film', shots: 6, aspect_ratio: '16:9' } } },
        ],
        edges: [{ id: id('e'), source: a, sourceHandle: 'out', target: b, targetHandle: 'in' }],
      }
    },
  },
  {
    id: 'video-reverse',
    featured: true,
    name: '视频 → 镜头反推',
    description: '上传一段视频，自动切分镜头、提取关键帧并反推每个镜头的提示词，可一键展开成翻拍节点',
    flow: ['video', 'video-reverse', 'image-gen', 'video-gen'],
    graph: () => {
      const a = id('vid'), b = id('vrev')
      return {
        version: 1,
        nodes: [
          { id: a, type: 'video', position: { x: 0, y: 40 }, data: { label: '参考视频' } },
          { id: b, type: 'video-reverse', position: { x: 400, y: 0 }, data: { params: { maxShots: 8, threshold: 0.3, lang: 'zh' } } },
        ],
        edges: [{ id: id('e'), source: a, sourceHandle: 'out', target: b, targetHandle: 'video' }],
      }
    },
  },
  {
    id: 'image-reverse',
    featured: true,
    name: '图片 → 提示词反推',
    description: '上传一张图，反推出可复用的生成提示词',
    flow: ['image', 'image-reverse', 'preview'],
    graph: () => {
      const a = id('img'), b = id('rev'), c = id('pre')
      return {
        version: 1,
        nodes: [
          { id: a, type: 'image', position: { x: 0, y: 40 }, data: { label: '参考图' } },
          { id: b, type: 'image-reverse', position: { x: 380, y: 0 }, data: { params: { style: 'general', lang: 'zh' } } },
          { id: c, type: 'preview', position: { x: 760, y: 60 }, data: {} },
        ],
        edges: [
          { id: id('e'), source: a, sourceHandle: 'out', target: b, targetHandle: 'image' },
          { id: id('e'), source: b, sourceHandle: 'out', target: c, targetHandle: 'in' },
        ],
      }
    },
  },
  {
    id: 'voice',
    name: '台词 → 配音',
    description: '写下台词或旁白，用语音模型生成配音，可在节点里直接试听',
    flow: ['text', 'tts'],
    graph: () => {
      const a = id('txt'), b = id('tts')
      return {
        version: 1,
        nodes: [
          { id: a, type: 'text', position: { x: 0, y: 40 }, data: { label: '台词', text: '雨停了。它终于看见了那扇亮着灯的窗。' } },
          { id: b, type: 'tts', position: { x: 380, y: 20 }, data: { params: {} } },
        ],
        edges: [{ id: id('e'), source: a, sourceHandle: 'out', target: b, targetHandle: 'in' }],
      }
    },
  },
  {
    id: 'script',
    name: '创意 → 文本模型润色',
    description: '写下一句创意，让文本模型扩写成短片脚本',
    flow: ['text', 'llm', 'preview'],
    graph: () => {
      const a = id('txt'), b = id('llm'), c = id('pre')
      return {
        version: 1,
        nodes: [
          { id: a, type: 'text', position: { x: 0, y: 40 }, data: { label: '创意', text: '雨夜的霓虹街头，一只机械猫在寻找回家的路。' } },
          { id: b, type: 'llm', position: { x: 380, y: 0 }, data: { params: { system: '你是一位短视频编剧。把用户的创意扩写成 30 秒短片脚本，分 4 个镜头，每个镜头写画面、运镜和台词。' } } },
          { id: c, type: 'preview', position: { x: 760, y: 60 }, data: {} },
        ],
        edges: [
          { id: id('e'), source: a, sourceHandle: 'out', target: b, targetHandle: 'in' },
          { id: id('e'), source: b, sourceHandle: 'out', target: c, targetHandle: 'in' },
        ],
      }
    },
  },
]
