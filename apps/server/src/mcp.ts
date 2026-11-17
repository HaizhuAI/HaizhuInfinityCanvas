import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { extname, isAbsolute, join } from 'node:path'
import {
  CHARACTER_OUTPUTS, CHARACTER_SPLIT_PRESETS, CHARACTER_TEMPLATES, MAX_BATCH_RUNS, MAX_SUBJECT_IMAGES, NODE_TYPES, NODE_TYPE_MAP, PROMPT_FAMILY_LABEL,
  buildCharacterCanvas, characterAnchor, characterHandle, characterSplitCells, characterViews, diffGraphs, diffIsEmpty, diffSummary,
  expandCharacterCanvas, findFreeSpot, groupMembers, isCharacterSplitPreset, isGroup, isResultKey, isResultTag, parseCharacterCard,
  parseCharacterJson, parseCharacterText, placeSplitNodes, promptFamily, promptGuide, resultKey, subjectsOf, touchedNodes, videoCaps, withCharacterAnchor,
  type CharacterOutputId, type CharacterSplitPresetId, type CharacterTemplateId, type GraphNode, type NodeOutputs, type NodeRunState,
  type PortValue, type ProjectGraph, type ResultTag, type RunEvent, type SubjectImage,
} from '@hzc/core'
import type { Store } from './db'
import { QuotaError, type AssetStore } from './assets'
import type { Engine } from './engine'
import type { SkillStore } from './skills'
import { PackStore } from './assetPacks'
import { PluginStore } from './plugins'
import { AssetPackError, PluginManifestError, profileInputFromPlugin, validateProfileInput } from '@hzc/core'
import { extractFrame, ffmpegInfo, MediaError, probe, requireFfmpeg, run as runCmd, withTemp } from './media'
import { shotsToGraph, splitShots, SPLIT_MAX_SHOTS, videoOfNode } from './shots'
import {
  AGENT_PARAMS, CanvasEditError, MAX_NODES, TEXT_TYPES, addToGraph, groupInGraph, hubFor, importDrama, removeFromGraph, resolveModel, updateInGraph,
  type AgentChangeNote, type EdgeSpec, type NodePatch, type NodeSpec,
} from './agent'

/**
 * Model Context Protocol server: lets an agent (Claude Code, other MCP clients) build and run
 * workflows on the canvas. JSON-RPC 2.0 over Streamable HTTP (POST /mcp, one JSON answer per request,
 * no server-initiated stream); the desktop app's stdio bridge forwards to the same endpoint.
 *
 * Everything goes through the same store and engine as the page, and every change is announced to
 * open pages, which merge it into what is on screen. Paid generation only starts after the agent has
 * seen the estimate and confirms it (`confirm_cost`), so it can tell the person first.
 */

export const MCP_PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26'] as const
export const MCP_SERVER_NAME = 'haizhu-infinity-canvas'

export interface McpContext {
  store: Store
  assets: AssetStore
  engine: Engine
  skills: SkillStore
  packs?: PackStore
  plugins?: PluginStore
  version: string
  /** the server runs on this machine for one person: tools may read local files and return file paths */
  localFiles: boolean
}

type Json = Record<string, unknown>
type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }
interface ToolResult { content: Content[]; isError?: boolean }
interface Tool {
  name: string
  title: string
  description: string
  inputSchema: Json
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean }
  run: (args: Json, ctx: McpContext) => Promise<ToolResult | Json>
}

class ToolError extends Error {}

export const MCP_INSTRUCTIONS = [
  'Haizhu Infinity Canvas (海柱无限画布) is a node canvas for image and video creation. The person sees the canvas live in the app while you work, and may be editing it at the same time.',
  'Workflow: list_projects / create_project → get_canvas → list_models and list_node_types → add_nodes or character_studio → estimate → run → wait_for_run → get_results / view_asset → refine with update_node and run again. Unchanged nodes are cached; only what changed runs again.',
  'Money: image / video / speech generation calls the person\'s own paid model accounts. run refuses paid work until you pass confirm_cost: true; tell the person what the estimate says before you do. Keep count at 1 unless asked for variations.',
  'Characters: character_studio imports CCv1/v2/v3 character cards (JSON, SillyTavern PNG, Markdown or TXT) or creates/expands an @character subject with turnaround, expression, emotion and detail generation nodes; split_character_grid slices a generated 1×3 turnaround or 2×3 expression/emotion grid into standalone image nodes and syncs references into the @character subject.',
  'Prompts: before writing an image or video prompt call prompt_guide for the target node or model and follow its rules. With a first frame wired in, describe only motion and camera.',
  'Wiring: text → a generation node\'s prompt port; images → ref (references) or first / last (video frames); a director node turns an idea into a storyboard; a subject node (params.name, text = description, params.images = asset ids) can be referenced as @name in any prompt.',
  'Files: upload_asset brings a picture, video or audio in (optionally as an input node). Results are assets: view_asset shows images (and frames of videos) to you.',
  'Batches: a batch node (params.source lines | files | csv; text = the lines or the CSV; params.files = asset ids) makes every node downstream of it run once per entry — estimate shows how many entries and how many are reused. Two batches meeting at one node are crossed (every combination) unless that node has params.batchJoin: "zip" (pair in order). Preview and export nodes take all entries at once. Results say which entry they came from (entry).',
  'Review: get_results gives each result a result_key and its review tag; tag_results marks results good / maybe / reject (the person sees the same tags in 复核).',
  'Node ids look like n_xxxx; in add_nodes, refer to nodes created in the same call by your own keys and to existing nodes by id. group_nodes frames nodes in a named group; an export node\'s params.order / params.trims set its timeline (clip order and in / out points).',
].join('\n')

// ---------------------------------------------------------------- helpers

