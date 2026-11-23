import { createRequire } from 'node:module'
import type { DatabaseSync as DatabaseSyncType } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { ModelProfile, ModelProfileInput, ProjectGraph, ResultTag } from '@hzc/core'
import { BUILTIN_GATEWAYS, BUILTIN_MODEL_CATALOG, CREDITS_PER_CNY, EMPTY_GRAPH, isPreferredTextModel, isResultTag, OFFICIAL_PRICE_MULTIPLIER, roundCredits } from '@hzc/core'
import { SecretError, type SecretBox } from './secrets'

/** first image (or video) value anywhere in a node's outputs */
function mediaIn(outputs: Record<string, { type?: string; assetId?: string; mime?: string }[]>, kind: 'image' | 'video') {
  for (const vals of Object.values(outputs ?? {})) for (const v of vals ?? []) if (v?.type === kind && v.assetId && v.mime) return { assetId: v.assetId, mime: v.mime }
  return undefined
}

/** generations kept per node (result versions) */
export const MAX_VERSIONS = 30
/** cached batch entries kept per node */
export const MAX_BATCH_KEPT = 500
/** agent changes kept per canvas (for 撤销) */
export const MAX_AGENT_CHANGES = 30

// Loaded at runtime via require so bundlers (tsup/esbuild) cannot strip the `node:` prefix,
// which would turn the import into the non-existent "sqlite" package.
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite')

export interface ProjectRow {
  id: string
  name: string
  graph: ProjectGraph
  createdAt: string
  updatedAt: string
}

/** why a canvas version was kept */
export type SnapshotReason = 'auto' | 'before-delete' | 'manual' | 'before-restore'
export interface SnapshotMeta { id: string; createdAt: string; reason: SnapshotReason; label?: string; nodes: number; edges: number }
/** at most one automatic version per canvas this often */
export const SNAPSHOT_EVERY_MS = 5 * 60_000
/** removing this many nodes in one save keeps a version first, whenever */
export const SNAPSHOT_BIG_DELETE = 5
export const SNAPSHOT_KEEP = 30
export const SNAPSHOT_KEEP_MANUAL = 20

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

function toWorkbenchItem(r: Record<string, unknown>): WorkbenchItem {
  return {
    id: String(r.id),
    kind: r.kind === 'video' ? 'video' : 'image',
    mode: r.mode === 'first-last' ? 'first-last' : r.mode === 'refs' ? 'refs' : 'text',
    status: (['running', 'done', 'error', 'cancelled'].includes(String(r.status)) ? r.status : 'error') as WorkbenchItem['status'],
    prompt: String(r.prompt ?? ''),
    negativePrompt: r.negative_prompt ? String(r.negative_prompt) : undefined,
    profileId: r.profile_id ? String(r.profile_id) : undefined,
    profileName: r.profile_name ? String(r.profile_name) : undefined,
    params: JSON.parse(String(r.params ?? '{}')) as Record<string, unknown>,
    refs: JSON.parse(String(r.refs ?? '{}')) as WorkbenchItem['refs'],
    outputs: JSON.parse(String(r.outputs ?? '[]')) as WorkbenchItem['outputs'],
    error: r.error ? String(r.error) : undefined,
    cost: r.cost ? (JSON.parse(String(r.cost)) as { amount: number; currency: string }) : null,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  }
}

export interface JobRow {
  id: string
  projectId: string
  nodeId: string
  cacheKey: string
  adapter: string
  remoteId: string
  pollUrl?: string
  resultUrl?: string
  cancelUrl?: string
  /** consumed: a finished job whose results were downloaded (or handed out once for a retry) */
  status: 'submitted' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'consumed'
  error?: string
  createdAt: string
  updatedAt: string
}

function toJob(r: Record<string, unknown>): JobRow {
  return {
    id: r.id as string, projectId: r.project_id as string, nodeId: r.node_id as string, cacheKey: r.cache_key as string,
    adapter: r.adapter as string, remoteId: r.remote_id as string, pollUrl: (r.poll_url as string) ?? undefined,
    resultUrl: (r.result_url as string) ?? undefined, cancelUrl: (r.cancel_url as string) ?? undefined,
    status: r.status as JobRow['status'], error: (r.error as string) ?? undefined, createdAt: r.created_at as string, updatedAt: r.updated_at as string,
  }
}

export class Store {
  private db: DatabaseSyncType

