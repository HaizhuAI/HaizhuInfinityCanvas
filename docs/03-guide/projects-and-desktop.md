# 使用指南 · 项目包、桌面版与部署

## 项目包（.hzc）：备份、换电脑、分享

画布名称旁的菜单里有两种导出：

| 导出 | 包含 | 适合 |
| --- | --- | --- |
| **导出项目包**（`.hzc`） | 画布、所有用到的素材（图片 / 视频 / 音频 / 成片 / 剪辑工程）、全部生成结果 | 备份、换电脑、把完整项目交给同事 |
| **仅导出画布结构**（`.json`） | 节点、连线、参数和提示词，不含素材与结果 | 当模板分享 |

「导入项目包或画布文件…」两种都能打开（按文件内容自动识别），导入后会新建一个名称带「（导入）」的画布，原画布不受影响。

- 导回**同一台电脑**：素材不会重复保存，缓存仍然有效，「运行全部」不会重复调用模型、不会重复扣费。
- 导入**另一台电脑**：素材和结果都会显示；模型档案（含 API Key）**不会**随项目包带走——在新电脑上配置好同名或同类模型档案，再在节点上重新选择即可。重新选择模型后，相关节点需要重新运行。
- 项目包本身是一个 zip 文件，最大 4 GB；导入时单次上传上限 2 GB。

## 桌面版

### 安装包（rc.16 起覆盖三个系统）

