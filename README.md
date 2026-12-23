<p align="center">
  <img src="docs/images/app-icon.png" width="88" height="88" alt="Haizhu Infinity Canvas 标志">
</p>

<h1 align="center">Haizhu Infinity Canvas · 海柱无限画布</h1>

<p align="center"><b>给图片和视频创作者的无限节点画布。</b><br>
把你自己的文本、视觉、图片、视频和语音模型放到同一块画布上连线运行，从一句话做到带配音和字幕的成片；也可以让 Claude Code 帮你在画布上编排工作流。</p>

<p align="center">Windows · macOS · Linux · 网页版 / Docker · 多人网站 · Claude Code（MCP）</p>

<p align="center">
  <a href="#截图">截图</a> · <a href="#下载与安装">下载与安装</a> · <a href="#交流群">交流群</a> · <a href="./docs/03-guide/canvas-basics.md">使用指南</a> · <a href="./CHANGELOG.md">更新记录</a> · <a href="#english">English</a>
</p>

<p align="center"><img src="docs/images/pipeline.webp" alt="画布上的一条完整流程：参考图反推、出图、生成视频和配音，右侧是所选节点的属性" width="100%"></p>

- 当前版本：**v1.0.0-rc.35**（候选版，在 [Releases](https://github.com/HaizhuAI/HaizhuInfinityCanvas/releases) 标为 Pre-release）
- 源码状态：**公开仓库（源码可见）**，但尚未授予开源许可，保留所有权利（见 [LICENSE](./LICENSE)）
- 目标平台：网页版（浏览器 / Docker，可开启注册登录部署成多人网站）· Windows 桌面版 · macOS 桌面版（Apple 芯片 / Intel）· Linux 桌面版（x64 / arm64）

## 截图

<table>
  <tr>
    <td width="50%"><img src="docs/images/composer.webp" alt="生成栏"><br><b>生成栏</b>：一句话加模型、比例、时长、数量就能生成；选中的图片自动作为首帧，结果是画布上的普通节点。</td>
    <td width="50%"><img src="docs/images/compare.webp" alt="多模型对比"><br><b>多模型对比</b>：同一段提示词交给几个模型，结果、用时和单价并排，选中的接管下游。</td>
  </tr>
  <tr>
    <td><img src="docs/images/storyboard.webp" alt="导演分镜展开成片"><br><b>导演分镜</b>：一句创意拆成分镜，展开成每个镜头的画面、视频、配音，最后合成成片。</td>
    <td><img src="docs/images/storyboard-table.webp" alt="分镜表"><br><b>分镜表</b>：像表格一样改分镜，增删排序，保存为新版本，勾选几行只展开这几个镜头。</td>
  </tr>
  <tr>
    <td><img src="docs/images/subject-mention.webp" alt="主体与 @ 引用"><br><b>主体与 @ 引用</b>：给角色或商品起名并放参考图，提示词里 <code>@名字</code> 引用，多个镜头保持一致。</td>
    <td><img src="docs/images/timeline.webp" alt="时间线"><br><b>时间线</b>：导出节点上排好镜头顺序、剪掉头尾，整段预览后再合成成片和剪辑工程。</td>
  </tr>
  <tr>
    <td><img src="docs/images/group.webp" alt="分组"><br><b>分组</b>：<code>Ctrl G</code> 把节点框成一组，整组移动、整组运行，存成「我的模板」随时插入。</td>
    <td><img src="docs/images/assistant.webp" alt="画布助手"><br><b>画布助手</b>：一句话描述要做的东西，助手给出节点方案，确认后才加到画布。</td>
  </tr>
  <tr>
    <td><img src="docs/images/agent-settings.webp" alt="设置 → Agent 接入"><br><b>接入 Claude Code</b>：桌面版一条命令加到 Claude Code（MCP），应用没开时自动打开。</td>
    <td><img src="docs/images/agent-run.webp" alt="Agent 在画布上搭节点并运行"><br><b>Agent 编排</b>：Claude 搭节点、写提示词，先报预估费用、同意后才运行；每一步实时出现在画布上。</td>
  </tr>
  <tr>
    <td><img src="docs/images/add-model.webp" alt="接入服务商"><br><b>自带模型</b>：服务商按国内 / 海外 / 本机分组，选中后列出常用模型，测试连接不产生费用。</td>
    <td><img src="docs/images/cost-confirm.webp" alt="运行前确认费用"><br><b>先看费用再运行</b>：这次会调用哪些模型、复用哪些结果、按你填的单价预估多少钱。</td>
  </tr>
</table>

<p align="center"><img src="docs/images/light-theme.webp" alt="浅色主题" width="80%"><br>深色 / 浅色主题都有，界面用不带色偏的石墨灰，画布上唯一的颜色来自你的图片和视频。</p>

## 下载与安装

从 **[Releases](https://github.com/HaizhuAI/HaizhuInfinityCanvas/releases)** 下载（rc.20 起每个版本自动发布，候选版标为 Pre-release）。每次提交的测试构建也在 GitHub Actions 的「[Build installers](https://github.com/HaizhuAI/HaizhuInfinityCanvas/actions/workflows/release.yml)」运行页底部（Artifacts，保留 30 天）。

| 系统 | 文件 | 说明 |
| --- | --- | --- |
| Windows 10 / 11 | `…-win-x64-setup.exe`（安装版）· `…-win-x64-portable.exe`（便携版） | Windows on ARM 可直接运行 x64 版；没有代码签名，SmartScreen 提示时点「更多信息 → 仍要运行」 |
| macOS 13+ | `…-mac-arm64.dmg`（Apple 芯片）· `…-mac-x64.dmg`（Intel） | 未公证；如首次启动被阻止，见 [Apple 的打开说明](https://support.apple.com/zh-cn/102445) |
| Linux 桌面 | `.AppImage` · `.deb`（x64 / arm64） | AppImage 需要 `chmod +x` |
| 服务器 · 开放自托管版 | `haizhu-infinity-canvas-<版本>-server-open.tar.gz` | 与桌面端同构（BYOK 自导入密钥 + `.hzpack` 素材包 + Skill + MCP Agent）；Node.js 22.13+ 解压运行 `./start.sh`，部署套件见 `deploy/server-open/` |
| 服务器 · 企业商业封闭版 | `haizhu-infinity-canvas-<版本>-server-commercial.tar.gz` | 物理独立分包（强制登录 + 平台密封托管 API Key + 算力积分账本/充值卡密/支付回调 + `/admin` 企业后台 + 预置素材包/Skill）；部署套件见 `deploy/server-commercial/` |
| Docker（x64 / arm64） | `docker pull ghcr.io/haizhuai/haizhu-infinity-canvas:<版本>`（最新候选版：`:rc`） | 或用仓库里的 `docker-compose.yml`：`docker compose pull && docker compose up -d`；设置 `HZC_TOKEN`，或开启账号模式部署成多人网站 |

每个版本附 `SHA256SUMS.txt` 校验文件。

视频反推与导出成片需要系统安装 FFmpeg（应用不内置），见[视频指南](./docs/03-guide/video-and-export.md)。让 Claude Code 操作画布见 [Agent 接入（MCP）](./docs/03-guide/agent-mcp.md)。

## 交流群

QQ交流群：1103140884

<p align="center">
  <img src="docs/images/qq-group-qr.jpg" alt="QQ 交流群二维码" width="280">
</p>

## 核心理念

1. **模型即图标**：在「设置 → 模型档案」里配好一次（接口地址、Key、模型名、默认参数），它就成为侧边栏里的一个可拖拽图标。
2. **连线即工作流**：节点有类型化端口（文本 / 图片 / 视频 / 音频 / 分镜 JSON），不兼容的线拉不出来；上游输出自动注入下游。不想接线时，用画布底部的**生成栏**一句话直接生成（一次可出 1–4 个再选用，结果仍是普通节点），还能「按目标模型优化提示词」、从视频最后一帧接着生成下一段。用**主体**节点给角色 / 商品起名并放参考图，在提示词里 `@名字` 引用，保持多个镜头一致；导演的分镜可以在**分镜表**里直接改。
3. **导演 Skill**：采用开放的 Agent Skills（`SKILL.md`）格式，导演 Skill 读剧本/创意 → 输出分镜 → 扇出成多个图片/视频节点。
4. **反推闭环**：图片提示词反推（内置模板，或一键导入 GitHub 上的反推 Skill，如 image-prompt-reverse）、视频提示词反推（抽帧 + 视觉模型 → 镜头表），正向提示词与负面词分别喂给生成节点。
5. **成片导出 + 剪辑工程**：画布内容 → FFmpeg 合成成片（拼接、配音、软字幕）；同时可导出与成片一致的 MLT 剪辑工程，用开源剪辑软件 Shotcut 在时间线上精修。
6. **接入常用服务商**：火山方舟 Seedance、阿里云百炼万相、可灵、MiniMax 海螺、智谱 CogVideoX、硅基流动、Runway、ElevenLabs 有专用适配器，OpenAI、Gemini、DeepSeek、Kimi 等走 OpenAI 兼容接口，也可接 Replicate / fal 和本机模型（见[接入各家模型服务商](./docs/03-guide/model-providers.md)）。
7. **本地优先 + 自带 Key**：项目与素材存本地，API Key 加密保存（桌面版的加密密钥交给系统钥匙串），成本透明、失败不乱扣费。
8. **项目包**：一个 `.hzc` 文件带走画布、素材与全部生成结果，换电脑或备份都不丢。
9. **安全与冗余**：网页部署防跨站请求、DNS 重绑定、SSRF 与令牌暴力猜测；数据库自动备份、损坏时自动从备份恢复，保存失败的修改留在浏览器里自动重试（见[部署指南](./docs/03-guide/projects-and-desktop.md#安全部署清单)）。
10. **可部署成网站（SaaS）**：开启账号模式后访客可注册登录，每人一个独立空间（自己的数据库与文件夹），自带模型 Key，管理员命令行管理账号（见[多人网站部署](./docs/03-guide/saas-deployment.md)）。
11. **让 Agent 操作画布（MCP）**：一条命令把桌面版加到 Claude Code，像本地 MCP 一样使用：让 Claude 搭节点、写提示词、预估费用、运行并查看结果，画布实时显示它的改动（见[Agent 接入](./docs/03-guide/agent-mcp.md)）。
12. **短剧工坊**：主体一键生成参考图组（锚点先出、其余视图只参考锚点，出完自动放进主体）；导入 [shuohao-skills](https://github.com/eternityspring/shuohao-skills) 的短剧工程，角色场景变成主体、每段一个分组、分镜图和 Seedance / H3 段视频接好线、导出时间线排好顺序；内置「短剧分镜」导演 Skill。Claude Code 用 shuohao-skills 改编完，一句话就能把整个工程导入画布（见[短剧工坊](./docs/03-guide/short-drama.md)）。
13. **拆镜头与图片工具**：任意视频一键拆成每个镜头的关键帧、片段和原音轨（本机完成，不花钱），用来研究或复刻参考片；任意图片可以换角度、重新打光、宫格切分；视频节点的时长、分辨率、「生成声音」跟着模型变（Seedance 2.0 到 15 秒、2.5 与 MiniMax H3 到 30 秒）；还能为 Claude Code 导出一份 SKILL.md（见[调研：Toonflow](./docs/00-research/06-toonflow.md)）。
14. **画布版本记录与排版工具**：保存时自动留版本（大量删除之前一定会留），可以手动保存并命名、只读预览、看清「恢复后会怎样」再恢复，恢复也能撤销；多选后一键对齐、等距、只整理选中的；选择 / 抓手两种工具、网格线 / 点阵 / 无；鼠标停在视频上即静音预览开头几秒（见[使用指南](./docs/03-guide/canvas-basics.md#版本记录rc21-起)）。
15. **批量与复核**：一个批量节点放一批提示词、一组图片或一张 CSV，下游每条运行一次（每条单独缓存、单独计费，失败的条目单独重试），两个批量可以交叉或配对；结果多了用复核网格看完全部版本与条目，键盘打 好 / 待定 / 不要 标签、选用（见[使用指南](./docs/03-guide/canvas-basics.md#批量一批条目每条运行一次rc22-起)）。
16. **工作台手感**：剧本（.txt / .md / .docx）和 CSV 直接拖进画布；选中的结果一键打包成一个按画布顺序编号、带清单的 ZIP；生成前在节点上看到预计费用；Claude Code 改了画布会写明改了什么，可定位、可只撤销它的改动；需要反馈问题时一键导出不含密钥的诊断包（依据：本机实际运行 BeefTV 的[对比](./docs/00-research/07-beeftv.md)）。
17. **独立生图/视频创作工作台 + 可移植素材包 + 双服务端物理分包**：顶栏一键秒切**无限画布 | 生图工作台 | 视频工作台**，在独立工作台高频抽卡生图、首尾帧/多参考图生视频后一键「送入当前画布 / 新建画布精修」；支持导入与打包导出 `.hzpack` 素材包（角色主体、场景锚点、提示词模板）并供 MCP Agent 调用；服务端物理拆分为**开放自托管版**（`apps/server`，与桌面端同构开放自治）与**企业商业封闭版**（`apps/server-commercial`，强制登录、平台密封 API 密钥池、算力积分预扣与失败自动退回、充值卡密、HMAC 支付回调与 `/admin` 运营后台），并完成画布节点 `React.memo` 与按需分包流畅度重构（见[平台二次调研](./docs/00-research/08-platform-and-toonflow-v2.md)）。
18. **第三方协议插件生态 + ComfyUI 本机工作流直连 + 第三方全格式 Skill 兼容**：新增零 `eval` 声明式协议插件与 ComfyUI API 工作流插件中心（`设置 → 插件生态` 及商业版 `/admin → 协议与工作流插件`），开箱内置 **生数 Vidu 视频**、**Gemini 原生多模态生图/局部改图**、**Google Veo 视频**、**Fish Audio 角色配音**、**Suno AI 短剧配乐** 与 **ComfyUI 本机生图/视频工作流** 7 款官方插件，并补齐 **ComfyUI 原生适配器**（自动检测本地 Checkpoint/UNET、参考图自动上传、队列位次追踪与中断取消）与 **WaveSpeed AI 原生适配器**；全面升级第三方 Skill 兼容性（支持 DSH `github:owner/repo#path:/...` 规范、多 Skill 仓库一键批量导入、YAML 未转义冒号自动修复、`aid-skill.json` 与伴随参考文档、GB18030 中文压缩包及本机 `~/.claude/skills` / `~/.codex/skills` / `~/.agents/skills` 自动发现），内置扩展至 **8 款开箱即用创作 Skill**，并支持一键导出兼容 Claude Code / Codex / Cursor 的标准 **Agent Plugin v1.0.0 便携插件包（`.zip`）**（见[六大开源项目深度对标调研](./docs/00-research/09-six-oss-canvases-and-plugins.md)）。


## 文档导航

| 文档 | 内容 |
| --- | --- |
| [docs/00-research/01-landscape.md](./docs/00-research/01-landscape.md) | 竞品与开源项目调研 |
| [docs/00-research/02-license-audit.md](./docs/00-research/02-license-audit.md) | 许可证审计：哪些能用、哪些只能借鉴思路 |
| [docs/00-research/03-feasibility.md](./docs/00-research/03-feasibility.md) | 可行性结论与风险清单 |
| [docs/00-research/04-kaworkai-reference.md](./docs/00-research/04-kaworkai-reference.md) | 参考调研：咔作画布的交互思路，借鉴了什么、没有引入什么 |
| [docs/00-research/05-creative-platforms.md](./docs/00-research/05-creative-platforms.md) | 参考调研：Google Flow、即梦、LibTV、可灵、Runway、Krea、Flora、ComfyUI 等 30 余个图片 / 视频创作平台的交互规律与各模型提示词写法 |
| [docs/00-research/06-toonflow.md](./docs/00-research/06-toonflow.md) | 参考调研：下载并运行 Toonflow（开源 AI 短剧平台），逐项对比，rc.20 采用了什么、没采用什么 |
| [docs/00-research/07-beeftv.md](./docs/00-research/07-beeftv.md) | 参考调研：BeefTV 的结构与画布交互（静态阅读，只借鉴思路），rc.21 采用了什么、没采用什么 |
| [docs/00-research/08-platform-and-toonflow-v2.md](./docs/00-research/08-platform-and-toonflow-v2.md) | 二次调研与全栈架构升级：Toonflow-app 及 Lovart/TapNow/FLORA/即梦/可灵对标、流畅度重构、独立生图/视频工作台与双服务端物理拆分方案 |
| [docs/00-research/09-six-oss-canvases-and-plugins.md](./docs/00-research/09-six-oss-canvases-and-plugins.md) | 六大开源画布与插件项目（infinite / cowart / open-source-canvas / wtt-dsh-plugin / video-canvas / aid-studio）深度对标与插件/Skill 生态设计 |
| [docs/01-architecture/ADR-0001-tech-stack.md](./docs/01-architecture/ADR-0001-tech-stack.md) | 技术选型决策记录 |
| [docs/01-architecture/ADR-0002-ui-design-system.md](./docs/01-architecture/ADR-0002-ui-design-system.md) | 动效决策（GSAP / Galaxy / Taste Skill；配色与布局已由 ADR-0003 取代） |
| [docs/01-architecture/ADR-0003-studio-design-system.md](./docs/01-architecture/ADR-0003-studio-design-system.md) | 「工作室」设计系统：面向图片 / 视频创作者的内容优先界面（UI-UX-Pro-Max；配色字体已由 ADR-0005 取代） |
| [docs/01-architecture/ADR-0005-graphite-design-system.md](./docs/01-architecture/ADR-0005-graphite-design-system.md) | 「石墨」设计系统：去掉 AI 感（Galaxy 组件 + Taste Skill 准则；rc.11 起） |
| [docs/01-architecture/ADR-0004-editing-handoff.md](./docs/01-architecture/ADR-0004-editing-handoff.md) | 剪辑工坊：1.0 交付 Shotcut / MLT 剪辑工程，OpenReel 嵌入延后 |
| [docs/02-roadmap/roadmap.md](./docs/02-roadmap/roadmap.md) | 版本规划与里程碑 |
| [docs/02-roadmap/optimization-plan-2026-11.md](./docs/02-roadmap/optimization-plan-2026-11.md) | 优化方案（2026-11）：流畅、灵活、兼容、提示词与 Skill 的目标与 rc.14–rc.23 安排 |
| [docs/02-roadmap/build-matrix.md](./docs/02-roadmap/build-matrix.md) | Windows / macOS / Linux / 网页版的构建与启动测试 |
| [docs/brand/](./docs/brand/) | 标志（SVG 与应用图标） |
| [docs/03-guide/canvas-basics.md](./docs/03-guide/canvas-basics.md) | 使用指南：添加与编辑节点、画布助手、多模型对比、我的画布、提示词库、撤销 / 复制粘贴 / 右键菜单、快捷键、运行前检查与出错处理 |
| [docs/03-guide/model-profiles.md](./docs/03-guide/model-profiles.md) | 使用指南：添加模型与测试连接、提示词反推与反推 Skill、图片/视频/语音生成、费用预估 |
| [docs/03-guide/model-providers.md](./docs/03-guide/model-providers.md) | 使用指南：接入各家服务商（火山方舟、百炼万相、可灵、MiniMax、智谱、硅基流动、Runway、ElevenLabs、Gemini…）与参数怎么传 |
| [docs/03-guide/director-skills.md](./docs/03-guide/director-skills.md) | 使用指南：导演 Skill、分镜展开、快速添加 |
| [docs/03-guide/short-drama.md](./docs/03-guide/short-drama.md) | 使用指南：短剧工坊——主体参考图组、导入 shuohao-skills 短剧工程、短剧分镜 Skill、和 Claude Code 一起用 |
| [docs/03-guide/character-studio.md](./docs/03-guide/character-studio.md) | 使用指南：导入角色卡、生成三视图与表情，复用角色素材 |
| [docs/03-guide/agent-mcp.md](./docs/03-guide/agent-mcp.md) | 使用指南：让 Claude Code 等 Agent 操作画布（MCP）：桌面版一条命令导入、WebUI / 多人网站用 HTTP + 密钥、工具列表、费用确认与安全 |
| [docs/03-guide/video-and-export.md](./docs/03-guide/video-and-export.md) | 使用指南：FFmpeg、视频提示词反推、导出成片、剪辑工程 |
| [五个短视频项目调研与取舍](./docs/00-research/10-short-video-editing.md) | 关键词产品短片、分镜配方、原片高光选段与可编辑交付 |
| [内置制作素材包](./docs/03-guide/production-packs.md) · [调研与素材出处](./docs/00-research/14-production-assets.md) | 38 套内置素材包，支持按主题浏览、预览、单项取用与整包载入 |
| [创作提示词库](./docs/03-guide/creative-prompts.md) · [四篇教程与两款画布的对比](./docs/00-research/11-prompt-library.md) | 263 张可编辑模板，含漫剧与 Muse 电影写实、52 组首帧与视频配对。见[13 条帖子选录](./docs/00-research/13-creator-prompts.md)和[扩库调研](./docs/00-research/12-comic-cinema-prompts.md) |
| [docs/03-guide/projects-and-desktop.md](./docs/03-guide/projects-and-desktop.md) | 使用指南：项目包、桌面版数据与 API Key 保护、WebUI / Docker 部署、安全部署清单、数据备份与恢复 |
| [docs/03-guide/saas-deployment.md](./docs/03-guide/saas-deployment.md) | 使用指南：部署成多人使用的网站（注册登录、每人独立空间、管理命令、安全设计） |
| [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) | 第三方依赖与借鉴来源登记 |
| [CHANGELOG.md](./CHANGELOG.md) | 变更记录（中文） |
| [CHANGELOG.en.md](./CHANGELOG.en.md) | Release notes (English) |

## 快速开始（开发）

需要 Node ≥ 22.13、pnpm 10。

```bash
pnpm install
pnpm dev                 # server :8787 + web :5173（web 代理 /api）
pnpm build && pnpm start            # 构建后运行开放式服务端：http://127.0.0.1:8787
pnpm start:commercial               # 运行物理独立的企业商业封闭式服务端（默认账号登录 + 积分计费 + /admin）
pnpm test && pnpm typecheck
pnpm desktop:dev         # Electron 桌面壳（需 pnpm build 产物）
pnpm desktop:package     # 当前系统的安装包（Linux: AppImage + deb；Windows 请用 CI）
```

WebUI 容器部署：复制 `.env.example` 为 `.env` 并设置 `HZC_TOKEN`，然后 `docker compose up -d --build`。
服务端在非回环地址监听时**必须**设置 `HZC_TOKEN`，否则拒绝启动。

## 工作方式

- 每完成一个独立步骤就提交一次，并同步到远端开发分支 `claude/haizhu-infinity-canvas-research-m939uc`。
- 版本号遵循 SemVer，预发布标签：`v1.0.0-beta.N` → `v1.0.0-rc.N` → `v1.0.0`。

## English

**Haizhu Infinity Canvas** is an infinite node canvas for image and video creators. Bring your own models: text, vision, image, video and speech models become nodes you wire together, so one sentence can grow into a storyboard, pictures, video clips, voice-over and a finished film with subtitles.

- **Nodes and wires**: typed ports (text, image, video, audio, storyboard); generation results keep their versions.
- **Generate bar**: write one sentence, generate 1–4 variations, optimise the prompt for the target model, continue from a video's last frame.
- **Director skill and storyboard table**: an idea becomes shots, which expand into image, video and voice nodes.
- **Subjects**: name a character or product, give it reference pictures and mention it as `@name` to keep shots consistent.
- **Timeline and groups**: order and trim clips before export; frame nodes in groups and save them as templates.
- **Short-drama workshop**: one click makes a subject's reference sheet (an anchor first, the other views from the anchor only, filled into the subject). Import a short-drama project made with [shuohao-skills](https://github.com/eternityspring/shuohao-skills): characters and scenes become subjects, each segment a group with keyframes and a Seedance / H3 video, the export timeline in order. Claude Code can do the adaptation with shuohao-skills and import the whole project in one step.
- **Shots and image tools**: split any video into each shot's keyframe, clip and the original soundtrack, locally and for free; change a picture's camera angle, relight it, or cut a contact sheet into its cells. Video nodes offer the lengths, resolutions and native sound their model supports (Seedance 2.0 up to 15 s, 2.5 and MiniMax H3 up to 30 s). A SKILL.md teaches Claude Code to use the canvas.
- **Version history and layout tools**: the canvas keeps versions as you work (always before a large deletion), or by hand with a name; preview one read-only, see what restoring would change, and undo a restore. Align and space the selected nodes, tidy just the selection, switch between select and hand tools, pick lines, dots or no grid, and preview a video by resting the pointer on it.
- **Batch and review**: a batch node holds a list of prompts, a set of files or a CSV column, and everything downstream runs once per entry (each entry cached and priced on its own; failed entries retried alone). Two batches can be crossed or paired. Review mode shows every version and entry of a node in one grid, tagged good / maybe / reject from the keyboard.
- **Workbench**: drop scripts (.txt / .md / .docx) and CSV files straight onto the canvas; download the selected results as one ZIP numbered in canvas order, with a list; see the estimated cost on a node before running; see what an agent changed, jump to it, and undo just its change; export a diagnostics bundle without any keys.
- **Providers**: Volcano Ark (Seedance), Alibaba Bailian (Wan), Kling, MiniMax, Zhipu, SiliconFlow, Runway and ElevenLabs have native adapters. OpenAI-compatible APIs, Replicate, fal and local models (Ollama) also work.
- **Claude Code (MCP)**: one command adds the desktop app to Claude Code as a local MCP server. Claude builds nodes, writes prompts and estimates the cost; it only runs after you agree. The open canvas shows every change live. The web version connects over HTTP with a key.
- **Runs everywhere**: Windows, macOS (Apple silicon and Intel), Linux (x64 and arm64), web / Docker, and a multi-user site with sign-up and private workspaces.
- **Your data stays yours**: projects live locally, API keys are encrypted (desktop: OS keychain), and backups and recovery are built in.

Downloads: [Releases](https://github.com/HaizhuAI/HaizhuInfinityCanvas/releases) (Windows, macOS, Linux installers and a Node.js server package), and the Docker image `ghcr.io/haizhuai/haizhu-infinity-canvas` (x64 / arm64).

Release notes in English: [CHANGELOG.en.md](./CHANGELOG.en.md). The guides in `docs/` are in Chinese.
