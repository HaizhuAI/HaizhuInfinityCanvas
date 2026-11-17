import { SkillError, type SkillFile } from './skills'
import { readZip, ZipError } from './zip'

/**
 * Getting one or more skill folders from a GitHub link (including DSH `github:owner/repo#path:/subdir`
 * specifiers and `raw.githubusercontent.com` links) or an uploaded .zip (e.g. GitHub's "Download ZIP").
 * Only github.com archives are fetched (the host is fixed here; redirects may only go to GitHub's
 * own download host), so a link can't make the server request anything else.
 */

const MAX_ARCHIVE = 20 * 1024 * 1024
const PART = /^[A-Za-z0-9_.-]+$/
const GITHUB_HOSTS = new Set(['github.com', 'codeload.github.com'])

export interface GitHubRef { owner: string; repo: string; ref?: string; path?: string }

export interface ExtractedSkillBundle {
  folder: string
  files: SkillFile[]
}

function validateSubpath(rawPath: string | undefined): string | undefined {
  const cleaned = (rawPath ?? '').replace(/^\/+|\/+$/g, '').replace(/(?:^|\/)(?:SKILL\.md|aid-skill\.json)$/i, '')
  if (!cleaned) return undefined
  if (cleaned.split('/').some((p) => !PART.test(p) || p === '..' || p === '.')) {
    throw new SkillError('文件夹路径里有不支持的字符')
  }
  return cleaned
}

/**
 * Supported GitHub formats:
 * - `https://github.com/<owner>/<repo>[/tree|blob/<ref>/<path…>]`
 * - `github:<owner>/<repo>[@<ref>][#path:/<subdir>]` (DSH / Agent Hub specifier)
 * - `https://raw.githubusercontent.com/<owner>/<repo>/<ref>/<path…>/SKILL.md`
 */
