import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { access, chmod, lstat, mkdir, open, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { constants, existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DEFAULT_MODEL_BASE_URL, DEFAULT_MODEL_NAME, safeKeyLabel } from './model-client.js'
import { normalizeConfig } from './recall.js'
import { sessionOnly, validRoute } from './dsh-model.js'

const HOME = os.homedir()
const DSH_HOME = process.env.DSH_HOME || path.join(HOME, '.dsh')
const MAX_KEYS = 20
// Legacy records have no ID. Keep it stable across list/remove in this host
// without rewriting on read or exposing a reusable fingerprint of the key.
const legacyIdSalt = randomBytes(32)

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
  dshRoute: null,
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
    dshRoute: input.dshRoute === undefined ? defaults.dshRoute ?? null : input.dshRoute,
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
    const label = typeof row?.label === 'string' ? row.label : ''
    records.push({
      id: typeof row?.id === 'string' && row.id !== '' ? row.id : createHmac('sha256', legacyIdSalt).update(key).digest('hex'),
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
    label: safeKeyLabel(label, keys),
    masked: maskKey(key),
    createdAt,
  }))
}

function knownSettings(settings) {
  return Object.fromEntries(Object.entries(settings).filter(([key]) => Object.hasOwn(DEFAULT_SETTINGS, key)))
}

export function publicSettings(settings, keys = []) {
  const visibleKeys = publicKeys(keys)
  return { ...knownSettings(settings), keyCount: visibleKeys.length, keys: visibleKeys }
}

function invalidFile(file) {
  // JSON.parse errors can quote the offending input, including raw keys.
  return Object.assign(new Error(`${path.basename(file)} 格式无效，请检查或恢复原文件。`), { code: 'INVALID_CONFIG' })
}

