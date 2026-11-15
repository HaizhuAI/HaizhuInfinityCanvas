# 版本规划与里程碑

## 版本规则

- 遵循 SemVer。起始版本 **v1.0.0-beta**（你写的 "bate" 按 beta 理解），实际打标签用 SemVer 预发布格式：
  `v1.0.0-beta.1 → v1.0.0-beta.2 → … → v1.0.0-rc.1 → v1.0.0`
- 每个 beta 必须：**可运行、可演示、三端构建骨架通过**（WebUI / Win / Linux），并更新 `CHANGELOG.md`。
- 提交规范：Conventional Commits（`feat/fix/docs/chore/build/ci/test`）。
- 同步规则：每完成一个独立步骤 → 一个 commit → 推送到开发分支。打 tag / 发布 Release 需你确认后再做。

## 里程碑

| 版本 | 代号 | 目标（验收标准） |
| --- | --- | --- |
| **v1.0.0-beta.1** | Foundation 地基 | monorepo 脚手架；WebUI 可运行：无限画布、侧边栏**模型图标/节点面板可拖入画布**、类型化端口连线校验、工程保存/加载（SQLite+JSON）、「模型档案」设置页（增删改，密钥加密存储）；Fastify 服务骨架；Electron 壳可启动；Docker/CI 三端构建流水线骨架 |
| v1.0.0-beta.2 | Brain 大脑 | DAG 执行引擎（缓存/取消/进度推送）；Text/LLM 节点、VLM 视觉分析节点（OpenAI 兼容 + Ollama）；**图片提示词反推**节点（内置可编辑模板） |
| v1.0.0-beta.3 | Hands 双手 | 图片生成、视频生成节点；异步任务队列（持久化/恢复/取消）；provider：OpenAI 兼容、Replicate、fal；运行前成本预估；界面重做（WaveSpeed 与多模型 A/B 顺延到后续 beta） |
| v1.0.0-beta.4 | Voice & Director 声音与导演 | TTS 节点（OpenAI 兼容 / 本地 Kokoro·CosyVoice 服务）；`SKILL.md` 加载器；内置**导演 Skill**（剧本/创意→分镜 JSON）；`storyboard` 扇出到图片/视频/TTS 节点；`/` 斜杠命令与 Spotlight 加节点 |
| v1.0.0-beta.5 | Reverse 反推 | FFmpeg 集成；**视频提示词反推**（场景检测抽帧→VLM→镜头表）；一键把镜头表送入生成节点 |
| v1.0.0-beta.6 | Studio 工坊 | 导出成片节点（concat+配音+字幕）；**剪辑工坊（OpenReel）集成验证**；画布素材↔时间轴互通；工程导出/导入 `.hzc` |
| v1.0.0-beta.7 | Desktop 桌面版 | Win（NSIS + portable）/ Linux（AppImage + deb）打磨：自动更新通道、FFmpeg 随包/按需下载、系统 safeStorage、首次启动向导 |
| v1.0.0-beta.8 | Hardening 加固 | 性能（大画布）、E2E 覆盖、错误恢复、日志脱敏、安全审查、文档补全 |
| v1.0.0-rc.1 … | Release Candidate | 冻结功能，只修 bug；法务复核 FFmpeg/第三方 |
| **v1.0.0** | 正式版 | 三端稳定版 |

## 1.0 之后

| 版本 | 方向 |
| --- | --- |
| v1.1 | ComfyUI（GPL，仅 API）与本地模型适配器；角色卡/主体库资产；局部重绘/蒙版节点（Konva/Excalidraw 组件） |
| v1.2 | 「智能体团队」：画布内对话 Agent 的后续——改动 / 删除已有节点、按运行结果自动迭代（rc.4 已有一句话生成节点方案、审批后添加）；LangGraph 评估 |
| v1.3 | 工作流模板市场（本地/导入导出）；插件系统；MCP 资源与提示模板（画布 MCP 服务已在 rc.16 提前完成） |
| v2.0 | 协作；Tauri 瘦身版评估；macOS 正式签名与公证（安装包已在 rc.16 提供） |

