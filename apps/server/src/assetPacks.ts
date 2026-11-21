import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  AssetPackError,
  BUILTIN_STARTER_PACKS,
  MAX_SUBJECT_IMAGES,
  PACK_FORMAT,
  PACK_VERSION,
  findFreeSpot,
  isPackSlug,
  isSafePackFilePath,
  packSlug,
  placePackSubjectOnCanvas,
  subjectOf,
  validateAssetPackManifest,
  type AssetPackDetail,
  type AssetPackManifest,
  type AssetPackMediaManifest,
  type AssetPackPromptManifest,
  type AssetPackSubjectManifest,
  type AssetPackSummary,
  type PackSource,
  type SubjectImage,
} from '@hzc/core'
import type { AssetStore } from './assets'
import type { Store } from './db'
import { readZip, zipBuffer, type ZipInput } from './zip'

const MAX_PACK_ZIP_BYTES = 256 * 1024 * 1024
const MAX_SINGLE_FILE_BYTES = 64 * 1024 * 1024
const builtinMediaRoot = fileURLToPath(new URL('./pack-media/', import.meta.url))
let productionPacks: AssetPackManifest[] | undefined
function bundledManifests(): AssetPackManifest[] {
  if (productionPacks) return productionPacks
  const entries = readdirSync(builtinMediaRoot, { withFileTypes: true }).filter(e => e.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))
  productionPacks = entries.map(e => {
    const pack = validateAssetPackManifest(JSON.parse(readFileSync(join(builtinMediaRoot, e.name, 'manifest.json'), 'utf8')))
    if (pack.id !== e.name) throw new AssetPackError('内置素材包目录与 ID 不匹配：' + e.name)
    return pack
  })
  return productionPacks
}

interface PackSidecar {
  importedAt?: string
}

function rewritePackMentions(text: string, subjects: AssetPackSubjectManifest[], renamed: Map<string, string>) {
  const names = subjects.map(s => s.name).sort((a, b) => b.length - a.length)
  let result = ''
  for (let i = 0; i < text.length;) {
    const match = text[i] === '@' && names.find(name => text.startsWith(name, i + 1))
    if (match) { result += '@' + (renamed.get(match) ?? match); i += match.length + 1 }
    else result += text[i++]
  }
  return result
}

function mimeFromExt(file: string, fallback = 'application/octet-stream'): string {
  const ext = extname(file).toLowerCase()
  if (ext === '.png') return 'image/png'
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.webp') return 'image/webp'
  if (ext === '.gif') return 'image/gif'
  if (ext === '.mp4') return 'video/mp4'
  if (ext === '.webm') return 'video/webm'
  if (ext === '.mov') return 'video/quicktime'
  if (ext === '.mp3') return 'audio/mpeg'
  if (ext === '.wav') return 'audio/wav'
  if (ext === '.ogg') return 'audio/ogg'
  return fallback
}

function extFromMime(mime: string): string {
  if (mime === 'image/png') return '.png'
  if (mime === 'image/jpeg') return '.jpg'
  if (mime === 'image/webp') return '.webp'
  if (mime === 'image/gif') return '.gif'
  if (mime === 'video/mp4') return '.mp4'
  if (mime === 'video/webm') return '.webm'
  if (mime === 'video/quicktime') return '.mov'
  if (mime === 'audio/mpeg') return '.mp3'
  if (mime === 'audio/wav') return '.wav'
  return '.bin'
}

function toDetail(m: AssetPackManifest, source: PackSource, importedAt?: string): AssetPackDetail {
  const assetMimeByFile = new Map(m.assets.map((a) => [a.file, a.mime]))
  return {
    id: m.id,
    name: m.name,
    description: m.description,
    source,
    author: m.author,
    license: m.license,
    attribution: m.attribution,
    coverFile: m.assets.find(a => a.kind === 'image')?.file,
    tags: m.tags ?? [],
    counts: {
      subjects: m.subjects.length,
      assets: m.assets.length,
      prompts: m.prompts.length,
    },
    importedAt,
    subjects: m.subjects.map((s) => ({
      id: s.id,
      name: s.name,
      kind: s.kind,
      description: s.description,
      files: (s.files ?? []).map((f) => ({
        file: f,
        mime: assetMimeByFile.get(f) ?? mimeFromExt(f, 'image/png'),
      })),
    })),
    assets: m.assets,
    prompts: m.prompts,
  }
}

