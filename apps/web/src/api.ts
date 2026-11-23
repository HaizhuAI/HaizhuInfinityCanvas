import type {
  AdapterId,
  AssetPackDetail,
  AssetPackSummary,
  Estimate,
  HzcPluginManifest,
  ModelKind,
  ModelProfileInput,
  ModelProfilePublic,
  NodeOutputs,
  NodeVersion,
  OptimizeLang,
  PluginSource,
  PluginSummary,
  ProjectGraph,
  ResultTag,
  RunEvent,
  ServerEdition,
  SubjectImage,
} from '@hzc/core'

export type SkillKind = 'director' | 'image-reverse' | 'prompt'
export interface SkillMeta {
  name: string; description: string; source: 'builtin' | 'platform' | 'user'; label: string; metadata: Record<string, string>
  /** frontmatter license, or recognised from the skill's LICENSE file */
  license?: string
  /** what the canvas uses it for */
  kind?: SkillKind
  /** reference files that go to the model with SKILL.md */
  references: string[]
  /** the GitHub link it was imported from (import again to update) */
  sourceUrl?: string
  imported?: SkillMeta[]
  count?: number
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

export interface AssetMeta { id: string; mime: string; size: number; name: string; createdAt: string }

export type ConnTest = { status: 'ok'; message: string; models: string[] } | { status: 'error' | 'skipped'; message: string }

export interface PlanNode { key: string; type: string; label?: string; text?: string; params?: Record<string, unknown> }
export interface PlanEdge { from: string; fromPort: string; to: string; toPort: string }
export interface Plan { nodes: PlanNode[]; edges: PlanEdge[] }
export interface AssistantReply { reply: string; plan: Plan | null; warnings: string[] }
export interface AssistantRequest {
  profileId: string; message: string
  history: { role: 'user' | 'assistant'; content: string }[]
  canvas: { nodes: { id: string; type: string; label?: string; text?: string }[]; edges: { source: string; sourceHandle?: string; target: string; targetHandle?: string }[] }
}

export interface BackupInfo { name: string; size: number; createdAt: string }
export interface SystemInfo {
  version: string; edition?: ServerEdition; node?: string; platform?: string; maxParallel?: number
  ffmpeg: { ok: boolean; version?: string; h264: boolean; aac: boolean; error?: string }
  /** multi-user deployment (sign-in accounts) */
  accounts?: boolean
  /** bytes stored in this workspace, and the quota (accounts mode) */
  storage?: { used: number; quota?: number }
  /** automatic database backups */
  backups?: { count: number; latest?: string; keep: number; everyHours: number }
  /** the database was damaged at startup: what was restored */
  recovery?: { at: string; problem: string; restoredFrom?: string; keptAs?: string }
  /** commercial edition wallet & agent policy */
  billing?: { balance: number; totalRecharged: number; totalSpent: number; allowAgentAccess: boolean }
}

export interface WorkbenchItem {
  id: string
  kind: 'image' | 'video'
  mode: 'text' | 'refs' | 'first-last'
  status: 'running' | 'done' | 'error' | 'cancelled'
  prompt: string
  negativePrompt?: string
  profileId?: string
  profileName?: string
  params: Record<string, unknown>
  refs: {
    firstFrame?: { assetId: string; mime: string; name?: string }
    lastFrame?: { assetId: string; mime: string; name?: string }
    references?: { assetId: string; mime: string; name?: string }[]
  }
  outputs: { assetId: string; mime: string }[]
  error?: string
  cost?: { amount: number; currency: string } | null
  createdAt: string
  updatedAt: string
}

export interface CreditLedgerEntry {
  id: string
  userId: string
  delta: number
  balanceAfter: number
  kind: 'signup_bonus' | 'admin_adjust' | 'redeem_code' | 'run_hold' | 'run_refund' | 'payment_webhook'
  refId?: string
  note?: string
  createdAt: string
}

export interface WalletInfo {
  balance: number
  totalRecharged: number
  totalSpent: number
  ledger: CreditLedgerEntry[]
}

/** a kept state of a canvas (rc.21 版本记录) */
export type SnapshotReason = 'auto' | 'before-delete' | 'manual' | 'before-restore'
export interface SnapshotMeta { id: string; createdAt: string; reason: SnapshotReason; label?: string; nodes: number; edges: number }

export interface SavedPrompt { id: string; title: string; text: string; createdAt: string }

export interface ProjectSummary { id: string; name: string; createdAt: string; updatedAt: string; nodeCount?: number; cover?: { assetId: string; mime: string } }
export interface Project extends ProjectSummary { graph: ProjectGraph }

const TOKEN_KEY = 'hzc.token'
export const getToken = () => { try { return localStorage.getItem(TOKEN_KEY) ?? '' } catch { return '' } }
export const setToken = (t: string) => { try { localStorage.setItem(TOKEN_KEY, t) } catch { /* ignore */ } }

/** an API call that failed; `status` is 0 when the server could not be reached */
export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly data?: unknown) { super(message) }
}