  constructor(readonly file: string, private secrets: SecretBox) {
    const path = file
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
    this.db = new DatabaseSync(path)
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS profiles (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, adapter TEXT NOT NULL,
        endpoint TEXT NOT NULL, model TEXT NOT NULL, defaults TEXT NOT NULL,
        secret TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, graph TEXT NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS assets (
        id TEXT PRIMARY KEY, sha256 TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL,
        name TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, node_id TEXT NOT NULL, cache_key TEXT NOT NULL,
        adapter TEXT NOT NULL, remote_id TEXT NOT NULL, poll_url TEXT, result_url TEXT, cancel_url TEXT,
        status TEXT NOT NULL, error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS jobs_lookup ON jobs (project_id, node_id, cache_key, status);
      CREATE TABLE IF NOT EXISTS node_outputs (
        project_id TEXT NOT NULL, node_id TEXT NOT NULL, cache_key TEXT NOT NULL,
        outputs TEXT NOT NULL, finished_at TEXT NOT NULL,
        PRIMARY KEY (project_id, node_id)
      );
      CREATE TABLE IF NOT EXISTS prompts (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, text TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS project_snapshots (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, created_at TEXT NOT NULL, reason TEXT NOT NULL,
        label TEXT, nodes INTEGER NOT NULL, edges INTEGER NOT NULL, graph TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS project_snapshots_by_project ON project_snapshots (project_id, created_at);
      CREATE TABLE IF NOT EXISTS node_versions (
        project_id TEXT NOT NULL, node_id TEXT NOT NULL, seq INTEGER NOT NULL, cache_key TEXT NOT NULL,
        outputs TEXT NOT NULL, finished_at TEXT NOT NULL,
        PRIMARY KEY (project_id, node_id, seq)
      );
      CREATE TABLE IF NOT EXISTS batch_outputs (
        project_id TEXT NOT NULL, node_id TEXT NOT NULL, cache_key TEXT NOT NULL,
        outputs TEXT NOT NULL, finished_at TEXT NOT NULL,
        PRIMARY KEY (project_id, node_id, cache_key)
      );
      CREATE TABLE IF NOT EXISTS agent_changes (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, created_at TEXT NOT NULL, client TEXT NOT NULL, tool TEXT NOT NULL,
        summary TEXT NOT NULL, nodes TEXT NOT NULL, before TEXT NOT NULL, after TEXT NOT NULL, undone_at TEXT
      );
      CREATE INDEX IF NOT EXISTS agent_changes_by_project ON agent_changes (project_id, created_at);
      CREATE TABLE IF NOT EXISTS result_tags (
        project_id TEXT NOT NULL, node_id TEXT NOT NULL, result_key TEXT NOT NULL, tag TEXT NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY (project_id, node_id, result_key)
      );
      CREATE TABLE IF NOT EXISTS workbench_items (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, mode TEXT NOT NULL, status TEXT NOT NULL,
        prompt TEXT NOT NULL, negative_prompt TEXT, profile_id TEXT, profile_name TEXT,
        params TEXT NOT NULL, refs TEXT NOT NULL, outputs TEXT NOT NULL, error TEXT, cost TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS workbench_items_created ON workbench_items (created_at DESC);
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY, value TEXT NOT NULL
      );
      SELECT 1 WHERE (1 = 1
      );
    `)
    // migrations for databases created by earlier betas
    const cols = (this.db.prepare('PRAGMA table_info(profiles)').all() as { name: string }[]).map((c) => c.name)
    if (!cols.includes('cost')) this.db.exec('ALTER TABLE profiles ADD COLUMN cost TEXT')
    const jobCols = (this.db.prepare('PRAGMA table_info(jobs)').all() as { name: string }[]).map((c) => c.name)
    if (!jobCols.includes('output')) this.db.exec('ALTER TABLE jobs ADD COLUMN output TEXT')
  }

  // ---------- provider jobs (long-running remote generations; survive restarts, never double-submitted)
  findActiveJob(projectId: string, nodeId: string, cacheKey: string): JobRow | undefined {
    const r = this.db.prepare(
      "SELECT * FROM jobs WHERE project_id = ? AND node_id = ? AND cache_key = ? AND status IN ('submitted','running') ORDER BY created_at DESC LIMIT 1",
    ).get(projectId, nodeId, cacheKey)
    return r ? toJob(r) : undefined
  }

  insertJob(j: Omit<JobRow, 'createdAt' | 'updatedAt' | 'error'>) {
    const now = new Date().toISOString()
    this.db.prepare('INSERT INTO jobs (id, project_id, node_id, cache_key, adapter, remote_id, poll_url, result_url, cancel_url, status, error, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
      j.id, j.projectId, j.nodeId, j.cacheKey, j.adapter, j.remoteId, j.pollUrl ?? null, j.resultUrl ?? null, j.cancelUrl ?? null, j.status, null, now, now,
    )
  }

  updateJob(id: string, patch: { status: JobRow['status']; error?: string; output?: unknown }) {
    if (patch.output !== undefined) this.db.prepare('UPDATE jobs SET output = ? WHERE id = ?').run(JSON.stringify(patch.output), id)
    this.db.prepare('UPDATE jobs SET status = ?, error = ?, updated_at = ? WHERE id = ?').run(patch.status, patch.error ?? null, new Date().toISOString(), id)
  }

  /**
   * A job that finished (and was paid for) but whose results were never downloaded — the download
   * failed or the app stopped. Handed out once, so a retry uses it instead of generating again.
   */
  takeFinishedJob(projectId: string, nodeId: string, cacheKey: string, maxAgeMs = 2 * 3600_000): { id: string; output: unknown } | undefined {
    const since = new Date(Date.now() - maxAgeMs).toISOString()
    const r = this.db.prepare(
      "SELECT id, output FROM jobs WHERE project_id = ? AND node_id = ? AND cache_key = ? AND status = 'succeeded' AND output IS NOT NULL AND updated_at >= ? ORDER BY updated_at DESC LIMIT 1",
    ).get(projectId, nodeId, cacheKey, since) as { id: string; output: string } | undefined
    if (!r) return undefined
    this.updateJob(r.id, { status: 'consumed' })
    try { return { id: r.id, output: JSON.parse(r.output) } } catch { return undefined }
  }

  /** the results of these finished jobs are safely stored: never hand them out again */
  consumeFinishedJobs(projectId: string, nodeId: string, cacheKey: string) {
    this.db.prepare("UPDATE jobs SET status = 'consumed', updated_at = ? WHERE project_id = ? AND node_id = ? AND cache_key = ? AND status = 'succeeded'").run(new Date().toISOString(), projectId, nodeId, cacheKey)
  }

  // ---------- assets (file bytes live on disk; see assets.ts)
  /** bytes of all stored files (for the per-user storage quota) */
  totalAssetBytes(): number { return Number((this.db.prepare('SELECT coalesce(sum(size), 0) AS n FROM assets').get() as { n: number }).n) }

  /** forget every id that names this file content (the gallery shows one entry per file) */
  deleteAssetsWithSha(sha256: string): number { return Number(this.db.prepare('DELETE FROM assets WHERE sha256 = ?').run(sha256).changes) }

  insertAsset(a: { id: string; sha256: string; mime: string; size: number; name: string }) {
    this.db.prepare('INSERT INTO assets VALUES (?,?,?,?,?,?)').run(a.id, a.sha256, a.mime, a.size, a.name, new Date().toISOString())
  }

  getAsset(id: string) {
    return this.db.prepare('SELECT id, sha256, mime, size, name FROM assets WHERE id = ?').get(id) as
      | { id: string; sha256: string; mime: string; size: number; name: string }
      | undefined
  }

  /** Gallery listing: one row per distinct file (newest upload wins), newest first. */
  listAssets(kind?: 'image' | 'video' | 'audio', limit = 200) {
    const rows = this.db.prepare(
      `SELECT id, mime, size, name, created_at FROM assets a
       WHERE (mime LIKE 'image/%' OR mime LIKE 'video/%' OR mime LIKE 'audio/%') AND (? IS NULL OR mime LIKE ?)
         AND created_at = (SELECT MAX(created_at) FROM assets b WHERE b.sha256 = a.sha256)
       GROUP BY sha256 ORDER BY created_at DESC LIMIT ?`,
    ).all(kind ?? null, kind ? `${kind}/%` : null, Math.min(Math.max(1, limit), 1000)) as Record<string, string | number>[]
    return rows.map((r) => ({ id: r.id as string, mime: r.mime as string, size: r.size as number, name: r.name as string, createdAt: r.created_at as string }))
  }

  // ---------- node output cache (latest successful result per node)
  getNodeOutput(projectId: string, nodeId: string) {
    const r = this.db.prepare('SELECT cache_key, outputs, finished_at FROM node_outputs WHERE project_id = ? AND node_id = ?').get(projectId, nodeId) as
      | { cache_key: string; outputs: string; finished_at: string }
      | undefined
    return r ? { cacheKey: r.cache_key, outputs: JSON.parse(r.outputs), finishedAt: r.finished_at } : undefined
  }

  setNodeOutput(projectId: string, nodeId: string, cacheKey: string, outputs: unknown) {
    this.db.prepare('INSERT OR REPLACE INTO node_outputs VALUES (?,?,?,?,?)').run(projectId, nodeId, cacheKey, JSON.stringify(outputs), new Date().toISOString())
  }

  // ---------- batch entries (rc.22): the result of one entry of a node that runs once per entry,
  // found by its own cache key — reordering or adding lines reuses what each line already made
  getBatchOutput(projectId: string, nodeId: string, cacheKey: string) {
    const r = this.db.prepare('SELECT outputs FROM batch_outputs WHERE project_id = ? AND node_id = ? AND cache_key = ?').get(projectId, nodeId, cacheKey) as { outputs: string } | undefined
    return r ? (JSON.parse(r.outputs) as Record<string, unknown[]>) : undefined
  }

  /** keeps the newest MAX_BATCH_KEPT entries per node */
  setBatchOutput(projectId: string, nodeId: string, cacheKey: string, outputs: unknown) {
    this.db.prepare('INSERT OR REPLACE INTO batch_outputs VALUES (?,?,?,?,?)').run(projectId, nodeId, cacheKey, JSON.stringify(outputs), new Date().toISOString())
    this.db.prepare(`DELETE FROM batch_outputs WHERE project_id = ? AND node_id = ? AND cache_key NOT IN
      (SELECT cache_key FROM batch_outputs WHERE project_id = ? AND node_id = ? ORDER BY finished_at DESC LIMIT ?)`).run(projectId, nodeId, projectId, nodeId, MAX_BATCH_KEPT)
  }

  // ---------- 诊断包 (rc.23): counts, recent provider jobs (no URLs, no outputs) and a database check
  diagnostics() {
    const count = (sql: string) => Number((this.db.prepare(sql).get() as { n: number }).n)
    const jobStatus = Object.fromEntries((this.db.prepare('SELECT status, COUNT(*) AS n FROM jobs GROUP BY status').all() as { status: string; n: number }[]).map((r) => [r.status, r.n]))
    const jobs = (this.db.prepare('SELECT created_at, updated_at, adapter, status, error FROM jobs ORDER BY updated_at DESC LIMIT 200').all() as Record<string, string | null>[])
      .map((r) => ({ createdAt: r.created_at!, updatedAt: r.updated_at!, adapter: r.adapter!, status: r.status!, error: r.error ?? undefined }))
    let check = 'ok'
    try { check = (this.db.prepare('PRAGMA quick_check').all() as { quick_check: string }[]).map((r) => r.quick_check).join('; ') } catch (e) { check = `failed: ${(e as Error).message}` }
    const pages = count('SELECT page_count * page_size AS n FROM pragma_page_count(), pragma_page_size()')
    return {
      check, sizeMB: Math.round(pages / 104857.6) / 10,
      keyed: new Set((this.db.prepare('SELECT id FROM profiles WHERE secret IS NOT NULL').all() as { id: string }[]).map((r) => r.id)),
      counts: {
        projects: count('SELECT COUNT(*) AS n FROM projects'), profiles: count('SELECT COUNT(*) AS n FROM profiles'), assets: count('SELECT COUNT(*) AS n FROM assets'),
        results: count('SELECT COUNT(*) AS n FROM node_outputs'), versions: count('SELECT COUNT(*) AS n FROM node_versions'), snapshots: count('SELECT COUNT(*) AS n FROM project_snapshots'),
        agentChanges: count('SELECT COUNT(*) AS n FROM agent_changes'), jobs: jobStatus,
      },
      jobs,
    }
  }

  // ---------- agent changes (rc.23): each canvas edit an agent made, with the canvas before and after
  addAgentChange(c: { projectId: string; client: string; tool: string; summary: string; nodeIds: string[]; before: unknown; after: unknown }) {
    const id = randomUUID(), createdAt = new Date().toISOString()
    this.db.prepare('INSERT INTO agent_changes (id, project_id, created_at, client, tool, summary, nodes, before, after) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(id, c.projectId, createdAt, c.client, c.tool, c.summary, JSON.stringify(c.nodeIds), JSON.stringify(c.before), JSON.stringify(c.after))
    this.db.prepare('DELETE FROM agent_changes WHERE project_id = ? AND id NOT IN (SELECT id FROM agent_changes WHERE project_id = ? ORDER BY created_at DESC LIMIT ?)')
      .run(c.projectId, c.projectId, MAX_AGENT_CHANGES)
    return { id, createdAt }
  }

  /** newest first, without the canvases */
  listAgentChanges(projectId: string, limit = 20) {
    return (this.db.prepare('SELECT id, created_at, client, tool, summary, nodes, undone_at FROM agent_changes WHERE project_id = ? ORDER BY created_at DESC LIMIT ?').all(projectId, limit) as Record<string, string | null>[])
      .map((r) => ({ id: r.id!, createdAt: r.created_at!, client: r.client!, tool: r.tool!, summary: r.summary!, nodeIds: JSON.parse(r.nodes!) as string[], undone: !!r.undone_at }))
  }

  getAgentChange(projectId: string, id: string) {
    const r = this.db.prepare('SELECT before, after, undone_at, client, summary FROM agent_changes WHERE project_id = ? AND id = ?').get(projectId, id) as Record<string, string | null> | undefined
    return r ? { before: JSON.parse(r.before!) as ProjectGraph, after: JSON.parse(r.after!) as ProjectGraph, undone: !!r.undone_at, client: r.client!, summary: r.summary! } : undefined
  }

  markAgentChangeUndone(projectId: string, id: string) {
    this.db.prepare('UPDATE agent_changes SET undone_at = ? WHERE project_id = ? AND id = ?').run(new Date().toISOString(), projectId, id)
  }

  // ---------- review tags (rc.22): 好 / 待定 / 不要 on a node's results, by file (or by text)
  listResultTags(projectId: string, nodeId: string): Record<string, ResultTag> {
    const rows = this.db.prepare('SELECT result_key, tag FROM result_tags WHERE project_id = ? AND node_id = ?').all(projectId, nodeId) as { result_key: string; tag: string }[]
    return Object.fromEntries(rows.filter((r) => isResultTag(r.tag)).map((r) => [r.result_key, r.tag as ResultTag]))
  }

  /** tag null clears it */
  setResultTag(projectId: string, nodeId: string, key: string, tag: ResultTag | null) {
    if (tag === null) this.db.prepare('DELETE FROM result_tags WHERE project_id = ? AND node_id = ? AND result_key = ?').run(projectId, nodeId, key)
    else this.db.prepare('INSERT OR REPLACE INTO result_tags VALUES (?,?,?,?,?)').run(projectId, nodeId, key, tag, new Date().toISOString())
  }

  // ---------- saved prompts (the prompt library's favourites)
  listPrompts() {
    return (this.db.prepare('SELECT id, title, text, created_at FROM prompts ORDER BY created_at DESC').all() as Record<string, string>[])
      .map((r) => ({ id: r.id!, title: r.title!, text: r.text!, createdAt: r.created_at! }))
  }

  /** saving the same text twice returns the existing entry */
  addPrompt(text: string, title: string) {
    const dup = this.db.prepare('SELECT id, title, text, created_at FROM prompts WHERE text = ?').get(text) as Record<string, string> | undefined
    if (dup) return { id: dup.id!, title: dup.title!, text: dup.text!, createdAt: dup.created_at! }
    const p = { id: randomUUID(), title, text, createdAt: new Date().toISOString() }
    this.db.prepare('INSERT INTO prompts VALUES (?,?,?,?)').run(p.id, p.title, p.text, p.createdAt)
    return p
  }

  deletePrompt(id: string) {
    return this.db.prepare('DELETE FROM prompts WHERE id = ?').run(id).changes > 0
  }

  // ---------- result versions: every generation of a node is kept (newest MAX_VERSIONS)
  /** Records a generation unless it equals the latest one; returns how many versions the node now has. */
  addNodeVersion(projectId: string, nodeId: string, cacheKey: string, outputs: unknown): number {
    const json = JSON.stringify(outputs)
    const last = this.db.prepare('SELECT seq, outputs FROM node_versions WHERE project_id = ? AND node_id = ? ORDER BY seq DESC LIMIT 1').get(projectId, nodeId) as { seq: number; outputs: string } | undefined
    if (last?.outputs !== json) {
      const seq = (last?.seq ?? 0) + 1
      this.db.prepare('INSERT INTO node_versions VALUES (?,?,?,?,?,?)').run(projectId, nodeId, seq, cacheKey, json, new Date().toISOString())
      this.db.prepare('DELETE FROM node_versions WHERE project_id = ? AND node_id = ? AND seq <= ?').run(projectId, nodeId, seq - MAX_VERSIONS)
    }
    return this.countNodeVersions(projectId, nodeId)
  }

  countNodeVersions(projectId: string, nodeId: string): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM node_versions WHERE project_id = ? AND node_id = ?').get(projectId, nodeId) as { n: number }).n
  }

  /** newest first */
  listNodeVersions(projectId: string, nodeId: string) {
    return (this.db.prepare('SELECT seq, outputs, finished_at FROM node_versions WHERE project_id = ? AND node_id = ? ORDER BY seq DESC').all(projectId, nodeId) as Record<string, string | number>[])
      .map((r) => ({ seq: r.seq as number, outputs: JSON.parse(r.outputs as string) as unknown, finishedAt: r.finished_at as string }))
  }

  /** Make a kept version the node's current result (what downstream nodes receive). */
  useNodeVersion(projectId: string, nodeId: string, seq: number) {
    const v = this.db.prepare('SELECT cache_key, outputs FROM node_versions WHERE project_id = ? AND node_id = ? AND seq = ?').get(projectId, nodeId, seq) as { cache_key: string; outputs: string } | undefined
    if (!v) return undefined
    this.setNodeOutput(projectId, nodeId, v.cache_key, JSON.parse(v.outputs))
    return this.getNodeOutput(projectId, nodeId)!
  }

  /** Results with their cache keys, for project bundles. */
  listNodeOutputsForBundle(projectId: string) {
    return (this.db.prepare('SELECT node_id, cache_key, outputs, finished_at FROM node_outputs WHERE project_id = ?').all(projectId) as Record<string, string>[]).map((r) => ({
      nodeId: r.node_id!, cacheKey: r.cache_key!, outputs: JSON.parse(r.outputs!) as unknown, finishedAt: r.finished_at!,
    }))
  }

  listNodeOutputs(projectId: string) {
    const counts = new Map((this.db.prepare('SELECT node_id, COUNT(*) AS n FROM node_versions WHERE project_id = ? GROUP BY node_id').all(projectId) as { node_id: string; n: number }[]).map((r) => [r.node_id, r.n]))
    return (this.db.prepare('SELECT node_id, outputs, finished_at FROM node_outputs WHERE project_id = ?').all(projectId) as Record<string, string>[]).map((r) => ({
      nodeId: r.node_id!, outputs: JSON.parse(r.outputs!), finishedAt: r.finished_at!, versions: counts.get(r.node_id!) ?? 0,
    }))
  }

  // ---------- profiles (secrets never leave this class in plaintext except via getApiKey)
  private toProfile(r: Record<string, unknown>): ModelProfile & { hasKey: boolean } {
    return {
      id: r.id as string, name: r.name as string, kind: r.kind as ModelProfile['kind'], adapter: r.adapter as ModelProfile['adapter'],
      endpoint: r.endpoint as string, model: r.model as string, defaults: JSON.parse(r.defaults as string),
      cost: r.cost ? JSON.parse(r.cost as string) : undefined,
      secretRef: r.secret ? (r.id as string) : '', hasKey: !!r.secret,
      createdAt: r.created_at as string, updatedAt: r.updated_at as string,
    }
  }

  listProfiles() {
    const list = this.db.prepare('SELECT * FROM profiles ORDER BY created_at').all().map((r) => this.toProfile(r))
    return list.sort((a, b) => {
      const pa = isPreferredTextModel(a) ? 0 : 1
      const pb = isPreferredTextModel(b) ? 0 : 1
      if (pa !== pb && a.kind === b.kind) return pa - pb
      return 0
    })
  }

  /**
   * Seed the built-in image / video / text gateways (with 0.1× official CNY pricing and Gemini 3.8 Flash prioritized #1)
   * once per workspace database. Unit tests keep clean empty stores unless they invoke this explicitly.
   */
  seedBuiltinProfiles(opts?: {
    endpoints?: Partial<Record<'image' | 'video' | 'text', string>>
    keys?: Partial<Record<'image' | 'video' | 'text', string>>
  }): number {
    const versionKey = 'builtin_catalog_v1'
    const done = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(versionKey) as { value: string } | undefined
    if (done?.value === '1') return 0

    const endpoints = {
      image: opts?.endpoints?.image || process.env.HZC_BUILTIN_IMAGE_ENDPOINT || BUILTIN_GATEWAYS.image.endpoint,
      video: opts?.endpoints?.video || process.env.HZC_BUILTIN_VIDEO_ENDPOINT || BUILTIN_GATEWAYS.video.endpoint,
      text: opts?.endpoints?.text || process.env.HZC_BUILTIN_TEXT_ENDPOINT || BUILTIN_GATEWAYS.text.endpoint,
    }
    const keys = {
      image: opts?.keys?.image ?? process.env.HZC_BUILTIN_IMAGE_KEY ?? BUILTIN_GATEWAYS.image.defaultKey,
      video: opts?.keys?.video ?? process.env.HZC_BUILTIN_VIDEO_KEY ?? BUILTIN_GATEWAYS.video.defaultKey,
      text: opts?.keys?.text ?? process.env.HZC_BUILTIN_TEXT_KEY ?? BUILTIN_GATEWAYS.text.defaultKey,
    }

    const existing = new Set(
      this.listProfiles().map((p) => `${p.kind}|${p.endpoint.replace(/\/+$/, '')}|${p.model}`),
    )
    let added = 0
    const baseMs = Date.now()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      for (const [idx, item] of BUILTIN_MODEL_CATALOG.entries()) {
        const ep = endpoints[item.gateway]
        const sig = `${item.kind}|${ep.replace(/\/+$/, '')}|${item.model}`
        if (existing.has(sig)) continue
        const id = randomUUID()
        const ts = new Date(baseMs + idx).toISOString()
        const cost = {
          amount: roundCredits(item.creditCost / CREDITS_PER_CNY),
          currency: 'CNY',
          billingMode: item.billingMode,
          ...(item.inputCreditPerM !== undefined ? { inputPerM: roundCredits(item.inputCreditPerM / CREDITS_PER_CNY) } : {}),
          ...(item.outputCreditPerM !== undefined ? { outputPerM: roundCredits(item.outputCreditPerM / CREDITS_PER_CNY) } : {}),
          multiplier: OFFICIAL_PRICE_MULTIPLIER,
        }
        const rawKey = keys[item.gateway]
        this.db.prepare(
          'INSERT INTO profiles (id, name, kind, adapter, endpoint, model, defaults, secret, created_at, updated_at, cost) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
        ).run(
          id,
          item.name,
          item.kind,
          item.adapter,
          ep,
          item.model,
          JSON.stringify(item.defaults ?? {}),
          rawKey ? this.secrets.encrypt(rawKey) : null,
          ts,
          ts,
          JSON.stringify(cost),
        )
        existing.add(sig)
        added++
      }
      this.db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(versionKey, '1')
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
    return added
  }

  getProfile(id: string) {
    const r = this.db.prepare('SELECT * FROM profiles WHERE id = ?').get(id)
    return r ? this.toProfile(r) : undefined
  }

  createProfile(input: ModelProfileInput) {
    const id = randomUUID()
    const now = new Date().toISOString()
    this.db.prepare(
      'INSERT INTO profiles (id, name, kind, adapter, endpoint, model, defaults, secret, created_at, updated_at, cost) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    ).run(
      id, input.name, input.kind, input.adapter, input.endpoint, input.model, JSON.stringify(input.defaults ?? {}),
      input.apiKey ? this.secrets.encrypt(input.apiKey) : null, now, now, input.cost ? JSON.stringify(input.cost) : null,
    )
    return this.getProfile(id)!
  }

  /** apiKey: undefined = keep, '' = clear, other = replace */
  updateProfile(id: string, input: ModelProfileInput) {
    const cur = this.db.prepare('SELECT secret FROM profiles WHERE id = ?').get(id) as { secret: string | null } | undefined
    if (!cur) return undefined
    const secret = input.apiKey === undefined ? cur.secret : input.apiKey === '' ? null : this.secrets.encrypt(input.apiKey)
    this.db.prepare(
      'UPDATE profiles SET name=?, kind=?, adapter=?, endpoint=?, model=?, defaults=?, secret=?, cost=?, updated_at=? WHERE id=?',
    ).run(input.name, input.kind, input.adapter, input.endpoint, input.model, JSON.stringify(input.defaults ?? {}), secret,
      input.cost ? JSON.stringify(input.cost) : null, new Date().toISOString(), id)
    return this.getProfile(id)!
  }

  deleteProfile(id: string) {
    return this.db.prepare('DELETE FROM profiles WHERE id = ?').run(id).changes > 0
  }

  /** server-internal only (provider calls) */
  getApiKey(id: string): string | undefined {
    const r = this.db.prepare('SELECT secret FROM profiles WHERE id = ?').get(id) as { secret: string | null } | undefined
    if (!r?.secret) return undefined
    try {
      return this.secrets.decrypt(r.secret)
    } catch {
      throw new SecretError('这个模型档案保存的 API Key 无法解密（本机的加密密钥已更换），请在「设置 → 模型档案」里重新填写 Key')
    }
  }

  // ---------- projects
  private toProject(r: Record<string, unknown>): ProjectRow {
    return { id: r.id as string, name: r.name as string, graph: JSON.parse(r.graph as string), createdAt: r.created_at as string, updatedAt: r.updated_at as string }
  }

  /** Canvases newest first, with a node count and a cover (latest generated image, else an input image or video). */
  listProjects() {
    const covers = new Map<string, { assetId: string; mime: string }>()
    const rows = this.db.prepare('SELECT project_id, outputs FROM node_outputs ORDER BY finished_at DESC').all() as { project_id: string; outputs: string }[]
    for (const r of rows) {
      if (covers.has(r.project_id)) continue
      const img = mediaIn(JSON.parse(r.outputs), 'image')
      if (img) covers.set(r.project_id, img)
    }
    return (this.db.prepare('SELECT id, name, graph, created_at, updated_at FROM projects ORDER BY updated_at DESC').all() as Record<string, string>[]).map((r) => {
      const graph = JSON.parse(r.graph!) as ProjectGraph
      const input = (kind: string) => graph.nodes.find((n) => n.type === kind && typeof n.data?.assetId === 'string' && typeof n.data?.mime === 'string')
      const fromInput = input('image') ?? input('video')
      const cover = covers.get(r.id!) ?? (fromInput ? { assetId: fromInput.data.assetId as string, mime: fromInput.data.mime as string } : undefined)
      return { id: r.id!, name: r.name!, createdAt: r.created_at!, updatedAt: r.updated_at!, nodeCount: graph.nodes.length, cover }
    })
  }

  /** A copy of a canvas with its current results (same node ids, so results and caches carry over). */
  duplicateProject(id: string, name?: string) {
    const src = this.getProject(id)
    if (!src) return undefined
    const copy = this.createProject(name ?? `${src.name} 副本`, src.graph)
    for (const o of this.listNodeOutputsForBundle(id)) this.setNodeOutput(copy.id, o.nodeId, o.cacheKey, o.outputs)
    this.db.prepare('INSERT INTO result_tags SELECT ?, node_id, result_key, tag, updated_at FROM result_tags WHERE project_id = ?').run(copy.id, id)
    return copy
  }

  getProject(id: string) {
    const r = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(id)
    return r ? this.toProject(r) : undefined
  }

  createProject(name: string, graph: ProjectGraph = EMPTY_GRAPH) {
    const id = randomUUID()
    const now = new Date().toISOString()
    this.db.prepare('INSERT INTO projects VALUES (?,?,?,?,?)').run(id, name, JSON.stringify(graph), now, now)
    return this.getProject(id)!
  }

  saveProject(id: string, patch: { name?: string; graph?: ProjectGraph }, opts: { snapshot?: boolean } = {}) {
    const cur = this.getProject(id)
    if (!cur) return undefined
    // version history (rc.21): keep the state being replaced, now and then and before big deletions
    if (patch.graph && opts.snapshot !== false) this.snapshotBeforeSave(cur, patch.graph)
    // updated_at is the canvas's revision (pages send it back to detect edits made elsewhere): always moves forward
    const now = Math.max(Date.now(), Date.parse(cur.updatedAt) + 1)
    this.db.prepare('UPDATE projects SET name=?, graph=?, updated_at=? WHERE id=?').run(
      patch.name ?? cur.name, JSON.stringify(patch.graph ?? cur.graph), new Date(now).toISOString(), id,
    )
    return this.getProject(id)!
  }

  // ---------- canvas version history (rc.21)
  /**
   * Before a save replaces the canvas, keep what was there when: there is no version yet, the newest is
   * at least SNAPSHOT_EVERY_MS old, or the save removes a lot (SNAPSHOT_BIG_DELETE nodes or a third of
   * them). An identical copy of the newest version is not kept twice.
   */
  private snapshotBeforeSave(cur: ProjectRow, next: ProjectGraph) {
    const before = cur.graph
    if (!before.nodes.length) return
    const was = JSON.stringify(before)
    if (was === JSON.stringify(next) || was.length > 8 * 1024 * 1024) return
    const last = this.db.prepare('SELECT created_at, graph FROM project_snapshots WHERE project_id = ? ORDER BY created_at DESC LIMIT 1').get(cur.id) as { created_at: string; graph: string } | undefined
    if (last?.graph === was) return
    const removed = before.nodes.length - next.nodes.length
    const bigDelete = removed >= SNAPSHOT_BIG_DELETE || (removed > 0 && removed >= before.nodes.length / 3 && before.nodes.length >= 3)
    const due = !last || Date.now() - Date.parse(last.created_at) >= SNAPSHOT_EVERY_MS
    if (bigDelete || due) this.addSnapshot(cur.id, before, bigDelete ? 'before-delete' : 'auto')
  }

  addSnapshot(projectId: string, graph: ProjectGraph, reason: SnapshotReason, label?: string): SnapshotMeta {
    const id = randomUUID()
    // strictly increasing per canvas, so the newest is always last even within one millisecond
    const prev = this.db.prepare('SELECT created_at FROM project_snapshots WHERE project_id = ? ORDER BY created_at DESC LIMIT 1').get(projectId) as { created_at: string } | undefined
    const at = new Date(Math.max(Date.now(), prev ? Date.parse(prev.created_at) + 1 : 0)).toISOString()
    const nodes = graph.nodes.filter((n) => n.type !== 'group').length
    this.db.prepare('INSERT INTO project_snapshots (id, project_id, created_at, reason, label, nodes, edges, graph) VALUES (?,?,?,?,?,?,?,?)').run(
      id, projectId, at, reason, label?.slice(0, 60) ?? null, nodes, graph.edges.length, JSON.stringify(graph),
    )
    // keep the newest automatic versions; versions saved by hand and restore backups are kept longer
    const prune = (reasons: string, keep: number) => this.db.prepare(
      `DELETE FROM project_snapshots WHERE project_id = ? AND reason IN (${reasons}) AND id NOT IN (SELECT id FROM project_snapshots WHERE project_id = ? AND reason IN (${reasons}) ORDER BY created_at DESC LIMIT ?)`,
    ).run(projectId, projectId, keep)
    prune("'auto','before-delete'", SNAPSHOT_KEEP)
    prune("'manual','before-restore'", SNAPSHOT_KEEP_MANUAL)
    return { id, createdAt: at, reason, label: label?.slice(0, 60), nodes, edges: graph.edges.length }
  }

  listSnapshots(projectId: string): SnapshotMeta[] {
    return (this.db.prepare('SELECT id, created_at, reason, label, nodes, edges FROM project_snapshots WHERE project_id = ? ORDER BY created_at DESC').all(projectId) as Record<string, unknown>[]).map((r) => ({
      id: String(r.id), createdAt: String(r.created_at), reason: r.reason as SnapshotReason, ...(r.label ? { label: String(r.label) } : {}), nodes: Number(r.nodes), edges: Number(r.edges),
    }))
  }

  getSnapshot(projectId: string, id: string): (SnapshotMeta & { graph: ProjectGraph }) | undefined {
    const r = this.db.prepare('SELECT * FROM project_snapshots WHERE project_id = ? AND id = ?').get(projectId, id) as Record<string, unknown> | undefined
    if (!r) return undefined
    return { id: String(r.id), createdAt: String(r.created_at), reason: r.reason as SnapshotReason, ...(r.label ? { label: String(r.label) } : {}), nodes: Number(r.nodes), edges: Number(r.edges), graph: JSON.parse(String(r.graph)) as ProjectGraph }
  }

  deleteProject(id: string) {
    this.db.prepare('DELETE FROM project_snapshots WHERE project_id = ?').run(id)
    this.db.prepare('DELETE FROM node_outputs WHERE project_id = ?').run(id)
    this.db.prepare('DELETE FROM node_versions WHERE project_id = ?').run(id)
    this.db.prepare('DELETE FROM batch_outputs WHERE project_id = ?').run(id)
    this.db.prepare('DELETE FROM result_tags WHERE project_id = ?').run(id)
    this.db.prepare('DELETE FROM agent_changes WHERE project_id = ?').run(id)
    return this.db.prepare('DELETE FROM projects WHERE id = ?').run(id).changes > 0
  }

  // ---------- standalone creation workbench items (rc.27)
  createWorkbenchItem(input: Omit<WorkbenchItem, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }): WorkbenchItem {
    const id = input.id ?? randomUUID()
    const now = new Date().toISOString()
    this.db.prepare(
      'INSERT INTO workbench_items (id, kind, mode, status, prompt, negative_prompt, profile_id, profile_name, params, refs, outputs, error, cost, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    ).run(
      id,
      input.kind,
      input.mode,
      input.status,
      input.prompt,
      input.negativePrompt ?? null,
      input.profileId ?? null,
      input.profileName ?? null,
      JSON.stringify(input.params ?? {}),
      JSON.stringify(input.refs ?? {}),
      JSON.stringify(input.outputs ?? []),
      input.error ?? null,
      input.cost ? JSON.stringify(input.cost) : null,
      now,
      now,
    )
    return this.getWorkbenchItem(id)!
  }

  updateWorkbenchItem(
    id: string,
    patch: {
      status?: WorkbenchItem['status']
      outputs?: WorkbenchItem['outputs']
      error?: string | null
      cost?: WorkbenchItem['cost']
    },
  ): WorkbenchItem | undefined {
    const cur = this.getWorkbenchItem(id)
    if (!cur) return undefined
    const now = new Date().toISOString()
    this.db.prepare(
      'UPDATE workbench_items SET status = ?, outputs = ?, error = ?, cost = ?, updated_at = ? WHERE id = ?',
    ).run(
      patch.status ?? cur.status,
      JSON.stringify(patch.outputs ?? cur.outputs),
      patch.error === undefined ? (cur.error ?? null) : patch.error,
      patch.cost === undefined ? (cur.cost ? JSON.stringify(cur.cost) : null) : (patch.cost ? JSON.stringify(patch.cost) : null),
      now,
      id,
    )
    return this.getWorkbenchItem(id)
  }

  getWorkbenchItem(id: string): WorkbenchItem | undefined {
    const r = this.db.prepare('SELECT * FROM workbench_items WHERE id = ?').get(id) as Record<string, unknown> | undefined
    return r ? toWorkbenchItem(r) : undefined
  }

  listWorkbenchItems(kind?: 'image' | 'video', limit = 60): WorkbenchItem[] {
    const cap = Math.min(200, Math.max(1, limit))
    const rows = (kind
      ? this.db.prepare('SELECT * FROM workbench_items WHERE kind = ? ORDER BY created_at DESC LIMIT ?').all(kind, cap)
      : this.db.prepare('SELECT * FROM workbench_items ORDER BY created_at DESC LIMIT ?').all(cap)) as Record<string, unknown>[]
    return rows.map(toWorkbenchItem)
  }

  deleteWorkbenchItem(id: string): boolean {
    return this.db.prepare('DELETE FROM workbench_items WHERE id = ?').run(id).changes > 0
  }

  /** consistent copy of the whole database into a new file (which must not exist yet) */
  backupTo(file: string) { this.db.prepare('VACUUM INTO ?').run(file) }

  close() { this.db.close() }
}