function toSummary(d: AssetPackDetail): AssetPackSummary {
  const { subjects: _s, assets: _a, prompts: _p, attribution: _credits, ...summary } = d
  return summary
}

export interface ExportPackInput {
  name: string
  description?: string
  author?: string
  license?: string
  tags?: string[]
  projectId?: string
  subjectNodeIds?: string[]
  assetIds?: string[]
  promptIds?: string[]
}

export class PackStore {
  private readonly builtin = new Map<string, AssetPackManifest>()
  private readonly userDir: string
  private readonly platformDir?: string

  constructor(dataDir: string, opts: { platformDir?: string } = {}) {
    this.userDir = join(dataDir, 'packs')
    mkdirSync(this.userDir, { recursive: true })
    if (opts.platformDir) {
      this.platformDir = opts.platformDir
      mkdirSync(this.platformDir, { recursive: true })
    }
    for (const b of [...BUILTIN_STARTER_PACKS, ...bundledManifests()]) {
      this.builtin.set(b.id, b)
    }
  }

  private readDirPack(rootDir: string, slug: string, source: 'user' | 'platform'): { manifest: AssetPackManifest; dir: string; importedAt?: string } | undefined {
    if (!isPackSlug(slug)) return undefined
    const dir = join(rootDir, slug)
    const mf = join(dir, 'manifest.json')
    if (!existsSync(mf)) return undefined
    try {
      const parsed = validateAssetPackManifest(JSON.parse(readFileSync(mf, 'utf8')))
      if (parsed.id !== slug) return undefined
      let side: PackSidecar = {}
      try { side = JSON.parse(readFileSync(join(dir, 'hzc-pack.json'), 'utf8')) as PackSidecar } catch { /* optional */ }
      void source
      return { manifest: parsed, dir, importedAt: side.importedAt }
    } catch {
      return undefined
    }
  }

  private scanRoot(rootDir: string | undefined, source: 'user' | 'platform'): { detail: AssetPackDetail; dir: string; manifest: AssetPackManifest }[] {
    if (!rootDir || !existsSync(rootDir)) return []
    const out: { detail: AssetPackDetail; dir: string; manifest: AssetPackManifest }[] = []
    for (const d of readdirSync(rootDir, { withFileTypes: true })) {
      if (!d.isDirectory() || !isPackSlug(d.name)) continue
      const loaded = this.readDirPack(rootDir, d.name, source)
      if (loaded) out.push({ detail: toDetail(loaded.manifest, source, loaded.importedAt), dir: loaded.dir, manifest: loaded.manifest })
    }
    return out.sort((a, b) => a.detail.name.localeCompare(b.detail.name, 'zh-CN'))
  }

  list(): AssetPackSummary[] {
    const seen = new Set<string>()
    const result: AssetPackSummary[] = []
    for (const m of this.builtin.values()) {
      seen.add(m.id)
      result.push(toSummary(toDetail(m, 'builtin')))
    }
    for (const p of this.scanRoot(this.platformDir, 'platform')) {
      if (seen.has(p.detail.id)) continue
      seen.add(p.detail.id)
      result.push(toSummary(p.detail))
    }
    for (const u of this.scanRoot(this.userDir, 'user')) {
      if (seen.has(u.detail.id)) continue
      seen.add(u.detail.id)
      result.push(toSummary(u.detail))
    }
    return result
  }