/** this page, so changes it saved itself are not merged back in when they are announced */
export const CLIENT_ID = (() => { try { return crypto.randomUUID() } catch { return `c${Date.now().toString(36)}${Math.random().toString(36).slice(2)}` } })()

let booted = false
let leaving = false
export function markBooted() { booted = true }
function needLogin() {
  if (leaving) return
  leaving = true
  const here = location.pathname + location.search
  location.replace(booted ? `/login?next=${encodeURIComponent(here)}` : '/welcome')
}

async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {}
  if (body !== undefined) headers['content-type'] = 'application/json'
  const token = getToken()
  if (token) headers['x-hzc-token'] = token
  headers['x-hzc-client'] = CLIENT_ID
  let res: Response
  try {
    res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  } catch {
    throw new ApiError('连接不上服务（网络中断或服务未运行）', 0)
  }
  if (!res.ok) {
    let msg = res.statusText
    let login = false
    let data: unknown
    try { const j = (await res.json()) as { error?: string; login?: boolean }; data = j; msg = j.error ?? msg; login = !!j.login } catch { /* ignore */ }
    if (res.status === 401 && login) needLogin()
    throw new ApiError(`${res.status} ${msg}`, res.status, data)
  }
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T)
}

function authHeaders(): Record<string, string> {
  const t = getToken()
  return t ? { 'x-hzc-token': t } : {}
}

/** URL usable in <img>/<video>/<audio> (cannot send headers, so the token goes in ?t=). */
export function assetUrl(id: string) {
  const t = getToken()
  return `/api/assets/${encodeURIComponent(id)}${t ? `?t=${encodeURIComponent(t)}` : ''}`
}

export function packFileUrl(packId: string, relFile: string) {
  const clean = relFile.replace(/^files\//, '')
  const t = getToken()
  return `/api/packs/${encodeURIComponent(packId)}/files/${encodeURIComponent(clean)}${t ? `?t=${encodeURIComponent(t)}` : ''}`
}

export function packExportUrl(packId: string) {
  const t = getToken()
  return `/api/packs/${encodeURIComponent(packId)}/export${t ? `?t=${encodeURIComponent(t)}` : ''}`
}

/** Download link for a project bundle (.hzc); a plain link lets the browser stream it to disk. */
export function bundleUrl(projectId: string) {
  const t = getToken()
  return `/api/projects/${encodeURIComponent(projectId)}/bundle${t ? `?t=${encodeURIComponent(t)}` : ''}`
}

/** 诊断包 (rc.23): versions, checks, profiles without keys and recent jobs, for a problem report */
export function diagnosticsUrl() {
  const t = getToken()
  return `/api/diagnostics.zip${t ? `?t=${encodeURIComponent(t)}` : ''}`
}

/** 下载所选结果 (rc.23): a ZIP of these nodes' current results; `tags` keeps only results tagged so */
export function resultsZipUrl(projectId: string, nodeIds: string[], tags?: string[], check = false) {
  const q = new URLSearchParams()
  if (nodeIds.length) q.set('nodes', nodeIds.join(','))
  if (tags?.length) q.set('tags', tags.join(','))
  if (check) q.set('check', '1')
  const t = getToken()
  if (t) q.set('t', t)
  return `/api/projects/${encodeURIComponent(projectId)}/results.zip?${q}`
}

/** 设置 → Agent 接入 */
export interface AgentAccessState {
  mode: 'local' | 'account'
  enabled: boolean
  token?: string
  localFiles?: boolean
  createdAt?: string
  lastUsed?: string
  desktop?: { exe: string; bridge: string; kind: string }
}

export interface BundleImport { project: Project; assets: number; missing: number; results: number }

async function importSkillZip(file: Blob, kind?: SkillKind): Promise<SkillMeta> {
  const res = await fetch(`/api/skills/import-zip${kind ? `?kind=${kind}` : ''}`, { method: 'POST', headers: { 'content-type': 'application/zip', ...authHeaders() }, body: file })
  if (!res.ok) {
    let msg = res.statusText
    try { msg = ((await res.json()) as { error?: string }).error ?? msg } catch { /* ignore */ }
    throw new Error(msg)
  }
  return res.json()
}

async function importBundle(file: File): Promise<BundleImport> {
  const res = await fetch('/api/projects/import', { method: 'POST', headers: { 'content-type': 'application/zip', ...authHeaders() }, body: file })
  if (!res.ok) {
    let msg = res.statusText
    try { msg = ((await res.json()) as { error?: string }).error ?? msg } catch { /* ignore */ }
    throw new Error(msg)
  }
  return res.json()
}

async function importPackFile(file: File): Promise<AssetPackDetail> {
  const isJson = file.name.toLowerCase().endsWith('.json') || file.type === 'application/json'
  const res = await fetch('/api/packs/import', {
    method: 'POST',
    headers: { 'content-type': isJson ? 'application/json' : 'application/zip', ...authHeaders() },
    body: file,
  })
  if (!res.ok) {
    let msg = res.statusText
    try { msg = ((await res.json()) as { error?: string }).error ?? msg } catch { /* ignore */ }
    throw new Error(msg)
  }
  return res.json()
}

async function exportWorkspacePack(input: {
  name: string
  description?: string
  author?: string
  license?: string
  tags?: string[]
  projectId?: string
  subjectNodeIds?: string[]
  assetIds?: string[]
  promptIds?: string[]
}): Promise<{ blob: Blob; filename: string }> {
  const res = await fetch('/api/packs/export', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...authHeaders() },
    body: JSON.stringify(input),
  })
  if (!res.ok) {
    let msg = res.statusText
    try { msg = ((await res.json()) as { error?: string }).error ?? msg } catch { /* ignore */ }
    throw new Error(msg)
  }
  const rawName = res.headers.get('x-hzc-pack-filename')
  const filename = rawName ? decodeURIComponent(rawName) : `${input.name || 'pack'}.hzpack`
  return { blob: await res.blob(), filename }
}

