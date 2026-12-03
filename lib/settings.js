import { chmod, mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { normalizeConfig } from './recall.js'

const HOME = os.homedir()
const DSH_HOME = process.env.DSH_HOME || path.join(HOME, '.dsh')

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
  modelProvider: '',
  modelModel: '',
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
    modelProvider: typeof input.modelProvider === 'string' ? input.modelProvider.trim().slice(0, 200) : defaults.modelProvider,
    modelModel: typeof input.modelModel === 'string' ? input.modelModel.trim().slice(0, 200) : defaults.modelModel,
    docsUrl: httpUrl(input.docsUrl, defaults.docsUrl),
    timeoutMs: integer(input.timeoutMs, defaults.timeoutMs, 200, 10_000),
    limit: integer(input.limit, defaults.limit, 1, 10),
    maxItems: integer(input.maxItems, defaults.maxItems, 1, 5),
    maxChars: integer(input.maxChars, defaults.maxChars, 200, 4000),
    maxQueryChars: integer(input.maxQueryChars, defaults.maxQueryChars, 200, 8000),
    dedupeTtlMs: integer(input.dedupeTtlMs, defaults.dedupeTtlMs, 0, 24 * 60 * 60 * 1000),
    tailMessages: integer(input.tailMessages, defaults.tailMessages, 2, 20),
  }
}

export function publicSettings(settings, keySet) {
  const { opencodeKey: _ignored, ...visible } = settings
  return {
    ...visible,
    opencodeKeySet: keySet === true,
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

/**
 * Load persisted settings, layered over the bundle patch config. The secret is
 * kept out of settings.json and only merged into the returned object for the
 * host's own use; publicSettings() strips it before anything crosses the wire.
 */
export async function loadSettings(config = {}) {
  const defaults = normalizeSettings(config, DEFAULT_SETTINGS)
  const stored = await readJson(settingsFile(), {})
  const secrets = await readJson(secretsFile(), {})
  const settings = normalizeSettings({ ...defaults, ...stored }, defaults)
  const opencodeKey = typeof secrets.opencodeKey === 'string' ? secrets.opencodeKey : ''
  return {
    settings: { ...settings, opencodeKey },
    opencodeKeySet: opencodeKey !== '',
  }
}

export async function saveSettings(settings) {
  const { opencodeKey: _ignored, ...persisted } = settings
  await writeJson(settingsFile(), persisted)
}

export async function saveOpencodeKey(key) {
  const secrets = await readJson(secretsFile(), {})
  if (key === '') delete secrets.opencodeKey
  else secrets.opencodeKey = key
  await writeJson(secretsFile(), secrets)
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

export async function buildStatus(settings, model = null) {
  const [index, memory, pending, jobs] = await Promise.all([
    fileInfo(path.join(settings.store, '.index/index.db')),
    fileInfo(path.join(settings.store, 'MEMORY.md')),
    countFiles(path.join(settings.store, '.state/pending')),
    countFiles(path.join(settings.store, '.state/write-jobs')),
  ])
  return {
    store: settings.store,
    command: settings.command,
    commandExists: existsSync(settings.command),
    storeExists: existsSync(settings.store),
    index,
    memory,
    pending,
    jobs,
    model,
    docsUrl: settings.docsUrl,
    settingsFile: settingsFile(),
  }
}

export function modelSummary(ctx, settings) {
  let selected = null
  try {
    selected = ctx?.get?.('agentDefaultModel')?.currentSelection?.() ?? null
  } catch {
    selected = null
  }
  const provider = settings.modelProvider || selected?.provider || ''
  const model = settings.modelModel || selected?.model || ''
  return {
    provider,
    model,
    source: settings.modelProvider || settings.modelModel ? 'settings' : 'dsh-default',
    defaultProvider: selected?.provider ?? '',
    defaultModel: selected?.model ?? '',
  }
}
