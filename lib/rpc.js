import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  addOpenCodeKey,
  buildStatus,
  loadSettings,
  modelSummary,
  normalizeSettings,
  publicKeys,
  publicSettings,
  removeOpenCodeKey,
  saveSettings,
  settingsFileInfo,
} from './settings.js'
import { formatHits, recallWithCli } from './recall.js'

const execFileAsync = promisify(execFile)
const MAX_BODY = 1024 * 1024
const ROUTE_PREFIX = '/agent-memory/rpc'
const ROUTE_METHODS = new Set([
  'status',
  'settings-get',
  'settings-set',
  'keys-list',
  'key-add',
  'key-remove',
  'test-connection',
  'health',
  'test-model',
  'recall',
  'distill',
])

function sendJson(res, status, value) {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

function fail(res, status, code, message) {
  sendJson(res, status, { ok: false, error: { code, message } })
}

async function readBody(req) {
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY) throw Object.assign(new Error('request body too large'), { status: 413 })
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (text === '') return {}
  try {
    const parsed = JSON.parse(text)
    return parsed !== null && typeof parsed === 'object' ? parsed : {}
  } catch {
    throw Object.assign(new Error('invalid JSON body'), { status: 400 })
  }
}

function hostnameOf(value) {
  try {
    return new URL(`http://${value}`).hostname.toLowerCase()
  } catch {
    return ''
  }
}

function isLoopback(hostname) {
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]' || hostname === '::1'
}

/**
 * The web server is reachable from the user's browser. Reject cross-site
 * requests and DNS-rebinding style Host headers before reading any body.
 */
function trustedRequest(req, webServer) {
  const host = req.headers.host ?? ''
  const hostname = hostnameOf(host)
  const configured = typeof webServer?.host === 'string' ? webServer.host.toLowerCase() : ''
  if (!isLoopback(hostname) && (configured === '' || configured === '0.0.0.0' || configured === '::' || hostname !== configured)) {
    return false
  }
  const origin = req.headers.origin
  if (typeof origin === 'string' && origin !== '') {
    try {
      if (new URL(origin).host.toLowerCase() !== host.toLowerCase()) return false
    } catch {
      return false
    }
  }
  return true
}

function envFor(settings) {
  const env = { ...process.env }
  if (settings.store !== '') env.AGENT_MEMORY_STORE = settings.store
  return env
}

function friendlyExecError(error) {
  if (error?.code === 'ENOENT') {
    return '找不到 mem 可执行文件；请在设置里填写 Python venv 的 mem 路径。'
  }
  if (error?.killed || error?.signal === 'SIGKILL') {
    return 'mem 命令超时被终止。'
  }
  const stderr = String(error?.stderr ?? '').trim()
  const stdout = String(error?.stdout ?? '').trim()
  return (stderr || stdout || error?.message || 'mem 命令失败').slice(0, 1200)
}

async function runMem(settings, args, timeoutMs) {
  const result = await execFileAsync(settings.command, args, {
    encoding: 'utf8',
    env: envFor(settings),
    timeout: timeoutMs,
    killSignal: 'SIGKILL',
    maxBuffer: 4 * 1024 * 1024,
    windowsHide: true,
  })
  return { stdout: String(result.stdout ?? ''), stderr: String(result.stderr ?? '') }
}

