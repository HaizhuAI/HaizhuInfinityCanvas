import { arch, platform, release, totalmem } from 'node:os'
import type { Store } from './db'
import type { ZipInput } from './zip'

/**
 * 诊断包 (rc.23, the idea from BeefTV's diagnostics bundle): one ZIP to attach to a problem report.
 * It holds what helps to find a fault — versions, system, FFmpeg, a database check, sizes, the model
 * profiles and recent provider jobs — and leaves out what is private: no API keys or access tokens,
 * no prompts, no canvas contents, no file names, only the origin of each model endpoint. Anything in
 * an error message that looks like a key or token is masked.
 */

/** mask what looks like a secret in free text: bearer tokens, sk-/key-style keys, long opaque strings, query secrets */
export function maskSecrets(text: string): string {
  return text
    .replace(/(bearer\s+)[^\s"',]+/gi, '$1***')
    .replace(/([?&](?:key|api_key|apikey|token|access_token|signature|sig|t)=)[^&\s"']+/gi, '$1***')
    .replace(/\b(?:sk|pk|rk|hzc|ghp|gho|xox[abp]|AIza)[-_A-Za-z0-9]{8,}/g, '***')
    .replace(/\b[A-Za-z0-9+/_-]{40,}={0,2}/g, '***')
}

/** an endpoint without path, query or credentials: https://api.example.com */
export function endpointOrigin(endpoint: string): string {
  try { const u = new URL(endpoint); return `${u.protocol}//${u.host}` } catch { return '(无效地址)' }
}

export interface DiagnosticsInput {
  store: Store
  version: string
  ffmpeg: { ok: boolean; version?: string; h264?: boolean; aac?: boolean; error?: string }
  storage: { used: number; quota?: number }
  backups?: { count: number; latest?: string }
  recovery?: unknown
  maxParallel: number
  accounts: boolean
}

export function diagnosticsEntries(d: DiagnosticsInput): ZipInput[] {
  const s = d.store.diagnostics()
  const manifest = {
    format: 'haizhu-diagnostics', version: 1, createdAt: new Date().toISOString(),
    app: d.version,
    // a shared website's operator details stay out of a user's bundle
    system: d.accounts ? { mode: 'accounts' } : { platform: platform(), release: release(), arch: arch(), node: process.versions.node, memoryGB: Math.round(totalmem() / 1073741824) },
    ffmpeg: d.ffmpeg.ok ? { ok: true, version: d.accounts ? undefined : d.ffmpeg.version, h264: d.ffmpeg.h264, aac: d.ffmpeg.aac } : { ok: false, error: d.ffmpeg.error && maskSecrets(d.ffmpeg.error) },
    database: { check: s.check, sizeMB: s.sizeMB },
    storage: { usedMB: Math.round(d.storage.used / 1048576), quotaMB: d.storage.quota ? Math.round(d.storage.quota / 1048576) : undefined },
    backups: d.backups, recovery: d.recovery,
    maxParallel: d.maxParallel,
    counts: s.counts,
  }
  const profiles = d.store.listProfiles().map((p) => ({
    id: p.id, kind: p.kind, adapter: p.adapter, model: p.model, endpoint: endpointOrigin(p.endpoint),
    hasKey: s.keyed.has(p.id), priced: !!p.cost,
    // which defaults are set, not their values (they can hold custom headers)
    defaults: Object.keys(p.defaults ?? {}),
  }))
  const jobs = s.jobs.map((j) => JSON.stringify({ ...j, error: j.error ? maskSecrets(j.error) : undefined })).join('\n')
  const readme = [
    '海柱无限画布 · 诊断包',
    '',
    '用来排查问题。包含：版本与系统、FFmpeg 状态、数据库检查结果与大小、素材占用、模型档案（只有类型、适配器、模型名和服务地址的域名）、最近 200 个服务商任务的状态与错误。',
    '不包含：API Key、访问口令、提示词、画布内容、素材文件与文件名。错误信息里像密钥的内容已替换为 ***。',
    '',
    'manifest.json  版本、系统、FFmpeg、数据库、存储、备份、数量统计',
    'profiles.json  模型档案（不含 Key）',
    'jobs.jsonl     最近的服务商任务（每行一个）',
  ].join('\r\n')
  return [
    { name: 'README.txt', data: Buffer.from(`﻿${readme}\r\n`, 'utf8') },
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2)) },
    { name: 'profiles.json', data: Buffer.from(JSON.stringify(profiles, null, 2)) },
    { name: 'jobs.jsonl', data: Buffer.from(jobs ? `${jobs}\n` : '') },
  ]
}