| 系统 | 文件 | 说明 |
| --- | --- | --- |
| Windows 10 / 11（x64） | `…-win-x64-setup.exe`（安装版）、`…-win-x64-portable.exe`（便携版） | Windows on ARM 设备可以直接运行 x64 版（系统自带转译）。接入 Claude Code 请用安装版 |
| macOS 13+（Apple 芯片 / Intel） | `…-mac-arm64.dmg` / `…-mac-x64.dmg`（另有同名 `.zip`） | 没有 Apple 开发者证书，只做了临时签名、没有公证：如首次启动被阻止，见 [Apple 的打开说明](https://support.apple.com/zh-cn/102445) |
| Linux（x64 / arm64） | `.AppImage`、`.deb` | AppImage 需要执行权限（`chmod +x`）；deb 安装到 `/opt/HaizhuInfinityCanvas` |

安装包由 GitHub Actions 的「Build installers」流水线构建，每个系统都会真正启动一次应用做冒烟测试（界面、后台服务崩溃后自动恢复、Agent 桥接）。

- 数据保存在本机：Windows `%APPDATA%\HaizhuInfinityCanvas\data`，macOS `~/Library/Application Support/HaizhuInfinityCanvas/data`，Linux `~/.config/HaizhuInfinityCanvas/data`（画布数据库、素材、Skill）。备份可以直接复制这个文件夹，或者逐个导出项目包。
- 应用内置服务只监听本机回环地址，每次启动使用随机端口和随机访问令牌。
- **API Key 的保护**：Key 用 AES-256-GCM 加密后存进数据库，浏览器界面永远拿不到明文。加密用的密钥：
  - Windows：交给系统钥匙串（DPAPI）保管，只有当前 Windows 用户能解开；
  - macOS：交给「钥匙串访问」保管；
  - Linux：有钥匙串服务（GNOME Keyring / KWallet）时交给它保管；没有时保存在数据目录中权限为 0600 的 `master.key` 文件里。
  - 从旧版本升级时，原来的 `master.key` 会自动移入钥匙串并删除明文文件，已保存的 Key 照常可用。
  - 如果某次启动时钥匙串打不开（例如更换了系统用户或桌面环境），应用会询问：**退出**（恢复钥匙串后再打开，Key 不丢）或**重置已保存的 API Key 并继续**（画布、素材、结果都保留，Key 需要重新填写）。原来的封存文件会改名保留，不会删除。
- 复制数据文件夹到另一台电脑时，已保存的 API Key 无法解密（这是预期的保护）。运行时会提示「请在设置 → 模型档案里重新填写 Key」。
- FFmpeg 需要另行安装，见[视频反推与导出](./video-and-export.md)。
- 让 Claude Code 等 Agent 操作画布：见 [Agent 接入（MCP）](./agent-mcp.md)。

## WebUI / Docker 部署

> 想让很多人各自注册、各用各的空间？见[部署成多人使用的网站](./saas-deployment.md)。下面是一个空间、用访问令牌的方式。

```bash
cp .env.example .env     # 设置 HZC_TOKEN（必填，至少 16 个随机字符；没有令牌或令牌太弱时拒绝启动）
docker compose pull      # 取发布好的镜像 ghcr.io/haizhuai/haizhu-infinity-canvas（x64 / arm64，rc.20 起）
docker compose up -d     # 或 docker compose up -d --build：用当前源码自己构建
```

不想用 Docker：从 [Releases](https://github.com/HaizhuAI/HaizhuInfinityCanvas/releases) 下载 `haizhu-infinity-canvas-<版本>-server.tar.gz`，在装有 Node.js 22.13+ 的服务器上解压，`HZC_HOST=0.0.0.0 HZC_TOKEN=… ./start.sh`（下表的环境变量同样适用；数据默认在解压目录的 `data/`）。包内 README 有 systemd 示例。

| 环境变量 | 说明 |
| --- | --- |
| `HZC_TOKEN` | 访问令牌。浏览器首次打开 `http://主机:8787/?token=…` 后会记住它 |
| `HZC_HOST` / `PORT` | 监听地址与端口（Docker 默认 `0.0.0.0:8787`） |
| `HZC_DATA_DIR` | 数据目录（Docker 卷） |
| `HZC_MASTER_KEY` | 可选：64 位十六进制的加密密钥（例如来自密钥管理服务）。设置后不再读写 `master.key` 文件；更换它会使已保存的 API Key 无法解密 |
| `HZC_FFMPEG` / `HZC_FFPROBE` | 可选：FFmpeg 可执行文件路径 |

| `HZC_ALLOWED_HOSTS` | 用域名访问时填写（逗号分隔，如 `canvas.example.com`）。没有令牌时只接受 localhost / 127.0.0.1；有令牌且填写了它，则只接受这些域名 |
| `HZC_BLOCK_PRIVATE_NETWORK` | `1`：模型接口与结果链接不能指向本机或内网地址（公网 / 多人部署请开启；`docker-compose.yml` 默认开启）。模型跑在本机或局域网（Ollama 等）时设为 `0` |
| `HZC_TRUST_PROXY` | `1`：前面有反向代理时，用 `X-Forwarded-For` 识别访问者地址（错误次数锁定按访问者计算）。没有代理时不要开启，否则访问者可以伪造地址 |
| `HZC_HSTS` | `1`：通过 HTTPS 访问时让浏览器以后只用 HTTPS |
| `HZC_BACKUP_HOURS` / `HZC_BACKUP_KEEP` | 数据库自动备份的间隔（小时，默认 6）与保留份数（默认 14） |
| `HZC_MAX_PARALLEL` | 同时运行的模型调用数（1–8，默认 4） |

访问令牌只在请求头里有效；素材和项目包的下载链接可以带 `?t=令牌`（因为 `<img>`、`<video>` 和下载链接无法发送请求头），其余接口不接受网址里的令牌。同一地址 10 分钟内令牌错误 10 次会被锁定 10 分钟。

### 安全部署清单

放到公网或给多人使用时：

1. **令牌**：`HZC_TOKEN` 用足够长的随机字符串（例如 `openssl rand -hex 24`），不要复用其他密码。
2. **HTTPS**：在前面放反向代理（Caddy、Nginx 等）终结 HTTPS，容器端口只绑定本机（`127.0.0.1:8787:8787`）；然后设置 `HZC_ALLOWED_HOSTS=你的域名`、`HZC_TRUST_PROXY=1`、`HZC_HSTS=1`。
3. **内网隔离**：保持 `HZC_BLOCK_PRIVATE_NETWORK=1`，服务器就不会替别人访问云主机元数据或你的内网。
4. **容器**：用仓库里的 `docker-compose.yml`——非 root 用户、只读根文件系统、去掉全部 capabilities、禁止提权、健康检查、异常退出自动重启。
5. **备份**：数据卷里的 `backups/` 是自动备份；再定期把整个数据卷（含 `master.key`，否则备份里的 API Key 无法解密）复制到另一台机器或对象存储，防止整块磁盘损坏。
6. **更新**：关注 CHANGELOG 的 Security 一节，及时更新镜像。

服务已经内置的保护：拒绝来自其他网站的修改请求（跨站请求伪造）、拒绝冒充本机的域名（DNS 重绑定）、内容安全策略与禁止嵌入、素材文件沙箱、令牌恒定时间比较与错误锁定、出站请求地址检查（含每次跳转）、压缩炸弹限制、内部错误不外泄。

### 数据备份与恢复

- **自动备份**：数据目录下 `backups/hzc-<时间>.sqlite`，启动时（距上次超过间隔）与每 6 小时一次，保留 14 份；「设置 → 关于」可以立即备份。备份包含画布、模型档案（API Key 仍是加密的）与生成记录；素材文件本身在 `assets/` 里，不重复备份。
- **自动恢复**：启动时如果数据文件损坏，会改名为 `hzc.sqlite.damaged-<时间>` 保留，换上最近一份完好的备份，并在界面提示。
- **手动恢复**：停止服务（`docker compose stop` 或退出桌面版），把 `hzc.sqlite` 改名备用、删除旁边的 `hzc.sqlite-wal` / `hzc.sqlite-shm`，把想要的备份复制为 `hzc.sqlite`，再启动。
- **未保存的修改**：服务暂时连不上时，修改保存在浏览器里并自动重试；刷新或下次打开该画布时会提示恢复。

## 隐私与网络

- 应用本身不收集任何数据，不检查更新，不连接除你配置的模型服务以外的地址。
- 提示词、图片和视频只发送给你在模型档案里配置的服务商；错误信息里出现的 API Key 会被打码。