function preview(value, max = 1200) {
  const text = String(value ?? '').trim()
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function parseJson(text) {
  try {
    return JSON.parse(String(text).trim())
  } catch {
    return null
  }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function numberOrNull(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value)
  return null
}

function stringOrNull(value) {
  return typeof value === 'string' && value !== '' ? value : null
}

const PROPOSAL_SAMPLE_LIMIT = 20

/** mem inspect --json reports counts at the top level; keep missing fields null. */
function summarizeInspect(parsed) {
  if (!isRecord(parsed)) return null
  return {
    total: numberOrNull(parsed.total),
    active: numberOrNull(parsed.active),
    invalid: numberOrNull(parsed.invalid),
    dangling: Array.isArray(parsed.dangling_links) ? parsed.dangling_links.length : null,
    unreadable: Array.isArray(parsed.unreadable) ? parsed.unreadable.length : null,
  }
}

/** mem proposals --json lists pending memory proposals; the sample stays small. */
function summarizeProposals(parsed) {
  if (!isRecord(parsed)) return null
  const proposals = Array.isArray(parsed.proposals) ? parsed.proposals : []
  const byKind = {}
  for (const proposal of proposals) {
    const kind = stringOrNull(proposal?.kind) ?? 'unknown'
    byKind[kind] = (byKind[kind] ?? 0) + 1
  }
  const sample = proposals.slice(0, PROPOSAL_SAMPLE_LIMIT).map((proposal) => ({
    id: stringOrNull(proposal?.id),
    kind: stringOrNull(proposal?.kind),
    reason: stringOrNull(proposal?.reason),
    targets: Array.isArray(proposal?.targets) ? proposal.targets.map((target) => String(target)) : [],
    evidence: stringOrNull(proposal?.evidence),
  }))
  return { count: proposals.length, byKind, sample }
}

/** mem dream-status --json uses snake_case and an empty string for "never". */
function summarizeDream(parsed) {
  if (!isRecord(parsed)) return null
  return {
    status: stringOrNull(parsed.status),
    sessionsSince: numberOrNull(parsed.sessions_since),
    completedSessions: numberOrNull(parsed.completed_sessions),
    lastCompletedAt: stringOrNull(parsed.last_completed_at),
    lastError: stringOrNull(parsed.last_error),
    writeSettled: typeof parsed.write_settled === 'boolean' ? parsed.write_settled : null,
  }
}

async function testModel(runtime) {
  const settings = runtime.settings
  if (!runtime.modelClient || typeof runtime.modelClient.complete !== 'function') {
    throw Object.assign(new Error('模型客户端没有初始化。'), { status: 503 })
  }
  if (!Array.isArray(runtime.keys) || runtime.keys.length === 0) {
    throw Object.assign(new Error('请先在“模型”页添加至少一个 API Key。'), { status: 400 })
  }
  const started = Date.now()
  const result = await runtime.modelClient.complete({
    messages: [{ role: 'user', content: 'Reply with exactly: OK' }],
    maxTokens: 32,
  })
  return {
    baseUrl: settings.modelBaseUrl,
    model: result.model,
    keyCount: runtime.keys.length,
    keyLabel: result.keyLabel,
    attempts: result.attempts,
    text: preview(result.text, 2000),
    elapsedMs: Date.now() - started,
  }
}

async function dispatch(ctx, runtime, method, payload) {
  const settings = runtime.settings

  if (method === 'status') {
    return {
      status: await buildStatus(settings, modelSummary(settings, runtime.keys)),
      settings: publicSettings(settings, runtime.keys),
      files: settingsFileInfo(),
    }
  }

  if (method === 'settings-get') {
    return {
      settings: publicSettings(settings, runtime.keys),
      files: settingsFileInfo(),
    }
  }

  if (method === 'settings-set') {
    const next = normalizeSettings({ ...settings, ...(payload.settings ?? {}) }, settings)
    await saveSettings(next)
    Object.assign(settings, next)
    runtime.rebuildModel?.()
    return {
      settings: publicSettings(settings, runtime.keys),
      saved: true,
    }
  }

  if (method === 'keys-list') {
    return {
      keys: publicKeys(runtime.keys),
      keyCount: runtime.keys.length,
    }
  }

  if (method === 'key-add') {
    if (typeof payload.key !== 'string' || payload.key.trim() === '') {
      throw Object.assign(new Error('API Key 不能为空。'), { status: 400 })
    }
    const keys = await addOpenCodeKey(payload.key, payload.label)
    runtime.keys = keys
    runtime.rebuildModel?.()
    return {
      keys: publicKeys(keys),
      keyCount: keys.length,
    }
  }

  if (method === 'key-remove') {
    const keys = await removeOpenCodeKey(String(payload.id ?? ''))
    runtime.keys = keys
    runtime.rebuildModel?.()
    return {
      keys: publicKeys(keys),
      keyCount: keys.length,
    }
  }

  if (method === 'test-connection') {
    const started = Date.now()
    const result = await runMem(settings, ['inspect', '--json'], 5000)
    const parsed = parseJson(result.stdout)
    const inspect = summarizeInspect(parsed)
    return {
      elapsedMs: Date.now() - started,
      summary: inspect
        ? { total: inspect.total, active: inspect.active, invalid: inspect.invalid }
        : null,
      preview: parsed ? null : preview(result.stdout),
    }
  }

  // Health runs three mem commands in parallel. Proposals is slow (~8s), so each
  // command gets its own timeout and a failure only drops that section.
  if (method === 'health') {
    const started = Date.now()
    const commands = [
      { cmd: 'inspect', args: ['inspect', '--json'], timeoutMs: 8000 },
      { cmd: 'proposals', args: ['proposals', '--json'], timeoutMs: 20_000 },
      { cmd: 'dream-status', args: ['dream-status', '--json'], timeoutMs: 5000 },
    ]
    const results = await Promise.allSettled(
      commands.map(({ args, timeoutMs }) => runMem(settings, args, timeoutMs)),
    )
    const errors = []
    const parsedByCmd = {}
    results.forEach((result, index) => {
      const { cmd } = commands[index]
      if (result.status !== 'fulfilled') {
        errors.push({ cmd, message: friendlyExecError(result.reason) })
        return
      }
      const parsed = parseJson(result.value.stdout)
      if (parsed === null) {
        errors.push({ cmd, message: 'mem 返回的内容不是合法 JSON。' })
        return
      }
      parsedByCmd[cmd] = parsed
    })
    return {
      elapsedMs: Date.now() - started,
      inspect: summarizeInspect(parsedByCmd.inspect),
      proposals: summarizeProposals(parsedByCmd.proposals),
      dream: summarizeDream(parsedByCmd['dream-status']),
      errors,
    }
  }

  if (method === 'test-model') {
    return testModel(runtime)
  }

  if (method === 'recall') {
    const query = typeof payload.query === 'string' ? payload.query.trim().slice(0, 2000) : ''
    if (query === '') throw new Error('召回测试需要一个非空 query。')
    const started = Date.now()
    const hits = await recallWithCli(query, settings)
    const formatted = formatHits(hits, settings, new Map())
    return {
      elapsedMs: Date.now() - started,
      count: Array.isArray(hits) ? hits.length : 0,
      text: formatted?.text ?? '没有命中可注入的记忆。',
      ids: formatted?.ids ?? [],
    }
  }

  if (method === 'distill') {
    const max = Number.isFinite(Number(payload.max))
      ? Math.min(10, Math.max(1, Math.trunc(Number(payload.max))))
      : 3
    const started = Date.now()
    const env = envFor(settings)
    // HostEndpointReasoner only requires a non-empty key; the endpoint itself
    // is configured in the store's config.toml. Let the local reasoner own it.
    const result = await execFileAsync(
      settings.command,
      ['distill', '--drain', '--max', String(max), '--json'],
      {
        encoding: 'utf8',
        env: { ...env, GEMINI_API_KEY: env.GEMINI_API_KEY || 'local-agent-memory' },
        timeout: 120_000,
        killSignal: 'SIGKILL',
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
      },
    )
    const parsed = parseJson(result.stdout)
    const drained = Array.isArray(parsed?.drained) ? parsed.drained : []
    return {
      elapsedMs: Date.now() - started,
      count: drained.length,
      drained,
      preview: preview(result.stdout || result.stderr, 3000),
    }
  }

  throw Object.assign(new Error(`unknown method: ${method}`), { status: 404 })
}

/**
 * Register a small same-origin JSON endpoint for the settings panel. This is the
 * same mechanism dsh-prime-memory uses; it stays inside the DSH web server and
 * therefore needs no extra port, launchd job, or CORS header.
 */
export function registerRpc(ctx, runtime) {
  const webServer = ctx?.get?.('webServer') ?? ctx?.webServer
  if (!webServer || typeof webServer.register !== 'function') {
    ctx?.logger?.warn?.('[agent-memory] webServer unavailable; settings panel disabled')
    return undefined
  }

  const handler = async (req, res) => {
    if (!trustedRequest(req, webServer)) {
      fail(res, 403, 'forbidden', 'only same-origin loopback requests are allowed')
      return
    }
    if (req.method !== 'POST') {
      fail(res, 405, 'method_not_allowed', 'POST required')
      return
    }
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (!url.pathname.startsWith(`${ROUTE_PREFIX}/`)) {
      fail(res, 404, 'not_found', 'unknown endpoint')
      return
    }
    const method = url.pathname.slice(ROUTE_PREFIX.length + 1)
    if (!ROUTE_METHODS.has(method)) {
      fail(res, 404, 'not_found', `unknown method: ${method}`)
      return
    }
    let payload
    try {
      payload = await readBody(req)
    } catch (error) {
      fail(res, error?.status ?? 400, 'bad_request', error?.message ?? 'invalid body')
      return
    }
    try {
      const value = await dispatch(ctx, runtime, method, payload)
      sendJson(res, 200, { ok: true, value })
    } catch (error) {
      const message = method === 'test-connection' || method === 'health' || method === 'distill'
        ? friendlyExecError(error)
        : (error?.message ?? 'request failed')
      ctx?.logger?.warn?.(`[agent-memory] rpc ${method} failed: ${message}`)
      fail(res, error?.status ?? 500, 'rpc_failed', message)
    }
  }

  const dispose = webServer.register({ kind: 'prefix', path: ROUTE_PREFIX, handler })
  return typeof dispose === 'function' ? dispose : () => dispose?.()
}

export { loadSettings }
