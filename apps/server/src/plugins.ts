import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import {
  BUILTIN_PLUGINS,
  parsePluginManifest,
  PluginManifestError,
  type HzcPluginManifest,
  type ModelProfile,
  type PluginSource,
  type PluginSummary,
} from '@hzc/core'
import { AGENT_SKILL } from './agentSkill'
import { writeAtomic } from './fsutil'
import { downloadGitHubArchive, parseGitHubUrl } from './skillImport'
import { SkillError } from './skills'
import { readZip, zipBuffer, ZipError, type ZipInput } from './zip'

const ID_RE = /^[a-z0-9][a-z0-9-]{0,47}$/
const MAX_PLUGIN_BYTES = 4 * 1024 * 1024
const BUILTIN_MAP = new Map<string, HzcPluginManifest>(BUILTIN_PLUGINS.map((p) => [p.id, p]))

export function toPluginSummary(m: HzcPluginManifest, source: PluginSource): PluginSummary {
  return {
    id: m.id,
    name: m.name,
    description: m.description,
    pluginKind: m.pluginKind,
    modelKind: m.modelKind,
    source,
    vendor: m.vendor,
    author: m.author,
    license: m.license,
    homepage: m.homepage,
    defaultEndpoint: m.defaultEndpoint,
    recommendedModels: m.recommendedModels,
    tags: m.tags,
  }
}

export class PluginStore {
  private userDir: string
  private platformDir?: string

  constructor(dataDir: string, opts: { platformDir?: string } = {}) {
    this.userDir = join(dataDir, 'plugins')
    mkdirSync(this.userDir, { recursive: true })
    if (opts.platformDir) {
      this.platformDir = opts.platformDir
      mkdirSync(this.platformDir, { recursive: true })
    }
  }