/** the SKILL.md that teaches an agent to use the canvas tools (rc.20) */
async function agentSkill(): Promise<string> {
  const res = await fetch('/api/agent/skill', { headers: authHeaders() })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.text()
}

async function downloadAgentPluginZip(): Promise<Blob> {
  const res = await fetch('/api/agent-access/plugin.zip', { headers: authHeaders() })
  if (!res.ok) {
    let msg = res.statusText
    try { msg = ((await res.json()) as { error?: string }).error ?? msg } catch { /* ignore */ }
    throw new Error(msg)
  }
  return res.blob()
}

async function importPluginFile(file: File): Promise<{ plugin: PluginSummary; plugins: PluginSummary[]; count: number }> {
  const isZip = file.name.toLowerCase().endsWith('.zip') || file.type.includes('zip')
  const res = await fetch('/api/plugins/import', {
    method: 'POST',
    headers: {
      'content-type': isZip ? 'application/zip' : 'application/json',
      'x-file-name': encodeURIComponent(file.name),
      ...authHeaders(),
    },
    body: file,
  })
  if (!res.ok) {
    let msg = res.statusText
    try { msg = ((await res.json()) as { error?: string }).error ?? msg } catch { /* ignore */ }
    throw new Error(msg)
  }
  return res.json()
}

/** the text of a dropped Word file (rc.23); .txt / .md / .csv are read in the page */
async function docxText(file: File): Promise<string> {
  const res = await fetch('/api/documents/docx-text', {
    method: 'POST',
    headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', ...authHeaders() },
    body: file,
  })
  const body = await res.json().catch(() => ({})) as { text?: string; error?: string }
  if (!res.ok || typeof body.text !== 'string') throw new Error(body.error ?? res.statusText)
  return body.text
}

async function uploadAsset(file: File): Promise<{ id: string; mime: string; size: number }> {
  const res = await fetch('/api/assets', {
    method: 'POST',
    headers: { 'content-type': file.type || 'application/octet-stream', 'x-file-name': encodeURIComponent(file.name), ...authHeaders() },
    body: file,
  })
  if (!res.ok) {
    let msg = res.statusText
    try { msg = ((await res.json()) as { error?: string }).error ?? msg } catch { /* ignore */ }
    throw new Error(msg)
  }
  return res.json()
}

async function streamRun(runId: string, onEvent: (e: RunEvent) => void, signal?: AbortSignal) {
  return readSse(`/api/runs/${encodeURIComponent(runId)}/events`, onEvent, signal)
}

export interface AgentChange { id: string; client: string; summary: string; nodeIds: string[] }

export type ChangeEvent =
  | { kind: 'project'; projectId: string; rev: string; source?: string; change?: AgentChange }
  | { kind: 'run'; projectId: string; runId: string; source?: string }
  | { kind: 'outputs'; projectId: string; nodeIds: string[] }
  | { kind: 'projects' }
  | { kind: 'workbench'; itemId: string }
  | { kind: 'packs' }
  | { kind: 'plugins' }
async function streamChanges(onEvent: (e: ChangeEvent) => void, signal?: AbortSignal) {
  return readSse('/api/events', onEvent, signal)
}

