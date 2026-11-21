# 13 条创作帖选录 · rc.32

本次逐条读取帖子，展开长文与引用原帖，并核对有配图的帖子里展示的示例和工具目录。X 原页面对本次自动访问返回 403；帖子内容通过按 ID 获取的公开结构化记录读取，以下链接保留作者原地址。核查日期为 2026-11-21。

**95 张新增卡**分为两类。47 张是可追溯的 MIT 上游范例，离线保留英文原文，并另外提供带中文字段名的可填版本。48 张是海柱根据公开方法编写的实操卡；教程演示的具体情节、社区投稿图片和付费 Skill 正文没有打包。源帖账号仅表示发现途径，实际原文作者在卡片里另行署名。

| 推荐帖 | 实际取得的内容 | 此次内置 |
| --- | --- | --- |
| [zhouluobo](https://x.com/zhouluobo/status/2123734923924435275) | 豆包长文给出 50 个日常场景。前十例专谈修图做图，后文还涉及社交配文及睡前故事。 | 12 张改编，逐一对应前十例及第 45、50 例，如二手商品保留磨损、四格表情、原房间换家具。详情注明篇内编号。 |
| [ai_suxiaole](https://x.com/ai_suxiaole/status/2123476650268704792) | 推荐 GPT Image Skill，其 gallery 混合不同作者的案例。沿仓库的参考指南定位到 OpenAI Cookbook。 | 8 张 MIT 英文原文，逐段对照上游 notebook，包括图内翻译、宠物四格、移动端界面、草图转实拍和多参考合成。 |
| [chenfacai0](https://x.com/chenfacai0/status/2121507423898960333) | 推荐 Open Image Prompts 的检索库与 img-gen-taste；项目方风格卡与聚合语料有不同的授权说明。 | 39 张 MIT 风格卡全数内置，覆盖人像、城市、建筑、产品、插画、版画、海报、抽象与科幻。食物饮品文档是路由指南，未另计一张卡。 |
| [joshesye](https://x.com/joshesye/status/2124053827422982254) | 转帖指向作者的[豆包与 Seedance 短剧原教程](https://x.com/joshesye/status/2026285812539908290)，有分集、人物定妆、剧情与分镜实例。 | 4 张改编：分集台账、双人定妆、晚宴反转四镜和道具交接后的反应镜头。 |
| [ddjcxx](https://x.com/ddjcxx/status/2123929385371902254) | 五个按工序选择的工具，分别解决走位、逐镜生成、台词、环境声与超分。 | 4 张制作卡：灰模转逐镜清单、逐角色试听、环境声同步表、单镜修复参考。 |
| [flxrnc](https://x.com/flxrnc/status/2123859460233793601) | 设计工具清单引用了作者的[动效制作长文](https://x.com/flxrnc/status/2120207374250049675)，讨论节拍设计、弹性落位、转台检查和循环接缝。 | 4 张方法改编，分别用于时间表、图标运动、吉祥物检查页、流体回环。 |
| [cy160909](https://x.com/cy160909/status/2124089482332758211) | Aura 组件检索与组合的工作流介绍。 | 2 张官网卡：组件选型单、桌面与移动端并排设计稿。 |
| [wanerfu](https://x.com/wanerfu/status/2123948775995748434) | 配图把短剧 Skill 按制作阶段与视频模型分类，并未给出 86 份逐字模板。 | 3 张按阶段编写的卡：开场钩子、资产核对页、跨模型交接。 |
| [i_am_oil_oil](https://x.com/i_am_oil_oil/status/2123969800787640684) | [Oil Art Landing 公开案例](https://ui.oiloil.org/art-landing/)演示自然环境、真实产品图与留白的结合，作者说明完整 Skill 属于 Pro。 | 4 张「官网设计」卡：艺术首屏、背景底图、从设计稿生成网页代码、后续功能区段。仅在用户运行文本模型时生成代码。 |
| [dextune](https://x.com/dextune/status/2123967133294137546) | [动效画廊](https://github.com/guanmo-ai/awesome-ai-motion)可按作品查看演示与作者材料；投稿作品保留原作者权利。 | 3 张方法改编：材质回环、参考解构、纸层视差。 |
| [liyana_coder](https://x.com/liyana_coder/status/2123810857113239731) | 内容制作工具列表，涵盖研究、脚本、缩略图、配音、音乐和分发。 | 3 张文本制作卡：同源内容多平台改编、双人解说和配乐委托单。 |
| [bkdgiffug](https://x.com/bkdgiffug/status/2123868481783250954) | 介绍[短视频工厂](https://github.com/YILS-LIN/short-video-factory)的产品卖点、文案、素材混剪与批量方案。 | 3 张方法改编：卖点分镜、同素材三种开场和口播字幕切分。 |
| [delroy715](https://x.com/delroy715/status/2123754998467264624) | 萌宠文章给出创作、分镜、定妆、生成、局部精修过程，并用短肢角色的持物动作说明穿模问题。 | 6 张改编：四宠定妆、15 格预演、短爪接触点、约 15 秒有声分镜、单镜动作修复及三维风格核验。 |

## 原文核验与字段处理

- [NanmiCoder 的 img-gen-taste 固定版本](https://github.com/NanmiCoder/open-image-prompts/tree/f47bd3b2c0a93659546e339f5b09be083b0694ed/skills/img-gen-taste/references)：只取项目方 Skill 文档里的 template 字段或代码块，详情链接落到对应文件与行。中文输入字段和可运行的示例值由海柱补充。[代码及 Skill 许可](https://github.com/NanmiCoder/open-image-prompts/blob/f47bd3b2c0a93659546e339f5b09be083b0694ed/LICENSE) · [第三方数据边界](https://github.com/NanmiCoder/open-image-prompts/blob/f47bd3b2c0a93659546e339f5b09be083b0694ed/DATA_LICENSE.md)
- [wuyoscar 引用的指南](https://github.com/wuyoscar/gpt_image_2_skill/blob/8a1e114104a5c0eb4cdccaad21d90ba7819379a5/skills/gpt-image/references/openai-cookbook.md)与[OpenAI Cookbook 固定版本](https://github.com/openai/openai-cookbook/blob/d310dfa05d20fb653caa9c1c4b89ac1a4aeeeae4/examples/multimodal/image-gen-models-prompting-guide.ipynb)对照，第 4.1、4.2、4.3、4.7、4.8、5.3、5.6、5.9 节所取 prompt 正文均能在 notebook 中匹配。保留原文用来对照，另在可填版本中替换一个合适的短语。[OpenAI Cookbook 许可](https://github.com/openai/openai-cookbook/blob/d310dfa05d20fb653caa9c1c4b89ac1a4aeeeae4/LICENSE)
- 选择「使用上游原文」后，复制、收藏与写入节点的内容均取该原文。使用原文不会同步外部模型参数。无需联网即可浏览；只有主动点击来源链接才访问外站。