  private readDir(dir: string | undefined, source: 'platform' | 'user'): Map<string, HzcPluginManifest> {
    const map = new Map<string, HzcPluginManifest>()
    if (!dir || !existsSync(dir)) return map
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue
      const id = entry.name.slice(0, -'.json'.length)
      if (!ID_RE.test(id)) continue
      try {
        const raw = JSON.parse(readFileSync(join(dir, entry.name), 'utf8')) as unknown
        const parsed = parsePluginManifest(raw, id)
        if (parsed.id === id) map.set(id, parsed)
      } catch (e) {
        console.warn(`[hzc] skipping ${source} plugin ${entry.name}: ${(e as Error).message}`)
      }
    }
    return map
  }

  list(): PluginSummary[] {
    const out: PluginSummary[] = BUILTIN_PLUGINS.map((p) => toPluginSummary(p, 'builtin'))
    const seen = new Set<string>(BUILTIN_MAP.keys())

    for (const [id, m] of this.readDir(this.platformDir, 'platform')) {
      if (seen.has(id)) continue
      seen.add(id)
      out.push(toPluginSummary(m, 'platform'))
    }
    for (const [id, m] of this.readDir(this.userDir, 'user')) {
      if (seen.has(id)) continue
      seen.add(id)
      out.push(toPluginSummary(m, 'user'))
    }
    return out
  }

  get(id: string): (HzcPluginManifest & { source: PluginSource }) | undefined {
    if (!ID_RE.test(id)) return undefined
    const b = BUILTIN_MAP.get(id)
    if (b) return { ...b, source: 'builtin' }
    if (this.platformDir) {
      const pFile = join(this.platformDir, `${id}.json`)
      if (existsSync(pFile)) {
        try {
          return { ...parsePluginManifest(JSON.parse(readFileSync(pFile, 'utf8')), id), source: 'platform' }
        } catch { /* fallthrough */ }
      }
    }
    const uFile = join(this.userDir, `${id}.json`)
    if (existsSync(uFile)) {
      try {
        return { ...parsePluginManifest(JSON.parse(readFileSync(uFile, 'utf8')), id), source: 'user' }
      } catch { /* ignore */ }
    }
    return undefined
  }

  saveManifest(manifest: HzcPluginManifest, target: 'user' | 'platform' = 'user'): PluginSummary {
    if (BUILTIN_MAP.has(manifest.id)) {
      throw new PluginManifestError(`「${manifest.id}」与内置插件重名，请更换插件 id`)
    }
    const root = target === 'platform' ? this.platformDir : this.userDir
    if (!root) throw new PluginManifestError('当前服务未启用平台插件目录')
    if (target === 'user' && this.platformDir && existsSync(join(this.platformDir, `${manifest.id}.json`))) {
      throw new PluginManifestError(`「${manifest.id}」与平台预置插件重名，请更换插件 id`)
    }
    writeAtomic(join(root, `${manifest.id}.json`), JSON.stringify(manifest, null, 2))
    return toPluginSummary(manifest, target)
  }

  /**
   * Import either a JSON buffer (`HzcPluginManifest` or raw ComfyUI `workflow_api.json`)
   * OR a `.zip` archive containing one or more JSON plugin/workflow files.
   */
  importBuffer(buf: Buffer, target: 'user' | 'platform' = 'user', fallbackName?: string): PluginSummary[] {
    if (!buf.length) throw new PluginManifestError('上传的插件文件为空')
    if (buf.length > 20 * 1024 * 1024) throw new PluginManifestError('插件压缩包不能超过 20 MB')

    // ZIP magic bytes: PK\x03\x04
    if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) {
      let entries
      try {
        entries = readZip(buf, { maxEntries: 2000, maxTotal: 32 * 1024 * 1024 })
      } catch (e) {
        throw new PluginManifestError(e instanceof ZipError ? `无法读取插件压缩包：${e.message}` : '无法读取插件压缩包')
      }
      const candidates = entries
        .map((e) => ({ ...e, name: e.name.replace(/\\/g, '/') }))
        .filter((e) =>
          e.name.toLowerCase().endsWith('.json') &&
          !e.name.startsWith('__MACOSX/') &&
          !e.name.split('/').some((seg) => seg.startsWith('._') || seg === 'node_modules' || seg === 'package.json' || seg === 'package-lock.json' || seg === 'tsconfig.json'),
        )
      const imported: PluginSummary[] = []
      let lastErr: Error | undefined
      for (const c of candidates.slice(0, 32)) {
        if (c.data.length > MAX_PLUGIN_BYTES) continue
        try {
          const parsedJson = JSON.parse(c.data.toString('utf8')) as unknown
          const base = c.name.split('/').pop()?.replace(/\.json$/i, '') || fallbackName
          const manifest = parsePluginManifest(parsedJson, base)
          imported.push(this.saveManifest(manifest, target))
        } catch (e) {
          lastErr = e as Error
        }
      }
      if (!imported.length) {
        throw new PluginManifestError(lastErr ? `压缩包中没有可识别的插件或 ComfyUI API 工作流（${lastErr.message}）` : '压缩包中没有找到 .json 插件清单或 ComfyUI API 工作流')
      }
      return imported
    }

    if (buf.length > MAX_PLUGIN_BYTES) throw new PluginManifestError('单个插件 JSON 不能超过 4 MB')
    let raw: unknown
    try {
      raw = JSON.parse(buf.toString('utf8'))
    } catch (e) {
      throw new PluginManifestError(`插件不是合法的 JSON：${(e as Error).message}`)
    }
    const manifest = parsePluginManifest(raw, fallbackName)
    return [this.saveManifest(manifest, target)]
  }

  /** Import plugins or ComfyUI API workflows from a GitHub link or `github:owner/repo#path:/...` specifier. */
  async importGitHub(
    url: string,
    opts: { target?: 'user' | 'platform'; fetch?: typeof fetch; signal?: AbortSignal } = {},
  ): Promise<PluginSummary[]> {
    let g
    try {
      g = parseGitHubUrl(url)
    } catch (e) {
      throw new PluginManifestError((e as Error).message)
    }
    let zip: Buffer
    try {
      ;({ zip } = await downloadGitHubArchive(g, { fetch: opts.fetch, signal: opts.signal }))
    } catch (e) {
      throw new PluginManifestError(e instanceof SkillError ? e.message : (e as Error).message)
    }
    let entries
    try {
      entries = readZip(zip, { maxEntries: 3000, maxTotal: 48 * 1024 * 1024 })
    } catch (e) {
      throw new PluginManifestError(`读取仓库压缩包失败：${(e as Error).message}`)
    }
    let names = entries
      .map((e) => ({ ...e, name: e.name.replace(/\\/g, '/').replace(/^\/+/, '') }))
      .filter((e) => !e.name.endsWith('/') && !e.name.startsWith('__MACOSX/'))
    const tops = new Set(names.map((e) => e.name.split('/')[0]))
    if (tops.size === 1 && names.every((e) => e.name.includes('/'))) {
      const top = [...tops][0]! + '/'
      names = names.map((e) => ({ ...e, name: e.name.slice(top.length) }))
    }
    const sub = g.path ? g.path.replace(/^\/+|\/+$/g, '') : ''
    const filtered = sub
      ? names.filter((e) => e.name === sub || e.name === `${sub}.json` || e.name.startsWith(`${sub}/`))
      : names

    const jsonFiles = filtered.filter((e) =>
      e.name.toLowerCase().endsWith('.json') &&
      !e.name.split('/').some((seg) => seg === 'package.json' || seg === 'tsconfig.json' || seg === 'package-lock.json'),
    )
    const imported: PluginSummary[] = []
    let lastErr: Error | undefined
    for (const f of jsonFiles.slice(0, 32)) {
      if (f.data.length > MAX_PLUGIN_BYTES) continue
      try {
        const base = f.name.split('/').pop()?.replace(/\.json$/i, '') || g.repo
        const manifest = parsePluginManifest(JSON.parse(f.data.toString('utf8')), base)
        imported.push(this.saveManifest(manifest, opts.target ?? 'user'))
      } catch (e) {
        lastErr = e as Error
      }
    }
    if (!imported.length) {
      throw new PluginManifestError(lastErr ? `仓库里没有找到可用的协议插件或 ComfyUI API 工作流（${lastErr.message}）` : '仓库里没有找到 .json 插件清单或 ComfyUI API 工作流')
    }
    return imported
  }

  remove(id: string, target: 'user' | 'platform' = 'user'): boolean {
    if (!ID_RE.test(id)) return false
    if (BUILTIN_MAP.has(id)) throw new PluginManifestError('内置插件不能删除')
    if (target === 'user' && this.platformDir && existsSync(join(this.platformDir, `${id}.json`))) {
      throw new PluginManifestError('平台预置插件只能由管理员删除')
    }
    const root = target === 'platform' ? this.platformDir : this.userDir
    if (!root) return false
    const file = join(root, `${id}.json`)
    if (!existsSync(file)) return false
    rmSync(file, { force: true })
    return true
  }
}

