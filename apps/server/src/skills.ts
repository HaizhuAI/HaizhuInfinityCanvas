import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { parse as parseYaml } from 'yaml'

/**
 * Agent Skills (https://agentskills.io/specification): a folder with a SKILL.md made of YAML
 * frontmatter (name, description, optional license / compatibility / metadata / allowed-tools)
 * followed by Markdown instructions. Built-in skills ship with the app; platform preset skills
 * (commercial deployments) live in <platformDir>/skills/<name>/SKILL.md; user skills live in
 * <dataDir>/skills/<name>/SKILL.md. Skills here are prompt instructions only — bundled scripts
 * are never executed (or even stored).
 *
 * A skill may come with reference files (references/*.md, docs/*.md, prompts/*.md, or sibling
 * companion docs like STANDARDS.md / RECIPES.md) that an agent reads on demand. The canvas
 * calls a model once per node, so those are given to the model together with SKILL.md
 * (`instructions()`). A skill imported from somewhere else keeps its own license; the canvas shows it
 * and stores the skill only in the user's data folder.
 */

export class SkillError extends Error {}

/** what a skill is used for on the canvas */
export const SKILL_KINDS = ['director', 'image-reverse', 'prompt'] as const
export type SkillKind = (typeof SKILL_KINDS)[number]
export const isSkillKind = (v: unknown): v is SkillKind => (SKILL_KINDS as readonly unknown[]).includes(v)

export interface SkillMeta {
  name: string
  description: string
  source: 'builtin' | 'platform' | 'user'
  /** frontmatter `license`, else recognised from a LICENSE file shipped with the skill */
  license?: string
  compatibility?: string
  metadata: Record<string, string>
  /** convenience: metadata['hzc-label'] or the name */
  label: string
  /** metadata['hzc-kind'], or what the user chose when importing */
  kind?: SkillKind
  /** reference files shipped with the skill (paths relative to its folder) */
  references: string[]
  /** where it was imported from (a GitHub link or local agent skills directory) */
  sourceUrl?: string
}

export interface Skill extends SkillMeta { body: string }

export interface ParseSkillOptions {
  /** Tolerate third-party community quirks (uppercase/underscored names, missing frontmatter, long descriptions). */
  lenient?: boolean
  fallbackName?: string
}

const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const MAX_BYTES = 256 * 1024

export function normalizeSkillName(raw: string, fallback = 'imported-skill'): string {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/g, '')
  return slug && NAME_RE.test(slug) ? slug : fallback
}

export function validateName(name: unknown): string {
  if (typeof name !== 'string' || name.length < 1 || name.length > 64 || !NAME_RE.test(name))
    throw new SkillError('name 必须是 1–64 个小写字母、数字或单个连字符组成，且不能以连字符开头或结尾')
  return name
}

/**
 * Repair common unquoted `: ` values inside third-party YAML frontmatter (e.g.
 * `description: Use when: user asks for Seedance 2.0: cinematic video`) without touching nested maps or block scalars.
 */
