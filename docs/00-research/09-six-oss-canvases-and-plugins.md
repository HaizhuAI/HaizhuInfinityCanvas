# 六大开源画布与插件项目深度调研报告（v1.0.0-rc.28）

调研日期：2026-11-18  
对标范围：
1. [LZ1226-OSS/infinite](https://github.com/LZ1226-OSS/infinite)（AI 短剧 · 无限画布）
2. [zhongerxin/cowart](https://github.com/zhongerxin/cowart)（Cowart · Agent 原生无限画布插件）
3. [raph651/open-source-canvas](https://github.com/raph651/open-source-canvas)（Open Source Canvas · ComfyUI 节点画布）
4. [WaterDJiang/wtt-dsh-plugin](https://github.com/WaterDJiang/wtt-dsh-plugin)（WTT 创作工作台 · DSH 插件与本机 Skill 协同）
5. [zaylora/video-canvas](https://github.com/zaylora/video-canvas)（连镜 Video Canvas · 协议插件契约与短剧/营销工作室）
6. [shijue-aid/aid-studio](https://github.com/shijue-aid/aid-studio)（视觉AID / AID Studio · 漫剧短剧全流程与多协议网关）

---

## 一、许可证与合规边界审计

| 项目 | 仓库许可证 | 合规分类 | 本项目采用策略 |
| --- | --- | --- | --- |
| `LZ1226-OSS/infinite` | 未附标准开源 LICENSE（README 声明可自由使用） | 保守按**专有/仅参考思路**处理 | **严禁复制任何代码或文案**；仅对标其零门槛智谱 Flash 起步体验与漫剧流水线交互思路 |
| `zhongerxin/cowart` | MIT | 宽松开源 | 洁净室遵循公开的 `Agent Plugins v1.0.0`（`plugin.json` / `.codex-plugin/plugin.json` / `.mcp.json`）标准规范，并原创编写「标注改图反推」内置 Skill；不复制其源码 |
| `raph651/open-source-canvas` | MIT | 宽松开源 | 洁净室实现官方 ComfyUI HTTP API（`/system_stats`、`/object_info`、`/upload/image`、`/prompt`、`/queue`、`/history`、`/interrupt`）适配器与工作流插件；不复制其源码 |
| `WaterDJiang/wtt-dsh-plugin` | MIT | 宽松开源 | 借鉴其本机常见技能目录自动发现（`~/.claude/skills`、`~/.codex/skills`、`~/.agents/skills`）与 `github:owner/repo#path:/subdir` 插件/技能定位串设计；不复制其源码 |
| `zaylora/video-canvas` | MIT | 宽松开源 | 借鉴其「供应商协议插件化（无需硬编码即可接入新网关）」「四段式带货短视频导演法」与「容错式第三方 Skill 包解析（未引号冒号修复、GBK 压缩包文件名、同级参考文档收录）」思路；本项目采用**零 `eval` 纯声明式 JSON 模板协议插件**原创实现 |
| `shijue-aid/aid-studio` | MIT | 宽松开源 | 借鉴其 `aid-skill.json` 伴随清单兼容、剧本连贯性审校、以及 Vidu / Gemini 原生图像 / Veo / WaveSpeed 等主流渠道覆盖；不复制其源码 |

---

## 二、逐项深度体验对比与我方差距诊断

### 1. 第三方协议插件与本地算力接入（对比 `video-canvas`、`open-source-canvas`、`aid-studio`）
- **竞品亮点**：
  - `zaylora/video-canvas` 将每家供应商设计为独立协议插件，管理后台或用户无需等待主程序发版即可接入新模型（如 Vidu、Google Veo、Suno 配乐、各类中转网关）。
  - `raph651/open-source-canvas` 打通了本机/局域网 **ComfyUI**，支持检测已安装的 Checkpoint/UNET 模型、上传首帧图、实时展示排队位次以及单任务精准 `/interrupt` 取消，并支持直接导入 ComfyUI `Save (API Format)` 工作流 JSON。
- **我方现状与发现的真实 Bug**：
  1. `packages/core/src/profiles.ts` 的 `ADAPTERS` 枚举中虽然早就列出了 `'comfyui'`、`'wavespeed'` 和 `'custom-http'`，但服务端 `generation.ts`、`providers.ts` 与 `conntest.ts` **并未实际实现这三者**——一旦用户在「设置」或商业版「管理后台」选用这三个适配器，测试连接与运行节点会直接报错中断！
  2. `engine.ts` 的 `limitFor()` 仅对 `ollama` 做了同机单卡串行（`max: 1`）保护，未对 `comfyui` 限制并发，多镜头同时提交会导致本机显存溢出（OOM）。
  3. `CreationWorkbench.tsx` 视频工作台提交原生音效开关时使用了 `generate_audio` 字段，而 `handlers.ts` 读取的是 `params.audio`，导致工作台有声视频开关未能透传至 Seedance 2.x。

### 2. 第三方 Skill 生态接入兼容性（对比 `wtt-dsh-plugin`、`video-canvas`、`cowart`、`aid-studio`）
- **竞品亮点**：
  - `wtt-dsh-plugin` 支持自动扫描用户电脑上已经给 Claude Code / Codex / Cursor 安装好的本机技能目录（`~/.claude/skills`、`~/.codex/skills`、`~/.agents/skills`），并支持 `github:owner/repo#path:/subdir` 语法。
  - 社区主流 Skill 仓库（如 `anthropics/skills`、`zhongerxin/cowart`、`eternityspring/shuohao-skills`）绝大多数是**单仓库多 Skill（Monorepo）**，且大量存在：① YAML `description` 含未加引号的英文冒号 `: `；② `name` 含大写字母或下划线；③ 参考文档直接放在同级目录（如 `RECIPES.md`、`STANDARDS.md`）而非 `references/`；④ 附带 `aid-skill.json` 或 `agents/openai.yaml`；⑤ Windows 压缩工具生成的 GBK 文件名或 macOS `__MACOSX` 隐藏项。
- **我方现状痛点**：
  - 原 `skillImport.ts` 遇到包含多个 `SKILL.md` 的仓库或 `.zip` 时直接抛错拒绝导入；
  - 原 `parseSkill` 对大写名称、超长描述、未加引号冒号、无 frontmatter 的 `.md`/`.mdc` 规则文件一律报错；
  - 仅保留 `references/` 下的文档，忽略了同级 `RECIPES.md` / `STANDARDS.md` / `docs/*.md` 与 `aid-skill.json`；
  - 内置 Skill 仅有 4 个导演类 Skill，**图片反推类与提示词优化类内置 Skill 数量为 0**。

### 3. Agent 插件双向生态与标注改图（对比 `zhongerxin/cowart`）
- **竞品亮点**：
  - `cowart` 同时提供 `plugin.json`（Agent Plugins v1.0.0）、`.codex-plugin/plugin.json` 与 `.mcp.json`，使外部 AI 编程助手可以一键将其作为标准插件挂载。
  - 支持「在原图上画框/箭头写批注 → AI 识别批注意图并生成无批注痕迹的修订新图」高频工作流。

---

## 三、v1.0.0-rc.28 升级落地架构

1. **零 `eval` 安全声明式插件系统（`packages/core/src/plugins.ts` + `apps/server/src/plugins.ts`）**：
   - 不同于执行任意第三方 JS 脚本带来的逃逸风险，采用**纯声明式 JSON 模板 + 路径提取器**实现 `provider` 协议插件（覆盖 `llm`/`vlm`/`image`/`video`/`tts` 同步与异步轮询），并支持 **`comfy-workflow` 工作流插件**（可直接拖入 ComfyUI 导出的 `workflow_api.json`，自动识别 `CLIPTextEncode`、`KSampler`、`EmptyLatentImage`、`LoadImage` 节点注入参数与参考图）。
   - 出厂内置 **7 款插件**：`vidu-video`、`gemini-native-image`、`veo-gemini-video`、`suno-music-bgm`、`fish-audio-tts`、`comfyui-sdxl-flux-image`、`comfyui-ltx-wan-video`。
   - 支持开放版用户在「设置 → 插件生态」及商业版管理员在「`/admin` → 协议与工作流插件」一键用插件生成模型档案，并支持导出 **Agent Plugins v1.0.0 标准 `.zip` 插件包**。
2. **全量激活 `comfyui`、`wavespeed`、`custom-http` 三大适配器 + 修复音效与显存并发 Bug**。
3. **高容错第三方 Skill 导入引擎 + 本机 Skill 自动发现 + 4 款全新内置 Skill**：
   - 支持多 Skill Monorepo / ZIP 一键批量导入、`github:owner/repo#path:/subdir` 与 `raw.githubusercontent.com` 链接、GBK ZIP 解码、YAML 冒号自愈、`aid-skill.json` 兼容及本机 `~/.claude/skills` 等目录自动发现。
   - 新增 `ecommerce-marketing-director`、`motion-comic-storyboard`、`annotation-visual-reverse`、`cinematic-continuity-prompt` 4 款内置 Skill，补齐导演、反推、提示词优化全链路开箱体验。
