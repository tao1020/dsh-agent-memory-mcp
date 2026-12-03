import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DEFAULT_MODEL_BASE_URL, DEFAULT_MODEL_NAME } from './model-client.js'
import { normalizeConfig } from './recall.js'

const HOME = os.homedir()
const DSH_HOME = process.env.DSH_HOME || path.join(HOME, '.dsh')
const MAX_KEYS = 20

export function settingsDir() {
  return path.join(process.env.DSH_HOME || DSH_HOME, 'agent-memory')
}

export function settingsFile() {
  return path.join(settingsDir(), 'settings.json')
}

export function secretsFile() {
  return path.join(settingsDir(), 'secrets.json')
}

export const DEFAULT_DOCS_URL = 'https://github.com/tao1020/dsh-agent-memory-mcp#readme'

const MEM_CANDIDATES = [
  process.env.AGENT_MEMORY_BIN,
  path.join(HOME, 'code/upstream/agent-memory/.venv/bin/mem'),
  path.join(HOME, '.local/bin/mem'),
].filter((value) => typeof value === 'string' && value.trim() !== '')

const STORE_CANDIDATES = [
  process.env.AGENT_MEMORY_STORE,
  path.join(HOME, 'agent-memory-store'),
  path.join(DSH_HOME, 'agent-memory-store'),
].filter((value) => typeof value === 'string' && value.trim() !== '')

export const DEFAULT_SETTINGS = Object.freeze({
  ...normalizeConfig({}),
  command: firstExisting(MEM_CANDIDATES, 'mem'),
  store: firstExisting(STORE_CANDIDATES, path.join(HOME, 'agent-memory-store')),
  modelBaseUrl: DEFAULT_MODEL_BASE_URL,
  modelModel: DEFAULT_MODEL_NAME,
  docsUrl: DEFAULT_DOCS_URL,
})

function firstExisting(candidates, fallback) {
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return fallback
}

function text(value, fallback, max = 2000) {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim()
  return trimmed === '' ? fallback : trimmed.slice(0, max)
}

function httpUrl(value, fallback) {
  const candidate = text(value, fallback, 2000)
  try {
    const parsed = new URL(candidate)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? candidate : (fallback || DEFAULT_DOCS_URL)
  } catch {
    return fallback
  }
}

function integer(value, fallback, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(n)))
}

/**
 * Validate the subset of settings the settings page may change. Unknown keys are
 * ignored on purpose: a stale client must not be able to write arbitrary files or
 * command lines through the RPC surface.
 */
export function normalizeSettings(raw, defaults = DEFAULT_SETTINGS) {
  const input = raw !== null && typeof raw === 'object' ? raw : {}
  const recall = normalizeConfig({
    ...defaults,
    ...input,
  })
  return {
    ...recall,
    command: text(input.command, defaults.command, 4096),
    store: text(input.store, defaults.store, 4096),
    modelBaseUrl: httpUrl(input.modelBaseUrl, defaults.modelBaseUrl || DEFAULT_SETTINGS.modelBaseUrl),
    modelModel: text(input.modelModel, defaults.modelModel || DEFAULT_SETTINGS.modelModel, 200),
    docsUrl: httpUrl(input.docsUrl, defaults.docsUrl || DEFAULT_DOCS_URL),
    timeoutMs: integer(input.timeoutMs, defaults.timeoutMs, 200, 10_000),
    limit: integer(input.limit, defaults.limit, 1, 10),
    maxItems: integer(input.maxItems, defaults.maxItems, 1, 5),
    maxChars: integer(input.maxChars, defaults.maxChars, 200, 4000),
    maxQueryChars: integer(input.maxQueryChars, defaults.maxQueryChars, 200, 8000),
    dedupeTtlMs: integer(input.dedupeTtlMs, defaults.dedupeTtlMs, 0, 24 * 60 * 60 * 1000),
    tailMessages: integer(input.tailMessages, defaults.tailMessages, 2, 20),
  }
}

function normalizeKeyRecords(raw) {
  const input = raw !== null && typeof raw === 'object' ? raw : {}
  let rows = Array.isArray(input.keys) ? input.keys : []
  if (rows.length === 0 && typeof input.opencodeKey === 'string' && input.opencodeKey.trim() !== '') {
    rows = [{ key: input.opencodeKey, label: 'OpenCode key' }]
  }
  const seen = new Set()
  const records = []
  for (const row of rows.slice(0, MAX_KEYS)) {
    const key = typeof row?.key === 'string' ? row.key.trim() : ''
    if (key === '' || seen.has(key)) continue
    seen.add(key)
    const label = typeof row?.label === 'string' ? row.label.trim().slice(0, 80) : ''
    records.push({
      id: typeof row?.id === 'string' && row.id !== '' ? row.id : randomUUID(),
      label,
      key,
      createdAt: typeof row?.createdAt === 'string' && row.createdAt !== ''
        ? row.createdAt
        : new Date().toISOString(),
    })
  }
  return records
}

export function maskKey(key) {
  const value = String(key ?? '')
  if (value.length <= 8) return '••••••••'
  return `${value.slice(0, 4)}…${value.slice(-4)}`
}

export function publicKeys(keys = []) {
  return normalizeKeyRecords({ keys }).map(({ id, label, key, createdAt }) => ({
    id,
    label,
    masked: maskKey(key),
    createdAt,
  }))
}

export function publicSettings(settings, keys = []) {
  const { opencodeKey: _ignored, keys: _keys, keyCount: _count, ...visible } = settings
  const safeKeys = normalizeKeyRecords({ keys })
  return {
    ...visible,
    keyCount: safeKeys.length,
    keys: publicKeys(safeKeys),
  }
}