async function readSse<T>(url: string, onEvent: (e: T) => void, signal?: AbortSignal) {
  const res = await fetch(url, { headers: authHeaders(), signal })
  if (!res.ok || !res.body) throw new Error(`事件流连接失败：${res.status}`)
  const reader = res.body.getReader()
  const dec = new TextDecoder()
  let buf = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buf += dec.decode(value, { stream: true })
    let i: number
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i)
      buf = buf.slice(i + 2)
      const line = block.split('\n').find((l) => l.startsWith('data: '))
      if (line) onEvent(JSON.parse(line.slice(6)) as T)
    }
  }
}

export const api = {
  health: () => req<{ ok: boolean; version: string; edition?: ServerEdition; accounts?: boolean }>('GET', '/api/health'),
  deleteAsset: (id: string) => req<void>('DELETE', `/api/assets/${encodeURIComponent(id)}`),
  listProfiles: () => req<ModelProfilePublic[]>('GET', '/api/profiles'),
  createProfile: (p: ModelProfileInput) => req<ModelProfilePublic>('POST', '/api/profiles', p),
  updateProfile: (id: string, p: ModelProfileInput) => req<ModelProfilePublic>('PUT', `/api/profiles/${id}`, p),
  deleteProfile: (id: string) => req<void>('DELETE', `/api/profiles/${id}`),
  listPrompts: () => req<SavedPrompt[]>('GET', '/api/prompts'),
  savePrompt: (text: string, title?: string) => req<SavedPrompt>('POST', '/api/prompts', { text, title }),
  deletePrompt: (id: string) => req<void>('DELETE', `/api/prompts/${id}`),
  assistant: (b: AssistantRequest) => req<AssistantReply>('POST', '/api/assistant', b),
  testProfile: (b: { adapter: string; endpoint: string; apiKey?: string; profileId?: string; pluginId?: string }) => req<ConnTest>('POST', '/api/profiles/test', b),
  listProjects: () => req<ProjectSummary[]>('GET', '/api/projects'),
  getProject: (id: string) => req<Project>('GET', `/api/projects/${id}`),
  createProject: (name: string, graph?: ProjectGraph) => req<Project>('POST', '/api/projects', { name, graph }),
  saveProject: (id: string, patch: { name?: string; graph?: ProjectGraph; baseRev?: string }) => req<Project>('PUT', `/api/projects/${id}`, patch),
  deleteProject: (id: string) => req<void>('DELETE', `/api/projects/${id}`),
  duplicateProject: (id: string, name?: string) => req<Project>('POST', `/api/projects/${id}/duplicate`, { name }),
  listHistory: (id: string) => req<SnapshotMeta[]>('GET', `/api/projects/${encodeURIComponent(id)}/history`),
  getHistory: (id: string, sid: string) => req<SnapshotMeta & { graph: ProjectGraph }>('GET', `/api/projects/${encodeURIComponent(id)}/history/${encodeURIComponent(sid)}`),
  snapshotNow: (id: string, label?: string) => req<SnapshotMeta>('POST', `/api/projects/${encodeURIComponent(id)}/history`, { label }),
  restoreHistory: (id: string, sid: string) => req<{ rev: string; backupId: string; restored: { id: string; createdAt: string } }>('POST', `/api/projects/${encodeURIComponent(id)}/history/${encodeURIComponent(sid)}/restore`),
  uploadAsset,
  docxText,
  agentSkill,
  downloadAgentPluginZip,
  assetFrame: (id: string, at: number | 'last') => req<{ id: string; mime: string; size: number }>('POST', `/api/assets/${encodeURIComponent(id)}/frame`, { at }),
  saveStoryboard: (projectId: string, nodeId: string, sb: { title?: string; shots: unknown[] }) =>
    req<{ outputs: NodeOutputs; finishedAt: string; versions: number }>('PUT', `/api/projects/${encodeURIComponent(projectId)}/nodes/${encodeURIComponent(nodeId)}/storyboard`, sb),
  pickResult: (projectId: string, nodeId: string, index: number) =>
    req<{ outputs: NodeOutputs; finishedAt: string; versions: number }>('POST', `/api/projects/${encodeURIComponent(projectId)}/nodes/${encodeURIComponent(nodeId)}/pick`, { index }),
  optimizePrompt: (body: { profileId: string; prompt: string; target: { profileId?: string; kind: 'image' | 'video' }; fromImage?: boolean; imageIds?: string[]; lang?: OptimizeLang; skill?: string }) =>
    req<{ prompt: string; family: string; familyLabel: string; skill?: string }>('POST', '/api/prompt/optimize', body),
  importBundle,
  run: (projectId: string, body: { nodeIds?: string[]; force?: boolean }) => req<{ runId: string }>('POST', `/api/projects/${projectId}/run`, body),
  splitShots: (projectId: string, nodeId: string, opts: { threshold?: number; maxShots?: number; clips?: boolean; audio?: boolean } = {}) =>
    req<{ shots: number; clips: number; audio: boolean; duration: number; warnings: string[]; added: string[]; rev: string }>('POST', `/api/projects/${projectId}/split-shots`, { nodeId, ...opts }),
  importDrama: (projectId: string, files: string[], protocol?: 'seedance' | 'h3') =>
    req<{ counts: { subjects: number; segments: number; cuts: number; groups: number; skippedSegments: number }; warnings: string[]; protocol: string; files: string[]; rev: string }>('POST', `/api/projects/${projectId}/import-drama`, { files, protocol }),
  activeRun: (projectId: string) => req<{ runId: string | null }>('GET', `/api/projects/${projectId}/run`),
  listAssets: (kind?: 'image' | 'video' | 'audio') => req<AssetMeta[]>('GET', `/api/assets${kind ? `?kind=${kind}` : ''}`),
  system: (refresh = false) => req<SystemInfo>('GET', `/api/system${refresh ? '?refresh=1' : ''}`),
  backups: () => req<BackupInfo[]>('GET', '/api/backups'),
  backupNow: () => req<BackupInfo>('POST', '/api/backups'),
  listSkills: () => req<SkillMeta[]>('GET', '/api/skills'),
  importSkill: (content: string, kind?: SkillKind) => req<SkillMeta>('POST', '/api/skills', { content, kind }),
  importSkillUrl: (url: string, kind?: SkillKind) => req<SkillMeta>('POST', '/api/skills/import-url', { url, kind }),
  importSkillZip,
  setSkillKind: (name: string, kind: SkillKind) => req<SkillMeta>('PUT', `/api/skills/${encodeURIComponent(name)}/kind`, { kind }),
  deleteSkill: (name: string) => req<void>('DELETE', `/api/skills/${encodeURIComponent(name)}`),
  discoverLocalSkills: () => req<{ available: boolean; skills: DiscoveredLocalSkill[] }>('GET', '/api/skills/discover-local'),
  importLocalSkill: (dir: string, kind?: SkillKind) => req<SkillMeta>('POST', '/api/skills/import-local', { dir, kind }),
  estimate: (projectId: string, body: { nodeIds?: string[]; force?: boolean }) => req<Estimate>('POST', `/api/projects/${projectId}/estimate`, body),
  cancelRun: (runId: string) => req<{ ok: boolean }>('POST', `/api/runs/${runId}/cancel`),
  streamRun,
  streamChanges,
  agentAccess: () => req<AgentAccessState>('GET', '/api/agent-access'),
  setAgentAccess: (action: 'enable' | 'rotate') => req<AgentAccessState>('POST', '/api/agent-access', { action }),
  disableAgentAccess: () => req<void>('DELETE', '/api/agent-access'),
  outputs: (projectId: string) => req<{ nodeId: string; outputs: NodeOutputs; finishedAt: string; versions: number }[]>('GET', `/api/projects/${projectId}/outputs`),
  resultTags: (projectId: string, nodeId: string) => req<{ tags: Record<string, ResultTag> }>('GET', `/api/projects/${projectId}/nodes/${encodeURIComponent(nodeId)}/tags`),
  setResultTag: (projectId: string, nodeId: string, key: string, tag: ResultTag | null) =>
    req<{ tags: Record<string, ResultTag> }>('PUT', `/api/projects/${projectId}/nodes/${encodeURIComponent(nodeId)}/tags`, { key, tag }),
  agentChanges: (projectId: string) => req<{ changes: (AgentChange & { createdAt: string; tool: string; undone: boolean })[] }>('GET', `/api/projects/${projectId}/agent-changes`),
  undoAgentChange: (projectId: string, changeId: string) =>
    req<{ rev: string; restored: number; kept: number; client: string }>('POST', `/api/projects/${projectId}/agent-changes/${encodeURIComponent(changeId)}/undo`),
  listVersions: (projectId: string, nodeId: string) => req<NodeVersion[]>('GET', `/api/projects/${projectId}/nodes/${encodeURIComponent(nodeId)}/versions`),
  useVersion: (projectId: string, nodeId: string, seq: number) => req<{ outputs: NodeOutputs; finishedAt: string; versions: number }>('POST', `/api/projects/${projectId}/nodes/${encodeURIComponent(nodeId)}/versions/${seq}/use`),

  // ---- asset packs (.hzpack)
  listPacks: () => req<{ packs: AssetPackSummary[]; canManage: boolean }>('GET', '/api/packs'),
  getPack: (id: string) => req<AssetPackDetail>('GET', `/api/packs/${encodeURIComponent(id)}`),
  importPackFile,
  exportWorkspacePack,
  installPack: (id: string, body: { projectId?: string; itemKind?: 'all' | 'subject' | 'asset' | 'prompt'; itemId?: string; at?: { x: number; y: number } } = {}) =>
    req<{
      packId: string
      installedAssets: { assetId: string; mime: string; name: string }[]
      installedPrompts: number
      addedNodeIds: string[]
      subject?: { name: string; handle?: string; kind: string; description: string; images: SubjectImage[] }
      promptText?: string
      rev?: string
    }>('POST', `/api/packs/${encodeURIComponent(id)}/install`, body),
  deletePack: (id: string) => req<void>('DELETE', `/api/packs/${encodeURIComponent(id)}`),

  // ---- provider protocol & ComfyUI workflow plugins
  listPlugins: () => req<{ plugins: PluginSummary[]; canManage: boolean }>('GET', '/api/plugins'),
  getPlugin: (id: string) => req<HzcPluginManifest & { source: PluginSource }>('GET', `/api/plugins/${encodeURIComponent(id)}`),
  importPluginFile,
  importPluginUrl: (url: string) => req<{ plugin: PluginSummary; plugins: PluginSummary[]; count: number }>('POST', '/api/plugins/import-url', { url }),
  createProfileFromPlugin: (id: string, body: { name?: string; endpoint?: string; model?: string; apiKey?: string } = {}) =>
    req<ModelProfilePublic>('POST', `/api/plugins/${encodeURIComponent(id)}/create-profile`, body),
  deletePlugin: (id: string) => req<void>('DELETE', `/api/plugins/${encodeURIComponent(id)}`),

  // ---- standalone image / video creation workbenches
  listWorkbenchItems: (kind?: 'image' | 'video', limit = 60) =>
    req<{ items: WorkbenchItem[] }>('GET', `/api/workbench/items?limit=${limit}${kind ? `&kind=${kind}` : ''}`),
  getWorkbenchItem: (id: string) => req<WorkbenchItem>('GET', `/api/workbench/items/${encodeURIComponent(id)}`),
  generateWorkbench: (body: {
    kind: 'image' | 'video'
    mode?: 'text' | 'refs' | 'first-last'
    profileId: string
    prompt: string
    negativePrompt?: string
    params?: Record<string, unknown>
    firstFrameAssetId?: string
    lastFrameAssetId?: string
    referenceAssetIds?: string[]
    projectId?: string
  }) => req<{ item: WorkbenchItem }>('POST', '/api/workbench/generate', body),
  cancelWorkbenchItem: (id: string) => req<{ ok: boolean }>('POST', `/api/workbench/items/${encodeURIComponent(id)}/cancel`),
  deleteWorkbenchItem: (id: string) => req<void>('DELETE', `/api/workbench/items/${encodeURIComponent(id)}`),
  workbenchToCanvas: (id: string, body: { projectId?: string; newProjectName?: string; at?: { x: number; y: number } } = {}) =>
    req<{ projectId: string; projectName: string; rev: string; generatorNodeId: string; outputNodeIds: string[]; addedNodeIds: string[] }>(
      'POST',
      `/api/workbench/items/${encodeURIComponent(id)}/to-canvas`,
      body,
    ),

  // ---- commercial edition wallet & redeem codes
  wallet: () => req<WalletInfo>('GET', '/api/billing/wallet'),
  redeemCode: (code: string) => req<{ creditsAdded: number; balance: number }>('POST', '/api/billing/redeem', { code }),
}

