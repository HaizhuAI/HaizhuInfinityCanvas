/** Offline collection of Haizhu templates and explicitly attributed upstream prompt text. */
import licensedPosts from './promptCollections/licensed-post-prompts.json'
import editorialPosts from './promptCollections/creator-posts.json'
import { CREATOR_POSTS, type PromptOrigin } from './promptCollections/creatorSources'
import comicScenes from './promptCollections/comic-scenes.json'
import comicDirectors from './promptCollections/comic-direction.json'
import cinemaScenes from './promptCollections/cinema-scenes.json'
import visualScenes from './promptCollections/visual-scenes.json'
import type { ProjectGraph } from '@hzc/core'

export const PROMPT_CATEGORIES = ['授权风格与范例', '实用修图与图解', '短剧与萌宠制作', '动效与内容制作', '官网设计', '漫剧导演', '漫剧画稿', '漫剧动态', 'Muse 电影剧照', 'Muse 电影镜头', '视觉实验', '动态实验', '导演分镜', '人物创建', '动作表演', '光线与滤镜', '生图构图', '视频与运镜', '参考图编辑', '电商与封面'] as const
export type PromptCategory = typeof PROMPT_CATEGORIES[number]
export type PromptTarget = 'director' | 'image-gen' | 'video-gen' | 'llm'
export const TARGET_NAMES: Record<PromptTarget, string> = { director: '导演', 'image-gen': '生图', 'video-gen': '视频', llm: '文本模型' }
export interface CreativePrompt {
  id: string; category: PromptCategory; target: PromptTarget; title: string; brief: string; tags: string; body: string
  aspect?: string; shots?: number; reference?: 'image' | 'first' | 'both'
  companionId?: string
  textToVideoBody?: string
  directorSkill?: string
  origin?: PromptOrigin
}
type Settings = Pick<CreativePrompt, 'aspect' | 'shots' | 'reference'>
function group(category: PromptCategory, target: PromptTarget) {
  return (id: string, title: string, brief: string, tags: string, body: string, settings: Settings = {}): CreativePrompt =>
    ({ id, category, target, title, brief, tags, body, ...settings })
}
const direct = group('导演分镜', 'director'), character = group('人物创建', 'image-gen')
const act = group('动作表演', 'video-gen'), light = group('光线与滤镜', 'image-gen')
const image = group('生图构图', 'image-gen'), video = group('视频与运镜', 'video-gen')
const edit = group('参考图编辑', 'image-gen'), sell = group('电商与封面', 'image-gen')

interface ScenePair {
  id: string; title: string; tags: string; aspect: string; brief: string; scene: string; frame: string; motion: string
}
function sceneCards(scenes: ScenePair[], prefix: string, art: PromptCategory, movie: PromptCategory, style: string): CreativePrompt[] {
  return scenes.flatMap(s => {
    const frame = prefix + '-' + s.id + '-frame', motion = prefix + '-' + s.id + '-motion'
    const common = { aspect: s.aspect, brief: s.brief, tags: style + ' ' + s.tags }
    return [
      { ...common, id: frame, companionId: motion, title: s.title + ' · 首帧', target: 'image-gen', category: art, body: s.scene + '\n' + s.frame },
      { ...common, id: motion, companionId: frame, title: s.title + ' · 动态镜头', target: 'video-gen', category: movie, reference: 'first',
        body: s.scene + '\n沿用首帧的构图、光向与主体外观。' + s.motion,
        textToVideoBody: s.scene + '\n镜头起始画面：' + s.frame + '\n在这个连续镜头内：' + s.motion },
    ]
  })
}

