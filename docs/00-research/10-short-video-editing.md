# 从关键词到短片：五个视频项目的取舍

调研日期为 2026-11-21。下表依据上游 README、公开实现和许可证记录。上游的效果描述未经本机复测，海柱的验证范围见文末。

| 项目及源码 | 上游怎样解决问题 | 海柱采用的做法 |
| --- | --- | --- |
| [MoneyPrinterTurbo](https://github.com/harry0703/MoneyPrinterTurbo/tree/92f6258714010dfea6fc28cc37a0bbb4558096a5) · MIT | 把主题拆成脚本、素材、配音、字幕和渲染阶段，每一阶段可换输入。库存素材另有服务商授权要求。 | 新增「关键词 → 产品短片」模板，复用已有的电商导演和生成节点。在分镜表修改口播或画面后再展开。 |
| [video-shotcraft](https://github.com/Vincentwei1021/video-shotcraft/tree/075b548c2405a07b77129eb448b0b504fc60dea3) · 代码与文档 Apache-2.0 | 将镜头用途和可执行的运动设计放在一起。核查版本的 README 标示 124 张配方卡、150 个镜头；演示音频单独授权。 | 自行编写 6 个适合生成式模型的配方。每个配方分别描述首帧和运动，选中哪些镜头就只改哪些。 |
| [AI-Youtube-Shorts-Generator](https://github.com/Anil-matcha/AI-Youtube-Shorts-Generator/tree/7b505d700ef284d8f550b16b5592716a494304f7) · MIT | 转录长视频，按发言内容挑选片段、去重并做竖屏裁切。 | 先支持本地原片的视觉选段。已有视觉模型读取关键帧时同时给出推荐理由，FFmpeg 决定真实切点。用户可选片、排序，合并或逐段导出。 |
| [FireRed-OpenStoryline](https://github.com/FireRedTeam/FireRed-OpenStoryline/tree/c9e945215586f45c12a61c1951ee9a8e9c43a027) · Apache-2.0 | 编辑计划与各工具分开，对话可持续替换、重排素材。 | 选段产生普通画布节点和可编辑时间线。调整剪辑只需重新导出，无需重做视觉分析。 |
| [jianying-editor-skill](https://github.com/luoluoluo22/jianying-editor-skill) | 可检索的原 README 描述了草稿随附媒体、多轨字幕和配音。它声明主项目 MIT，内置 pyJianYingDraft 使用 Apache-2.0。本次原地址 GitHub API 返回 404，无法核实当前源码与版本。 | 沿用现有 Shotcut 工程格式。多个片段共用一个原片文件时，工程包内只存一次，并用不同入出点引用。 |

**当前取舍。** 商品短片可以走生成模型，也可以直接从已有视频剪辑。竖屏导出采用留边适配，保留原画面。单张关键帧适合判断构图、产品展示和可见的前后变化，无法定位一句话的开头结尾，因此界面把结果称为推荐镜头。自然语言逐句找口播亮点需要带时间戳的转录和试听，剪映原生草稿则需要真实版本的跨平台重开验证。这两项留作后续独立开发。

本次没有引入上述项目的代码、媒体、提示词库或外部执行环境。操作步骤见[视频与导出指南](../03-guide/video-and-export.md)。本仓库的媒体回归用 FFmpeg 合成黑、白、红测试片，再检查重排后的像素、长度、尺寸和工程内的素材数。视觉模型返回使用固定测试数据，测试不评价真实模型的选片审美。