async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch {
    return fallback
  }
}

async function writeJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
  await rename(temp, file)
  await chmod(file, 0o600).catch(() => {})
}

export async function loadKeys() {
  return normalizeKeyRecords(await readJson(secretsFile(), {}))
}

export async function saveKeys(keys) {
  await writeJson(secretsFile(), { version: 1, keys: normalizeKeyRecords({ keys }) })
}

export async function addOpenCodeKey(key, label = '') {
  const value = typeof key === 'string' ? key.trim() : ''
  if (value.length < 8) throw new Error('API Key 太短。')
  if (value.length > 8000) throw new Error('API Key 太长。')
  const keys = await loadKeys()
  if (keys.some((item) => item.key === value)) throw new Error('这个 API Key 已经存在。')
  if (keys.length >= MAX_KEYS) throw new Error(`最多保存 ${MAX_KEYS} 个 API Key。`)
  keys.push({
    id: randomUUID(),
    label: typeof label === 'string' ? label.trim().slice(0, 80) : '',
    key: value,
    createdAt: new Date().toISOString(),
  })
  await saveKeys(keys)
  return keys
}

export async function removeOpenCodeKey(id) {
  const keys = await loadKeys()
  const next = keys.filter((key) => key.id !== id)
  if (next.length === keys.length) throw Object.assign(new Error('找不到这个 API Key。'), { status: 404 })
  await saveKeys(next)
  return next
}

/**
 * Load persisted settings, layered over the bundle patch config. Keys are kept
 * out of settings.json and returned separately for the host's own use; the
 * public projection only exposes masked values.
 */
export async function loadSettings(config = {}) {
  const defaults = normalizeSettings(config, DEFAULT_SETTINGS)
  const [stored, keys] = await Promise.all([
    readJson(settingsFile(), {}),
    loadKeys(),
  ])
  const settings = normalizeSettings({ ...defaults, ...stored }, defaults)
  return { settings, keys }
}

export async function saveSettings(settings) {
  const { opencodeKey: _key, keys: _keys, keyCount: _count, ...persisted } = settings
  await writeJson(settingsFile(), persisted)
}

export function settingsFileInfo() {
  return { dir: settingsDir(), settings: settingsFile(), secrets: secretsFile() }
}

async function countFiles(dir) {
  try {
    const entries = await readdir(dir, { withFileTypes: true })
    let files = 0
    let bytes = 0
    for (const entry of entries) {
      if (!entry.isFile()) continue
      files += 1
      try {
        bytes += (await stat(path.join(dir, entry.name))).size
      } catch {
        // A file removed between readdir and stat is simply not counted.
      }
    }
    return { files, bytes }
  } catch {
    return { files: 0, bytes: 0 }
  }
}

async function fileInfo(file) {
  try {
    const info = await stat(file)
    return { exists: true, bytes: info.size, mtime: info.mtime.toISOString() }
  } catch {
    return { exists: false, bytes: 0, mtime: null }
  }
}

const TERMINAL_JOB_STATES = new Set(['succeeded', 'cancelled', 'dead', 'failed'])
const ACTIVE_JOB_STATES = new Set(['pending', 'queued', 'waiting', 'retry', 'leased', 'running', 'claimed'])

/**
 * `write-jobs` is append-mostly: successful and cancelled records stay on disk.
 * Counting every file makes a settled store look permanently backed up, so the
 * UI needs to distinguish active work from history.
 */
async function summarizeWriteJobs(dir) {
  const total = await countFiles(dir)
  const result = {
    ...total,
    active: 0,
    succeeded: 0,
    failed: 0,
    cancelled: 0,
    other: 0,
  }
  let entries = []
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return result
  }
  for (const entry of entries) {
    if (!entry.isFile()) continue
    let state = ''
    try {
      const value = JSON.parse(await readFile(path.join(dir, entry.name), 'utf8'))
      state = typeof value?.state === 'string' ? value.state : ''
    } catch {
      result.other += 1
      continue
    }
    if (state === 'succeeded') result.succeeded += 1
    else if (state === 'cancelled') result.cancelled += 1
    else if (state === 'dead' || state === 'failed') result.failed += 1
    else if (ACTIVE_JOB_STATES.has(state)) result.active += 1
    else if (TERMINAL_JOB_STATES.has(state)) {
      result.other += 1
    } else {
      // Unknown non-terminal records are safer to surface as active than to
      // hide as settled.
      result.active += 1
    }
  }
  return result
}

export async function buildStatus(settings, model = null) {
  const [index, memory, pending, jobs] = await Promise.all([
    fileInfo(path.join(settings.store, '.index/index.db')),
    fileInfo(path.join(settings.store, 'MEMORY.md')),
    countFiles(path.join(settings.store, '.state/pending')),
    summarizeWriteJobs(path.join(settings.store, '.state/write-jobs')),
  ])
  return {
    store: settings.store,
    command: settings.command,
    commandExists: existsSync(settings.command),
    storeExists: existsSync(settings.store),
    index,
    memory,
    pending: { ...pending, proposals: pending.files },
    jobs,
    model,
    docsUrl: settings.docsUrl,
    settingsFile: settingsFile(),
  }
}

export function modelSummary(settings, keys = []) {
  const records = normalizeKeyRecords({ keys })
  return {
    baseUrl: settings.modelBaseUrl,
    model: settings.modelModel,
    keyCount: records.length,
    hasKeys: records.length > 0,
    source: 'plugin',
  }
}
