/**
 * The skill an agent installs next to the MCP connection (rc.20, the idea from Toonflow's 「导出 Skill」):
 * a SKILL.md that tells Claude Code (or any agent that reads skills) when to reach for the canvas and
 * how to use its tools safely. Served at GET /api/agent/skill and offered in 设置 → Agent 接入.
 * Written for this app; kept in step with the tool list in mcp.ts (a test checks every tool is named).
 */
export const AGENT_SKILL = `---
name: haizhu-canvas
description: 用海柱无限画布（Haizhu Infinity Canvas）制作图片、视频、角色设定、配音和成片：管理与载入素材包、导入角色卡、制作三视图与表情资产、在画布上搭节点、按目标模型写提示词、先报费用再运行、查看结果并修改。用户提到海柱画布、无限画布、素材包、角色工坊、角色卡、分镜出图出片、短剧、拆镜头、或要在画布上做图片 / 视频时使用。需要已连接的 MCP 服务 haizhu-canvas。
---

# 海柱无限画布

画布上的每个节点是一步：文本、图片 / 视频 / 音频素材、批量、主体（角色 / 物品 / 场景）、文本模型、视觉分析、图片生成、视频生成、配音、导演分镜、导出成片。节点之间按端口类型连线，上游的结果流向下游。用户在应用里看得到你的每一步改动，也可能同时在改。

## 工作方式

1. \`list_projects\` 找到画布，或 \`create_project\` 新建；\`get_canvas\` 读取现状（节点、参数、模型、连线、结果摘要）。
2. \`list_models\` 看用户配置了哪些模型（视频模型会列出可选时长、分辨率、能否生成声音、最多几张参考图）；\`list_node_types\` 看节点端口和参数；\`asset_packs\` 查看已安装或内置的 \`.hzpack\` 素材包（角色、场景、参考图与提示词模板）。
3. \`prompt_guide\` 取目标模型的提示词写法，再写提示词（Seedance 用中文分镜结构、MiniMax H3 用英文三段结构，等等）。
4. \`add_nodes\` 一次加好节点和连线，用 \`asset_packs\` 将素材包角色/素材直接载入画布，或用 \`character_studio\` 导入角色卡并排布角色三视图 / 表情生图节点；\`update_node\` 改提示词、参数、模型；\`group_nodes\` 把一场戏框成一组。
5. **先 \`estimate\`，把次数和预估费用告诉用户，得到同意后**再 \`run\`（带 \`confirm_cost: true\`）。没有变化的节点用缓存，不重复收费。
6. \`wait_for_run\` 等结果；\`get_results\` 读文本 / 分镜 / 文件路径，\`view_asset\` 亲眼看图片和视频关键帧；多个变体用 \`pick_result\` 选一个。
7. 不满意就改那个节点再运行，只有它和下游会重跑。

## 常用做法

- **素材包与插件复用**：用 \`asset_packs\`（\`action: "list" | "get" | "install" | "import_file"\`）查看内置或用户导入的 \`.hzpack\` 素材包，一键把角色/场景主体、参考素材与提示词模板载入当前画布；用 \`plugins\`（\`action: "list" | "get" | "import_file" | "create_profile"\`）查看内置与第三方协议插件 / ComfyUI 工作流插件，并一键创建模型档案。
- **角色工坊与一致复用**：用 \`character_studio\` 导入 CCv1/v2/v3 JSON、SillyTavern PNG、Markdown / TXT 角色卡或直接写设定，生成角色档案、1×3 全身三视图、2×3 面部表情、情绪演绎或单视角图；传 \`subject_node_id\` 可在不改变 \`@角色名\` 的前提下扩充已有角色。没有参考图时会先建身份锚点节点，锚点跑完自动写入主体。三视图或表情宫格出完后，用 \`split_character_grid\` 在本机免费切成单张正 / 侧 / 背或单张表情节点，并自动补入 \`@角色名\` 参考图供分镜与视频复用。
- **改编小说 / 短剧**：用户用 shuohao-skills 做好了 outline / cast / art / script / storyboard JSON 时，用 \`import_drama\`（传内容或本机绝对路径）一次导入：主体、每段一个分组、分镜图、段视频、导出时间线。
- **复刻参考视频**：上传视频后 \`split_shots\`，本机拆成每个镜头的关键帧、片段和原音轨（不花钱）；关键帧可作首帧或参考图，再按镜头写新提示词。
- **成片**：视频（和配音）连到导出节点；用 \`update_node\` 设置导出节点的 \`order\` / \`trims\` 排好时间线，再运行导出。
- **批量**：一批提示词、一组图片或一个 CSV 要做同样的事时，加一个批量节点（\`params.source\`：\`lines\` 按行写在 text 里、\`files\` 用 \`params.files\` 传素材 id、\`csv\` 取第一列），连到下游；下游每条运行一次，预览 / 导出节点一次收齐。两个批量连到同一节点默认交叉（每种组合），节点上 \`params.batchJoin: "zip"\` 改为按顺序配对。\`estimate\` 会列出条数和可复用的条数——条数乘上去花费会很快变大，先告诉用户。
- **复核**：\`get_results\` 的每个结果带 \`result_key\`、来自哪一条（\`entry\`）和已有标签；看过之后用 \`tag_results\` 标记好 / 待定 / 不要，用户在应用的「复核」里看到同样的标签。批量结果不能 \`pick_result\`。
- **本机文件**：\`upload_asset\` 可以直接读用户电脑上的文件（桌面版 / 本机服务），结果里也会给出文件路径。

## 规则

- 不要绕过费用确认：会花钱的运行一定先 \`estimate\` 并征得用户同意。
- 不编造节点 ID、端口或参数；以工具返回的为准。改动前先 \`get_canvas\`，因为用户可能刚在应用里改过。
- 删除（\`remove\`）只删用户要求的内容。
- 改坏了：\`list_versions\` 列出画布的历史版本（大改动前会自动保存），\`restore_version\` 恢复到某个版本——恢复前会先把当前内容存为一个版本，所以可以再撤回。恢复前先问用户。
- 拿不到 API Key 是正常的：模型由用户在应用里配置。
`

/** every MCP tool the skill mentions, for the test that keeps the two in step */
export const AGENT_SKILL_TOOLS = ['list_projects', 'create_project', 'get_canvas', 'list_models', 'list_node_types', 'prompt_guide', 'add_nodes', 'update_node', 'group_nodes', 'asset_packs', 'plugins', 'character_studio', 'split_character_grid', 'estimate', 'run', 'wait_for_run', 'get_results', 'view_asset', 'pick_result', 'tag_results', 'import_drama', 'split_shots', 'upload_asset', 'remove', 'list_versions', 'restore_version']