export function parseGitHubUrl(input: string): GitHubRef {
  const trimmed = input.trim()
  if (!trimmed) throw new SkillError('不是有效的链接')

  // DSH specifier: github:owner/repo[@ref][#path:/subdir]
  if (/^github:/i.test(trimmed)) {
    const restSpec = trimmed.slice('github:'.length)
    const [repoAndRef = '', hashPart = ''] = restSpec.split('#', 2)
    const [ownerRepo = '', refPart] = repoAndRef.split('@', 2)
    const parts = ownerRepo.replace(/^\/+|\/+$/g, '').split('/')
    if (parts.length !== 2) throw new SkillError('链接里没有找到「作者/仓库」，例如 github:作者/仓库#path:/skills/xxx')
    const [owner, rawRepo] = parts
    const repo = rawRepo?.replace(/\.git$/i, '')
    if (!owner || !repo || !PART.test(owner) || !PART.test(repo)) {
      throw new SkillError('链接里没有找到「作者/仓库」，例如 https://github.com/作者/仓库')
    }
    if (refPart !== undefined && (!refPart || !PART.test(refPart))) {
      throw new SkillError('分支或标签名包含不支持的字符')
    }
    let subpath: string | undefined
    if (hashPart) {
      const m = /^path:(.+)$/i.exec(hashPart)
      subpath = validateSubpath(m ? m[1] : hashPart)
    }
    return { owner, repo, ...(refPart ? { ref: refPart } : {}), ...(subpath ? { path: subpath } : {}) }
  }

  let u: URL
  try { u = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`) } catch { throw new SkillError('不是有效的链接') }
  const host = u.hostname.toLowerCase()

  if (host === 'raw.githubusercontent.com') {
    const seg = u.pathname.split('/').filter(Boolean).map((x) => decodeURIComponent(x))
    const [owner, repo, ref, ...rest] = seg
    if (!owner || !repo || !ref || !PART.test(owner) || !PART.test(repo) || !PART.test(ref)) {
      throw new SkillError('raw.githubusercontent.com 链接缺少作者、仓库或分支')
    }
    const subpath = validateSubpath(rest.join('/'))
    return { owner, repo, ref, ...(subpath ? { path: subpath } : {}) }
  }

  if (!['github.com', 'www.github.com'].includes(host)) throw new SkillError('目前只支持 GitHub 链接（https://github.com/作者/仓库 或 github:作者/仓库）')
  const seg = u.pathname.split('/').filter(Boolean).map((x) => decodeURIComponent(x))
  const [owner, rawRepo, mode, ref, ...rest] = seg
  const repo = rawRepo?.replace(/\.git$/i, '')
  if (!owner || !repo || !PART.test(owner) || !PART.test(repo)) throw new SkillError('链接里没有找到「作者/仓库」，例如 https://github.com/作者/仓库')
  const hashSubpath = u.hash ? validateSubpath(u.hash.replace(/^#(?:path:)?/i, '')) : undefined
  if (!mode) return { owner, repo, ...(hashSubpath ? { path: hashSubpath } : {}) }
  if ((mode !== 'tree' && mode !== 'blob') || !ref || !PART.test(ref)) throw new SkillError('请使用仓库首页或文件夹的链接（…/tree/分支/文件夹）')
  let path = rest.join('/')
  if (mode === 'blob') path = path.replace(/(?:^|\/)(?:SKILL\.md|aid-skill\.json)$/i, '')
  if (path && path.split('/').some((p) => !PART.test(p) || p === '..' || p === '.')) throw new SkillError('文件夹路径里有不支持的字符')
  const finalPath = path || hashSubpath
  return { owner, repo, ref, path: finalPath || undefined }
}

/** read a response body, refusing more than `max` bytes */
async function readCapped(res: Response, max: number): Promise<Buffer> {
  const len = Number(res.headers.get('content-length') ?? 0)
  if (len > max) throw new SkillError(`压缩包超过 ${max / 1024 / 1024} MB`)
  const reader = res.body?.getReader()
  if (!reader) return Buffer.alloc(0)
  const chunks: Buffer[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > max) { await reader.cancel(); throw new SkillError(`压缩包超过 ${max / 1024 / 1024} MB`) }
    chunks.push(Buffer.from(value))
  }
  return Buffer.concat(chunks)
}

export async function downloadGitHubArchive(
  g: GitHubRef,
  opts: { fetch?: typeof fetch; signal?: AbortSignal } = {},
): Promise<{ zip: Buffer; sourceUrl: string }> {
  const doFetch = opts.fetch ?? fetch
  let target = `https://github.com/${g.owner}/${g.repo}/archive/${g.ref ?? 'HEAD'}.zip`
  let res: Response | undefined
  for (let hop = 0; hop < 5; hop++) {
    try {
      res = await doFetch(target, { redirect: 'manual', signal: opts.signal ?? AbortSignal.timeout(60_000), headers: { 'user-agent': 'HaizhuInfinityCanvas' } })
    } catch (e) {
      throw new SkillError(`连不上 GitHub（${(e as Error).message}）。可以在仓库页面点 Code → Download ZIP，再用「上传压缩包」导入`)
    }
    if (res.status < 300 || res.status >= 400) break
    const next = res.headers.get('location')
    if (!next) break
    const nu = new URL(next, target)
    if (nu.protocol !== 'https:' || !GITHUB_HOSTS.has(nu.hostname)) throw new SkillError('GitHub 返回了意外的跳转地址，已停止下载')
    target = nu.toString()
  }
  if (!res || res.status === 404) throw new SkillError('GitHub 上找不到这个仓库或分支（私有仓库需要先下载 ZIP 再上传）')
  if (!res.ok) throw new SkillError(`从 GitHub 下载失败：HTTP ${res.status}。可以稍后再试，或下载 ZIP 后上传`)
  const zip = await readCapped(res, MAX_ARCHIVE)
  const sourceUrl = `https://github.com/${g.owner}/${g.repo}${g.ref ? `/tree/${g.ref}${g.path ? `/${g.path}` : ''}` : g.path ? `/tree/HEAD/${g.path}` : ''}`
  return { zip, sourceUrl }
}

/** Download a GitHub repository (or one folder of it) as a single skill folder. */
export async function fetchGitHubSkill(url: string, opts: { fetch?: typeof fetch; signal?: AbortSignal } = {}): Promise<{ files: SkillFile[]; sourceUrl: string }> {
  const g = parseGitHubUrl(url)
  const { zip, sourceUrl } = await downloadGitHubArchive(g, opts)
  return { files: skillFilesFromZip(zip, g.path), sourceUrl }
}

/** Download a GitHub repository (or subpath) and extract ALL discovered skills (supports multi-skill monorepos & Agent Plugin bundles). */
export async function fetchGitHubSkills(url: string, opts: { fetch?: typeof fetch; signal?: AbortSignal } = {}): Promise<{ bundles: ExtractedSkillBundle[]; sourceUrl: string }> {
  const g = parseGitHubUrl(url)
  const { zip, sourceUrl } = await downloadGitHubArchive(g, opts)
  return { bundles: skillBundlesFromZip(zip, g.path, g.repo), sourceUrl }
}

function normalizeArchiveEntries(buf: Buffer) {
  if (buf.length > MAX_ARCHIVE) throw new SkillError('压缩包超过 20 MB')
  let entries
  try { entries = readZip(buf, { maxEntries: 5000, maxTotal: 64 * 1024 * 1024 }) } catch (e) {
    throw new SkillError(e instanceof ZipError ? `不是可以读取的 zip 压缩包（${e.message}）` : '不是可以读取的 zip 压缩包')
  }
  let names = entries
    .map((e) => ({ ...e, name: e.name.replace(/\\/g, '/').replace(/^\/+/, '') }))
    .filter((e) =>
      !e.name.endsWith('/') &&
      !e.name.startsWith('__MACOSX/') &&
      !e.name.split('/').some((seg) => seg === '.DS_Store' || seg.startsWith('._')),
    )
  let topFolder = 'imported-skill'
  const tops = new Set(names.map((e) => e.name.split('/')[0]))
  if (tops.size === 1 && names.every((e) => e.name.includes('/'))) {
    const rawTop = [...tops][0]!
    topFolder = rawTop.replace(/-(?:main|master|HEAD|[0-9a-f]{7,40})$/i, '') || rawTop
    const prefix = rawTop + '/'
    names = names.map((e) => ({ ...e, name: e.name.slice(prefix.length) }))
  }
  return { names, topFolder }
}

/**
 * The skill folder inside a zip: `path` when given; otherwise the archive root (GitHub wraps everything
 * in one "<repo>-<ref>/" folder, which is skipped), or the only folder that has a SKILL.md.
 */
export function skillFilesFromZip(buf: Buffer, path?: string): SkillFile[] {
  const { names } = normalizeArchiveEntries(buf)
  let root = path ? path.replace(/\/+$/, '') + '/' : ''
  if (!root && !names.some((e) => /^SKILL\.md$/i.test(e.name))) {
    const found = names.filter((e) => /(?:^|\/)SKILL\.md$/i.test(e.name)).map((e) => e.name.replace(/SKILL\.md$/i, ''))
    if (found.length === 0) throw new SkillError('压缩包里没有 SKILL.md：这不是一个 Agent Skill')
    if (found.length > 1) throw new SkillError(`这里有多个 Skill（${found.map((f) => f.replace(/\/$/, '')).join('、')}），请把链接指到其中一个文件夹`)
    root = found[0]!
  }
  const files = names.filter((e) => e.name.startsWith(root)).map((e) => ({ path: e.name.slice(root.length), data: e.data }))
  if (!files.some((f) => /^SKILL\.md$/i.test(f.path))) throw new SkillError(path ? `文件夹「${path}」里没有 SKILL.md` : '压缩包里没有 SKILL.md')
  return files
}

/**
 * Extract one OR multiple skills from a ZIP archive (e.g. a monorepo like `cowart` / `shuohao-skills` / `aid-studio` pack).
 * Supports both `SKILL.md` and `aid-skill.json` skill roots.
 */
export function skillBundlesFromZip(buf: Buffer, subpath?: string, fallbackName = 'imported-skill'): ExtractedSkillBundle[] {
  const { names, topFolder } = normalizeArchiveEntries(buf)
  const scopePrefix = subpath ? subpath.replace(/^\/+|\/+$/g, '') + '/' : ''
  const scoped = scopePrefix
    ? names.filter((e) => e.name.startsWith(scopePrefix)).map((e) => ({ ...e, name: e.name.slice(scopePrefix.length) }))
    : names

  const defaultFolder = subpath ? subpath.split('/').filter(Boolean).pop()! : (topFolder || fallbackName)

  const roots = new Set<string>()
  for (const e of scoped) {
    if (/(?:^|\/)SKILL\.md$/i.test(e.name)) {
      roots.add(e.name.replace(/SKILL\.md$/i, ''))
    } else if (/(?:^|\/)aid-skill\.json$/i.test(e.name)) {
      roots.add(e.name.replace(/aid-skill\.json$/i, ''))
    }
  }

  if (roots.size === 0) {
    throw new SkillError(subpath ? `文件夹「${subpath}」里没有 SKILL.md` : '压缩包里没有 SKILL.md：这不是一个 Agent Skill')
  }

  // Sort shallowest first; ignore nested SKILL.md inside references/ or examples/ of an outer skill
  const sortedRoots = [...roots].sort((a, b) => a.length - b.length || a.localeCompare(b))
  const topRoots = sortedRoots.filter(
    (r) => !sortedRoots.some((parent) => parent !== r && r.startsWith(parent) && /^(?:references|docs|examples|prompts|rules)\//i.test(r.slice(parent.length))),
  )

  return topRoots.slice(0, 32).map((root) => {
    const folder = root ? root.replace(/\/+$/, '').split('/').pop()! : defaultFolder
    // Also attach repo-root LICENSE or plugin.json if the skill lives in a subfolder (e.g. skills/foo/SKILL.md)
    const files: SkillFile[] = scoped
      .filter((e) => e.name.startsWith(root))
      .map((e) => ({ path: e.name.slice(root.length), data: e.data }))
    if (root) {
      for (const rootMeta of ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'plugin.json', '.claude-plugin/plugin.json', '.codex-plugin/plugin.json']) {
        if (!files.some((f) => f.path === rootMeta)) {
          const found = scoped.find((e) => e.name === rootMeta)
          if (found) files.push({ path: rootMeta, data: found.data })
        }
      }
    }
    return { folder, files }
  })
}