// ---- accounts (multi-user deployments)
export interface Me { id?: string; email: string; createdAt: string; isAdmin?: boolean; credits?: number; edition?: ServerEdition }
export type SignupMode = 'open' | 'invite' | 'closed'
export interface AuthConfig { accounts: boolean; signup: boolean; signupMode?: SignupMode; passwordReset?: boolean; passwordMin: number }

async function authReq<T>(method: string, url: string, body?: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetch(url, { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  } catch {
    throw new ApiError('连接不上服务，请检查网络', 0)
  }
  if (!res.ok) {
    let msg = res.statusText
    try { msg = ((await res.json()) as { error?: string }).error ?? msg } catch { /* ignore */ }
    throw new ApiError(msg, res.status)
  }
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T)
}
export const auth = {
  config: () => authReq<AuthConfig>('GET', '/api/auth/config'),
  me: () => authReq<Me>('GET', '/api/auth/me'),
  signup: (email: string, password: string, invite?: string) => authReq<Me>('POST', '/api/auth/signup', { email, password, ...(invite ? { invite } : {}) }),
  forgot: (email: string) => authReq<{ ok: boolean }>('POST', '/api/auth/forgot', { email }),
  reset: (token: string, password: string) => authReq<Me>('POST', '/api/auth/reset', { token, password }),
  login: (email: string, password: string) => authReq<Me>('POST', '/api/auth/login', { email, password }),
  logout: () => authReq<void>('POST', '/api/auth/logout'),
  logoutOthers: () => authReq<void>('POST', '/api/auth/logout-others'),
  changePassword: (current: string, next: string) => authReq<void>('POST', '/api/auth/password', { current, next }),
  deleteAccount: (password: string) => authReq<void>('POST', '/api/auth/delete-account', { password }),
}

