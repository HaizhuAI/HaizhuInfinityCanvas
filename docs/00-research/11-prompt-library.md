# 提示词库：四篇创作教程与两款画布的实测

2026-11-21，用 Chromium 的独立浏览器会话打开参考项目官网和本地海柱 rc.29，以同一个任务作比较：给短剧找一段可编辑的分镜提示词，再将角色图接到视频节点。参考站只测试公开提示词浏览和搜索，海柱测试到节点写入、真实连线和保存。没有向外部平台发送素材或发起模型生成。

## 四篇教程提供的制作经验

| 教程 | 作者演示的环节 | 对海柱的设计决定 |
| --- | --- | --- |
| [web3chacha 的无限画布教程](https://x.com/web3chacha/status/2072199319684583745) | 串联图片、提示词和模型配置。创作者能回到旧结果查找来路，也能用相同参考继续做分镜。 | 模板既能写进已有节点，也能创建新节点。若提示词实际来自上游文本节点，追加就落在上游。 |
| [harrisonitsme 的 Muse 短剧实操](https://x.com/harrisonitsme/status/2119044513155158242) | 两位角色的定妆图、同一场景、三张首帧和三段视频留在同一工程。作者还报告了痣、伤疤与门窗位置的漂移。 | 将身份、场景、动作分开描述。「定妆图 → 场景首帧 → 视频」示例把两张参考与首帧实际接线；用户可从一镜开始验证。 |
| [cehgnfeng15314 的 AID Studio 介绍](https://x.com/cehgnfeng15314/status/2116517716412793076) | 剧本、跨镜资产、首尾帧和镜头组在同一项目里组织。 | 人物模板单独覆盖三视图、定妆、六种表情与双人站位。视频模板提示首帧和尾帧的不同用途，允许填写现有主体的 @名字。 |
| [binghe 的 AI-Canvas 工作流](https://x.com/binghe/status/2069815557906747713) | 按使用场景组织电商套图、平台封面和局部改图。不同任务要求填写标题、保留元素或安全区。 | 每张卡有独立字段。商品演示强调结构与完成状态；封面单独规定标题空间、尺寸和移动端可读性。 |

X 原页面对本次访问返回 403。上表依据按帖子 ID 取得的公开文章正文，已核对四位作者、标题及正文段落。教程中的账户额度、平台能力及价格属于作者使用时的环境。

## 实测差距

参考站的提示词中心在测试时显示 **1,742 条**。输入「分镜」能找到广告故事板，查看用途说明并使用复制或加入资产入口。参考项目把七个数据源统一为标准 JSON，用来源和标签筛选。海柱 rc.29 的侧栏在相同测试中显示 **21 条**风格短语，搜索「分镜」返回 **0 条**。它已有的优势是能把短语追加到真正给模型提供文本的上游节点。[参考站提示词中心](https://canvas.best/prompts) · [参考项目固定版本](https://github.com/basketikun/infinite-canvas/tree/9cd3deacbcc598361807afc16c059a80dd18b6f9) · [七个来源的说明](https://github.com/basketikun/infinite-canvas/blob/9cd3deacbcc598361807afc16c059a80dd18b6f9/docs/content/docs/overview/third-party-prompt-repositories.zh-CN.mdx)

海柱 rc.30 保留快速风格词，增加八类、每类六张的本地创作模板。详情页展示可改字段及最终正文。画布、节点属性、生图工作台和视频工作台共用同一份内容。参考站的在线规模仍更大；本版的测试重点是离线可用、可编辑，以及提示词与参考图能到达正确节点。

## 收录与来源

48 张模板的中文正文、案例和字段均为本项目原创。导演与角色模板以教程中的制作问题为出发点，图像模板参考主体、环境、材质、光线和构图的拆分方式，视频模板区分主体运动、运镜、环境运动及动作落点。目标画幅配置在新建节点上；模型能否严格遵从构图或首尾帧，仍取决于实际接入的模型。[Imagen 提示指南](https://cloud.google.com/vertex-ai/generative-ai/docs/image/img-gen-prompt-guide) · [Veo 视频提示指南](https://cloud.google.com/vertex-ai/generative-ai/docs/video/video-gen-prompt-guide) · [Runway Gen-4 提示指南](https://help.runwayml.com/hc/en-us/articles/39789879462419-Gen-4-Video-Prompting-Guide)

web3chacha 的旧教程写的是 AGPL；本次核对的参考仓库版本标注 MIT。其提示词另由第三方来源提供，不能仅凭应用的 LICENSE 确定所有投稿、封面及参考图的再分发条件。本版没有打包这些第三方正文或图片。[上游固定版本 LICENSE](https://github.com/basketikun/infinite-canvas/blob/9cd3deacbcc598361807afc16c059a80dd18b6f9/LICENSE)