/**
 * Resolve the `HzcPluginManifest` referenced by a `ModelProfile` (`defaults._plugin`, `defaults._http`, or `defaults._workflow`),
 * consulting the workspace's `PluginStore` when available and always falling back to `BUILTIN_PLUGINS`.
 */
export function resolveProfilePlugin(
  profile: Pick<ModelProfile, 'name' | 'kind' | 'adapter' | 'endpoint' | 'model' | 'defaults'>,
  plugins?: PluginStore,
): HzcPluginManifest | undefined {
  const d = profile.defaults ?? {}
  if (typeof d._plugin === 'string' && d._plugin.trim()) {
    const id = d._plugin.trim()
    return plugins?.get(id) ?? BUILTIN_MAP.get(id)
  }
  if (d._http && typeof d._http === 'object' && !Array.isArray(d._http)) {
    return parsePluginManifest({
      id: 'inline-http-plugin',
      name: profile.name || '自定义 HTTP 插件',
      pluginKind: 'provider',
      modelKind: profile.kind,
      defaultEndpoint: profile.endpoint,
      recommendedModels: [profile.model],
      ...(d._http as Record<string, unknown>),
    })
  }
  if (d._workflow && typeof d._workflow === 'object' && !Array.isArray(d._workflow)) {
    return parsePluginManifest(d._workflow, profile.name || 'ComfyUI 工作流')
  }
  return undefined
}