export function repairYamlFrontmatter(yamlText: string): string {
  return yamlText
    .split(/\r?\n/)
    .map((line) => {
      const m = /^([ \t]*[A-Za-z0-9_-]+:[ \t]+)(.+)$/.exec(line)
      if (!m) return line
      const val = m[2]!.trim()
      if (!val || /^["'|>\[{]/.test(val) || !val.includes(': ')) return line
      return `${m[1]}"${val.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
    })
    .join('\n')
}

function firstSummaryLine(body: string, fallback: string): string {
  for (const raw of body.split(/\r?\n/)) {
    const clean = raw.replace(/^#+\s*/, '').trim()
    if (clean && !clean.startsWith('```') && !clean.startsWith('---')) {
      return clean.slice(0, 300)
    }
  }
  return fallback
}

/** Parse and validate a SKILL.md. `dirName`, when given, must equal the frontmatter name (spec rule). */
export function parseSkill(text: string, source: SkillMeta['source'], dirName?: string, opts?: ParseSkillOptions): Skill {
  if (Buffer.byteLength(text, 'utf8') > MAX_BYTES) throw new SkillError('SKILL.md 超过 256 KB')
  const lenient = !!opts?.lenient
  const m = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/.exec(text)
  if (!m) {
    if (!lenient) throw new SkillError('SKILL.md 必须以 YAML frontmatter（--- … ---）开头')
    const body = text.replace(/^\uFEFF/, '').trim()
    if (!body) throw new SkillError('SKILL.md 正文（指令）不能为空')
    const rawFallback = opts?.fallbackName || dirName || 'imported-skill'
    const name = normalizeSkillName(rawFallback)
    const heading = /^#\s+(.+)$/m.exec(body)?.[1]?.trim()
    const label = (heading || rawFallback).slice(0, 48)
    const description = firstSummaryLine(body, `${label} 创作技能`)
    return {
      name,
      description,
      source,
      metadata: label !== name ? { 'hzc-label': label } : {},
      body,
      label,
      kind: guessKind({ name, description }),
      references: [],
    }
  }

  let fm: unknown
  try {
    fm = parseYaml(m[1]!)
  } catch (e) {
    try {
      fm = parseYaml(repairYamlFrontmatter(m[1]!))
    } catch {
      throw new SkillError(`frontmatter 不是合法的 YAML：${(e as Error).message}`)
    }
  }
  if (!fm || typeof fm !== 'object' || Array.isArray(fm)) throw new SkillError('frontmatter 必须是键值对')
  const f = fm as Record<string, unknown>

  let name: string
  let inferredLabel: string | undefined
  if (lenient) {
    const rawName = typeof f.name === 'string' && f.name.trim() ? f.name.trim() : (opts?.fallbackName || dirName || 'imported-skill')
    name = normalizeSkillName(rawName, normalizeSkillName(opts?.fallbackName || dirName || 'imported-skill'))
    if (typeof f.name === 'string' && f.name.trim() && f.name.trim() !== name) {
      inferredLabel = f.name.trim().slice(0, 48)
    }
  } else {
    name = validateName(f.name)
    if (dirName !== undefined && dirName !== name) throw new SkillError(`name「${name}」必须与所在文件夹名「${dirName}」一致`)
  }

  const body = m[2]!.trim()
  if (!body) throw new SkillError('SKILL.md 正文（指令）不能为空')

  let description: string
  if (lenient) {
    const rawDesc = typeof f.description === 'string' && f.description.trim()
      ? f.description.trim()
      : firstSummaryLine(body, `${inferredLabel || name} 技能`)
    description = rawDesc.slice(0, 1024)
  } else {
    if (typeof f.description !== 'string' || !f.description.trim() || f.description.length > 1024)
      throw new SkillError('description 必填，且不超过 1024 个字符')
    description = f.description.trim()
  }

  if (!lenient && f.compatibility !== undefined && (typeof f.compatibility !== 'string' || f.compatibility.length > 500))
    throw new SkillError('compatibility 不超过 500 个字符')
  const compatibility = typeof f.compatibility === 'string' ? f.compatibility.slice(0, 500) : undefined

  const metadata: Record<string, string> = {}
  if (f.metadata !== undefined) {
    if (!f.metadata || typeof f.metadata !== 'object' || Array.isArray(f.metadata)) {
      if (!lenient) throw new SkillError('metadata 必须是键值对')
    } else {
      for (const [k, v] of Object.entries(f.metadata as Record<string, unknown>)) {
        metadata[k] = typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v)
      }
    }
  }
  if (inferredLabel && !metadata['hzc-label']) metadata['hzc-label'] = inferredLabel

  return {
    name,
    description,
    source,
    metadata,
    body,
    license: typeof f.license === 'string' ? f.license : undefined,
    compatibility,
    label: metadata['hzc-label'] || (typeof f.title === 'string' && f.title.trim() ? f.title.trim().slice(0, 48) : '') || name,
    kind: isSkillKind(metadata['hzc-kind']) ? metadata['hzc-kind'] : isSkillKind(f.kind) ? f.kind : undefined,
    references: [],
  }
}

/** Serialize normalized frontmatter + body back to a canonical SKILL.md so readFromRoot always loads cleanly. */
function serializeCanonicalSkill(s: Skill): string {
  const lines = ['---', `name: ${s.name}`, `description: ${JSON.stringify(s.description)}`]
  if (s.license) lines.push(`license: ${JSON.stringify(s.license)}`)
  if (s.compatibility) lines.push(`compatibility: ${JSON.stringify(s.compatibility)}`)
  if (Object.keys(s.metadata).length) {
    lines.push('metadata:')
    for (const [k, v] of Object.entries(s.metadata)) {
      if (/^[A-Za-z0-9_-]+$/.test(k)) lines.push(`  ${k}: ${JSON.stringify(v)}`)
    }
  }
  lines.push('---', '', s.body, '')
  return lines.join('\n')
}

/** Recognise the common licenses from a LICENSE file's text (for display; not legal advice). */
export function detectLicense(text: string): string {
  const t = text.slice(0, 4000)
  if (/GNU AFFERO GENERAL PUBLIC LICENSE/i.test(t)) return 'AGPL-3.0'
  if (/GNU LESSER GENERAL PUBLIC LICENSE/i.test(t)) return /Version 3/i.test(t) ? 'LGPL-3.0' : 'LGPL'
  if (/GNU GENERAL PUBLIC LICENSE/i.test(t)) return /Version 3/i.test(t) ? 'GPL-3.0' : /Version 2/i.test(t) ? 'GPL-2.0' : 'GPL'
  if (/Apache License[\s\S]{0,40}Version 2\.0/i.test(t)) return 'Apache-2.0'
  if (/Mozilla Public License[\s\S]{0,20}2\.0/i.test(t)) return 'MPL-2.0'
  if (/\bMIT License\b|Permission is hereby granted, free of charge/i.test(t)) return 'MIT'
  if (/Redistribution and use in source and binary forms/i.test(t)) return 'BSD'
  if (/Creative Commons|CC BY/i.test(t)) return 'CC'
  if (/This is free and unencumbered software released into the public domain/i.test(t)) return 'Unlicense'
  return '见 LICENSE 文件'
}

/** a skill that doesn't say what it is for: guess from its name and description (the user can change it) */
export function guessKind(s: Pick<SkillMeta, 'name' | 'description'>): SkillKind | undefined {
  const t = `${s.name} ${s.description}`
  if (/反推|reverse|image[- ]?to[- ]?prompt|prompts? from (?:an? |the )?(?:reference )?images?/i.test(t)) return 'image-reverse'
  if (/导演|分镜|剧本|漫剧|短剧|storyboard|director|screenplay|shot[- ]?list/i.test(t)) return 'director'
  if (/提示词|润色|改写|衔接|prompt/i.test(t)) return 'prompt'
  return undefined
}

/**
 * What may be stored from an imported skill folder: SKILL.md, LICENSE/README, references/*.md|txt,
 * docs|prompts|rules/*.md|txt, and root-level companion Markdown docs (e.g. STANDARDS.md, RECIPES.md) — never scripts.
 */
const KEEP = /^(?:SKILL\.md|(?:LICEN[CS]E|COPYING|README|CHANGELOG)(?:\.(?:md|txt))?|(?:references|docs|prompts|rules|examples)\/(?:[A-Za-z0-9._\u4e00-\u9fa5-]+\/){0,3}[A-Za-z0-9._\u4e00-\u9fa5-]+\.(?:md|txt)|[A-Za-z0-9._\u4e00-\u9fa5-]+\.md)$/i
const NON_REF_ROOT = /^(?:SKILL\.md|(?:LICEN[CS]E|COPYING|README|CHANGELOG)(?:\.(?:md|txt))?)$/i
const MAX_FILES = 64
const MAX_TOTAL = 2 * 1024 * 1024
const MAX_INSTRUCTIONS = 512 * 1024

export interface SkillFile { path: string; data: Buffer | string }
interface Sidecar { kind?: SkillKind; sourceUrl?: string; importedAt?: string; label?: string; license?: string }

/** Extract optional display label / license / synthesized SKILL.md from companion manifests (openai.yaml, aid-skill.json, plugin.json). */
function inspectCompanionManifests(files: SkillFile[], fallbackName?: string): {
  label?: string
  license?: string
  synthesizedSkillMd?: string
} {
  let label: string | undefined
  let license: string | undefined
  let synthesizedSkillMd: string | undefined

  const findFile = (names: string[]) =>
    files.find((x) => names.includes(x.path.replace(/^\.\//, '').replace(/\\/g, '/')))

  const openaiYaml = findFile(['agents/openai.yaml', 'openai.yaml'])
  if (openaiYaml) {
    try {
      const y = parseYaml(typeof openaiYaml.data === 'string' ? openaiYaml.data : openaiYaml.data.toString('utf8')) as { interface?: { display_name?: unknown } } | null
      const n = y?.interface?.display_name
      if (typeof n === 'string' && n.trim() && n.length <= 48) label = n.trim()
    } catch { /* ignore */ }
  }

  const aidJson = findFile(['aid-skill.json'])
  if (aidJson) {
    try {
      const j = JSON.parse(typeof aidJson.data === 'string' ? aidJson.data : aidJson.data.toString('utf8')) as Record<string, unknown>
      if (!label && typeof j.name === 'string' && j.name.trim()) label = j.name.trim().slice(0, 48)
      if (typeof j.license === 'string' && j.license.trim()) license = j.license.trim().slice(0, 40)
      if (typeof j.systemPrompt === 'string' && j.systemPrompt.trim()) {
        const slug = normalizeSkillName(typeof j.id === 'string' ? j.id : (label || fallbackName || 'aid-skill'))
        const desc = (typeof j.description === 'string' && j.description.trim() ? j.description.trim() : `${label || slug} 创作技能`).slice(0, 1024)
        synthesizedSkillMd = [
          '---',
          `name: ${slug}`,
          `description: ${JSON.stringify(desc)}`,
          ...(label ? ['metadata:', `  hzc-label: ${JSON.stringify(label)}`] : []),
          '---',
          '',
          j.systemPrompt.trim(),
          '',
        ].join('\n')
      }
    } catch { /* ignore */ }
  }

  const pluginJson = findFile(['plugin.json', '.claude-plugin/plugin.json', '.codex-plugin/plugin.json'])
  if (pluginJson) {
    try {
      const p = JSON.parse(typeof pluginJson.data === 'string' ? pluginJson.data : pluginJson.data.toString('utf8')) as Record<string, unknown>
      const iface = p.interface && typeof p.interface === 'object' ? (p.interface as Record<string, unknown>) : undefined
      const disp = typeof iface?.displayName === 'string' ? iface.displayName : typeof p.displayName === 'string' ? p.displayName : undefined
      if (!label && disp && disp.trim()) label = disp.trim().slice(0, 48)
      if (!license && typeof p.license === 'string' && p.license.trim()) license = p.license.trim().slice(0, 40)
    } catch { /* ignore */ }
  }

  return { label, license, synthesizedSkillMd }
}

function listRefsInSubdir(dir: string, rel: string): string[] {
  const abs = join(dir, rel)
  if (!existsSync(abs)) return []
  const out: string[] = []
  for (const d of readdirSync(abs, { withFileTypes: true })) {
    const p = `${rel}/${d.name}`
    if (d.isDirectory()) out.push(...listRefsInSubdir(dir, p))
    else if (KEEP.test(p)) out.push(p)
  }
  return out.sort()
}

function listRefs(dir: string): string[] {
  const out: string[] = []
  for (const sub of ['references', 'docs', 'prompts', 'rules', 'examples']) {
    out.push(...listRefsInSubdir(dir, sub))
  }
  if (existsSync(dir)) {
    for (const d of readdirSync(dir, { withFileTypes: true })) {
      if (!d.isFile()) continue
      if (!d.name.toLowerCase().endsWith('.md')) continue
      if (NON_REF_ROOT.test(d.name)) continue
      if (KEEP.test(d.name)) out.push(d.name)
    }
  }
  return out.sort()
}

function licenseFile(dir: string): string | undefined {
  for (const n of ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'LICENCE', 'LICENCE.md', 'COPYING']) {
    const f = join(dir, n)
    if (existsSync(f)) return detectLicense(readFileSync(f, 'utf8'))
  }
  return undefined
}

export class SkillStore {
  private builtin = new Map<string, Skill>()
  private userDir: string
  private platformDir?: string
  private dirs = new Map<string, string>()

  constructor(builtinDir: string | undefined, dataDir: string, platformDir?: string) {
    this.userDir = join(dataDir, 'skills')
    mkdirSync(this.userDir, { recursive: true })
    if (platformDir) {
      this.platformDir = platformDir
      mkdirSync(this.platformDir, { recursive: true })
    }
    if (builtinDir && existsSync(builtinDir)) {
      for (const d of readdirSync(builtinDir, { withFileTypes: true })) {
        const file = join(builtinDir, d.name, 'SKILL.md')
        if (!d.isDirectory() || !existsSync(file)) continue
        // a broken built-in is a packaging bug: fail loudly in tests, skip with a warning at runtime
        try { this.builtin.set(d.name, this.withFiles(parseSkill(readFileSync(file, 'utf8'), 'builtin', d.name), join(builtinDir, d.name))) } catch (e) { console.warn(`[hzc] skipping built-in skill ${d.name}: ${(e as Error).message}`) }
      }
    }
  }

  /** add what lives next to SKILL.md: reference files, a LICENSE, and (user skills) how it was imported */
  private withFiles(s: Skill, dir: string): Skill {
    this.dirs.set(`${s.source}:${s.name}`, dir)
    let side: Sidecar = {}
    try { side = JSON.parse(readFileSync(join(dir, 'hzc.json'), 'utf8')) as Sidecar } catch { /* none */ }
    return {
      ...s,
      kind: isSkillKind(side.kind) ? side.kind : s.kind,
      label: s.metadata['hzc-label'] || (typeof side.label === 'string' && side.label) || s.label,
      sourceUrl: typeof side.sourceUrl === 'string' ? side.sourceUrl : undefined,
      license: s.license ?? side.license ?? licenseFile(dir),
      references: listRefs(dir),
    }
  }

  private readFromRoot(root: string | undefined, name: string, source: 'platform' | 'user'): Skill | undefined {
    if (!root) return undefined
    const dir = join(root, name)
    const file = join(dir, 'SKILL.md')
    if (!existsSync(file)) return undefined
    try { return this.withFiles(parseSkill(readFileSync(file, 'utf8'), source, name), dir) } catch { return undefined }
  }

  private readPlatform(name: string): Skill | undefined {
    return this.readFromRoot(this.platformDir, name, 'platform')
  }

  private readUser(name: string): Skill | undefined {
    return this.readFromRoot(this.userDir, name, 'user')
  }

  /**
   * SKILL.md plus every reference file, as one text for a single model call. References the body
   * mentions come first, in the order it mentions them.
   */
  instructions(name: string): string | undefined {
    const s = this.get(name)
    if (!s) return undefined
    if (!s.references.length) return s.body
    const dir = this.dirs.get(`${s.source}:${s.name}`)!
    const at = (ref: string) => {
      const short = ref.replace(/^(?:references|docs|prompts|rules|examples)\//, '')
      const i = s.body.indexOf(short)
      return i < 0 ? Infinity : i
    }
    const refs = [...s.references].sort((a, b) => at(a) - at(b) || a.localeCompare(b))
    const parts = [s.body, '', '---', '以下是这个 Skill 附带的参考文件。它们原本按需读取，这里一次全部给出；请按上面正文的说明决定何时使用哪一份。']
    let size = Buffer.byteLength(s.body)
    for (const ref of refs) {
      const text = readFileSync(join(dir, ref), 'utf8').trim()
      size += Buffer.byteLength(text)
      if (size > MAX_INSTRUCTIONS) { parts.push('', `（其余参考文件过长，已省略：从 ${ref} 起）`); break }
      parts.push('', `## 参考文件 ${ref}`, '', text)
    }
    return parts.join('\n')
  }

  list(): SkillMeta[] {
    const seen = new Set<string>(this.builtin.keys())
    const platform: Skill[] = []
    if (this.platformDir && existsSync(this.platformDir)) {
      for (const d of readdirSync(this.platformDir, { withFileTypes: true })) {
        if (!d.isDirectory() || !NAME_RE.test(d.name) || seen.has(d.name)) continue
        const s = this.readPlatform(d.name)
        if (s) { seen.add(d.name); platform.push(s) }
      }
    }
    const user: Skill[] = []
    for (const d of readdirSync(this.userDir, { withFileTypes: true })) {
      if (!d.isDirectory() || !NAME_RE.test(d.name) || seen.has(d.name)) continue
      const s = this.readUser(d.name)
      if (s) user.push(s)
    }
    return [...this.builtin.values(), ...platform, ...user].map(({ body: _b, ...meta }) => meta)
  }

  get(name: string): Skill | undefined {
    if (!NAME_RE.test(name)) return undefined
    return this.builtin.get(name) ?? this.readPlatform(name) ?? this.readUser(name)
  }

  /** Save a user (or platform) skill from SKILL.md text. Name comes from the validated frontmatter (no path tricks). */
  import(text: string, opts: { kind?: SkillKind; target?: 'user' | 'platform'; lenient?: boolean; fallbackName?: string } = {}): Skill {
    return this.importFiles([{ path: 'SKILL.md', data: text }], opts)
  }

  /**
   * Save a skill from the files of its folder (paths relative to the folder). Only SKILL.md,
   * companion Markdown/txt references and LICENSE / README are kept; anything else (scripts, binaries) is dropped.
   * Importing a skill with the name of an existing skill of the same tier replaces it (an update).
   */
  importFiles(
    files: SkillFile[],
    opts: { kind?: SkillKind; sourceUrl?: string; target?: 'user' | 'platform'; lenient?: boolean; fallbackName?: string } = {},
  ): Skill {
    const target = opts.target ?? 'user'
    const rootDir = target === 'platform' ? this.platformDir : this.userDir
    if (!rootDir) throw new SkillError('当前服务端未启用平台预置 Skill 目录')

    const companion = inspectCompanionManifests(files, opts.fallbackName)
    const kept = new Map<string, Buffer>()
    let total = 0
    for (const f of files) {
      const rawPath = f.path.replace(/\\/g, '/').replace(/^\.\//, '')
      const canonicalPath = /^skill\.md$/i.test(rawPath) ? 'SKILL.md' : rawPath
      if (!KEEP.test(canonicalPath) || canonicalPath.split('/').some((seg) => seg === '..' || seg === '.' || seg.startsWith('._'))) continue
      const data = typeof f.data === 'string' ? Buffer.from(f.data, 'utf8') : f.data
      if (data.length > MAX_BYTES) throw new SkillError(`${canonicalPath} 超过 256 KB`)
      total += data.length
      if (kept.size >= MAX_FILES || total > MAX_TOTAL) throw new SkillError('这个 Skill 的文件太多或太大（最多 64 个文件、共 2 MB）')
      kept.set(canonicalPath, data)
    }
    if (!kept.has('SKILL.md') && companion.synthesizedSkillMd) {
      kept.set('SKILL.md', Buffer.from(companion.synthesizedSkillMd, 'utf8'))
    }
    const md = kept.get('SKILL.md')
    if (!md) throw new SkillError('没有找到 SKILL.md')
    const s = parseSkill(md.toString('utf8'), target, undefined, {
      lenient: opts.lenient,
      fallbackName: opts.fallbackName,
    })
    if (opts.lenient) {
      kept.set('SKILL.md', Buffer.from(serializeCanonicalSkill(s), 'utf8'))
    }
    if (this.builtin.has(s.name)) throw new SkillError(`「${s.name}」与内置 Skill 同名，请改一个 name`)
    if (target === 'user' && this.readPlatform(s.name)) throw new SkillError(`「${s.name}」与平台预置 Skill 同名，请改一个 name`)
    // write to a fresh folder, then swap it in: a failed import never leaves half a skill behind
    const dir = join(rootDir, s.name)
    const tmp = join(rootDir, `.${s.name}.${process.pid}.${Date.now()}`)
    try {
      for (const [path, data] of kept) {
        mkdirSync(dirname(join(tmp, path)), { recursive: true })
        writeFileSync(join(tmp, path), data)
      }
      const side: Sidecar = {
        kind: opts.kind ?? s.kind ?? guessKind(s),
        sourceUrl: opts.sourceUrl,
        importedAt: new Date().toISOString(),
        label: companion.label,
        license: companion.license,
      }
      writeFileSync(join(tmp, 'hzc.json'), JSON.stringify(side, null, 2))
      if (existsSync(dir)) rmSync(dir, { recursive: true, force: true })
      renameSync(tmp, dir)
    } finally {
      if (existsSync(tmp) && statSync(tmp).isDirectory()) rmSync(tmp, { recursive: true, force: true })
    }
    return (target === 'platform' ? this.readPlatform(s.name) : this.readUser(s.name))!
  }

  /** change what a user (or platform) skill is used for (the guess on import can be wrong) */
  setKind(name: string, kind: SkillKind, target: 'user' | 'platform' = 'user'): Skill | undefined {
    if (!NAME_RE.test(name)) return undefined
    if (this.builtin.has(name)) throw new SkillError('内置 Skill 的用途不能修改')
    if (target === 'user' && this.readPlatform(name)) throw new SkillError('平台预置 Skill 只能由管理员修改')
    const rootDir = target === 'platform' ? this.platformDir : this.userDir
    if (!rootDir) return undefined
    const dir = join(rootDir, name)
    if (!existsSync(join(dir, 'SKILL.md'))) return undefined
    let side: Sidecar = {}
    try { side = JSON.parse(readFileSync(join(dir, 'hzc.json'), 'utf8')) as Sidecar } catch { /* none yet */ }
    writeFileSync(join(dir, 'hzc.json'), JSON.stringify({ ...side, kind }, null, 2))
    return target === 'platform' ? this.readPlatform(name) : this.readUser(name)
  }

  remove(name: string, target: 'user' | 'platform' = 'user'): boolean {
    if (!NAME_RE.test(name)) return false
    if (this.builtin.has(name)) throw new SkillError('内置 Skill 不能删除')
    if (target === 'user' && this.readPlatform(name)) throw new SkillError('平台预置 Skill 只能由管理员移除')
    const rootDir = target === 'platform' ? this.platformDir : this.userDir
    if (!rootDir) return false
    const dir = join(rootDir, name)
    if (!existsSync(dir)) return false
    rmSync(dir, { recursive: true, force: true })
    return true
  }
}

/* ------------------------------------------------------------------ Local Agent Skill Discovery (Desktop / Local Mode) */

export interface LocalSkillRoot {
  tool: string
  dir: string
}

export interface DiscoveredLocalSkill {
  name: string
  label: string
  description: string
  kind?: SkillKind
  sourceTool: string
  dir: string
  installed: boolean
}

export function defaultLocalSkillRoots(home = homedir()): LocalSkillRoot[] {
  return [
    { tool: 'Claude Code', dir: join(home, '.claude', 'skills') },
    { tool: 'Codex', dir: join(home, '.codex', 'skills') },
    { tool: 'Agent Skills', dir: join(home, '.agents', 'skills') },
    { tool: 'Cursor', dir: join(home, '.cursor', 'skills') },
    { tool: 'Antigravity', dir: join(home, '.gemini', 'antigravity', 'skills') },
  ]
}

function findSkillFileInDir(dir: string): string | undefined {
  for (const n of ['SKILL.md', 'skill.md', 'aid-skill.json']) {
    const p = join(dir, n)
    if (existsSync(p) && statSync(p).isFile()) return p
  }
  return undefined
}

/** Read-only scan of standard local agent skill folders (`~/.claude/skills`, `~/.codex/skills`, `~/.agents/skills`, etc.). */
export function discoverLocalSkills(store: SkillStore, customRoots?: LocalSkillRoot[]): DiscoveredLocalSkill[] {
  const roots = customRoots ?? defaultLocalSkillRoots()
  const existing = new Set(store.list().map((s) => s.name))
  const found: DiscoveredLocalSkill[] = []
  const seenDirs = new Set<string>()

  const inspectDir = (dir: string, tool: string) => {
    let real: string
    try { real = realpathSync(dir) } catch { return }
    if (seenDirs.has(real)) return
    const entryFile = findSkillFileInDir(real)
    if (!entryFile) return
    seenDirs.add(real)
    const folder = basename(real)
    try {
      if (entryFile.endsWith('.json')) {
        const raw = JSON.parse(readFileSync(entryFile, 'utf8')) as Record<string, unknown>
        if (typeof raw.systemPrompt !== 'string' || !raw.systemPrompt.trim()) return
        const name = normalizeSkillName(typeof raw.id === 'string' ? raw.id : folder)
        const label = (typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : name).slice(0, 48)
        const description = (typeof raw.description === 'string' && raw.description.trim() ? raw.description.trim() : firstSummaryLine(raw.systemPrompt, label)).slice(0, 240)
        found.push({
          name,
          label,
          description,
          kind: guessKind({ name, description }),
          sourceTool: tool,
          dir: real,
          installed: existing.has(name),
        })
      } else {
        const s = parseSkill(readFileSync(entryFile, 'utf8'), 'user', undefined, { lenient: true, fallbackName: folder })
        found.push({
          name: s.name,
          label: s.label,
          description: s.description.slice(0, 240),
          kind: s.kind ?? guessKind(s),
          sourceTool: tool,
          dir: real,
          installed: existing.has(s.name),
        })
      }
    } catch { /* unreadable or invalid skill folder: skip quietly */ }
  }

  for (const r of roots) {
    if (!existsSync(r.dir)) continue
    let entries
    try { entries = readdirSync(r.dir, { withFileTypes: true }) } catch { continue }
    for (const d1 of entries.slice(0, 120)) {
      if (d1.name.startsWith('.')) continue
      const p1 = join(r.dir, d1.name)
      try {
        if (!statSync(p1).isDirectory()) continue
      } catch { continue }
      if (findSkillFileInDir(p1)) {
        inspectDir(p1, r.tool)
        continue
      }
      // Also scan 1 nested category level (e.g. ~/.agents/skills/creative/my-skill/SKILL.md)
      let sub
      try { sub = readdirSync(p1, { withFileTypes: true }) } catch { continue }
      for (const d2 of sub.slice(0, 60)) {
        if (d2.name.startsWith('.')) continue
        const p2 = join(p1, d2.name)
        try {
          if (statSync(p2).isDirectory() && findSkillFileInDir(p2)) inspectDir(p2, r.tool)
        } catch { /* ignore */ }
      }
    }
  }

  return found.sort((a, b) => a.sourceTool.localeCompare(b.sourceTool) || a.name.localeCompare(b.name))
}

function collectSafeSkillFiles(rootDir: string, rel = ''): SkillFile[] {
  const cur = rel ? join(rootDir, rel) : rootDir
  const out: SkillFile[] = []
  for (const d of readdirSync(cur, { withFileTypes: true })) {
    if (d.name.startsWith('.') && d.name !== '.claude-plugin' && d.name !== '.codex-plugin') continue
    const relPath = rel ? `${rel}/${d.name}` : d.name
    const full = join(cur, d.name)
    try {
      const lst = lstatSync(full)
      if (lst.isSymbolicLink()) continue
      if (lst.isDirectory()) {
        if (rel.split('/').length < 4) out.push(...collectSafeSkillFiles(rootDir, relPath))
      } else if (lst.isFile() && lst.size <= MAX_BYTES) {
        if (KEEP.test(relPath) || ['aid-skill.json', 'plugin.json', 'agents/openai.yaml', '.claude-plugin/plugin.json', '.codex-plugin/plugin.json'].includes(relPath)) {
          out.push({ path: relPath, data: readFileSync(full) })
        }
      }
    } catch { /* ignore */ }
  }
  return out
}

/** Import one discovered local skill directory, strictly confined inside the allowed discovery roots. */
export function importLocalSkill(
  store: SkillStore,
  targetDir: string,
  opts: { kind?: SkillKind; customRoots?: LocalSkillRoot[] } = {},
): Skill {
  const roots = (opts.customRoots ?? defaultLocalSkillRoots())
    .filter((r) => existsSync(r.dir))
    .flatMap((r) => {
      try { return [{ tool: r.tool, real: realpathSync(resolve(r.dir)) }] } catch { return [] }
    })
  let realTarget: string
  try {
    realTarget = realpathSync(resolve(targetDir))
  } catch {
    throw new SkillError('找不到这个本地 Skill 目录')
  }
  const matchedRoot = roots.find((r) => realTarget.startsWith(r.real + sep))
  if (!matchedRoot) {
    throw new SkillError('安全限制：只能导入标准本地 Agent 技能目录（~/.claude/skills、~/.codex/skills、~/.agents/skills 等）下的 Skill')
  }
  const files = collectSafeSkillFiles(realTarget)
  return store.importFiles(files, {
    kind: opts.kind,
    lenient: true,
    fallbackName: basename(realTarget),
    sourceUrl: `local:${matchedRoot.tool}/${basename(realTarget)}`,
  })
}