async function readJson(file) {
  let raw
  try {
    if (!(await lstat(file)).isFile()) throw invalidFile(file)
    raw = await readFile(file, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return {}
    if (error.code === 'INVALID_CONFIG') throw error
    throw Object.assign(new Error(`无法读取 ${path.basename(file)}，请检查文件权限。`), { code: error.code })
  }
  let value
  try {
    value = JSON.parse(raw)
  } catch {
    throw invalidFile(file)
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw invalidFile(file)
  return value
}

function checkedSettings(input) {
  if (input.dshRoute != null && !validRoute(input.dshRoute)) throw invalidFile(settingsFile())
  for (const field of ['store', 'command']) {
    if (!(field in input)) continue
    const value = input[field]
    if (typeof value !== 'string' || !value.trim() || value.includes('\0') || value.length > 4096) throw invalidFile(settingsFile())
  }
  if ('modelBaseUrl' in input) {
    let url
    try { url = new URL(input.modelBaseUrl) } catch { throw invalidFile(settingsFile()) }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || input.modelBaseUrl.length > 2000) {
      throw invalidFile(settingsFile())
    }
  }
  // Reject misplaced secrets rather than deleting them on the next settings edit.
  if (input.opencodeKey || (input.keys != null && !(Array.isArray(input.keys) && !input.keys.length))) {
    throw invalidFile(settingsFile())
  }
  for (const [name, value] of Object.entries(knownSettings(input))) {
    const expected = typeof DEFAULT_SETTINGS[name]
    if (expected === 'number') {
      const numeric = typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')
      if (!numeric || !Number.isFinite(Number(value))) throw invalidFile(settingsFile())
    } else if (typeof value !== expected) {
      throw invalidFile(settingsFile())
    }
  }
  return input
}

function checkedKeys(input, previous = []) {
  const rows = input.keys ?? []
  const records = normalizeKeyRecords(input)
  if (('version' in input && input.version !== 1) ||
      ('opencodeKey' in input && typeof input.opencodeKey !== 'string') ||
      ('keys' in input && !Array.isArray(input.keys)) ||
      (rows.length && input.opencodeKey?.trim() && !records.some(({ key }) => key === input.opencodeKey.trim())) ||
      (rows.length && records.length !== rows.length) ||
      new Set(records.map(({ id }) => id)).size !== records.length ||
      (!('keys' in input) && !('opencodeKey' in input) && Object.keys(input).length)) {
    throw invalidFile(secretsFile())
  }
  // A label may still reference a removed key. Scrub before publishing or
  // saving, but reject unsafe identifiers rather than silently changing them.
  const sensitive = [...previous, ...records]
  for (const row of records) {
    row.label = safeKeyLabel(row.label, sensitive)
    if (sensitive.some(({ key }) => row.id.includes(key) || row.createdAt.includes(key))) throw invalidFile(secretsFile())
  }
  return records
}

async function writeJson(file, value) {
  const dir = path.dirname(file)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  if (!(await lstat(dir)).isDirectory()) throw new Error('agent-memory 配置目录必须是普通目录。')
  await chmod(dir, 0o700)
  const temp = `${file}.${randomUUID()}.tmp`
  const handle = await open(temp, 'wx', 0o600)
  try {
    try {
      await handle.chmod(0o600)
      await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`)
      await handle.sync()
    } finally {
      await handle.close()
    }
    await rename(temp, file)
  } catch (error) {
    await unlink(temp)
    throw error
  }
}

export async function loadKeys() {
  return checkedKeys(await readJson(secretsFile()))
}

// Independent hosts cannot share an in-memory queue. Fail closed on contention
// (including a stale crash lock) rather than guessing that a writer is gone.
async function withWriteLock(operation) {
  const dir = settingsDir()
  await mkdir(dir, { recursive: true, mode: 0o700 })
  if (!(await lstat(dir)).isDirectory()) throw new Error('配置目录必须是普通目录。')
  const lock = path.join(dir, '.write.lock')
  try {
    await writeFile(lock, String(process.pid), { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    throw Object.assign(new Error('配置正在写入，请刷新后重试。'), { status: 409 })
  }
  try { return await operation() } finally { await unlink(lock) }
}

// Compare the host's snapshot with both files under the same lock. A second
// host can change either one between opening the panel and saving an edit.
function checkSnapshot(stored, keys, expected) {
  if (!expected) return
  const { settings, keys: previous } = expected
  // Removed overrides revert to the bundle defaults, not the old live value.
  const current = normalizeSettings(stored, expected.defaults ?? settings)
  if (current.store !== settings.store || current.command !== settings.command ||
      current.modelBaseUrl !== settings.modelBaseUrl || current.modelModel !== settings.modelModel ||
      current.dshRoute?.provider !== settings.dshRoute?.provider || current.dshRoute?.model !== settings.dshRoute?.model ||
      previous.length !== keys.length || keys.some(({ id, key }, i) => previous[i].id !== id || previous[i].key !== key)) {
    throw Object.assign(new Error('其他实例已更改路径、模型或密钥，请重启当前实例后重新确认。'), { status: 409 })
  }
}

function changeKeys(update, expected) {
  return withWriteLock(async () => {
    const current = await loadKeys()
    if (expected) checkSnapshot(checkedSettings(await readJson(settingsFile())), current, expected)
    const keys = checkedKeys({ keys: update(current) }, current)
    await writeJson(secretsFile(), { version: 1, keys })
    return keys
  })
}

export async function saveKeys(keys) {
  await changeKeys(() => keys)
}

export async function addOpenCodeKey(key, label = '', expected) {
  const value = typeof key === 'string' ? key.trim() : ''
  if (value.length < 8) throw new Error('API Key 太短。')
  if (value.length > 8000) throw new Error('API Key 太长。')
  if (/[^\x21-\x7e]/.test(value)) throw Object.assign(new Error('API Key 不能包含空白或非 ASCII 字符。'), { status: 400 })
  return changeKeys(keys => {
    if (keys.some((item) => item.key === value)) throw new Error('这个 API Key 已经存在。')
    if (keys.length >= MAX_KEYS) throw new Error(`最多保存 ${MAX_KEYS} 个 API Key。`)
    return [...keys, {
      id: randomUUID(),
      label,
      key: value,
      createdAt: new Date().toISOString(),
    }]
  }, expected)
}

export async function removeOpenCodeKey(id, expected) {
  return changeKeys(keys => {
    const next = keys.filter((key) => key.id !== id)
    if (next.length === keys.length) throw Object.assign(new Error('找不到这个 API Key。'), { status: 404 })
    return next
  }, expected)
}

/**
 * Load persisted settings, layered over the bundle patch config. Keys are kept
 * out of settings.json and returned separately for the host's own use; the
 * public projection only exposes masked values.
 */
export async function loadSettings(config = {}) {
  const defaults = normalizeSettings(checkedSettings(config), DEFAULT_SETTINGS)
  const [stored, keys] = await Promise.all([
    readJson(settingsFile()),
    loadKeys(),
  ])
  const settings = normalizeSettings(checkedSettings(stored), defaults)
  return { settings, keys, defaults }
}

export async function saveSettings(settings, defaults, expected) {
  const patch = checkedSettings(knownSettings(settings))
  return withWriteLock(async () => {
    const file = settingsFile()
    const { opencodeKey: _key, keys: _keys, keyCount: _count, ...stored } = checkedSettings(await readJson(file))
    const keys = await loadKeys()
    checkSnapshot(stored, keys, expected)
    const current = normalizeSettings(stored, defaults)
    if (keys.length && patch.modelBaseUrl !== undefined && patch.modelBaseUrl !== current.modelBaseUrl) {
      // The host may already know about keys the confirming panel never saw.
      const ids = expected?.expectedKeyIds
      if (expected?.confirmKeyReuse !== patch.modelBaseUrl || !Array.isArray(ids) ||
          ids.length !== keys.length || keys.some(({ id }, i) => id !== ids[i])) {
        throw Object.assign(new Error('更换地址前请刷新并重新确认要复用的密钥。'), { status: 409 })
      }
    }
    const merged = { ...stored, ...patch }
    const next = defaults ? normalizeSettings(merged, defaults) : null
    await writeJson(file, next ? { ...stored, ...next } : merged)
    return next
  })
}

export function settingsFileInfo() {
  return { dir: settingsDir(), settings: settingsFile(), secrets: secretsFile() }
}

// Bound both outstanding filesystem calls and retained metadata. Large stores
// are still counted in full, even when they exceed the job cache.
const SCAN_WORKERS = 8
const MAX_CACHED_JOBS = 16_384
let jobCache = new Map()

async function countFiles(dir, visit) {
  const total = { files: 0, bytes: 0 }
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (error) {
    return error.code === 'ENOENT' ? total : null
  }
  const pending = entries.values()
  let incomplete = false
  async function worker() {
    for (const entry of pending) {
      if (!entry.isFile()) continue
      const file = path.join(dir, entry.name)
      let info
      try {
        info = await lstat(file, { bigint: true })
      } catch (error) {
        if (error.code !== 'ENOENT') incomplete = true
        continue // The worker may have removed it after readdir.
      }
      if (!info.isFile()) continue
      total.files += 1
      total.bytes += Number(info.size)
      if (visit) await visit(file, info)
    }
  }
  await Promise.all(Array.from({ length: Math.min(entries.length, SCAN_WORKERS) }, worker))
  return incomplete ? null : total
}

async function fileInfo(file) {
  try {
    const info = await stat(file)
    return { exists: true, bytes: info.size, mtime: info.mtime.toISOString() }
  } catch {
    return { exists: false, bytes: 0, mtime: null }
  }
}

async function jobBucket(file) {
  try {
    const state = JSON.parse(await readFile(file, 'utf8'))?.state
    if (state === 'succeeded' || state === 'cancelled') return state
    if (state === 'dead' || state === 'failed') return 'failed'
    return 'active' // Unknown states must not look settled.
  } catch {
    return 'other'
  }
}

/**
 * `write-jobs` is append-mostly: successful and cancelled records stay on disk.
 * Counting every file makes a settled store look permanently backed up, so the
 * UI needs to distinguish active work from history.
 */
async function summarizeWriteJobs(dir) {
  const counts = { active: 0, succeeded: 0, failed: 0, cancelled: 0, other: 0 }
  const previous = jobCache
  const next = new Map()
  const total = await countFiles(dir, async (file, info) => {
    const signature = `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`
    const cached = previous.get(file)
    const bucket = cached?.signature === signature ? cached.bucket : await jobBucket(file)
    counts[bucket] += 1
    // Retry unreadable jobs next time; do not retain deleted files or job bodies.
    if (bucket !== 'other' && next.size < MAX_CACHED_JOBS) next.set(file, { signature, bucket })
  })
  if (!total) return null
  jobCache = next
  return { ...total, ...counts }
}

async function executable(command) {
  // execFile resolves a bare name via PATH, not relative to the store.
  const dirs = command.includes(path.sep) ? [''] : (process.env.PATH ?? '/usr/bin:/bin').split(path.delimiter)
  for (const dir of dirs) {
    const candidate = dir ? path.join(dir, command) : command
    try {
      if (!(await stat(candidate)).isFile()) continue
      await access(candidate, constants.X_OK)
      return true
    } catch { /* Missing or inaccessible; the next PATH entry may work. */ }
  }
  return false
}

async function scanStore(store) {
  const [root, index, memory, pending, jobs] = await Promise.all([
    stat(store).catch(() => null),
    fileInfo(path.join(store, '.index/index.db')),
    fileInfo(path.join(store, 'MEMORY.md')),
    countFiles(path.join(store, '.state/pending')),
    summarizeWriteJobs(path.join(store, '.state/write-jobs')),
  ])
  return { storeExists: root?.isDirectory() ?? false, index, memory, pending: pending && { ...pending, proposals: pending.files }, jobs }
}

// Share only live filesystem work. Do not retain results after completion or
// share a caller's command, saved model or key summary with other panels.
const scans = new Map()
export async function buildStatus(settings, model = null) {
  const { store, command } = settings
  if (!scans.has(store)) scans.set(store, scanStore(store).finally(() => scans.delete(store)))
  const [status, commandExists] = await Promise.all([scans.get(store), executable(command)])
  return {
    ...status, store, command, commandExists,
    model,
    docsUrl: settings.docsUrl,
    settingsFile: settingsFile(),
  }
}

export function modelSummary(settings, keys = []) {
  if (settings.dshRoute) return { source: 'dsh', ...settings.dshRoute, sessionOnly: sessionOnly(settings.dshRoute.provider) }
  const records = normalizeKeyRecords({ keys })
  return {
    baseUrl: settings.modelBaseUrl,
    model: settings.modelModel,
    keyCount: records.length,
    hasKeys: records.length > 0,
    source: 'plugin',
  }
}