/**
 * Build a portable Agent Plugin v1.0.0 archive (`.zip`) compatible with Claude Code, Codex, and Cursor:
 * bundles `plugin.json`, `.claude-plugin/plugin.json`, `.codex-plugin/plugin.json`, `.mcp.json`, `mcp.json`,
 * `skills/haizhu-canvas/SKILL.md`, and `README.md`.
 */
export function buildAgentPluginZip(opts: {
  version: string
  origin?: string
  token?: string
  desktop?: { exe: string; bridge: string; kind: string }
}): Buffer {
  const mcpServerEntry = opts.desktop
    ? {
        command: opts.desktop.exe,
        args: opts.desktop.kind === 'dev' ? [opts.desktop.bridge] : [],
        env: opts.desktop.kind === 'electron' ? { ELECTRON_RUN_AS_NODE: '1', HZC_MCP_STDIO: '1' } : { HZC_MCP_STDIO: '1' },
      }
    : {
        type: 'http',
        url: `${(opts.origin || 'http://127.0.0.1:8787').replace(/\/+$/, '')}/mcp`,
        headers: {
          Authorization: `Bearer ${opts.token || '<在设置→Agent接入中开启并复制密钥>'}`,
        },
      }

  const mcpJson = JSON.stringify({ mcpServers: { 'haizhu-canvas': mcpServerEntry } }, null, 2) + '\n'

  const pluginMeta = {
    name: 'haizhu-canvas',
    version: opts.version,
    description: '海柱无限画布（Haizhu Infinity Canvas）Agent 插件包：通过 MCP 与配套 SKILL.md 操控无限画布、角色工坊、分镜导演、素材包与生图/视频生成。',
    author: { name: 'Haizhu Studio' },
    license: 'MIT',
    skills: './skills/',
    mcpServers: './.mcp.json',
    interface: {
      displayName: '海柱无限画布 (Haizhu Infinity Canvas)',
      shortDescription: 'AI 漫剧、角色设定、分镜导演与视频生图无限画布插件',
      category: 'Creative',
      capabilities: ['Interactive', 'Write'],
    },
  }
  const pluginStr = JSON.stringify(pluginMeta, null, 2) + '\n'

  const readme = [
    '# 海柱无限画布 Agent 插件包 (haizhu-canvas)',
    '',
    '本压缩包遵循便携式 Agent Plugin 目录规范，内置：',
    '- `.mcp.json` / `mcp.json`：海柱无限画布 MCP 服务连接配置',
    '- `skills/haizhu-canvas/SKILL.md`：指导 AI Agent 安全调用画布、角色工坊、分镜、素材包与费用预估确认的完整技能规范',
    '- `plugin.json` / `.claude-plugin/plugin.json` / `.codex-plugin/plugin.json`：Claude Code / Codex / Cursor 插件清单',
    '',
    '## 使用方法',
    '1. 解压本压缩包到本地插件目录（如 `~/.claude/plugins/haizhu-canvas` 或 `~/.codex/plugins/haizhu-canvas`），或将 `skills/haizhu-canvas` 复制到 `~/.claude/skills/` / `~/.codex/skills/`。',
    '2. 确保海柱无限画布正在运行，且「设置 → Agent 接入」处于开启状态。',
    '',
  ].join('\n')

  const entries: ZipInput[] = [
    { name: 'plugin.json', data: Buffer.from(pluginStr, 'utf8') },
    { name: '.claude-plugin/plugin.json', data: Buffer.from(pluginStr, 'utf8') },
    { name: '.codex-plugin/plugin.json', data: Buffer.from(pluginStr, 'utf8') },
    { name: '.mcp.json', data: Buffer.from(mcpJson, 'utf8') },
    { name: 'mcp.json', data: Buffer.from(mcpJson, 'utf8') },
    { name: 'skills/haizhu-canvas/SKILL.md', data: Buffer.from(AGENT_SKILL, 'utf8') },
    { name: 'README.md', data: Buffer.from(readme, 'utf8') },
  ]
  return zipBuffer(entries)
}
