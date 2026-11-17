# Haizhu Infinity Canvas · 开放式服务器版 (`server-open` / `@hzc/server`)

与桌面端完全同构的**开放式自托管服务器版**：
- 用户可**自行导入任意 OpenAI / Gemini / 视频网关 API 密钥**（AES-256-GCM 本地加密落盘）。
- 支持自由导入与打包导出 **`.hzpack` 可移植素材包**（角色主体卡、场景锚点、提示词模板）。
- 支持自定义导入 **Skill（`SKILL.md`）** 并开启 **MCP Token** 供 Claude Code / Cursor / Codex 等外部 AI Agent 驱动无限画布与工作台。
- 默认进入**无限画布**，顶栏可秒切**生图工作台**与**视频工作台**，并支持一键将生成结果送入画布继续编排。

## 方式一：解压即用（无需 Docker，需 Node.js 22.13+）

```sh
./start.sh                                                      # 仅本机访问 http://127.0.0.1:8787
HZC_HOST=0.0.0.0 HZC_TOKEN=换成至少16位长随机口令 ./start.sh     # 局域网/公网访问
```

## 方式二：Docker Compose 部署

```sh
cp .env.example .env
# 编辑 .env 设置 HZC_TOKEN
docker compose up -d --build
```

数据默认持久化于 `./data`（Docker 下为 `hzc-open-data` 卷），升级时保留数据目录即可。