// ---- admin console (open accounts mode + commercial enterprise mode)
export interface AdminOverview { users: number; admins: number; disabled: number; active7d: number; signups7d: number; bytes: number; runs: number; signupMode: SignupMode; defaultQuotaMb?: number; openWorkspaces: number }
export interface CommercialAdminOverview extends AdminOverview {
  edition: 'commercial'
  models: number
  enabledModels: number
  activeRedeemCodes: number
  totalBalanceCredits: number
  totalRechargedCredits: number
  totalSpentCredits: number
  signupBonusCredits: number
  allowAgentAccess: boolean
  presetPacks: number
  presetPlugins?: number
  presetSkills: number
  paymentWebhookConfigured: boolean
}
export interface PlatformModelAdmin {
  id: string
  name: string
  kind: ModelKind
  adapter: AdapterId
  endpoint: string
  model: string
  defaults: Record<string, unknown>
  billingMode?: 'per_call' | 'per_token'
  creditCost: number
  inputCreditPerM?: number
  outputCreditPerM?: number
  enabled: boolean
  hasKey: boolean
  createdAt: string
  updatedAt: string
}
export interface RedeemCodeItem {
  id: string
  label: string
  credits: number
  maxUses: number
  uses: number
  note?: string
  createdAt: string
  expiresAt: string
  revoked: boolean
  active: boolean
}
export interface AdminUser { id: string; email: string; createdAt: string; lastLogin?: string; disabled: boolean; isAdmin: boolean; quotaMb: number | null; effectiveQuotaMb: number | null; usage: { bytes: number; runs: number; lastRun?: string } }
export interface AdminInvite { id: string; label: string; note?: string; createdAt: string; expiresAt: string; maxUses: number; uses: number; revoked: boolean; active: boolean }