  private locate(id: string): { detail: AssetPackDetail; manifest: AssetPackManifest; dir?: string } | undefined {
    if (!isPackSlug(id)) return undefined
    const b = this.builtin.get(id)
    if (b) return { detail: toDetail(b, 'builtin'), manifest: b, dir: b.assets.length ? join(builtinMediaRoot, id) : undefined }
    if (this.platformDir) {
      const p = this.readDirPack(this.platformDir, id, 'platform')
      if (p) return { detail: toDetail(p.manifest, 'platform', p.importedAt), manifest: p.manifest, dir: p.dir }
    }
    const u = this.readDirPack(this.userDir, id, 'user')
    if (u) return { detail: toDetail(u.manifest, 'user', u.importedAt), manifest: u.manifest, dir: u.dir }
    return undefined
  }

  get(id: string): AssetPackDetail | undefined {
    return this.locate(id)?.detail
  }

  readFile(packId: string, relFile: string): { data: Buffer; mime: string } | undefined {
    if (!isSafePackFilePath(relFile)) return undefined
    const loc = this.locate(packId)
    if (!loc?.dir) return undefined
    if (!loc.manifest.assets.some(a => a.file === relFile) && !loc.manifest.subjects.some(s => s.files?.includes(relFile))) return undefined
    const abs = join(loc.dir, relFile)
    if (!existsSync(abs)) return undefined
    const assetEntry = loc.manifest.assets.find((a) => a.file === relFile)
    const mime = assetEntry?.mime ?? mimeFromExt(relFile)
    return { data: readFileSync(abs), mime }
  }