const s = (v: unknown) => (typeof v === 'string' ? v : undefined)
const need = (args: Json, key: string): string => {
  const v = s(args[key])?.trim()
  if (!v) throw new ToolError(`缺少参数 ${key}`)
  return v
}
const ids = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 600) : undefined)
const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)}…（共 ${t.length} 字）` : t)
const genId = () => randomBytes(6).toString('hex')

function project(ctx: McpContext, args: Json) {
  const id = need(args, 'project_id')
  const p = ctx.store.getProject(id)
  if (!p) throw new ToolError(`没有画布 ${id}（用 list_projects 查看）`)
  return p
}

/** save a changed canvas and tell open pages */
/** the name an MCP client gave in initialize (Claude Code, Codex …), per workspace */
const clientNames = new WeakMap<Store, string>()
const KNOWN_CLIENTS: Record<string, string> = { 'claude-code': 'Claude Code', 'claude-ai': 'Claude', codex: 'Codex', 'codex-mcp-client': 'Codex', cursor: 'Cursor', 'cursor-vscode': 'Cursor' }
function clientLabel(info: unknown): string | undefined {
  if (!info || typeof info !== 'object') return undefined
  const { name, title } = info as { name?: unknown; title?: unknown }
  const raw = (typeof title === 'string' && title.trim()) || (typeof name === 'string' && name.trim()) || ''
  if (!raw) return undefined
  return KNOWN_CLIENTS[raw.toLowerCase()] ?? raw.replace(/[\u0000-\u001f<>]/g, '').slice(0, 40)
}

/** save an agent's edit: kept with the canvas before it (for 撤销), and announced with what changed */
function saveGraph(ctx: McpContext, projectId: string, graph: ProjectGraph, tool = 'edit') {
  const before = ctx.store.getProject(projectId)?.graph
  const p = ctx.store.saveProject(projectId, { graph })!
  let change: AgentChangeNote | undefined
  if (before) {
    const d = diffGraphs(before, graph)
    if (!diffIsEmpty(d)) {
      const client = clientNames.get(ctx.store) ?? 'Agent'
      const summary = diffSummary(d)
      const nodeIds = touchedNodes(d)
      const { id } = ctx.store.addAgentChange({ projectId, client, tool, summary, nodeIds, before, after: graph })
      change = { id, client, summary, nodeIds }
    }
  }
  hubFor(ctx.store).emit({ kind: 'project', projectId, rev: p.updatedAt, source: 'agent', ...(change ? { change } : {}) })
  return p
}

function valueSummary(v: PortValue, ctx: McpContext, full: boolean, tags?: Record<string, string>): Json {
  const extra: Json = {}
  if (v.batch) extra.entry = v.batch.label
  if (tags) { const key = resultKey(v); extra.result_key = key; if (tags[key]) extra.tag = tags[key] }
  switch (v.type) {
    case 'text': return { type: 'text', text: full ? clip(v.text, 20000) : clip(v.text, 300), ...extra }
    case 'storyboard': return full ? { type: 'storyboard', title: v.title, shots: v.shots, ...extra } : { type: 'storyboard', title: v.title, shots: v.shots.length, ...extra }
    default: {
      const out: Json = { type: v.type, asset_id: v.assetId, mime: v.mime }
      if ('name' in v && v.name) out.name = v.name
      if (full && ctx.localFiles) { const a = ctx.assets.get(v.assetId); if (a) out.path = a.file }
      return { ...out, ...extra }
    }
  }
}

function outputsSummary(o: NodeOutputs, ctx: McpContext, full: boolean, tags?: Record<string, string>): Json {
  const out: Json = {}
  for (const [port, vals] of Object.entries(o)) if (Array.isArray(vals) && vals.length) out[port] = vals.map((v) => valueSummary(v, ctx, full, tags))
  return out
}

/** node states of a run, folded from its events */
function runStates(events: RunEvent[]): Map<string, NodeRunState> {
  const m = new Map<string, NodeRunState>()
  for (const e of events) if (e.kind === 'node') m.set(e.nodeId, e.state)
  return m
}

/** Sync any completed character identity anchors back onto their @subject nodes even when no browser is open. */
function syncCompletedCharacterAnchors(ctx: McpContext, projectId: string, states: Map<string, NodeRunState>) {
  const cur = ctx.store.getProject(projectId)
  if (!cur) return
  const byId = new Map(cur.graph.nodes.map((n) => [n.id, n]))
  let changed = false
  for (const [nodeId, st] of states.entries()) {
    if (st.status !== 'done' && st.status !== 'cached') continue
    const node = byId.get(nodeId)
    const targetId = node?.data.params?.characterAnchorFor
    const pic = st.outputs?.out?.find((v) => v.type === 'image')
    const subject = typeof targetId === 'string' ? byId.get(targetId) : undefined
    if (!subject || !pic || pic.type !== 'image') continue
    const data = withCharacterAnchor(subject, { assetId: pic.assetId, mime: pic.mime })
    if (data) {
      byId.set(subject.id, { ...subject, data })
      changed = true
    }
  }
  if (changed) {
    const saved = ctx.store.saveProject(projectId, { graph: { ...cur.graph, nodes: [...byId.values()] } }, { snapshot: false })!
    hubFor(ctx.store).emit({ kind: 'project', projectId, rev: saved.updatedAt, source: 'agent' })
  }
}

async function waitRun(ctx: McpContext, runId: string, timeoutMs: number): Promise<Json> {
  const info = ctx.engine.runInfo(runId)
  if (!info) return { run_id: runId, status: 'unknown', note: '找不到这次运行（服务重启过，或运行结束超过 10 分钟）。用 get_results 查看结果。' }
  if (!info.finished && timeoutMs > 0) {
    await new Promise<void>((resolve) => {
      let un: (() => void) | undefined
      const timer = setTimeout(() => { un?.(); resolve() }, timeoutMs)
      un = ctx.engine.subscribe(runId, (e) => { if (e.kind === 'run-end') { clearTimeout(timer); queueMicrotask(() => un?.()); resolve() } })
    })
  }
  const now = ctx.engine.runInfo(runId)!
  const end = now.events.find((e): e is Extract<RunEvent, { kind: 'run-end' }> => e.kind === 'run-end')
  const states = runStates(now.events)
  if (now.finished) syncCompletedCharacterAnchors(ctx, now.projectId, states)
  const graph = ctx.store.getProject(now.projectId)?.graph
  const nodes = [...states.entries()].map(([id, st]) => {
    const n = graph?.nodes.find((x) => x.id === id)
    const row: Json = { node_id: id, label: n?.data.label ?? n?.type, status: st.status }
    if (st.error) row.error = st.error
    if (st.progress && st.status === 'running') row.progress = st.progress
    if (st.batch) row.entries = { total: st.batch.total, done: st.batch.done, reused: st.batch.cached, ...(st.batch.failed.length ? { failed: st.batch.failed } : {}) }
    if (st.outputs && (st.status === 'done' || st.status === 'cached')) row.result = outputsSummary(st.outputs, ctx, false)
    return row
  })
  const status = end ? end.status : 'running'
  return {
    run_id: runId, project_id: now.projectId, status, nodes,
    hint: status === 'running' ? '还在运行：稍后再调用 wait_for_run。' : status === 'done' ? '用 get_results 看完整结果，view_asset 看图片 / 视频。' : undefined,
  }
}

const IMAGE_SEND = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const EXT_MIME: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.flac': 'audio/flac', '.aac': 'audio/aac', '.opus': 'audio/opus',
}

/** an image small enough to hand to the agent (scaled down with FFmpeg when needed) */
async function imageForAgent(ctx: McpContext, file: string, mime: string): Promise<Content> {
  const size = statSync(file).size
  if (IMAGE_SEND.has(mime) && size <= 3.5 * 1024 * 1024) return { type: 'image', data: readFileSync(file).toString('base64'), mimeType: mime }
  const f = await ffmpegInfo()
  if (!f.ok) throw new ToolError(`图片太大（${Math.round(size / 1024 / 1024)} MB），缩小需要 FFmpeg，本机没有找到`)
  return withTemp(ctx.assets.dataDir, async (dir) => {
    const out = join(dir, 'view.jpg')
    const r = await runCmd(f.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', file, '-frames:v', '1', '-vf', "scale='min(1568,iw)':-2", '-q:v', '3', out], { timeoutMs: 60_000 })
    if (r.code !== 0) throw new ToolError('缩小图片失败')
    return { type: 'image', data: readFileSync(out).toString('base64'), mimeType: 'image/jpeg' }
  })
}

function imageOfNode(node: GraphNode, outputs: { nodeId: string; outputs: unknown }[]): SubjectImage | undefined {
  if (node.type === 'image' && node.data.assetId && node.data.mime) {
    return { assetId: node.data.assetId, mime: node.data.mime }
  }
  const out = (outputs.find((o) => o.nodeId === node.id)?.outputs as NodeOutputs | undefined)?.out
  const pic = out?.find((v) => v.type === 'image')
  return pic && pic.type === 'image' ? { assetId: pic.assetId, mime: pic.mime } : undefined
}

const VALID_TEMPLATES = new Set<string>(CHARACTER_TEMPLATES.map((t) => t.id))
const VALID_OUTPUTS = new Set<string>(CHARACTER_OUTPUTS.map((o) => o.id))

// ---------------------------------------------------------------- tools

const projectId = { type: 'string', description: 'canvas id (from list_projects)' }
const nodeIdsSchema = { type: 'array', items: { type: 'string' }, description: 'only these nodes (and what they need); default: the whole canvas' }

const TOOLS: Tool[] = [
  {
    name: 'list_projects', title: '列出画布', annotations: { readOnlyHint: true },
    description: 'List the canvases (projects), newest first, with their node counts.',
    inputSchema: { type: 'object', properties: {} },
    run: async (_a, ctx) => ({ projects: ctx.store.listProjects().map((p) => ({ id: p.id, name: p.name, nodes: p.nodeCount, updated_at: p.updatedAt })) }),
  },
  {
    name: 'create_project', title: '新建画布',
    description: 'Create an empty canvas and return its id.',
    inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
    run: async (a, ctx) => {
      const p = ctx.store.createProject((s(a.name)?.trim() || '未命名画布').slice(0, 100))
      hubFor(ctx.store).emit({ kind: 'projects' })
      return { project_id: p.id, name: p.name }
    },
  },
  {
    name: 'get_canvas', title: '读取画布', annotations: { readOnlyHint: true },
    description: 'Everything on a canvas: nodes (type, label, text, params, model, current result in short) and wires. Read it before changing a canvas.',
    inputSchema: { type: 'object', properties: { project_id: projectId }, required: ['project_id'] },
    run: async (a, ctx) => {
      const p = project(ctx, a)
      const outs = new Map(ctx.store.listNodeOutputs(p.id).map((o) => [o.nodeId, o]))
      const runId = ctx.engine.activeRun(p.id)
      const live = runId ? runStates(ctx.engine.runInfo(runId)?.events ?? []) : undefined
      const profiles = new Map(ctx.store.listProfiles().map((x) => [x.id, x]))
      return {
        project: { id: p.id, name: p.name, updated_at: p.updatedAt },
        running: runId ?? null,
        nodes: p.graph.nodes.map((n) => {
          // a group frame: its name and the nodes inside it
          if (isGroup(n)) return { id: n.id, type: 'group', label: n.data.label ?? '分组', members: groupMembers({ position: n.position, size: n.data.size ?? { w: 520, h: 360 } }, p.graph.nodes.map((m) => ({ ...m, measured: { width: 300, height: 260 } }))).map((m) => m.id) }
          const row: Json = { id: n.id, type: n.type, label: n.data.label ?? NODE_TYPE_MAP[n.type]?.label, position: n.position }
          if (n.data.text) row.text = clip(n.data.text, 600)
          if (n.data.params && Object.keys(n.data.params).length) row.params = n.data.params
          if (n.data.profileId) { const pr = profiles.get(n.data.profileId); row.model = pr ? { id: pr.id, name: pr.name, model: pr.model } : { id: n.data.profileId, missing: true } }
          else if (NODE_TYPE_MAP[n.type]?.modelKind) row.model = null
          if (n.data.assetId) row.asset = { asset_id: n.data.assetId, mime: n.data.mime }
          const o = outs.get(n.id)
          if (o) row.result = { ...outputsSummary(o.outputs as NodeOutputs, ctx, false), versions: o.versions }
          const st = live?.get(n.id)
          if (st) row.run = { status: st.status, ...(st.error ? { error: st.error } : {}) }
          return row
        }),
        edges: p.graph.edges.map((e) => ({ from: e.source, from_port: e.sourceHandle, to: e.target, to_port: e.targetHandle })),
      }
    },
  },
  {
    name: 'list_node_types', title: '节点类型', annotations: { readOnlyHint: true },
    description: 'The node types you can add: their input and output ports (with data types), whether they take text, and the params they accept.',
    inputSchema: { type: 'object', properties: {} },
    run: async () => ({
      ports: 'A wire goes from an output port to an input port of the same data type (text→text, image→image, video→video, audio→audio); storyboard also connects to text; preview accepts anything. An input without "multiple" takes one wire.',
      types: NODE_TYPES.map((d) => ({
        type: d.type, label: d.label, description: d.description, category: d.category,
        ...(d.modelKind ? { model_kind: d.modelKind } : {}),
        inputs: d.inputs.map((p) => ({ id: p.id, type: p.type, label: p.label, ...(p.multiple ? { multiple: true } : {}) })),
        outputs: d.outputs.map((p) => ({ id: p.id, type: p.type, label: p.label })),
        text: TEXT_TYPES.has(d.type),
        params: Object.fromEntries(Object.entries(AGENT_PARAMS[d.type] ?? {}).map(([k, v]) => [k, v.hint])),
      })),
    }),
  },
  {
    name: 'list_models', title: '模型与 Skill', annotations: { readOnlyHint: true },
    description: 'The person\'s model profiles (which model a node uses; API keys are never shown) with their per-call price if set, and the imported skills.',
    inputSchema: { type: 'object', properties: {} },
    run: async (_a, ctx) => ({
      models: ctx.store.listProfiles().map((p) => {
        // what a video model takes: lengths, resolutions, its own soundtrack (rc.20)
        const caps = p.kind === 'video' ? videoCaps(p) : undefined
        const video = caps ? { video: { durations: `${Math.min(...caps.durations)}–${Math.max(...caps.durations)}`, ...(caps.resolutions ? { resolutions: caps.resolutions } : {}), ...(caps.audio ? { audio: true } : {}), ...(caps.maxRefs ? { max_reference_pictures: caps.maxRefs } : {}) } } : {}
        return { id: p.id, name: p.name, kind: p.kind, adapter: p.adapter, model: p.model, ...(p.cost ? { price_per_call: p.cost } : {}), ...video }
      }),
      skills: ctx.skills.list().map((x) => ({ name: x.name, label: x.label, kind: x.kind })),
      kinds: 'llm → text / director nodes; vlm → vision, image-reverse, video-reverse; image → image-gen; video → video-gen; tts → tts',
    }),
  },
  {
    name: 'add_nodes', title: '添加节点',
    description: 'Add nodes and wires to a canvas in one step; also wires between existing nodes (nodes: []). New nodes are laid out to the right of the canvas. Generation nodes get the first model of their kind unless you give `model` (profile id or name).',
    inputSchema: {
      type: 'object', required: ['project_id', 'nodes'],
      properties: {
        project_id: projectId,
        nodes: {
          type: 'array', description: 'nodes to create',
          items: {
            type: 'object', required: ['type'],
            properties: {
              key: { type: 'string', description: 'your name for this node, used by edges in this call' },
              type: { type: 'string', description: 'a node type from list_node_types' },
              label: { type: 'string' },
              text: { type: 'string', description: 'prompt / script / notes / subject description' },
              params: { type: 'object', description: 'node params (see list_node_types)' },
              model: { type: 'string', description: 'model profile id or name' },
              asset_id: { type: 'string', description: 'image / video / audio input nodes: the uploaded asset' },
            },
          },
        },
        edges: {
          type: 'array', description: 'wires; from / to = a key from this call or an existing node id',
          items: { type: 'object', required: ['from', 'to'], properties: { from: { type: 'string' }, from_port: { type: 'string' }, to: { type: 'string' }, to_port: { type: 'string' } } },
        },
      },
    },
    run: async (a, ctx) => {
      const p = project(ctx, a)
      const r = addToGraph(ctx, p.graph, Array.isArray(a.nodes) ? (a.nodes as NodeSpec[]) : [], Array.isArray(a.edges) ? (a.edges as EdgeSpec[]) : [])
      saveGraph(ctx, p.id, r.graph, 'add_nodes')
      return { created: r.created, edges_added: r.edges, ...(r.warnings.length ? { warnings: r.warnings } : {}) }
    },
  },
  {
    name: 'update_node', title: '修改节点',
    description: 'Change a node: label, text (prompt), params (merged; null removes one), model, asset (input nodes) or position.',
    inputSchema: {
      type: 'object', required: ['project_id', 'node_id'],
      properties: {
        project_id: projectId, node_id: { type: 'string' }, label: { type: 'string' }, text: { type: 'string' },
        params: { type: 'object' }, model: { type: 'string', description: 'model profile id or name' }, asset_id: { type: 'string' },
        position: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' } } },
      },
    },
    run: async (a, ctx) => {
      const p = project(ctx, a)
      const r = updateInGraph(ctx, p.graph, need(a, 'node_id'), a as NodePatch)
      saveGraph(ctx, p.id, r.graph, 'update_node')
      return { ok: true, ...(r.warnings.length ? { warnings: r.warnings } : {}) }
    },
  },
  {
    name: 'group_nodes', title: '分组',
    description: 'Frame some nodes in a named group on the canvas (to organise it, e.g. one group per scene). Groups never run; nodes inside move with the frame in the app.',
    inputSchema: { type: 'object', required: ['project_id', 'node_ids'], properties: { project_id: projectId, node_ids: { type: 'array', items: { type: 'string' } }, name: { type: 'string' } } },
    run: async (a, ctx) => {
      const p = project(ctx, a)
      const r = groupInGraph(p.graph, ids(a.node_ids) ?? [], s(a.name) ?? '分组')
      saveGraph(ctx, p.id, r.graph, 'group_nodes')
      return { group_id: r.id }
    },
  },
  {
    name: 'character_studio', title: '角色工坊',
    description: 'Import a character card (CCv1/v2/v3 JSON, SillyTavern PNG with hidden metadata stripped, Markdown or TXT) or create/expand an @character subject on the canvas, together with consistent character generation nodes (sheet, 1×3 turnaround, front/side/back/portrait, 2×3 expressions, 2×3 emotions, costume details). Pass subject_node_id to update an existing @character and append new generation views without changing its @handle. Never starts paid generation: call estimate and run(confirm_cost: true) afterwards.',
    inputSchema: {
      type: 'object', required: ['project_id'],
      properties: {
        project_id: projectId,
        subject_node_id: { type: 'string', description: 'optional: existing subject node id to edit and expand in place' },
        card_path: { type: 'string', description: 'absolute local path to a .json, .png (CCv2/CCv3 or plain image), .txt, .md, .jpg or .webp file (desktop / local server only)' },
        card_json: { description: 'CCv1 / CCv2 / CCv3 character card JSON object or JSON string' },
        card_text: { type: 'string', description: 'plain text or Markdown character profile' },
        name: { type: 'string', description: 'character name (overrides or supplies the card name)' },
        description: { type: 'string', description: 'character appearance, clothing and traits (overrides or supplies the card description)' },
        reference_asset_ids: { type: 'array', items: { type: 'string' }, description: `optional reference image asset ids (up to ${MAX_SUBJECT_IMAGES}); when subject_node_id is given and this is omitted, existing subject images are kept` },
        template: { type: 'string', enum: CHARACTER_TEMPLATES.map((t) => t.id), description: 'editorial (3:4 artbook) | sci-fi (16:9 game asset sheet) | portrait (16:9 semi-realistic 3D 4-view)' },
        outputs: { type: 'array', items: { type: 'string', enum: CHARACTER_OUTPUTS.map((o) => o.id) }, description: 'deliverables to create (pass [] to only create/update the @character subject); defaults to ["sheet", "turnaround", "expressions"]' },
        model: { type: 'string', description: 'optional image model profile id or name (default: first image model)' },
      },
    },
    run: async (a, ctx) => {
      const p = project(ctx, a)
      const subjectNodeId = s(a.subject_node_id)?.trim()
      const existingSubject = subjectNodeId ? p.graph.nodes.find((n) => n.id === subjectNodeId && n.type === 'subject') : undefined
      if (subjectNodeId && !existingSubject) throw new ToolError(`画布上没有角色主体节点 ${subjectNodeId}`)

      let importedName = ''
      let importedDesc = ''
      const cardRefs: SubjectImage[] = []

      const cardPath = s(a.card_path)?.trim()
      if (cardPath) {
        if (!ctx.localFiles) throw new ToolError('这个服务不在你的电脑上：请用 card_json / card_text 和 upload_asset 代替 card_path')
        if (!isAbsolute(cardPath) || !existsSync(cardPath) || !statSync(cardPath).isFile()) {
          throw new ToolError(`找不到角色卡文件 ${cardPath}（需要绝对路径）`)
        }
        if (statSync(cardPath).size > 20 * 1024 * 1024) throw new ToolError('角色卡或参考图不能超过 20 MB')
        const rawBytes = new Uint8Array(readFileSync(cardPath))
        const fileName = cardPath.split(/[\\/]/).pop() || 'card'
        let parsed
        try { parsed = await parseCharacterCard(new File([rawBytes], fileName)) } catch (e) { throw new ToolError((e as Error).message) }
        importedName = parsed.name
        importedDesc = parsed.description
        if (parsed.reference) {
          const cleanBytes = Buffer.from(await parsed.reference.arrayBuffer())
          try {
            const meta = ctx.assets.put(cleanBytes, parsed.reference.type || 'image/png', parsed.reference.name || fileName)
            cardRefs.push({ assetId: meta.id, mime: meta.mime })
          } catch (e) {
            if (e instanceof QuotaError) throw new ToolError(e.message)
            throw new ToolError(`无法保存角色参考图：${(e as Error).message}`)
          }
        }
      } else if (a.card_json !== undefined && a.card_json !== null) {
        if (typeof a.card_json !== 'string' && (typeof a.card_json !== 'object' || Array.isArray(a.card_json))) {
          throw new ToolError('card_json 需要是角色卡 JSON 对象或字符串')
        }
        try {
          const parsed = parseCharacterJson(a.card_json as string | Record<string, unknown>)
          importedName = parsed.name
          importedDesc = parsed.description
        } catch (e) { throw new ToolError((e as Error).message) }
      } else if (s(a.card_text)?.trim()) {
        try {
          const parsed = parseCharacterText(s(a.card_text)!, s(a.name) || '未命名角色')
          importedName = parsed.name
          importedDesc = parsed.description
        } catch (e) { throw new ToolError((e as Error).message) }
      }

      const fallbackExistingName = existingSubject
        ? String(existingSubject.data.label || existingSubject.data.params?.name || '').replace(/^@+/, '').trim()
        : ''
      const name = (s(a.name)?.trim() || importedName || fallbackExistingName).slice(0, 120)
      if (!name) throw new ToolError('缺少角色名称：请提供 name，或导入带角色姓名的角色卡')
      const description = (s(a.description) !== undefined ? s(a.description)!.trim() : importedDesc || (existingSubject?.data.text ?? '').trim()).slice(0, 12000)

      const explicitRefIds = Array.isArray(a.reference_asset_ids) ? ids(a.reference_asset_ids) ?? [] : undefined
      const resolvedExplicitRefs: SubjectImage[] = (explicitRefIds ?? []).slice(0, MAX_SUBJECT_IMAGES).map((id) => {
        const asset = ctx.assets.get(id)
        if (!asset) throw new ToolError(`找不到参考图素材 ${id}（先用 upload_asset 上传）`)
        if (!asset.mime.startsWith('image/')) throw new ToolError(`素材 ${id} 是 ${asset.mime}，角色参考图需要是图片`)
        return { assetId: asset.id, mime: asset.mime }
      })
      const existingRefs: SubjectImage[] = existingSubject && explicitRefIds === undefined
        ? ((Array.isArray(existingSubject.data.params?.images) ? existingSubject.data.params.images : []) as SubjectImage[])
            .filter((x) => x && typeof x.assetId === 'string' && typeof x.mime === 'string')
        : []
      const references = [...cardRefs, ...(explicitRefIds !== undefined ? resolvedExplicitRefs : existingRefs)]
        .filter((r, i, all) => all.findIndex((x) => x.assetId === r.assetId) === i)
        .slice(0, MAX_SUBJECT_IMAGES)

      const rawTemplate = s(a.template)?.trim() || 'editorial'
      if (!VALID_TEMPLATES.has(rawTemplate)) {
        throw new ToolError(`不支持的 template「${rawTemplate}」（可选：${CHARACTER_TEMPLATES.map((t) => t.id).join(' | ')}）`)
      }
      const template = rawTemplate as CharacterTemplateId

      const rawOutputs = a.outputs === undefined
        ? ['sheet', 'turnaround', 'expressions']
        : Array.isArray(a.outputs) ? a.outputs.map((x) => String(x)) : null
      if (!rawOutputs || rawOutputs.some((x) => !VALID_OUTPUTS.has(x))) {
        throw new ToolError(`outputs 参数无效（可选：${CHARACTER_OUTPUTS.map((o) => o.id).join(' | ')}，或传 [] 仅保存角色）`)
      }
      const selectedOutputs = rawOutputs as CharacterOutputId[]
      if (selectedOutputs.length && !description && !references.length) {
        throw new ToolError('生成角色视图需要提供角色描述（description / 角色卡）或至少一张参考图')
      }

      const profileId = s(a.model)?.trim()
        ? resolveModel(ctx, 'image-gen', a.model).id
        : ctx.store.listProfiles().find((pr) => pr.kind === 'image')?.id

      const views = characterViews({ name, description }, template, selectedOutputs)
      const anchor = views.length && !references.length ? characterAnchor({ name, description }, template) : undefined

      if (existingSubject) {
        const expanded = expandCharacterCanvas(
          p.graph,
          existingSubject.id,
          { name, description, references, outputs: views, anchor, profileId },
          undefined,
          genId,
        )
        if (expanded.graph.nodes.length > MAX_NODES) throw new ToolError(`添加后画布将超过 ${MAX_NODES} 个节点上限`)
        saveGraph(ctx, p.id, expanded.graph, 'character_studio')
        return {
          subject_node_id: expanded.subjectId,
          handle: `@${expanded.handle}`,
          updated_existing: true,
          reference_count: references.length,
          ...(expanded.anchorNodeId ? { anchor_node_id: expanded.anchorNodeId } : {}),
          output_nodes: expanded.outputNodes.map((n, i) => ({
            node_id: n.id,
            output: views[i]?.id,
            label: n.data.label,
            aspect: views[i]?.aspect,
          })),
          initial_run_node_ids: expanded.initialRun,
          hint: expanded.initialRun.length
            ? (expanded.anchorNodeId
                ? '该角色尚无参考图：先用 estimate + run(node_ids: initial_run_node_ids, confirm_cost: true) 生成身份锚点，完成后锚点会自动写入主体并可继续运行其余视图。'
                : '先调用 estimate 查看费用并征得用户同意，再用 run(node_ids: initial_run_node_ids, confirm_cost: true) 生成角色视图。')
            : '角色主体已更新；在任何提示词里写 @角色名 即可复用设定与参考图。',
        }
      }

      const inUse = new Set(subjectsOf(p.graph).map((sub) => sub.name))
      const handle = characterHandle(name, inUse)
      const built = buildCharacterCanvas(
        { name, description, references, outputs: views, anchor, profileId },
        handle,
        { x: 0, y: 0 },
        genId,
      )
      const origin = built.graph.nodes[0]!.position
      const spot = findFreeSpot(p.graph.nodes, origin, built.graph.nodes[0]!.data.size ?? { w: 340, h: 380 })
      const shiftedNodes = built.graph.nodes.map((n) => ({
        ...n,
        position: { x: n.position.x + spot.x - origin.x, y: n.position.y + spot.y - origin.y },
      }))
      const frames = shiftedNodes.filter(isGroup)
      const restNodes = shiftedNodes.filter((n) => !isGroup(n))
      const merged: ProjectGraph = {
        version: 1,
        nodes: [...frames, ...p.graph.nodes, ...restNodes],
        edges: [...p.graph.edges, ...built.graph.edges],
      }
      if (merged.nodes.length > MAX_NODES) throw new ToolError(`添加后画布将超过 ${MAX_NODES} 个节点上限`)
      saveGraph(ctx, p.id, merged, 'character_studio')
      return {
        subject_node_id: built.subjectId,
        handle: `@${handle}`,
        updated_existing: false,
        reference_count: references.length,
        ...(built.anchorNodeId ? { anchor_node_id: built.anchorNodeId } : {}),
        output_nodes: (built.outputNodes ?? []).map((n, i) => ({
          node_id: n.id,
          output: views[i]?.id,
          label: n.data.label,
          aspect: views[i]?.aspect,
        })),
        initial_run_node_ids: built.initialRun,
        hint: built.initialRun.length
          ? (built.anchorNodeId
              ? '该角色尚无参考图：先用 estimate + run(node_ids: initial_run_node_ids, confirm_cost: true) 生成身份锚点，完成后锚点会自动写入主体并可继续运行其余视图。'
              : '先调用 estimate 查看费用并征得用户同意，再用 run(node_ids: initial_run_node_ids, confirm_cost: true) 生成角色视图。')
          : '已创建角色主体；在任何提示词里写 @角色名 即可复用设定与参考图。',
      }
    },
  },
  {
    name: 'split_character_grid', title: '切分角色视图或宫格',
    description: 'Slice a multi-panel character sheet or contact sheet on the canvas into standalone image nodes locally with FFmpeg (free, no model call): 1×3 turnaround (正面/侧面/背面), 2×3 expressions, 2×3 emotions, or any rows×cols grid. Optionally backfills open reference slots on the @character subject node so downstream storyboard and video nodes reuse the clean single-angle views.',
    inputSchema: {
      type: 'object', required: ['project_id', 'node_id'],
      properties: {
        project_id: projectId,
        node_id: { type: 'string', description: 'an image node or an image-gen node that has an image result' },
        preset: { type: 'string', enum: Object.keys(CHARACTER_SPLIT_PRESETS), description: 'turnaround (1×3 正/侧/背) | expressions (2×3 六表情) | emotions (2×3 六情绪); defaults to the node\'s own character preset when present' },
        rows: { type: 'integer', description: '1–8 (used when preset is omitted)' },
        cols: { type: 'integer', description: '1–8 (used when preset is omitted)' },
        subject_node_id: { type: 'string', description: 'optional @character subject node id to backfill with sliced images (defaults to the node\'s linked character subject)' },
        sync_subject: { type: 'boolean', description: 'default true: backfill open reference slots (up to 4) on the linked @character subject' },
      },
    },
    run: async (a, ctx) => {
      const p = project(ctx, a)
      const nodeId = need(a, 'node_id')
      const node = p.graph.nodes.find((n) => n.id === nodeId)
      if (!node) throw new ToolError(`画布上没有节点 ${nodeId}`)
      const img = imageOfNode(node, ctx.store.listNodeOutputs(p.id))
      const asset = img && ctx.assets.get(img.assetId)
      if (!asset) throw new ToolError('这个节点上还没有图片结果：请先上传图片或运行该生图节点')

      const rawPreset = s(a.preset)?.trim() ?? (isCharacterSplitPreset(node.data.params?.characterSplitPreset) ? node.data.params.characterSplitPreset : undefined)
      if (rawPreset !== undefined && !isCharacterSplitPreset(rawPreset)) {
        throw new ToolError(`不支持的 preset「${rawPreset}」（可选：turnaround | expressions | emotions）`)
      }
      const preset = rawPreset as CharacterSplitPresetId | undefined
      if (!preset && (a.rows === undefined || a.cols === undefined)) {
        throw new ToolError('请指定 preset（turnaround / expressions / emotions），或同时提供 rows 与 cols（1–8）')
      }

      const linkedSubjectId = s(a.subject_node_id)?.trim()
        ?? (typeof node.data.params?.characterSubjectId === 'string' ? node.data.params.characterSubjectId : undefined)
      const subjectNode = linkedSubjectId ? p.graph.nodes.find((n) => n.id === linkedSubjectId && n.type === 'subject') : undefined
      if (s(a.subject_node_id)?.trim() && !subjectNode) {
        throw new ToolError(`画布上没有主体节点 ${s(a.subject_node_id)!.trim()}`)
      }
      const handle = typeof subjectNode?.data.params?.name === 'string' ? subjectNode.data.params.name : undefined
      const plan = characterSplitCells(
        preset ?? { rows: Number(a.rows) || 1, cols: Number(a.cols) || 1 },
        { handle, sourceLabel: node.data.label },
      )
      if (p.graph.nodes.length + plan.cells.length + 1 > MAX_NODES) {
        throw new ToolError(`切分后画布将超过 ${MAX_NODES} 个节点上限`)
      }

      try {
        const { ffmpeg } = await requireFfmpeg()
        const info = await probe(asset.file)
        const W = info.width ?? 0, H = info.height ?? 0
        if (W < plan.cols || H < plan.rows) throw new ToolError('无法读取原图尺寸，或图片尺寸过小无法切分')

        const sliced = await withTemp(ctx.assets.dataDir, async (dir) => {
          const items: { row: number; col: number; label: string; assetId: string; mime: string }[] = []
          for (const [i, cell] of plan.cells.entries()) {
            const sx = Math.round(cell.x * W), sy = Math.round(cell.y * H)
            const sw = Math.max(1, Math.round((cell.x + cell.w) * W) - sx)
            const sh = Math.max(1, Math.round((cell.y + cell.h) * H) - sy)
            const outFile = join(dir, `cell-${i}.png`)
            const r = await runCmd(
              ffmpeg,
              ['-hide_banner', '-loglevel', 'error', '-y', '-i', asset.file, '-frames:v', '1', '-vf', `crop=${sw}:${sh}:${sx}:${sy}`, outFile],
              { timeoutMs: 60_000 },
            )
            if (r.code !== 0) throw new MediaError(`切分第 ${i + 1} 格失败：${r.stderr.slice(-240)}`)
            const savedAsset = ctx.assets.put(readFileSync(outFile), 'image/png', `${cell.fileStem}.png`)
            items.push({ row: cell.row, col: cell.col, label: cell.label, assetId: savedAsset.id, mime: savedAsset.mime })
          }
          return items
        })

        const placed = placeSplitNodes(
          ctx.store.getProject(p.id)!.graph,
          node.id,
          { groupLabel: plan.groupLabel, rows: plan.rows, cols: plan.cols, width: W, height: H, items: sliced },
          { subjectId: a.sync_subject === false ? undefined : subjectNode?.id },
          genId,
        )
        saveGraph(ctx, p.id, placed.graph, 'split_character_grid')
        return {
          group_id: placed.groupNode.id,
          preset: preset ?? null,
          rows: plan.rows,
          cols: plan.cols,
          created_nodes: placed.imageNodes.map((n, i) => ({
            node_id: n.id,
            label: n.data.label,
            asset_id: sliced[i]!.assetId,
          })),
          synced_subject_references: placed.syncedReferences,
        }
      } catch (e) {
        if (e instanceof MediaError || e instanceof QuotaError) throw new ToolError(e.message)
        throw e
      }
    },
  },
  {
    name: 'import_drama', title: '导入短剧工程',
    description: 'Bring a short-drama project made with the shuohao-skills pipeline onto a canvas: outline / cast / art / script / storyboard JSON (any subset). Characters, scenes and props become subjects (@name), each storyboard segment a group with one keyframe image node per cut and one video node with its prompt (Seedance structure, or the file\'s H3 prompt for MiniMax H3), and an export node with the segments in order. Give the files as JSON objects, or as absolute local paths on this machine.',
    inputSchema: {
      type: 'object', required: ['project_id'],
      properties: {
        project_id: projectId,
        files: { type: 'object', description: 'any of outline, cast, art, script, storyboard: the parsed JSON (or its text)', properties: { outline: {}, cast: {}, art: {}, script: {}, storyboard: {} } },
        paths: { type: 'array', items: { type: 'string' }, description: 'absolute paths of the JSON files (each recognised by its shape; desktop / local server only)' },
        protocol: { type: 'string', enum: ['seedance', 'h3'], description: 'default: follows the first video model' },
      },
    },
    run: async (a, ctx) => {
      const p = project(ctx, a)
      let files: unknown = a.files
      const paths = ids(a.paths)
      if (paths?.length) {
        if (!ctx.localFiles) throw new ToolError('这个服务不在你的电脑上：请把文件内容放在 files 里')
        files = paths.slice(0, 10).map((f) => {
          if (!isAbsolute(f) || !existsSync(f) || !statSync(f).isFile()) throw new ToolError(`找不到文件 ${f}（需要绝对路径）`)
          if (statSync(f).size > 20 * 1024 * 1024) throw new ToolError(`${f} 超过 20 MB`)
          return readFileSync(f, 'utf8')
        })
      }
      const r = importDrama(ctx, p.graph, files, a.protocol)
      saveGraph(ctx, p.id, r.graph, 'import_drama')
      return { imported: r.kinds, ...r.counts, protocol: r.protocol, ...(r.warnings.length ? { warnings: r.warnings } : {}), hint: 'Subjects can get reference pictures in the app (subject node → 生成参考图组 or 角色工坊); run the keyframes first, then the videos.' }
    },
  },
  {
    name: 'split_shots', title: '拆镜头',
    description: 'Split a video on the canvas into its shots, locally with FFmpeg (no model, nothing paid): a keyframe picture per shot, each shot as its own clip, and the original soundtrack, as nodes in groups beside the video. Use it to study or remake a reference video: the keyframes work as references / first frames, the clips as timeline material. The node is an uploaded video node or any node with a video result.',
    inputSchema: {
      type: 'object', required: ['project_id', 'node_id'],
      properties: {
        project_id: projectId, node_id: { type: 'string' },
        threshold: { type: 'number', description: 'cut sensitivity 0.05–0.9, default 0.3 (lower finds more cuts)' },
        max_shots: { type: 'integer', description: `1–${SPLIT_MAX_SHOTS}, default 30` },
        clips: { type: 'boolean', description: 'cut each shot out as a clip (default true)' },
        audio: { type: 'boolean', description: 'extract the soundtrack (default true)' },
      },
    },
    run: async (a, ctx) => {
      const p = project(ctx, a)
      const node = p.graph.nodes.find((n) => n.id === String(a.node_id ?? ''))
      if (!node) throw new ToolError(`画布上没有节点 ${String(a.node_id)}`)
      const video = videoOfNode(node, ctx.store.listNodeOutputs(p.id))
      const asset = video && ctx.assets.get(video.assetId)
      if (!asset) throw new ToolError('这个节点上没有视频：先上传或生成一段视频')
      try {
        const split = await splitShots(ctx.assets, asset.file, { threshold: a.threshold as number, maxShots: a.max_shots as number, clips: a.clips !== false, audio: a.audio !== false })
        const r = shotsToGraph(ctx.store.getProject(p.id)!.graph, node.id, split, String(node.data.label ?? '视频'))
        saveGraph(ctx, p.id, r.graph, 'split_shots')
        return { shots: split.shots.map((s, i) => ({ shot: i + 1, start: Math.round(s.start * 100) / 100, end: Math.round(s.end * 100) / 100 })), clips: split.shots.filter((s) => s.clip).length, audio: !!split.audio, added_nodes: r.added, ...(split.warnings.length ? { warnings: split.warnings } : {}) }
      } catch (e) {
        if (e instanceof MediaError) throw new ToolError(e.message)
        throw e
      }
    },
  },
  {
    name: 'list_versions', title: '画布版本记录', annotations: { readOnlyHint: true },
    description: 'Earlier versions of a canvas, newest first. One is kept automatically before a save replaces the canvas (at most every 5 minutes, and always before a save that removes many nodes), before a restore, and when someone saves one by hand. Use it to undo larger changes with restore_version.',
    inputSchema: { type: 'object', required: ['project_id'], properties: { project_id: projectId } },
    run: async (a, ctx) => {
      const p = project(ctx, a)
      return { versions: ctx.store.listSnapshots(p.id).map((v) => ({ version_id: v.id, at: v.createdAt, reason: v.reason, ...(v.label ? { label: v.label } : {}), nodes: v.nodes, edges: v.edges })) }
    },
  },
  {
    name: 'restore_version', title: '恢复画布版本', annotations: { destructiveHint: true },
    description: 'Put a canvas back to an earlier version (version_id from list_versions). The canvas as it is now is kept first as a "before-restore" version, so this can itself be undone. Results of nodes that still exist are kept. Ask the person before restoring over their work.',
    inputSchema: { type: 'object', required: ['project_id', 'version_id'], properties: { project_id: projectId, version_id: { type: 'string' } } },
    run: async (a, ctx) => {
      const p = project(ctx, a)
      const snap = ctx.store.getSnapshot(p.id, String(a.version_id ?? ''))
      if (!snap) throw new ToolError(`没有这个版本 ${String(a.version_id)}（用 list_versions 查看）`)
      if (ctx.engine.isRunning(p.id)) throw new ToolError('画布正在运行，等运行结束（wait_for_run）后再恢复')
      const backup = ctx.store.addSnapshot(p.id, p.graph, 'before-restore')
      const saved = ctx.store.saveProject(p.id, { graph: snap.graph }, { snapshot: false })!
      hubFor(ctx.store).emit({ kind: 'project', projectId: p.id, rev: saved.updatedAt, source: 'agent' })
      return { restored: snap.createdAt, nodes: snap.nodes, edges: snap.edges, backup_version_id: backup.id, hint: 'To undo, restore backup_version_id.' }
    },
  },
  {
    name: 'remove', title: '删除节点或连线', annotations: { destructiveHint: true },
    description: 'Delete nodes (with their wires) and / or single wires from a canvas.',
    inputSchema: {
      type: 'object', required: ['project_id'],
      properties: {
        project_id: projectId, node_ids: { type: 'array', items: { type: 'string' } },
        edges: { type: 'array', items: { type: 'object', required: ['from', 'to'], properties: { from: { type: 'string' }, from_port: { type: 'string' }, to: { type: 'string' }, to_port: { type: 'string' } } } },
      },
    },
    run: async (a, ctx) => {
      const p = project(ctx, a)
      if (ctx.engine.isRunning(p.id)) throw new ToolError('画布正在运行，等运行结束（wait_for_run）后再删除')
      const r = removeFromGraph(p.graph, ids(a.node_ids) ?? [], Array.isArray(a.edges) ? (a.edges as EdgeSpec[]) : [])
      saveGraph(ctx, p.id, r.graph, 'remove')
      return { removed_nodes: r.nodes, removed_edges: r.edges }
    },
  },
  {
    name: 'upload_asset', title: '上传素材',
    description: 'Bring a picture, video or audio file in, from a local file path (this machine) or base64 data. With project_id it is also added as an input node (or as a subject picture with subject_node_id).',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'absolute path of a local file (desktop / local server only)' },
        data_base64: { type: 'string' }, mime: { type: 'string', description: 'with data_base64, e.g. image/png' },
        name: { type: 'string' }, project_id: { type: 'string', description: 'also add an input node to this canvas' },
      },
    },
    run: async (a, ctx) => {
      let bytes: Buffer, mime: string, name: string
      const path = s(a.path)
      if (path) {
        if (!ctx.localFiles) throw new ToolError('这个服务不在你的电脑上：请用 data_base64 上传')
        if (!isAbsolute(path) || !existsSync(path)) throw new ToolError(`找不到文件 ${path}（需要绝对路径）`)
        const st = statSync(path)
        if (!st.isFile()) throw new ToolError(`${path} 不是文件`)
        if (st.size > 512 * 1024 * 1024) throw new ToolError('文件超过 512 MB')
        mime = EXT_MIME[extname(path).toLowerCase()] ?? ''
        if (!mime) throw new ToolError(`不支持的文件类型 ${extname(path)}（支持 ${Object.keys(EXT_MIME).join(' ')}）`)
        bytes = readFileSync(path)
        name = path.split(/[\\/]/).pop()!
      } else {
        const b64 = s(a.data_base64)
        mime = (s(a.mime) ?? '').toLowerCase()
        if (!b64 || !/^(image|video|audio)\//.test(mime)) throw new ToolError('需要 path，或 data_base64 + mime（image/… video/… audio/…）')
        bytes = Buffer.from(b64, 'base64')
        if (!bytes.length) throw new ToolError('data_base64 是空的')
        name = s(a.name) ?? 'upload'
      }
      let meta
      try { meta = ctx.assets.put(bytes, mime, (s(a.name) ?? name).slice(0, 200)) } catch (e) {
        if (e instanceof QuotaError) throw new ToolError(e.message)
        throw new ToolError(`无法保存这个文件：${(e as Error).message}`)
      }
      const out: Json = { asset_id: meta.id, mime: meta.mime, size: meta.size }
      if (s(a.project_id)) {
        const p = project(ctx, a)
        const type = meta.mime.split('/')[0]!
        const r = addToGraph(ctx, p.graph, [{ key: 'file', type, label: name.slice(0, 40), asset_id: meta.id }], [])
        saveGraph(ctx, p.id, r.graph, 'upload_asset')
        out.node_id = r.created.file
      }
      return out
    },
  },
  {
    name: 'estimate', title: '预估费用', annotations: { readOnlyHint: true },
    description: 'What a run would do without starting it: which nodes call a model (and which are reused from cache), and the total of the person\'s per-call prices.',
    inputSchema: { type: 'object', required: ['project_id'], properties: { project_id: projectId, node_ids: nodeIdsSchema, force: { type: 'boolean', description: 'ignore cached results of the target nodes' } } },
    run: async (a, ctx) => {
      const p = project(ctx, a)
      const e = ctx.engine.estimate(p.id, p.graph, { nodeIds: ids(a.node_ids), force: a.force === true })
      return estimateSummary(e)
    },
  },
  {
    name: 'run', title: '运行',
    description: 'Run a canvas (or some nodes and what they need). Paid generation needs confirm_cost: true — call estimate first and tell the person the cost. Returns a run id at once, or waits up to wait_seconds for the result.',
    inputSchema: {
      type: 'object', required: ['project_id'],
      properties: {
        project_id: projectId, node_ids: nodeIdsSchema,
        force: { type: 'boolean', description: 'generate again even if the inputs did not change' },
        confirm_cost: { type: 'boolean', description: 'the person agreed to the paid calls in the estimate' },
        wait_seconds: { type: 'number', description: '0–600: wait for the run to finish (default 0)' },
      },
    },
    run: async (a, ctx) => {
      const p = project(ctx, a)
      if (ctx.engine.isRunning(p.id)) throw new ToolError(`这个画布正在运行（run_id ${ctx.engine.activeRun(p.id)}）：用 wait_for_run 等它结束，或 cancel_run`)
      const nodeIds = ids(a.node_ids)
      const unknown = nodeIds?.filter((id) => !p.graph.nodes.some((n) => n.id === id))
      if (unknown?.length) throw new ToolError(`画布上没有节点 ${unknown.join(', ')}`)
      const est = ctx.engine.estimate(p.id, p.graph, { nodeIds, force: a.force === true })
      const paid = est.items.filter((i) => !i.cached && (i.generative || (i.cost?.amount ?? 0) > 0))
      if (paid.length && a.confirm_cost !== true) {
        return { started: false, needs_confirmation: true, ...estimateSummary(est), hint: '这次运行会调用付费模型。把预估告诉用户，得到同意后带 confirm_cost: true 再调用 run。' }
      }
      const runId = ctx.engine.start(p.id, p.graph, { nodeIds, force: a.force === true })
      hubFor(ctx.store).emit({ kind: 'run', projectId: p.id, runId, source: 'agent' })
      const wait = Math.min(600, Math.max(0, Number(a.wait_seconds) || 0))
      if (!wait) return { started: true, run_id: runId, hint: '用 wait_for_run 等待结果。' }
      return { started: true, ...(await waitRun(ctx, runId, wait * 1000)) }
    },
  },
  {
    name: 'wait_for_run', title: '等待运行', annotations: { readOnlyHint: true },
    description: 'Wait until a run finishes (or timeout_seconds pass) and report each node\'s status, errors and short results.',
    inputSchema: { type: 'object', required: ['run_id'], properties: { run_id: { type: 'string' }, timeout_seconds: { type: 'number', description: '0–600, default 120' } } },
    run: async (a, ctx) => waitRun(ctx, need(a, 'run_id'), Math.min(600, Math.max(0, a.timeout_seconds === undefined ? 120 : Number(a.timeout_seconds) || 0)) * 1000),
  },
  {
    name: 'cancel_run', title: '停止运行',
    description: 'Stop a run. Remote jobs that already started may still finish on the provider\'s side.',
    inputSchema: { type: 'object', required: ['run_id'], properties: { run_id: { type: 'string' } } },
    run: async (a, ctx) => ({ cancelled: ctx.engine.cancel(need(a, 'run_id')) }),
  },
  {
    name: 'get_results', title: '读取结果', annotations: { readOnlyHint: true },
    description: 'The current results of nodes: full text, storyboards (all shots), and media as asset ids (with a local file path when the canvas runs on this machine). Each result has a result_key (for tag_results), its review tag if any, and the batch entry it came from.',
    inputSchema: { type: 'object', required: ['project_id'], properties: { project_id: projectId, node_ids: { type: 'array', items: { type: 'string' }, description: 'default: every node with a result' } } },
    run: async (a, ctx) => {
      const p = project(ctx, a)
      const want = ids(a.node_ids)
      const rows = ctx.store.listNodeOutputs(p.id).filter((o) => !want || want.includes(o.nodeId))
      return {
        results: rows.map((o) => {
          const n = p.graph.nodes.find((x) => x.id === o.nodeId)
          return { node_id: o.nodeId, label: n?.data.label ?? n?.type, type: n?.type, finished_at: o.finishedAt, versions: o.versions, outputs: outputsSummary(o.outputs as NodeOutputs, ctx, true, ctx.store.listResultTags(p.id, o.nodeId)) }
        }).filter((r) => r.type),
      }
    },
  },
  {
    name: 'view_asset', title: '查看素材', annotations: { readOnlyHint: true },
    description: 'Look at an asset: an image is returned as an image; a video as three frames (start, middle, end) plus its length; audio as its length.',
    inputSchema: { type: 'object', required: ['asset_id'], properties: { asset_id: { type: 'string' } } },
    run: async (a, ctx) => {
      const asset = ctx.assets.get(need(a, 'asset_id'))
      if (!asset) throw new ToolError('找不到这个素材')
      const head: Content = { type: 'text', text: JSON.stringify({ asset_id: asset.id, mime: asset.mime, size: asset.size, ...(ctx.localFiles ? { path: asset.file } : {}) }) }
      if (asset.mime.startsWith('image/')) return { content: [head, await imageForAgent(ctx, asset.file, asset.mime)] }
      const f = await ffmpegInfo()
      if (!f.ok) return { content: [head, { type: 'text', text: '没有 FFmpeg，无法读取视频 / 音频的内容' }] }
      const info = await probe(asset.file)
      const meta: Content = { type: 'text', text: JSON.stringify({ duration_seconds: Math.round(info.duration * 10) / 10, width: info.width, height: info.height, has_audio: info.hasAudio }) }
      if (!asset.mime.startsWith('video/')) return { content: [head, meta] }
      const frames = await withTemp(ctx.assets.dataDir, async (dir) => {
        const out: Content[] = []
        for (const [i, t] of [0.05, 0.5, 0.95].entries()) {
          const file = join(dir, `f${i}.jpg`)
          try { await extractFrame(asset.file, Math.max(0, info.duration * t), file, 768); out.push({ type: 'image', data: readFileSync(file).toString('base64'), mimeType: 'image/jpeg' }) } catch { /* a frame that can't be read is skipped */ }
        }
        return out
      })
      return { content: [head, meta, ...frames] }
    },
  },
  {
    name: 'pick_result', title: '选用结果',
    description: 'A node that made several results (count > 1): keep result number `index` (0-based) as the one that flows downstream. All stay in the node\'s versions.',
    inputSchema: { type: 'object', required: ['project_id', 'node_id', 'index'], properties: { project_id: projectId, node_id: { type: 'string' }, index: { type: 'number' } } },
    run: async (a, ctx) => {
      const p = project(ctx, a)
      if (ctx.engine.isRunning(p.id)) throw new ToolError('画布正在运行，等运行结束后再选用')
      const nodeId = need(a, 'node_id')
      const cur = ctx.store.getNodeOutput(p.id, nodeId)
      const list = (cur?.outputs as Record<string, unknown[]> | undefined)?.out
      const index = Number(a.index)
      if (!cur || !Array.isArray(list) || !Number.isInteger(index) || index < 0 || index >= list.length) throw new ToolError('没有这个结果')
      if (list.some((v) => !!(v as { batch?: unknown })?.batch)) throw new ToolError('这是批量结果（每条一个），不能只选用其中一个：用 tag_results 标记好的结果')
      const outputs = { ...(cur.outputs as Record<string, unknown[]>), out: [list[index]] }
      ctx.store.setNodeOutput(p.id, nodeId, cur.cacheKey, outputs)
      ctx.store.addNodeVersion(p.id, nodeId, cur.cacheKey, outputs)
      hubFor(ctx.store).emit({ kind: 'outputs', projectId: p.id, nodeIds: [nodeId] })
      return { ok: true }
    },
  },
  {
    name: 'tag_results', title: '标记结果',
    description: 'Review: mark results of a node good / maybe / reject (or none to clear), by the result_key get_results gives each result. The person sees the same tags in 复核 (review mode).',
    inputSchema: {
      type: 'object', required: ['project_id', 'node_id', 'tags'],
      properties: {
        project_id: projectId, node_id: { type: 'string' },
        tags: { type: 'array', maxItems: 200, items: { type: 'object', required: ['result_key', 'tag'], properties: { result_key: { type: 'string' }, tag: { type: 'string', enum: ['good', 'maybe', 'reject', 'none'] } } } },
      },
    },
    run: async (a, ctx) => {
      const p = project(ctx, a)
      const nodeId = need(a, 'node_id')
      if (!p.graph.nodes.some((n) => n.id === nodeId)) throw new ToolError(`画布上没有节点 ${nodeId}`)
      const list = Array.isArray(a.tags) ? (a.tags as Json[]).slice(0, 200) : []
      if (!list.length) throw new ToolError('tags 需要至少一项 { result_key, tag }')
      const bad = list.filter((t) => !isResultKey(t.result_key) || !(t.tag === 'none' || isResultTag(t.tag)))
      if (bad.length) throw new ToolError('result_key 用 get_results 返回的值；tag 是 good / maybe / reject / none')
      for (const t of list) ctx.store.setResultTag(p.id, nodeId, t.result_key as string, t.tag === 'none' ? null : (t.tag as ResultTag))
      hubFor(ctx.store).emit({ kind: 'outputs', projectId: p.id, nodeIds: [nodeId] })
      return { tags: ctx.store.listResultTags(p.id, nodeId) }
    },
  },
  {
    name: 'prompt_guide', title: '提示词写法', annotations: { readOnlyHint: true },
    description: 'How to write a prompt for a specific image / video model (the same rules the app\'s prompt optimiser uses). Give a generation node, or a model profile.',
    inputSchema: { type: 'object', properties: { project_id: { type: 'string' }, node_id: { type: 'string' }, model: { type: 'string', description: 'model profile id or name' } } },
    run: async (a, ctx) => {
      let type = 'image-gen', model: unknown = a.model
      if (s(a.node_id)) {
        const p = project(ctx, a)
        const n = p.graph.nodes.find((x) => x.id === a.node_id)
        if (!n) throw new ToolError(`画布上没有节点 ${String(a.node_id)}`)
        if (n.type !== 'image-gen' && n.type !== 'video-gen') throw new ToolError('只有图片 / 视频生成节点有提示词写法')
        type = n.type
        model = n.data.profileId ?? model
      }
      const profile = model ? ctx.store.listProfiles().find((x) => x.id === model || x.name.toLowerCase() === String(model).toLowerCase()) : undefined
      if (profile && profile.kind !== 'image' && profile.kind !== 'video') throw new ToolError(`「${profile.name}」不是图片或视频模型`)
      const kind = profile?.kind === 'video' || type === 'video-gen' ? 'video' : 'image'
      const family = promptFamily({ kind, adapter: profile?.adapter, model: profile?.model })
      return {
        family, label: PROMPT_FAMILY_LABEL[family], ...(profile ? { model: profile.model } : {}),
        rules: promptGuide(family),
        also: [
          'Keep the person\'s intent: subjects, names, counts, quoted text and numbers stay as they are.',
          kind === 'video' ? 'With a first frame wired in, describe only what moves and how the camera moves.' : 'Text that must appear in the picture goes in quotes.',
          'A subject node is referenced as @name; its description is added to the prompt automatically.',
        ],
      }
    },
  },
  {
    name: 'asset_packs', title: '浏览与载入素材包',
    description: 'List installed or built-in .hzpack Asset Packs (action="list"), inspect a pack\'s @subjects / assets / prompts (action="get"), import a local .hzpack file on desktop/local servers (action="import_file"), or install a pack / subject / prompt into a project canvas (action="install").',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'get', 'install', 'import_file'], description: 'default "list"' },
        pack_id: { type: 'string', description: 'required for get / install' },
        project_id: { type: 'string', description: 'optional target canvas id when action="install" places @subjects or media nodes onto a canvas' },
        item_kind: { type: 'string', enum: ['all', 'subject', 'asset', 'prompt'], description: 'default "all" when action="install"' },
        item_id: { type: 'string', description: 'subject id/name, asset id, or prompt id when installing a single item' },
        file_path: { type: 'string', description: 'local absolute path to a .hzpack / .zip / .json pack when action="import_file" (desktop/local only)' },
      },
    },
    run: async (a, ctx) => {
      const packs = ctx.packs ?? new PackStore(ctx.assets.dataDir)
      const act = s(a.action)?.trim() || 'list'
      if (act === 'list') {
        return { packs: packs.list() }
      }
      if (act === 'get') {
        const pid = need(a, 'pack_id')
        const detail = packs.get(pid)
        if (!detail) throw new ToolError(`找不到素材包「${pid}」`)
        return { pack: detail }
      }
      if (act === 'import_file') {
        if (!ctx.localFiles) throw new ToolError('只有桌面版或本机开放式服务端支持从本地路径导入素材包')
        const fp = need(a, 'file_path')
        if (!isAbsolute(fp) || !existsSync(fp)) throw new ToolError(`找不到本地素材包文件：${fp}`)
        try {
          const imported = packs.importBuffer(readFileSync(fp), 'user')
          hubFor(ctx.store).emit({ kind: 'packs' })
          return { pack: imported }
        } catch (e) {
          if (e instanceof AssetPackError) throw new ToolError(e.message)
          throw e
        }
      }
      if (act === 'install') {
        const pid = need(a, 'pack_id')
        const projId = s(a.project_id)?.trim()
        const proj = projId ? project(ctx, { project_id: projId }) : undefined
        const ik = s(a.item_kind)
        const itemKind = ik === 'subject' || ik === 'asset' || ik === 'prompt' ? ik : 'all'
        try {
          const before = proj ? proj.graph : undefined
          const res = packs.installToWorkspace(pid, ctx.store, ctx.assets, {
            projectId: proj?.id,
            itemKind,
            itemId: s(a.item_id)?.trim(),
          })
          if (proj && before && res.rev) {
            const updated = ctx.store.getProject(proj.id)!
            const summary = diffSummary(diffGraphs(before, updated.graph))
            const client = clientNames.get(ctx.store) ?? 'Agent'
            const rec = ctx.store.addAgentChange({ projectId: proj.id, client, tool: 'asset_packs', summary, nodeIds: res.addedNodeIds, before, after: updated.graph })
            hubFor(ctx.store).emit({
              kind: 'project',
              projectId: proj.id,
              rev: res.rev,
              source: 'mcp',
              change: { id: rec.id, client, summary, nodeIds: res.addedNodeIds },
            })
          }
          return { result: res }
        } catch (e) {
          if (e instanceof AssetPackError || e instanceof QuotaError) throw new ToolError(e.message)
          throw e
        }
      }
      throw new ToolError(`不支持的 action「${act}」`)
    },
  },
  {
    name: 'plugins', title: '浏览与接入插件',
    description: 'List installed or built-in provider protocol & ComfyUI workflow plugins (action="list"), inspect a plugin manifest (action="get"), import a local .json / ComfyUI workflow_api.json / .zip plugin on desktop/local servers (action="import_file"), or create a model profile from a plugin (action="create_profile").',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'get', 'import_file', 'create_profile'], description: 'default "list"' },
        plugin_id: { type: 'string', description: 'required for get / create_profile' },
        file_path: { type: 'string', description: 'local absolute path to a plugin .json, ComfyUI workflow_api.json, or .zip when action="import_file"' },
        name: { type: 'string', description: 'optional model profile name when action="create_profile"' },
        endpoint: { type: 'string', description: 'optional custom endpoint URL when action="create_profile"' },
        model: { type: 'string', description: 'optional model ID / checkpoint name when action="create_profile"' },
      },
    },
    run: async (a, ctx) => {
      const plugins = ctx.plugins ?? new PluginStore(ctx.assets.dataDir)
      const act = s(a.action)?.trim() || 'list'
      if (act === 'list') return { plugins: plugins.list() }
      if (act === 'get') {
        const pid = need(a, 'plugin_id')
        const detail = plugins.get(pid)
        if (!detail) throw new ToolError(`找不到插件「${pid}」`)
        return { plugin: detail }
      }
      if (act === 'import_file') {
        if (!ctx.localFiles) throw new ToolError('只有桌面版或本机开放式服务端支持从本地路径导入插件或 ComfyUI 工作流')
        const fp = need(a, 'file_path')
        if (!isAbsolute(fp) || !existsSync(fp)) throw new ToolError(`找不到本地插件文件：${fp}`)
        try {
          const imported = plugins.importBuffer(readFileSync(fp), 'user', fp.split(/[\\/]/).pop())
          hubFor(ctx.store).emit({ kind: 'plugins' })
          return { plugins: imported, count: imported.length }
        } catch (e) {
          if (e instanceof PluginManifestError) throw new ToolError(e.message)
          throw e
        }
      }
      if (act === 'create_profile') {
        const pid = need(a, 'plugin_id')
        const detail = plugins.get(pid)
        if (!detail) throw new ToolError(`找不到插件「${pid}」`)
        const base = profileInputFromPlugin(detail)
        const v = validateProfileInput({
          ...base,
          ...(s(a.name)?.trim() ? { name: s(a.name)!.trim() } : {}),
          ...(s(a.endpoint)?.trim() ? { endpoint: s(a.endpoint)!.trim() } : {}),
          ...(s(a.model)?.trim() ? { model: s(a.model)!.trim() } : {}),
        })
        if (!v.ok) throw new ToolError(v.error)
        const created = ctx.store.createProfile(v.value)
        const { secretRef: _omit, ...pub } = created
        return { profile: pub, note: detail.pluginKind === 'comfy-workflow' ? '已创建 ComfyUI 模型档案；确保本机 ComfyUI 已启动即可在画布中使用。' : '已创建协议插件模型档案；如需 API Key 请提醒用户在「设置 → 模型档案」补填密钥。' }
      }
      throw new ToolError(`不支持的 action「${act}」`)
    },
  },
]

function estimateSummary(e: ReturnType<Engine['estimate']>) {
  const calls = e.items.filter((i) => !i.cached)
  return {
    calls: calls.map((i) => ({
      node_id: i.nodeId, label: i.label, model: i.profileName, paid: i.generative || (i.cost?.amount ?? 0) > 0, count: i.count, ...(i.cost ? { cost: i.cost } : {}),
      ...(i.batch ? { entries: i.batch.items, reused_entries: i.batch.cached, ...(i.batch.over ? { error: `批量展开后超过单次上限 ${MAX_BATCH_RUNS} 次：减少条目或改用配对（params.batchJoin: "zip"）` } : {}) } : {}),
    })),
    cached: e.items.filter((i) => i.cached).length,
    totals: e.totals,
    ...(e.unpriced ? { unpriced: e.unpriced, note: `${e.unpriced} 个调用没有设置单价（在模型档案里设置后才能算出总价）` } : {}),
  }
}

export const MCP_TOOL_NAMES = TOOLS.map((t) => t.name)

// ---------------------------------------------------------------- JSON-RPC

interface RpcRequest { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown }
const rpcError = (id: unknown, code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } })
const ok = (id: unknown, result: unknown) => ({ jsonrpc: '2.0', id, result })

/** One JSON-RPC message → its answer (null for notifications and answers from the client). */
export async function handleMcpMessage(msg: unknown, ctx: McpContext): Promise<unknown | null> {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return rpcError(null, -32600, 'Invalid Request')
  const m = msg as RpcRequest
  const isRequest = m.id !== undefined && m.id !== null
  if (typeof m.method !== 'string') return isRequest ? rpcError(m.id, -32600, 'Invalid Request') : null // a response to us: ignore
  if (!isRequest) return null // notifications (initialized, cancelled, …) need no answer
  const params = (m.params && typeof m.params === 'object' ? m.params : {}) as Json
  switch (m.method) {
    case 'initialize': {
      const who = clientLabel(params.clientInfo)
      if (who) clientNames.set(ctx.store, who)
      const asked = s(params.protocolVersion)
      const protocolVersion = asked && (MCP_PROTOCOLS as readonly string[]).includes(asked) ? asked : MCP_PROTOCOLS[0]
      return ok(m.id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: MCP_SERVER_NAME, title: 'Haizhu Infinity Canvas', version: ctx.version },
        instructions: MCP_INSTRUCTIONS,
      })
    }
    case 'ping': return ok(m.id, {})
    case 'tools/list':
      return ok(m.id, { tools: TOOLS.map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema, ...(t.annotations ? { annotations: t.annotations } : {}) })) })
    case 'tools/call': {
      const tool = TOOLS.find((t) => t.name === params.name)
      if (!tool) return rpcError(m.id, -32602, `Unknown tool: ${String(params.name)}`)
      const args = (params.arguments && typeof params.arguments === 'object' ? params.arguments : {}) as Json
      try {
        const r = await tool.run(args, ctx)
        if (Array.isArray((r as ToolResult).content)) return ok(m.id, r)
        return ok(m.id, { content: [{ type: 'text', text: JSON.stringify(r) }] })
      } catch (e) {
        // what the agent can fix is a tool error it reads; anything else is logged here and summarised
        if (e instanceof ToolError || e instanceof CanvasEditError) return ok(m.id, { content: [{ type: 'text', text: e.message }], isError: true })
        console.error(`[hzc] mcp tool ${tool.name} failed:`, e)
        return ok(m.id, { content: [{ type: 'text', text: `出错了：${(e as Error).message}` }], isError: true })
      }
    }
    case 'resources/list': return ok(m.id, { resources: [] })
    case 'prompts/list': return ok(m.id, { prompts: [] })
    default: return rpcError(m.id, -32601, `Method not found: ${m.method}`)
  }
}