async function adminUploadBinary<T>(url: string, file: File | Blob, contentType: string): Promise<T> {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': contentType }, body: file })
  if (!res.ok) {
    let msg = res.statusText
    try { msg = ((await res.json()) as { error?: string }).error ?? msg } catch { /* ignore */ }
    throw new ApiError(msg, res.status)
  }
  return res.json() as Promise<T>
}

export const admin = {
  overview: () => authReq<AdminOverview>('GET', '/api/admin/overview'),
  users: (q = '', offset = 0) => authReq<{ users: AdminUser[]; total: number }>('GET', `/api/admin/users?q=${encodeURIComponent(q)}&offset=${offset}&limit=100`),
  setDisabled: (id: string, disabled: boolean) => authReq<{ ok: boolean }>('POST', `/api/admin/users/${id}/disable`, { disabled }),
  setAdmin: (id: string, isAdmin: boolean) => authReq<{ ok: boolean }>('POST', `/api/admin/users/${id}/admin`, { admin: isAdmin }),
  resetPassword: (id: string) => authReq<{ password: string }>('POST', `/api/admin/users/${id}/reset-password`),
  setQuota: (id: string, mb: number | null) => authReq<{ ok: boolean }>('PUT', `/api/admin/users/${id}/quota`, { mb }),
  remove: (id: string) => authReq<void>('DELETE', `/api/admin/users/${id}`),
  invites: () => authReq<AdminInvite[]>('GET', '/api/admin/invites'),
  createInvite: (o: { maxUses: number; days: number; note?: string }) => authReq<{ invite: AdminInvite; code: string; link: string }>('POST', '/api/admin/invites', o),
  revokeInvite: (id: string) => authReq<void>('DELETE', `/api/admin/invites/${id}`),
  setSignupMode: (signupMode: SignupMode) => authReq<{ signupMode: SignupMode }>('PUT', '/api/admin/settings', { signupMode }),

  // Commercial enterprise admin endpoints
  commercialOverview: () => authReq<CommercialAdminOverview>('GET', '/api/admin/commercial/overview'),
  setCommercialSettings: (b: { signupBonusCredits?: number; allowAgentAccess?: boolean }) =>
    authReq<{ signupBonusCredits: number; allowAgentAccess: boolean }>('PUT', '/api/admin/commercial/settings', b),
  models: () => authReq<{ models: PlatformModelAdmin[] }>('GET', '/api/admin/models'),
  createModel: (b: Record<string, unknown>) => authReq<PlatformModelAdmin>('POST', '/api/admin/models', b),
  importModels: (models: unknown[]) => authReq<{ imported: number; models: PlatformModelAdmin[] }>('POST', '/api/admin/models/import', { models }),
  updateModel: (id: string, b: Record<string, unknown>) => authReq<PlatformModelAdmin>('PUT', `/api/admin/models/${encodeURIComponent(id)}`, b),
  testModel: (b: { adapter: string; endpoint: string; apiKey?: string; modelId?: string; pluginId?: string }) => authReq<ConnTest>('POST', '/api/admin/models/test', b),
  deleteModel: (id: string) => authReq<void>('DELETE', `/api/admin/models/${encodeURIComponent(id)}`),
  wallets: (userIds: string[]) => authReq<{ balances: Record<string, number> }>('GET', `/api/admin/wallets?userIds=${encodeURIComponent(userIds.join(','))}`),
  userWallet: (id: string) => authReq<WalletInfo>('GET', `/api/admin/users/${encodeURIComponent(id)}/wallet`),
  adjustUserCredits: (id: string, delta: number, note?: string) => authReq<{ balance: number; entry: CreditLedgerEntry }>('POST', `/api/admin/users/${encodeURIComponent(id)}/credits`, { delta, note }),
  redeemCodes: () => authReq<{ codes: RedeemCodeItem[] }>('GET', '/api/admin/redeem-codes'),
  createRedeemCodes: (b: { count?: number; credits: number; maxUses?: number; days?: number; note?: string }) =>
    authReq<{ codes: string[]; items: RedeemCodeItem[] }>('POST', '/api/admin/redeem-codes', b),
  revokeRedeemCode: (id: string) => authReq<void>('DELETE', `/api/admin/redeem-codes/${encodeURIComponent(id)}`),
  packs: () => authReq<{ packs: AssetPackSummary[] }>('GET', '/api/admin/packs'),
  uploadPack: (file: File) =>
    adminUploadBinary<AssetPackDetail>(
      '/api/admin/packs',
      file,
      file.name.toLowerCase().endsWith('.json') ? 'application/json' : 'application/zip',
    ),
  deletePack: (id: string) => authReq<void>('DELETE', `/api/admin/packs/${encodeURIComponent(id)}`),
  plugins: () => authReq<{ plugins: PluginSummary[] }>('GET', '/api/admin/plugins'),
  uploadPlugin: (file: File) => {
    const isZip = file.name.toLowerCase().endsWith('.zip') || file.type.includes('zip')
    return fetch('/api/admin/plugins', {
      method: 'POST',
      headers: {
        'content-type': isZip ? 'application/zip' : 'application/json',
        'x-file-name': encodeURIComponent(file.name),
      },
      body: file,
    }).then(async (res) => {
      if (!res.ok) {
        let msg = res.statusText
        try { msg = ((await res.json()) as { error?: string }).error ?? msg } catch { /* ignore */ }
        throw new ApiError(msg, res.status)
      }
      return res.json() as Promise<{ plugin: PluginSummary; plugins: PluginSummary[]; count: number }>
    })
  },
  importPluginUrl: (url: string) => authReq<{ plugin: PluginSummary; plugins: PluginSummary[]; count: number }>('POST', '/api/admin/plugins/import-url', { url }),
  createModelFromPlugin: (id: string, body: { name?: string; endpoint?: string; model?: string; apiKey?: string; creditCost?: number } = {}) =>
    authReq<PlatformModelAdmin>('POST', `/api/admin/plugins/${encodeURIComponent(id)}/create-model`, body),
  deletePlugin: (id: string) => authReq<void>('DELETE', `/api/admin/plugins/${encodeURIComponent(id)}`),
  skills: () => authReq<{ skills: SkillMeta[] }>('GET', '/api/admin/skills'),
  importSkill: (content: string, kind?: SkillKind) => authReq<SkillMeta>('POST', '/api/admin/skills', { content, kind }),
  importSkillUrl: (url: string, kind?: SkillKind) => authReq<SkillMeta>('POST', '/api/admin/skills/import-url', { url, kind }),
  importSkillZip: (file: Blob, kind?: SkillKind) => adminUploadBinary<SkillMeta>(`/api/admin/skills/import-zip${kind ? `?kind=${kind}` : ''}`, file, 'application/zip'),
  setSkillKind: (name: string, kind: SkillKind) => authReq<SkillMeta>('PUT', `/api/admin/skills/${encodeURIComponent(name)}/kind`, { kind }),
  deleteSkill: (name: string) => authReq<void>('DELETE', `/api/admin/skills/${encodeURIComponent(name)}`),
}