## P0 / P1 / P2 功能优先级（1.0 范围内）

- **P0（主链路，beta.1–6）**：画布与拖拽、模型档案、LLM/VLM、图片/视频生成、TTS、导演 Skill、图片/视频反推、导出成片。
- **P1**：成本预估、A/B 对比（rc.5 完成）、模板打包、Spotlight/斜杠命令、剪辑工坊深度集成。
- **P2**：自动更新、多语言（先中文+英文）、主题。

## 当前进度

- [x] Phase 0：调研、许可证审计、可行性、技术选型（本目录 + `docs/00-research`、`docs/01-architecture`）
- [x] v1.0.0-beta.1 代码部分：脚手架、WebUI 画布与拖拽、模型档案、Electron 壳、Linux 包、Docker/CI 配置（详见 CHANGELOG 的 Verified / Not verified）
- [ ] v1.0.0-beta.1 发布收尾：CI 在远端跑通、Windows 安装包产出并由你真机验证、打 tag（需你确认）
- [x] v1.0.0-beta.2 代码部分：执行引擎、openai-compat/ollama、素材库、文本/视觉/图片提示词反推节点、运行界面
- [x] v1.0.0-beta.3 代码部分：界面重做、图片/视频生成（openai-compat / Replicate / fal）、异步任务持久化与恢复、运行前费用确认
- [x] v1.0.0-beta.4 代码部分：TTS 节点、Agent Skills 与内置导演 Skill、分镜展开到画布、`/` 命令面板、沉浸式界面重做（GSAP / Galaxy / Taste Skill）
- [x] v1.0.0-beta.5 代码部分：「工作室」界面重做（UI-UX-Pro-Max，ADR-0003）、FFmpeg 集成、视频提示词反推、复刻行展开
- [x] v1.0.0-beta.6 代码部分：导出成片节点（拼接、配音对齐、软字幕、SRT），分镜一键变成成片流水线
- [x] v1.0.0-beta.7/8 → 合并进 rc.1：应用图标、错误恢复页、项目包 `.hzc`（含素材与结果）、Shotcut / MLT 剪辑工程（ADR-0004）、桌面版 API Key 密钥进系统钥匙串、打包后应用的启动测试（Linux / Windows）、上传与下载接口加固
- [x] v1.0.0-rc.2 易用性：模型自动选用、运行前检查（带就地修复）、可操作的错误提示、撤销 / 重做、复制粘贴 / 创建副本 / 右键菜单、拖入或粘贴文件、快捷键面板、添加模型时测试连接并列出可用模型
- [x] v1.0.0-rc.3 创作循环：结果版本（保留每次生成、节点 / 属性面板 / 全屏预览中切换）、从连线添加节点并自动连接、运行进度、查找节点、拖出结果、整理画布、文生图 → 图生视频模板
- [x] v1.0.0-rc.4 参考咔作画布补齐交互：画布助手（一句话生成节点方案，确认后才添加，原定 1.2 的「画布内对话 Agent」提前完成其中的计划审批部分）、我的画布（封面 / 搜索 / 副本 / 删除）、提示词库、小地图与吸附开关、主题切换、`Ctrl S` / `Esc` / 方向键微移 / `F` / `Alt` 拖动复制 / 中键平移
- [x] v1.0.0-rc.5 多模型对比（P1 的 A/B 对比：同一节点用 2–4 个模型并排生成、并排查看、选用一个并接管下游连线）、大画布性能（300 节点基准测试进 CI；输入延迟 105 → 33 ms）
- [x] v1.0.0-rc.6 反推 Skill：一键导入 GitHub 上的反推 Skill（如 LunarXuan/image-prompt-reverse，GPL-3.0，由用户自行导入、不随包分发）或上传 zip；反推节点使用 Skill（含参考文件）；正向提示词按语言输出、负面词独立端口并接入图片 / 视频生成
- [x] v1.0.0-rc.7 速度：互不依赖的节点并行运行（总上限 4、每模型 3、可按模型设置）、界面文件压缩与缓存（首次打开 757 → 252 kB）、对比节点横排、界面截图脚本
- [x] v1.0.0-rc.8 公开首页 `/welcome`（参考 10 个设计站点的版式规律，自行设计实现）
- [x] v1.0.0-rc.9 安全加固（DNS 重绑定、跨站请求、安全头 / CSP、SSRF、令牌锁定、依赖漏洞清零、桌面版权限）与冗余设计（数据库自动备份与损坏自动恢复、未保存修改本地备份与自动重试、服务商调用重试不重复扣费、桌面版服务崩溃自动重启、安全关机、原子写入）
- [x] v1.0.0-rc.10 SaaS（账号模式）：邮箱 + 密码注册登录、每人一个独立空间（独立数据库与文件夹）、自带模型 Key、存储上限、管理员命令、可独立部署到网站
- [x] v1.0.0-rc.11 界面去 AI 感：「石墨」设计系统（中性石墨 + 唯一信号橙强调色、Geist、平面无发光）、Galaxy 组件改写（分段选择、开关、链接、提示、工具条、进度条、加载器、复选框、网格）、新标志与应用图标、按 Taste Skill 重写首页与登录页
- [x] v1.0.0-rc.12 网站运营：管理后台（账号、用量、停用 / 重置 / 上限 / 删除）、开放 / 邀请 / 关闭三种注册方式与邀请链接、找回密码邮件
- [x] v1.0.0-rc.13 接入常用服务商：火山方舟 Seedance、阿里云百炼万相、可灵、MiniMax 海螺（视频与语音）、Runway、智谱 CogVideoX、硅基流动视频、ElevenLabs 语音的专用适配器；Gemini、Kimi、智谱、硅基流动等 OpenAI 兼容预设；服务商按国内 / 海外 / 本机分组并给出常用模型；英文版更新记录（CHANGELOG.en.md）
- [x] v1.0.0-rc.14「创作台」：底部生成栏（提示词、模型、比例、时长、数量、参考、费用一步完成）、按目标模型优化提示词与「提示词」Skill、一次 1–4 个变体并选用、从最后一帧接着生成 / 保存当前帧、Enter 运行选中节点（依据见[平台调研](../00-research/05-creative-platforms.md)与[优化方案](./optimization-plan-2026-11.md)）
- [x] v1.0.0-rc.15「参考与分镜」：视频参考图端口（Seedance / MiniMax-H3 `reference_image`、Replicate / fal `_fields.ref`）、主体节点与 `@` 引用（自动提示，描述写进提示词、参考图随支持的模型发送）、分镜表编辑（保存为新版本、勾选展开）
- [x] v1.0.0-rc.16「Agent 接入与全平台安装包」：画布 MCP 服务（17 个工具，付费生成需确认费用）、桌面版一条命令导入 Claude Code（桥接脚本，应用未开时自动打开）、WebUI / 多人网站 HTTP + 密钥、Agent 修改与页面编辑实时合并；新增 macOS（Apple 芯片 / Intel）与 Linux arm64 安装包、arm64 Docker 镜像验证（见 [Agent 接入指南](../03-guide/agent-mcp.md)）
- [x] v1.0.0-rc.17「时间线与分组」：导出节点的时间线（排序、入点 / 出点、整段预览，导出与剪辑工程都按它来）；分组（Ctrl G 框选、整组移动与运行、改名、存为「我的模板」、解散）；Agent 可设置时间线并分组；macOS 应用改名为 HaizhuInfinityCanvas.app
- [x] v1.0.0-rc.18「新标志与产品页」：只用线条的新标志（开口的画布框 + 节点 + 伸出画布的连线，终点为信号橙），应用、网页图标与三个系统的安装包图标同步更换；README 加入截图、下载与安装、英文介绍；首页补上 macOS、时间线、分组与 Claude Code
- [x] v1.0.0-rc.19「短剧工坊」（按你的要求插入，方法学自 [shuohao-skills](https://github.com/eternityspring/shuohao-skills)，Apache-2.0）：主体「生成参考图组」（锚点先出、其余视图只参考锚点、出完自动放进主体）；导入 shuohao-skills 短剧工程（主体、每段一个分组、分镜图、Seedance / H3 段视频、导出时间线），界面与 MCP（`import_drama`）都能导入；内置导演 Skill「短剧分镜（shuohao）」（单段 15 秒）；Seedance、MiniMax H3 提示词规则按其整理的官方写法重写；生成节点的负面词参数（见[短剧工坊](../03-guide/short-drama.md)）
- [x] v1.0.0-rc.20「拆镜头与图片工具」（按你的要求，下载并实际运行 [Toonflow](https://github.com/HBAI-Ltd/Toonflow-app) 对比后插入，见[调研](../00-research/06-toonflow.md)）：按模型的视频时长 / 分辨率 / 生成声音（Seedance 2.0 4–15 秒、2.5 与 MiniMax H3 最长 30 秒）；拆镜头（关键帧、片段、原音轨落到画布，MCP `split_shots`）；图片工具（换角度、重新打光、宫格切分）；OpenAI 兼容图片模型接受参考图；为 Claude Code 导出 SKILL.md
- [x] v1.0.0-rc.21「画布体验」（按你的要求，静态阅读 [BeefTV](https://github.com/glanderness/BeefTV) 的结构与界面后插入，只借鉴思路，见[调研](../00-research/07-beeftv.md)）：画布版本记录（自动 / 删除前 / 手动保存、只读预览与「恢复后会怎样」、可撤销的恢复、下载 JSON，MCP `list_versions` / `restore_version`）；多选工具条（对齐、等距、整理所选、分组）；选择 / 抓手工具（V / H，空格平移）；网格线 / 点阵 / 无；视频悬停预览
- [ ] v1.0.0-rc.22「批量与复核」：批量节点（按行 / 文件 / CSV，交叉或配对，单次上限与费用预估）、复核模式（网格查看全部版本、键盘翻看、打标签、选用）
- [ ] v1.0.0-rc.23「一致性」：宫格分镜模板、导演按目标模型写视频提示词、服务商扩写开关、主体音色
- [ ] v1.0.0-rc.24「助手与应用」：助手方案带费用、修改已有节点、协助 / 自动模式；应用模式（流程变成表单）
- [x] 发布流程（rc.20，按你的确认）：推送版本 tag 后自动发布 GitHub Release（候选版标为 Pre-release，附全部安装包、服务器版 tar.gz 与 SHA256SUMS），Docker 镜像（x64 / arm64）推送到 ghcr.io；Docker 镜像按许可证审计的做法公开发布
- [ ] v1.0.0 发布收尾：你在 Windows 真机上安装测试、用真实服务商跑通一条完整链路、决定是否购买代码签名证书（Windows / macOS 公证）、正式版 tag（需你确认）

### 与原计划的差异（如实记录）

| 原计划 | 实际 | 原因 |
| --- | --- | --- |
| beta.6 OpenReel 集成验证、画布素材 ↔ 时间轴互通 | 改为导出 Shotcut / MLT 剪辑工程；OpenReel 嵌入延后到 1.1 | OpenReel 仍为 alpha，嵌入需要稳定的导入接口与安全审查；见 ADR-0004 |
| beta.7 FFmpeg 随包 / 按需下载 | 不内置，使用系统 FFmpeg，设置里显示状态与安装方法 | 避免分发 GPL 编码器；见许可证审计 |
| beta.7 自动更新通道 | 未做 | 需要正式发布渠道（Release）后才有意义；1.0 正式版后评估 |
| beta.7 首次启动向导 | 以空画布引导卡片 + 「接入第一个模型」+ 服务商快速填写代替 | 同样的引导，少一个弹窗 |
| beta.8 日志脱敏 | 服务端不记录请求日志；服务商错误信息中的 Key 打码 | 没有日志可泄露 |