export const CREATIVE_PROMPTS = [
  ...licensedPosts.map((s): CreativePrompt => ({
    id: s.id, title: s.title, brief: s.brief, tags: s.tags, body: s.body, category: '授权风格与范例', target: 'image-gen',
    ...(s.reference === 'image' ? { reference: 'image' } : {}),
    origin: { via: s.via, post: CREATOR_POSTS[s.via]!, upstream: s.source, credit: s.credit, original: s.original },
  })),
  ...editorialPosts.map((s): CreativePrompt => ({
    id: s.id, title: s.title, brief: s.brief, body: s.body, category: s.category as PromptCategory, target: s.target as PromptTarget,
    tags: s.section, aspect: s.aspect, shots: s.shots, reference: s.reference as CreativePrompt['reference'],
    origin: { via: s.via, post: CREATOR_POSTS[s.via]!, section: s.section,
      ...(s.via === 'joshesye' ? { upstream: 'https://x.com/joshesye/status/2026285812539908290' } :
        s.via === 'flxrnc' ? { upstream: 'https://x.com/flxrnc/status/2120207374250049675' } :
        s.via === 'i_am_oil_oil' ? { upstream: 'https://ui.oiloil.org/art-landing/' } : {}) },
  })),
  ...comicDirectors.map((s): CreativePrompt => ({ ...s, category: '漫剧导演', target: 'director', directorSkill: 'motion-comic-storyboard' })),
  ...sceneCards(comicScenes, 'comic', '漫剧画稿', '漫剧动态', '漫剧 动态漫画 国漫 motion comic'),
  ...sceneCards(cinemaScenes, 'muse', 'Muse 电影剧照', 'Muse 电影镜头', 'Muse 电影氛围感 真实感 写实 真人 电影感 cinematic realism'),
  ...sceneCards(visualScenes, 'visual', '视觉实验', '动态实验', '生图 视频 材质 视觉实验'),
  direct('three-beat', '三镜悬念短剧', '把一个线索拆成建立场景、发现异常、人物反应。', '短剧 三幕 双人 连续性 故事板 storyboard', '围绕「{{事件|闭馆后的钟表店里，有一只停摆的钟重新响了}}」为{{角色|年轻修表师}}设计三镜短剧。第一镜交代人物、门和钟的相对位置；第二镜让一处可见细节引发疑问；第三镜只拍人物决定如何回应。每镜写景别、动作、起止姿态、环境声和可用首帧。保持视线轴、衣着和道具位置连续，把最关键的信息留给画面。', { shots: 3, aspect: '16:9' }),
  direct('product-proof', '一镜一证的产品短片', '把卖点变成镜头里能看清的验证动作。', '产品 商业 广告 卖点 竖屏', '为{{商品|折叠阅读灯}}制作四镜竖屏分镜，唯一要证明的卖点是{{卖点|单手能展开灯臂}}。先用实际使用场景提出问题，再给产品一个可识别的完整轮廓，第三镜连续拍下验证动作，最后回到使用结果。逐镜写静态首帧、运动、旁白和时间；沿用同一产品比例、接口和颜色，数字参数只用提供的信息。', { shots: 4, aspect: '9:16' }),
  direct('dialogue-axis', '双人对白正反打', '固定两人的站位、视线和接话节奏。', '轴线 对白 过肩 剧情 双人', '两人在{{场景|末班渡轮的候船室}}谈论{{分歧|一封是否该送出的信}}。安排四镜：双人建立镜头、甲肩后看乙、乙肩后看甲、手与信封的插入特写。先明确谁在画面左侧、谁在右侧。每次切换保持轴线和光源方向。每镜写一句潜台词、一个可见动作和一个剪切点。', { shots: 4, aspect: '16:9' }),
  direct('comic-grid', '九宫格漫剧分镜脚本', '为同一场戏规划九个可独立生成的画格。', '漫画 九格 故事板 短剧 镜头组', '把{{情节|送信员在雨停后发现屋檐下有第二封信}}拆为九格。按三行安排铺垫、变化、回收，每格只放一个叙事动作。固定{{角色|短发、深蓝雨衣的送信员}}的轮廓与道具侧别。每格给出景别、画面重心、人物视线、首帧提示词和下一格的动作衔接，清楚区分台词与画面。', { shots: 9, aspect: '16:9' }),
  direct('process', '步骤型教程分镜', '用操作前后的可见状态组织教程。', '教程 手作 教学 俯拍', '拍摄{{主题|手冲咖啡的准备过程}}，观众是{{受众|第一次使用滤杯的人}}。用四镜说明起始状态、关键操作、常见判断和完成状态。每镜明确手从哪边进入、工具放回哪里，以及观众需要看到的变化。解说只说当下画面能支持的内容，保留操作声和动作间歇。', { shots: 4 }),
  direct('scene-match', '跨场景匹配剪辑', '让相似形状或动作接起两处空间。', '转场 match cut 形状匹配 分镜', '主题是{{主题|从城市出发去海边}}。设计四个镜头，以{{视觉母题|圆形}}为连接线索。先列两个真实场景里的匹配物，再明确前镜结束和后镜起始时匹配物在画幅中的尺寸、位置、运动方向。每镜分别写首帧描述、镜头运动和可剪切的瞬间。', { shots: 4 }),

  character('character-turn', '角色标准三视图', '给建模或换镜头准备同尺度的正、侧、背面。', '人物 创建 角色卡 建模 三视图 3D', '制作{{角色|银灰短发的成年巡海员}}的标准角色三视图，服装为{{服装|海蓝短夹克、灰色长裤与防滑靴}}。从左至右正面、严格90度侧面、180度背面；固定正交观感、头顶高度、鞋底基线和体积。检查口袋、扣件及发缝的侧别。浅灰棚拍背景，足够间距，从头顶完整画到鞋底。', { aspect: '16:9' }),
  character('expression-six', '同脸六种微表情', '变化落在眉眼和嘴角，保持面部骨相。', '表情 情绪 角色一致性 人像 六宫格', '为{{角色|黑色齐肩发、左眉末端有一颗痣的成年调音师}}制作两行三列肩部以上头像。依次呈现放松、忍住笑、疑惑、专注、意外和释然，用眼睑、眉峰、唇角和下颌的细微变化区分。固定焦距、相机高度、发缝、制服领口和背景{{背景|雾灰色棚布}}。六格脸部尺寸相同。', { aspect: '4:3' }),
  character('casting', '真人短剧定妆照', '锁定面貌、衣领和配件，便于后续引用。', '真人 肖像 连续性 定妆 剧照', '为{{角色|修复旧船模型的成年木工}}拍摄一张平视定妆照。保留{{识别点|额前一缕白发、磨旧的帆布围裙和黄铜扣}}，头顶至胸口全部入镜。人物放松看向镜头，肤色有自然冷暖变化，头部两侧都有可辨轮廓。用柔和中性背景和同一侧主光，为后续分镜提供清晰身份参考。', { aspect: '3:4' }),
  character('wardrobe', '服装层次与配件拆解', '为正背面、内搭和小物建立同一套材质依据。', '服设 角色档案 衣料 配件 材质', '整理{{角色|旧城区的邮差}}的服装设定页，以{{服装|墨绿制服、米色衬衫和棕色邮袋}}为唯一搭配。左边绘制正背面穿着效果，右边按从外到内的顺序摆放衣物与配件，底部用近景呈现缝线、扣具和磨损。让分解件的颜色、尺寸与人物身上的部件对应。', { aspect: '4:3' }),
  character('age-trace', '同一人物的岁月变化', '用年龄变化讲故事，保留成年角色身份锚点。', '人物设定 年龄 连贯 对比', '把{{角色|左眼下有浅痣的建筑师}}分别画成青年、中年、老年三张正面半身照。固定{{特征|宽眼距、右侧分缝和直鼻梁}}，用皮肤纹理、发色、肩颈姿态表现时间。统一背景灰度、相机高度、画面比例与主光角度，让观者能认出是同一人。', { aspect: '16:9' }),
  character('ensemble', '双人身高与站位表', '为同框戏固定人物比例和各自的识别特征。', '角色组 双人 身高差 站位', '同一地面线上并列展示{{角色甲|穿浅色长外套的高个档案员}}和{{角色乙|穿深色短外套的矮个摄影师}}。两人各自直立，双手可见，头顶和鞋底完整入镜；用平视机位保留真实身高差。画面下方分别展示两人的领口和随身物，不交换服饰或配件。', { aspect: '16:9' }),

  act('shift-weight', '起身时的重心转移', '用连续受力动作让人物从坐姿自然站起。', '动作 表演 起身 重心 图生视频', '{{角色|坐在长凳上的人}}先让双脚落稳，上身前倾，掌心轻压{{支点|木椅扶手}}，随后伸膝起身，站稳再松手。平视中全景，完整保留双脚和扶手，镜头固定。衣摆在站稳后才慢半拍落下。', { reference: 'first' }),
  act('pass-object', '双人递物交接', '拍清物件由谁握着、谁接住、何时松手。', '手部 动作 递交 连贯 双人', '左侧人物把{{道具|折叠的车票}}从身体近处移到两人之间。右侧人物先看一眼，再伸出{{手|右手}}接住；指尖握稳后左侧人物才松开。中近景固定机位，物件始终在画内，交接后两人的手回到自然位置。', { reference: 'first' }),
  act('reaction', '听见消息后的反应', '以停顿、呼吸和视线表现情绪。', '表演 微表情 惊讶 情绪 克制', '{{角色|正在擦拭眼镜的人}}听到{{提示音|门外传来熟悉的两声敲门}}。手停在半空，目光先移向声源，然后缓慢抬头，呼吸略浅，嘴角从紧绷到松开。固定胸像镜头，镜头结束时让眼神停留一拍。', { reference: 'first' }),
  act('walk-stop', '入画、停步、回望', '让一段走位有明确的起点和落点。', '走路 转身 演员 调度 全身', '{{角色|提着帆布包的旅客}}从画面左边走到{{落点|站台地面的白线旁}}，前脚先停，后脚并上，肩部稍后才回转，最后目光向来路看。保持平视全身，脚掌接触地面，包带与外套随惯性摆动后静止。', { reference: 'first' }),
  act('mechanism', '单手展开产品', '保持转轴位置稳定，把机械动作拍清楚。', '产品 动作 机构 演示 手部', '桌面上的{{商品|折叠台灯}}由一只手稳住底座，另一只手沿{{活动部件|灯臂转轴}}缓慢展开。固定近景，完整看到接触点、转动过程和最终卡止。底座与桌面接触位置保持不变，结束时停住展示展开轮廓。', { reference: 'first' }),
  act('fabric', '风经过衣料', '按发梢、衣摆和落叶的先后关系描写风。', '动作 布料 自然风 动态细节', '{{角色|穿棉麻长外套的人}}站在{{地点|开着窗的老车厢}}。一阵侧风先拨动靠窗的发梢，随后带起衣摆和旁边的薄纸，风弱下去后衣料先回落、薄纸稍晚落稳。人物只轻轻眨眼，固定中景保留完整动作。', { reference: 'first' }),

  light('window', '窗边柔光人像', '保留面部体积，让阴影里的皮肤仍有细节。', '侧光 自然光 人像 肤色 滤镜', '为{{主体|戴眼镜的制琴师}}布置{{场景|北向窗边的工作台}}。大窗在相机左前方，薄纱扩散光线，右侧用白板轻补。让鼻影短而柔和，双眼有自然高光，眼镜镜片避开整块白色反射；肤色中性，背景比面部暗一级。'),
  light('wet-neon', '雨夜霓虹分色', '把环境色放在轮廓和反射上，留住主体读数。', '夜景 霓虹 青橙 色彩分级 城市', '{{主体|收起雨伞的行人}}站在{{场景|雨后的小面馆门口}}。店内暖灯照亮面部，街对面冷青灯勾勒轮廓。湿路面拉出断续反光，暗处保留路面质感；让脸与背景颜色可分，亮部招牌保持层次。'),
  light('metal', '金属轮廓棚拍', '用两条可控反射讲清金属曲面。', '产品 布光 高光 金属 材质', '{{商品|拉丝银色手冲壶}}置于{{背景|深石墨灰无缝台面}}。左侧长条柔光箱沿金属曲面拉出连续窄亮带，右后方较弱轮廓光分离边缘；正面黑旗界定反射边界。保留表面加工纹理、连接件和底部接缝。'),
  light('film', '暖灰胶片质感', '统一黑位和高光滚降，保留自然肤色。', '滤镜 胶片 色调 颗粒 调色', '将{{场景|傍晚街角的修鞋铺}}处理成暖灰色胶片观感。以{{主体|工作台上的鞋楦和一双手}}为曝光中心，暗部略抬但保留黑点，高光平滑过渡，使用细小均匀颗粒。红褐色皮革保留层次，肤色与墙面分开。'),
  light('silhouette', '逆光剪影与边缘光', '用轮廓和负空间辨认人物的姿态。', '逆光 剪影 日落 轮廓光', '{{主体|抱着画板的人}}经过{{场景|傍晚的玻璃连廊}}，夕阳在人物背后稍偏右。按天空曝光，保留发梢、肩部和画板的窄亮边；让手肘与躯干间有可辨负空间，地面影子指向镜头一侧。'),
  light('overcast', '阴天低饱和纪实', '让颜色服从环境，同时保留主体层次。', '纪录片 阴天 漫反射 冷灰 LUT', '在{{场景|清晨的渔港}}拍摄{{主体|整理渔网的船员}}，以阴天大面积漫射光照明，轻微冷灰环境色透进阴影。保持肤色与手部细节，渔网上的湿润高光很小，天空比船体亮但仍能读出层次。'),

  image('establish', '环境建立镜头首帧', '交代空间入口、人物位置和拍摄方向。', '生图 场景 首帧 广角 电影', '为{{场景|海边旧灯塔的值班室}}画一张建立空间的首帧。将{{主体|穿雨衣的守塔人}}放在中景，前景留一处可辨门框，远景出现窗与灯台。人物面向窗户，水平线稳定；用地板和家具透视交代后续走位方向。', { aspect: '16:9' }),
  image('material', '单物件材质研究', '通过纹理尺度、反射及边缘磨损交代触感。', '生图 微距 静物 PBR 材质', '在中性背景拍摄{{主体|一把使用多年的黄铜钥匙}}。以{{细节|齿槽和钥匙柄相接的磨损处}}为对焦点，让掠射光揭示微小划痕与氧化层。保留可辨整体轮廓及一小段虚化背景，金属亮部有层次。'),
  image('editorial', '杂志叙事双页', '在同一版面放下主视觉、细节图和标题留白。', '生图 杂志 排版 编辑 版式', '以{{主题|小城最后一班渡船}}为题，设计横向杂志双页。左页是{{主视觉|黄昏时靠岸的蓝色渡船}}的宽幅照片，右页用两个不同尺度的细节交代人物和物件。保留书脊安全距离，标题区与图像明确分开，小字区留给后期排版。', { aspect: '16:9' }),
  image('isometric', '等距空间剖面', '从可读的室内布局建立场景设定。', '生图 等距 插画 场景设定 平面', '用等距剖面展示{{场所|深夜开门的巷口唱片店}}。确定入口、走道与{{重点区域|靠窗试听台}}的关系，货架不要遮断人行路径。材质和灯色有主次，墙体切口利落；只放能说明使用方式的道具，保持统一投影方向。', { aspect: '1:1' }),
  image('graphic', '静物海报的负空间', '用主体、阴影和留白建立清楚的视觉顺序。', '生图 海报 平面 构图 留白', '为{{主体|一颗剥开一半的青橘}}构图。将主体放在偏右下区域，果皮向画面中心舒展；以{{底色|浅米灰}}为平面背景，左上留出可排标题的连续空间。阴影提供重量感，注意果肉与果皮在纹理、反光上的差别。', { aspect: '3:4' }),
  image('panel-strip', '四格无字叙事漫画', '让读者仅靠动作因果读懂四个连续画格。', '漫画 生成图片 连环画 分镜', '用四个连续画格讲述{{情节|雨停后，孩子把搁浅的纸船推回水中}}。先建立位置，再看见问题，第三格完成关键动作，第四格展示结果。保持{{识别物|红色雨靴}}和水流方向一致，格与格之间有清晰分隔，让表情和手势承担叙事。', { aspect: '1:1' }),

  video('first-frame', '首帧微动镜头', '保留输入构图，只为静帧加入可信的运动。', '图生视频 首帧 I2V 单镜头', '沿用首帧中的人物、服装、机位与布光。主体只完成{{动作|抬眼望向窗外}}，环境中只有{{次要运动|窗纱被风推开一点}}。镜头固定，动作从缓慢启动到自然停稳，结束时保留一拍稳定画面。', { reference: 'first' }),
  video('track', '侧向跟拍', '让背景视差表现移动速度。', '视频 摄影机 跟踪 走路 横移', '一镜到底：{{主体|推着单车的旅人}}沿{{路线|河堤步道}}从左向右匀速前进。相机在侧面以相同速度平移，人物在画面中的大小稳定。近处栏杆移动较快、远岸移动较慢；结尾人物略微减速，相机平滑跟停。', { aspect: '16:9' }),
  video('orbit', '小弧线揭示侧面', '用稳定半径环绕主体，交代体积与深度。', '生视频 运镜 环绕 产品 arc shot', '把{{主体|一座陶瓷台灯}}放在{{环境|木桌中央}}。相机从正前方沿小弧线移到右前方，保持镜头高度、距离与水平线稳定。让侧面开孔逐渐可见，桌面阴影方向固定，最后停在正侧之间。'),
  video('rack', '前后景焦点交接', '只移动焦平面，把注意力移到第二个对象。', '视频 拉焦 焦点 摄影 rack focus', '固定近景。开头让前景的{{前景|茶杯边缘}}清晰，后景的{{后景|等车人的侧脸}}柔和虚化。镜头位置和两个对象保持稳定，焦点一次平滑地移向后景，新的主体清晰后停留一拍。'),
  video('bookends', '首尾帧动作过渡', '给两张参考帧之间安排一条合理的运动路径。', '视频 首尾帧 过渡 插帧 连贯', '从首帧的{{起点|合拢的纸折扇}}自然过渡到尾帧的{{终点|展开成半圆的纸扇}}。镜头固定，依照{{运动路径|沿扇骨转轴向外展开，纹样随纸面逐渐露出}}连续变化，光源位置恒定。到达尾帧姿态后稳定停住。', { reference: 'both' }),
  video('reveal', '遮挡物后的空间揭示', '把转场藏在一个连续移动的镜头里。', '视频 转场 视差 遮挡 揭示', '相机在{{前景|车站木柱}}旁开始一次连续横移。前景短暂遮满画面，越过边缘时显露{{后景|灯火刚亮起的候车大厅}}。维持同方向速度和透视关系，显露主体后轻缓减速，让观众看清空间。', { aspect: '16:9' }),

  edit('local-change', '只改指定区域', '描述编辑区域与必须保留的相邻细节。', '参考图 局部编辑 蒙版 精修', '编辑输入参考图，仅调整{{区域|桌面左侧的白色马克杯}}为{{修改|浅绿釉面陶杯}}。保留原机位、杯口椭圆透视、把手朝向、桌纹与其余物件。让杯底接触阴影、边缘反光与现场主光相符，改动自然融入原图。', { reference: 'image' }),
  edit('reframe', '横图改竖版构图', '为新画幅补出自然环境，保留识别细节。', '参考图 扩图 重构 竖屏 9:16', '把参考图重新构成为竖版画面，完整保留{{主体|人物的头、双手和正在使用的相机}}以及{{保留元素|肩带上的橙色织标}}。沿原有透视向上下延展环境，将主体放在中部安全区；保持人物比例和光源方向。', { aspect: '9:16', reference: 'image' }),
  edit('relight', '同一场景重新打光', '变更光源，保留几何和材质。', '参考图 重打光 灯光 relight', '按参考图重打光。让{{光源|午后的窗光}}从{{方向|右后方}}照入，同步改变受光面、投影和玻璃反射。家具位置、相机透视、物件形状和固有色保持原样；暗部保留与材质对应的细节。', { reference: 'image' }),
  edit('two-ref', '角色进入场景参考图', '给人物图和环境图分配不同职责。', '多参考图 融合 角色一致性 场景', '使用两张参考图：人物图用于锁定面貌、发型与服装，场景图用于锁定空间、透视和光向。把{{角色|人物图中的主角}}放在{{位置|场景窗边的空椅旁}}，按照地面透视调整身高与脚的位置，重建接触阴影和环境反光。', { reference: 'image' }),
  edit('continuity', '连续镜头服饰修正', '以定妆图校准当前镜头的穿帮细节。', '参考图 修正 一致性 服装 连戏', '第一张图是待修镜头，第二张是定妆参考。对照{{细节|衣领、胸针和袖口}}修正待修镜头中的不一致。保留{{原镜头特征|人物视线、肩部姿态与夜景光比}}。配件按角色自身左右定位，服装褶皱需服从当前姿势。', { reference: 'image' }),
  edit('remove', '移除干扰物并补全背景', '用相邻纹理修补被遮住的小区域。', '参考图 消除 擦除 修补 纹理', '从参考图中移除{{物件|背景栏杆上的塑料袋}}，补全它遮住的{{背景|铁栏杆与河面倒影}}。延续两侧线条的透视、纹理尺度、景深和噪点，保持前景主体和原有构图。', { reference: 'image' }),

  sell('product-sheet', '电商四格卖点图', '让主视觉、细节、操作和使用结果各占一格。', '电商 产品 组图 卖点 商业 生图', '为{{商品|可折叠阅读灯}}设计一张四格商品说明图。第一格呈现整体形态，第二格微距展示{{卖点|可调节铰链}}，第三格示范一项真实操作，第四格放在实际使用环境中。四格商品结构与配色统一，标题位置留白，不添加未经提供的性能数值。', { aspect: '1:1' }),
  sell('vertical-cover', '竖版笔记封面', '小屏优先，主体、标题和手部互不遮挡。', '小红书 社交 封面 标题 3:4', '设计主题为{{主题|一盏灯改造书桌}}的竖版封面，标题为「{{标题|我的夜读角落}}」。主要物件占下半区，顶部留两行短标题位置，四周留安全边距；标注与主体边缘错开。仅出现指定标题，文字无法准确呈现时保留干净标题区供后期叠字。', { aspect: '3:4' }),
  sell('thumbnail', '横版视频缩略图', '让观众在缩小画面后仍能读出一个重点。', 'YouTube 视频号 封面 缩略图 16:9', '为{{主题|修复一台老唱机}}拍一张横版缩略图。主体是{{主体|工匠戴着放大镜检查唱针}}，人物视线指向画面关键物件；人脸和唱针分处两个不同亮度区域。预留约三分之一的简洁面用于标题，保持清楚的外轮廓。', { aspect: '16:9' }),
  sell('size-in-hand', '手持尺寸参照图', '用真实使用动作解释商品尺度。', '电商 详情页 尺寸 比例 手持', '在{{场景|通勤车厢的折叠桌}}上展示{{商品|巴掌大小的便携音箱}}。安排一只成人手自然拿起商品，让手掌和物件处在近似同一焦平面；镜头平视，减少广角畸变。结构开孔方向清楚，不标注没有提供的尺寸。'),
  sell('food', '食品断面主图', '通过切口、碎屑和高光表达质地。', '美食 商品 摄影 广告 细节', '为{{商品|开心果夹心酥}}拍摄主图。将一整枚和半枚并置，让{{细节|层叠酥皮和绿色内馅}}正对镜头。侧逆光只勾亮外壳，前方白板补出断面；背景控制在两种颜色以内，保留少量与真实切割相符的碎屑。', { aspect: '1:1' }),
  sell('brand-lineup', '同系列产品阵列', '同一光线里区分多个款式，便于后期配文。', '电商 套图 品牌 系列 海报', '将{{系列|三种颜色的随行水杯}}沿同一基线陈列，主款{{主款|浅青色款}}在中央稍靠前。固定所有杯身的实际长宽比与开盖结构，使用同一柔光方向，用背景明度区分深浅款式。下沿预留干净区域用于型号说明。', { aspect: '16:9' }),
] satisfies CreativePrompt[]