  /** Import a `.hzpack` / `.zip` archive or standalone `.json` manifest into user or platform storage. */
  importBuffer(buf: Buffer, target: 'user' | 'platform' = 'user'): AssetPackDetail {
    if (!buf.length) throw new AssetPackError('上传的素材包为空')
    if (buf.length > MAX_PACK_ZIP_BYTES) throw new AssetPackError('素材包超过 256 MB 上限')
    const rootDir = target === 'platform' ? this.platformDir : this.userDir
    if (!rootDir) throw new AssetPackError('当前服务端未启用平台素材包目录')

    let manifestRaw: unknown
    const fileBuffers = new Map<string, Buffer>()

    if (buf[0] === 0x50 && buf[1] === 0x4b) {
      const entries = readZip(buf, { maxEntries: 400, maxTotal: MAX_PACK_ZIP_BYTES })
      const normalized = entries
        .map((e) => ({ name: e.name.replace(/\\/g, '/').replace(/^\.\//, ''), data: e.data }))
        .filter((e) => !e.name.endsWith('/'))
      // support either root manifest.json or a single top-level folder <folder>/manifest.json
      let prefix = ''
      if (!normalized.some((e) => e.name === 'manifest.json')) {
        const mfEntry = normalized.find((e) => /^[^/]+\/manifest\.json$/.test(e.name))
        if (mfEntry) prefix = mfEntry.name.slice(0, mfEntry.name.indexOf('/') + 1)
      }
      const mf = normalized.find((e) => e.name === `${prefix}manifest.json`)
      if (!mf) throw new AssetPackError('压缩包内缺少 manifest.json 素材包清单')
      try {
        manifestRaw = JSON.parse(mf.data.toString('utf8'))
      } catch (e) {
        throw new AssetPackError(`manifest.json 不是合法 JSON：${(e as Error).message}`)
      }
      for (const e of normalized) {
        if (!e.name.startsWith(prefix)) continue
        const rel = e.name.slice(prefix.length)
        if (rel === 'manifest.json') continue
        if (!isSafePackFilePath(rel)) continue
        if (e.data.length > MAX_SINGLE_FILE_BYTES) throw new AssetPackError(`文件 ${rel} 超过 64 MB 单文件上限`)
        fileBuffers.set(rel, e.data)
      }
    } else {
      try {
        manifestRaw = JSON.parse(buf.toString('utf8'))
      } catch {
        throw new AssetPackError('素材包必须是 .hzpack / .zip 压缩包或合法的 manifest.json 文件')
      }
    }

    const manifest = validateAssetPackManifest(manifestRaw)
    if (this.builtin.has(manifest.id)) {
      throw new AssetPackError(`素材包 ID「${manifest.id}」与系统内置素材包冲突，请修改 id 或名称`)
    }
    if (target === 'user' && this.platformDir && this.readDirPack(this.platformDir, manifest.id, 'platform')) {
      throw new AssetPackError(`素材包 ID「${manifest.id}」与平台预置素材包同名，请更换名称后再导入`)
    }

    const neededFiles = new Set<string>()
    for (const s of manifest.subjects) for (const f of s.files ?? []) neededFiles.add(f)
    for (const a of manifest.assets) neededFiles.add(a.file)
    for (const nf of neededFiles) {
      if (!fileBuffers.has(nf)) {
        throw new AssetPackError(`素材包缺少引用的媒体文件：${nf}`)
      }
    }

    const destDir = join(rootDir, manifest.id)
    const tmpDir = join(rootDir, `.${manifest.id}.${process.pid}.${Date.now()}`)
    const importedAt = new Date().toISOString()
    try {
      mkdirSync(tmpDir, { recursive: true })
      for (const nf of neededFiles) {
        const bytes = fileBuffers.get(nf)!
        const outPath = join(tmpDir, nf)
        mkdirSync(dirname(outPath), { recursive: true })
        writeFileSync(outPath, bytes)
      }
      writeFileSync(join(tmpDir, 'manifest.json'), JSON.stringify(manifest, null, 2))
      writeFileSync(join(tmpDir, 'hzc-pack.json'), JSON.stringify({ importedAt }, null, 2))
      if (existsSync(destDir)) rmSync(destDir, { recursive: true, force: true })
      renameSync(tmpDir, destDir)
    } finally {
      if (existsSync(tmpDir) && statSync(tmpDir).isDirectory()) rmSync(tmpDir, { recursive: true, force: true })
    }
    return toDetail(manifest, target, importedAt)
  }

  /** Export an already-installed pack as a portable `.hzpack` ZIP buffer. */
  exportInstalledPack(packId: string): { filename: string; zip: Buffer } | undefined {
    const loc = this.locate(packId)
    if (!loc) return undefined
    const entries: ZipInput[] = [
      { name: 'manifest.json', data: Buffer.from(JSON.stringify(loc.manifest, null, 2), 'utf8') },
    ]
    if (loc.dir) {
      const files = new Set<string>()
      for (const s of loc.manifest.subjects) for (const f of s.files ?? []) files.add(f)
      for (const a of loc.manifest.assets) files.add(a.file)
      for (const rel of [...files].sort()) {
        const abs = join(loc.dir, rel)
        if (existsSync(abs)) entries.push({ name: rel, data: () => readFileSync(abs) })
      }
    }
    return { filename: `${loc.manifest.id}.hzpack`, zip: zipBuffer(entries) }
  }

  /** Package subjects, media assets, and prompts from a workspace into a portable `.hzpack` ZIP archive. */
  exportWorkspacePack(store: Store, assets: AssetStore, input: ExportPackInput): { filename: string; zip: Buffer; manifest: AssetPackManifest } {
    const name = (input.name ?? '').trim().slice(0, 80)
    if (!name) throw new AssetPackError('请填写素材包名称')
    const id = packSlug(name)

    const subjects: AssetPackSubjectManifest[] = []
    const mediaItems: AssetPackMediaManifest[] = []
    const promptItems: AssetPackPromptManifest[] = []
    const zipEntries: ZipInput[] = []
    const bundledAssetPaths = new Map<string, string>()

    const ensureBundledAsset = (assetId: string): { relPath: string; mime: string; name: string } | undefined => {
      const found = assets.get(assetId)
      if (!found) return undefined
      const existing = bundledAssetPaths.get(assetId)
      if (existing) return { relPath: existing, mime: found.mime, name: found.name }
      const idx = bundledAssetPaths.size + 1
      const relPath = `files/asset-${idx}-${assetId.slice(0, 10)}${extFromMime(found.mime)}`
      bundledAssetPaths.set(assetId, relPath)
      zipEntries.push({ name: relPath, data: () => readFileSync(found.file) })
      return { relPath, mime: found.mime, name: found.name }
    }

    if (input.projectId) {
      const proj = store.getProject(input.projectId)
      if (proj) {
        const filterIds = input.subjectNodeIds ? new Set(input.subjectNodeIds) : undefined
        for (const node of proj.graph.nodes) {
          if (filterIds && !filterIds.has(node.id)) continue
          const sub = subjectOf(node)
          if (!sub) continue
          const files: string[] = []
          for (const im of sub.images.slice(0, MAX_SUBJECT_IMAGES)) {
            const b = ensureBundledAsset(im.assetId)
            if (b) files.push(b.relPath)
          }
          subjects.push({
            id: `sub-${subjects.length + 1}`,
            name: sub.name,
            kind: sub.kind,
            description: sub.description,
            files,
          })
        }
      }
    }

    if (input.assetIds?.length) {
      for (const aid of input.assetIds) {
        const b = ensureBundledAsset(aid)
        if (!b) continue
        const kind = b.mime.startsWith('image/') ? 'image' : b.mime.startsWith('video/') ? 'video' : b.mime.startsWith('audio/') ? 'audio' : undefined
        if (!kind) continue
        mediaItems.push({
          id: `asset-${mediaItems.length + 1}`,
          name: b.name,
          kind,
          mime: b.mime,
          file: b.relPath,
        })
      }
    }

    const allPrompts = store.listPrompts()
    const chosenPrompts = input.promptIds
      ? allPrompts.filter((p) => input.promptIds!.includes(p.id))
      : (!subjects.length && !mediaItems.length ? allPrompts.slice(0, 20) : [])
    for (const p of chosenPrompts) {
      promptItems.push({
        id: `prompt-${promptItems.length + 1}`,
        title: p.title,
        text: p.text,
        target: 'general',
      })
    }

    const manifest = validateAssetPackManifest({
      format: PACK_FORMAT,
      version: PACK_VERSION,
      id,
      name,
      description: input.description?.trim() || `${name}（由海柱无限画布打包导出）`,
      author: input.author?.trim() || undefined,
      license: input.license?.trim() || 'CC-BY-4.0',
      tags: input.tags ?? [],
      subjects,
      assets: mediaItems,
      prompts: promptItems,
    })

    const archive = zipBuffer([
      { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2), 'utf8') },
      ...zipEntries,
    ])
    return { filename: `${manifest.id}.hzpack`, zip: archive, manifest }
  }

  /**
   * Materialise an entire Asset Pack or a single item (subject / asset / prompt) into a workspace
   * and optionally onto a target project canvas.
   */
  installToWorkspace(
    packId: string,
    store: Store,
    assets: AssetStore,
    opts: {
      projectId?: string
      itemKind?: 'all' | 'subject' | 'asset' | 'prompt'
      itemId?: string
      at?: { x: number; y: number }
    } = {},
  ): {
    packId: string
    installedAssets: { assetId: string; mime: string; name: string }[]
    installedPrompts: number
    addedNodeIds: string[]
    subject?: { name: string; handle?: string; kind: string; description: string; images: SubjectImage[] }
    promptText?: string
    rev?: string
  } {
    const loc = this.locate(packId)
    if (!loc) throw new AssetPackError(`找不到素材包：${packId}`)
    const mode = opts.itemKind ?? 'all'
    const installedAssets: { assetId: string; mime: string; name: string }[] = []
    const fileToAsset = new Map<string, SubjectImage>()

    const putPackFile = (relFile: string, fallbackName: string): SubjectImage | undefined => {
      const hit = fileToAsset.get(relFile)
      if (hit) return hit
      const fileData = this.readFile(packId, relFile)
      if (!fileData) return undefined
      const stored = assets.put(fileData.data, fileData.mime, fallbackName)
      const ref = { assetId: stored.id, mime: stored.mime }
      fileToAsset.set(relFile, ref)
      installedAssets.push({ assetId: stored.id, mime: stored.mime, name: fallbackName })
      return ref
    }

    let installedPrompts = 0
    const addedNodeIds: string[] = []
    let outSubject: { name: string; handle?: string; kind: string; description: string; images: SubjectImage[] } | undefined
    let promptText: string | undefined
    let seq = 0
    const nextId = () => `${Date.now().toString(36)}${(++seq).toString(36)}`

    const proj = opts.projectId ? store.getProject(opts.projectId) : undefined
    let graph = proj?.graph
    const renamed = new Map<string, string>()

    if (mode === 'all' || mode === 'asset') {
      const boundFiles = new Set(loc.manifest.subjects.flatMap(s => s.files ?? []))
      const targets = mode === 'asset'
        ? loc.manifest.assets.filter((a) => a.id === opts.itemId)
        : loc.manifest.assets
      if (mode === 'asset' && !targets.length) throw new AssetPackError('素材包中没有该媒体条目')
      for (const a of targets) {
        const ref = putPackFile(a.file, a.name)
        if (ref && graph && (mode === 'asset' || !boundFiles.has(a.file))) {
          const nodeId = `n_${nextId()}`
          addedNodeIds.push(nodeId)
          graph = {
            version: 1,
            nodes: [
              ...graph.nodes,
              {
                id: nodeId,
                type: a.kind,
                position: findFreeSpot(graph.nodes, opts.at ?? { x: 120, y: 120 }, { w: 320, h: 380 }),
                data: { label: a.name, assetId: ref.assetId, mime: ref.mime },
              },
            ],
            edges: graph.edges,
          }
        }
      }
    }

    if (mode === 'all' || mode === 'subject') {
      const targets = mode === 'subject'
        ? loc.manifest.subjects.filter((s) => s.id === opts.itemId || s.name === opts.itemId)
        : loc.manifest.subjects
      if (mode === 'subject' && !targets.length) throw new AssetPackError('素材包中没有该角色/主体条目')
      for (const s of targets) {
        const images: SubjectImage[] = []
        for (const [idx, f] of (s.files ?? []).entries()) {
          const ref = putPackFile(f, `${s.name}-参考图${idx + 1}${extname(f)}`)
          if (ref) images.push(ref)
        }
        let handle: string | undefined
        if (graph) {
          const placed = placePackSubjectOnCanvas(graph, { name: s.name, kind: s.kind, description: s.description, images }, opts.at, nextId)
          graph = placed.graph
          addedNodeIds.push(placed.nodeId)
          handle = placed.handle
          if (handle !== s.name) renamed.set(s.name, handle)
        }
        outSubject = { name: s.name, handle, kind: s.kind, description: s.description, images }
      }
    }

    if (mode === 'all' || mode === 'prompt') {
      const targets = mode === 'prompt'
        ? loc.manifest.prompts.filter((p) => p.id === opts.itemId)
        : loc.manifest.prompts
      if (mode === 'prompt' && !targets.length) throw new AssetPackError('素材包中没有该提示词条目')
      const existingTexts = new Set(store.listPrompts().map((p) => p.text.trim()))
      for (const p of targets) {
        promptText = renamed.size ? rewritePackMentions(p.text, loc.manifest.subjects, renamed) : p.text
        if (!existingTexts.has(promptText.trim())) {
          store.addPrompt(promptText, p.title)
          existingTexts.add(promptText.trim())
          installedPrompts++
        }
      }
    }

    let rev: string | undefined
    if (proj && graph && graph !== proj.graph) {
      rev = store.saveProject(proj.id, { graph })!.updatedAt
    }

    return {
      packId,
      installedAssets,
      installedPrompts,
      addedNodeIds,
      subject: outSubject,
      promptText,
      rev,
    }
  }

  remove(id: string, target: 'user' | 'platform' = 'user'): boolean {
    if (!isPackSlug(id)) return false
    if (this.builtin.has(id)) throw new AssetPackError('系统内置素材包不能删除')
    if (target === 'user' && this.platformDir && this.readDirPack(this.platformDir, id, 'platform')) {
      throw new AssetPackError('平台预置素材包只能由管理员在管理后台移除')
    }
    const rootDir = target === 'platform' ? this.platformDir : this.userDir
    if (!rootDir) return false
    const dir = join(rootDir, id)
    if (!existsSync(dir)) return false
    rmSync(dir, { recursive: true, force: true })
    return true
  }
}