const slots = /\{\{([^{}|]+)\|([^{}]*)\}\}/g
export function promptFields(prompt: CreativePrompt): [string, string][] {
  return [...new Map(Array.from(prompt.body.matchAll(slots), m => [m[1]!, m[2]!] as [string,string])).entries()]
}
export function renderPrompt(prompt: CreativePrompt, values: Record<string, string>): string {
  return prompt.body.replace(slots, (_, name: string, fallback: string) => values[name]?.trim() || fallback)
}
export function matchPrompt(prompt: CreativePrompt, query: string): boolean {
  const text = [prompt.category, prompt.title, prompt.brief, prompt.tags, prompt.body, TARGET_NAMES[prompt.target], prompt.aspect,
    prompt.origin && `本期帖子 @${prompt.origin.via} ${prompt.origin.credit ?? ''} ${prompt.origin.original ? 'MIT 授权原文' : '海柱按帖编写'}`].join(' ').toLowerCase()
  return query.trim().toLowerCase().split(/\s+/).every(token => text.includes(token))
}

/** Snapshot both reviewed prompts as a normal canvas graph; model choice and execution stay with the canvas. */
export function makePromptPair(frame: CreativePrompt, stillText: string, motion: CreativePrompt, motionText: string, uid: () => string): ProjectGraph {
  if (frame.target !== 'image-gen' || motion.target !== 'video-gen' || frame.companionId !== motion.id || motion.companionId !== frame.id || !stillText.trim() || !motionText.trim()) throw new Error('配套模板或提示词不完整')
  const a = 'n_' + uid(), b = 'n_' + uid()
  return { version: 1, nodes: [
    { id: a, type: 'image-gen', position: { x: 0, y: 0 }, data: { label: frame.title, text: stillText, params: { aspect_ratio: frame.aspect } } },
    { id: b, type: 'video-gen', position: { x: 420, y: 0 }, data: { label: motion.title, text: motionText, params: { aspect_ratio: motion.aspect } } },
  ], edges: [{ id: 'e_' + uid(), source: a, sourceHandle: 'out', target: b, targetHandle: 'first' }] }
}
