import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import path from 'node:path'
import {
  addOpenCodeKey,
  buildStatus,
  loadSettings,
  modelSummary,
  publicKeys,
  publicSettings,
  removeOpenCodeKey,
  saveSettings,
  settingsFileInfo,
} from './settings.js'
import { formatHits, recallWithCli } from './recall.js'
import { cleanQuery } from './query.js'
import { requireModel } from './dsh-model.js'
import { readJsonBody } from './request-body.js'

const execFileAsync = promisify(execFile)
const ROUTE_PREFIX = '/agent-memory/rpc'
const ROUTE_METHODS = new Set([
  'status',
  'models',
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
function trustedRequest(req) {
  const host = req.headers.host ?? ''
  const hostname = hostnameOf(host)
  if (!isLoopback(hostname) || /[@/?#\\\s]/.test(host)) return false
  const peer = req.socket?.remoteAddress
  if (peer && !isLoopback(peer.replace(/^::ffff:/, ''))) return false
  if (req.headers['sec-fetch-site'] === 'cross-site') return false
  const origin = req.headers.origin
  if (typeof origin === 'string' && origin !== '') {
    try {
      const scheme = req.socket?.encrypted ? 'https' : 'http'
      if (new URL(origin).origin !== new URL(`${scheme}://${host}`).origin) return false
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
  if (error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return 'mem 输出过大，请检查记忆库和命令版本。'
  if (error instanceof SyntaxError) return 'mem 返回的内容不是合法 JSON。'
  // execFile errors can include every argument, the query, and arbitrary output.
  return Number.isInteger(error?.code) ? `mem 命令失败（退出码 ${error.code}）。` : 'mem 命令失败，请检查命令路径、记忆库和版本。'
}

async function runMem(settings, args, timeoutMs, signal) {
  const result = await execFileAsync(settings.command, args, {
    encoding: 'utf8',
    env: envFor(settings),
    signal,
    timeout: timeoutMs,
    killSignal: 'SIGKILL',
    maxBuffer: 4 * 1024 * 1024,
    windowsHide: true,
  })
  return { stdout: String(result.stdout ?? ''), stderr: String(result.stderr ?? '') }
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

// The kernel's `inspect` syncs the index and rewrites MEMORY.md. Never run it
// as a side effect of opening the panel. Report index counts, not a full audit.
async function inspectIndex(store) {
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(path.join(store, '.index', 'index.db'), { readOnly: true })
  try {
    const row = db.prepare(`SELECT count(*) AS total, count(invalid_at) AS invalid,
      (SELECT count(*) FROM files) AS files,
      (SELECT count(*) - count(DISTINCT name) FROM files) AS duplicates FROM records`).get()
    return { ...row, active: row.total - row.invalid, dangling: null, unreadable: null }
  } finally {
    db.close()
  }
}

/** mem proposals --json lists pending memory proposals; the sample stays small. */
function summarizeProposals(parsed) {
  if (!isRecord(parsed)) return null
  const proposals = Array.isArray(parsed.proposals) ? parsed.proposals : []
  const byKind = Object.create(null)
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
    lastError: parsed.last_error ? '上次运行失败，请检查本机记录。' : null,
    writeSettled: typeof parsed.write_settled === 'boolean' ? parsed.write_settled : null,
  }
}

async function testModel(runtime, signal) {
  const summary = modelSummary(runtime.settings, runtime.keys)
  if (!runtime.modelClient || typeof runtime.modelClient.complete !== 'function') {
    throw Object.assign(new Error('模型客户端没有初始化。'), { status: 503 })
  }
  if (summary.source === 'plugin' && !summary.hasKeys) {
    throw Object.assign(new Error('请先在“模型”页添加至少一个 API Key。'), { status: 400 })
  }
  const started = Date.now()
  const result = await runtime.modelClient.complete({
    messages: [{ role: 'user', content: 'Reply with exactly: OK' }],
    maxTokens: summary.source === 'dsh' ? 1024 : 32,
    signal,
  })
  return {
    ...summary,
    attempts: result.attempts,
    text: result.text?.trim() === 'OK' ? 'OK' : '',
    elapsedMs: Date.now() - started,
  }
}

function clientError(message, status = 400) {
  return Object.assign(new Error(message), { status, public: true })
}

function checkTarget(settings, payload) {
  if (('expectedStore' in payload || 'expectedCommand' in payload) &&
      (payload.expectedStore !== settings.store || payload.expectedCommand !== settings.command)) {
    throw clientError('记忆库或命令已变更，请刷新后核对目标。', 409)
  }
}

async function dispatch(runtime, method, payload, signal) {
  signal.throwIfAborted()
  if (runtime.configError) throw clientError('配置读取失败。请检查设置和密钥文件后重启 DSH。', 503)
  const settings = { ...runtime.settings }
  const checkStillCurrent = () => checkTarget(runtime.settings, { expectedStore: settings.store, expectedCommand: settings.command })
  if (method === 'models') return runtime.catalog()
  if (['settings-set', 'recall', 'test-connection'].includes(method)) checkTarget(settings, payload)
  const keyChange = method === 'key-add' || method === 'key-remove'
  const snapshot = { settings, defaults: runtime.defaults, keys: runtime.keys }
  if (method === 'distill' || method === 'test-model' || keyChange || (method === 'settings-set' && payload.expectedRoute)) {
    const expected = payload.expectedRoute
    const mismatch = settings.dshRoute
      ? keyChange || expected?.provider !== settings.dshRoute.provider || expected?.model !== settings.dshRoute.model
      : expected && (expected.baseUrl !== settings.modelBaseUrl || expected.model !== settings.modelModel)
    if (mismatch) {
      throw clientError('整理模型已变更，请刷新后确认。', 409)
    }
  }
  if (method === 'status') {
    const keys = runtime.keys
    return {
      recallStats: { ...runtime.recallStats },
      status: await buildStatus(settings, modelSummary(settings, keys)),
      settings: publicSettings(settings, keys),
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
    if (!isRecord(payload.settings)) throw clientError('请提供要保存的设置。')
    if (payload.settings.dshRoute != null) {
      await requireModel(runtime.getLlm?.(), payload.settings.dshRoute, AbortSignal.any([signal, AbortSignal.timeout(8000)]))
      signal.throwIfAborted()
    }
    const next = await saveSettings(payload.settings, runtime.defaults ?? settings, {
      ...snapshot, confirmKeyReuse: payload.confirmKeyReuse, expectedKeyIds: payload.expectedKeyIds,
    })
    const rebuild = next.modelModel !== settings.modelModel || next.modelBaseUrl !== settings.modelBaseUrl ||
      next.dshRoute?.provider !== settings.dshRoute?.provider || next.dshRoute?.model !== settings.dshRoute?.model
    Object.assign(runtime.settings, next)
    if (rebuild) runtime.rebuildModel?.()
    return {
      settings: publicSettings(next, runtime.keys),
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
    const keys = await addOpenCodeKey(payload.key, payload.label, snapshot)
    runtime.keys = keys
    runtime.rebuildModel?.()
    return {
      keys: publicKeys(keys),
      keyCount: keys.length,
    }
  }

  if (method === 'key-remove') {
    const keys = await removeOpenCodeKey(String(payload.id ?? ''), snapshot)
    runtime.keys = keys
    runtime.rebuildModel?.()
    return {
      keys: publicKeys(keys),
      keyCount: keys.length,
    }
  }

  if (method === 'test-connection') {
    const started = Date.now()
    const [inspect] = await Promise.all([inspectIndex(settings.store), runMem(settings, ['--help'], 5000, signal)])
    checkStillCurrent()
    return {
      elapsedMs: Date.now() - started,
      summary: { total: inspect.total, active: inspect.active, invalid: inspect.invalid },
      preview: null,
    }
  }

  // A failure only drops the affected section.
  if (method === 'health') {
    const started = Date.now()
    const quick = payload.quick === true
    const commands = [{ cmd: 'dream-status', args: ['dream-status', '--json'], timeoutMs: 5000 }]
    if (!quick) commands.push({ cmd: 'inspect' }, { cmd: 'proposals', args: ['proposals', '--json'], timeoutMs: 90_000 })
    const results = await Promise.allSettled(
      commands.map(({ cmd, args, timeoutMs }) => cmd === 'inspect'
        ? inspectIndex(settings.store) : runMem(settings, args, timeoutMs, signal)),
    )
    checkStillCurrent()
    const errors = []
    const parsedByCmd = {}
    results.forEach((result, index) => {
      const { cmd } = commands[index]
      if (result.status !== 'fulfilled') {
        errors.push({ cmd, message: cmd === 'inspect' ? '无法只读打开记忆索引。' : friendlyExecError(result.reason) })
        return
      }
      const parsed = cmd === 'inspect' ? result.value : parseJson(result.value.stdout)
      if (!isRecord(parsed) || (cmd === 'inspect' && numberOrNull(parsed.active) === null) ||
          (cmd === 'proposals' && !Array.isArray(parsed.proposals)) || (cmd === 'dream-status' && !parsed.status)) {
        errors.push({ cmd, message: 'mem 返回的 JSON 格式不符合预期。' })
        return
      }
      parsedByCmd[cmd] = parsed
    })
    return {
      elapsedMs: Date.now() - started,
      quick,
      inspect: parsedByCmd.inspect ?? null,
      proposals: summarizeProposals(parsedByCmd.proposals),
      dream: summarizeDream(parsedByCmd['dream-status']),
      errors,
    }
  }

  if (method === 'test-model') {
    return testModel(runtime, signal)
  }

  if (method === 'recall') {
    const query = typeof payload.query === 'string' ? cleanQuery(payload.query).slice(0, settings.maxQueryChars) : ''
    if (query === '') throw clientError('请输入有效的检索词。')
    const started = Date.now()
    const hits = await recallWithCli(query, settings, signal)
    checkStillCurrent()
    const formatted = formatHits(hits, settings, new Map(), Date.now(), query)
    return {
      elapsedMs: Date.now() - started,
      count: Array.isArray(hits) ? hits.length : 0,
      text: formatted?.text ?? '没有命中可注入的记忆。',
      ids: formatted?.ids ?? [],
    }
  }

  if (method === 'distill') {
    if (settings.dshRoute) {
      await requireModel(runtime.getLlm?.(), settings.dshRoute, AbortSignal.any([signal, AbortSignal.timeout(8000)]))
    } else if (!runtime.keys?.length) throw clientError('请先在“模型”页添加至少一个 API Key。')
    if (payload.expectedStore !== settings.store || payload.expectedCommand !== settings.command) {
      throw clientError('记忆库或命令已变更，请刷新页面后重新确认。', 409)
    }
    if (!await runtime.ownsBridge?.()) throw clientError('本机模型桥未就绪或已切换实例。', 412)
    signal.throwIfAborted()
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
        env: { ...env, GEMINI_API_KEY: 'local-agent-memory' },
        signal,
        timeout: 120_000,
        killSignal: 'SIGKILL',
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
      },
    )
    const parsed = parseJson(result.stdout)
    if (!Array.isArray(parsed?.drained)) throw clientError('整理结果不明确，请先检查队列，不要重复提交。', 502)
    const drained = parsed.drained
    return {
      elapsedMs: Date.now() - started,
      count: drained.length,
      preview: `本次处理了 ${drained.length} 个任务。`,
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

  // Serialize the entire read/modify/persist/publish sequence, not just rename.
  let writes = Promise.resolve()
  let pendingWrites = 0
  let distilling
  const health = new Map()
  const shutdown = new AbortController()
  function execute(method, payload, signal) {
    const run = () => dispatch(runtime, method, payload, signal)
    if (['settings-set', 'key-add', 'key-remove'].includes(method)) {
      if (distilling) throw clientError('整理完成后再保存设置或修改密钥。', 409)
      pendingWrites++
      const task = writes.then(run).finally(() => { pendingWrites-- })
      writes = task.catch(() => {})
      return task
    }
    if (method === 'distill') {
      if (pendingWrites) throw clientError('设置正在保存，请稍后刷新并核对目标。', 409)
      if (distilling) throw clientError('已有整理任务在运行，请等待完成。', 409)
      distilling = run().finally(() => { distilling = undefined })
      return distilling
    }
    if (method === 'health') {
      // Every caller must match the live target, even when joining an existing scan.
      checkTarget(runtime.settings, payload)
      const key = JSON.stringify([runtime.settings.command, runtime.settings.store, payload.quick === true])
      if (!health.has(key)) health.set(key, run().finally(() => health.delete(key)))
      return health.get(key)
    }
    return run()
  }

  const handler = async (req, res) => {
    if (!trustedRequest(req)) {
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
      payload = await readJsonBody(req, shutdown.signal)
    } catch (error) {
      if (res.destroyed || res.writableEnded) return
      fail(res, error?.status ?? 400, 'bad_request', error?.message ?? 'invalid body')
      return
    }
    if (res.destroyed || res.writableEnded) return
    const controller = new AbortController()
    const disconnect = () => controller.abort()
    if (['test-model', 'recall', 'test-connection'].includes(method)) res.once?.('close', disconnect)
    try {
      const value = await execute(method, payload, AbortSignal.any([shutdown.signal, controller.signal]))
      if (!res.destroyed && !res.writableEnded) sendJson(res, 200, { ok: true, value })
    } catch (error) {
      if (res.destroyed || res.writableEnded) return
      const message = !error?.public && ['test-connection', 'health', 'distill', 'recall'].includes(method)
        ? friendlyExecError(error)
        : (error?.message ?? 'request failed')
      const status = Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599 ? error.status : 500
      ctx?.logger?.warn?.(`[agent-memory] rpc ${method} failed: ${status}`)
      fail(res, status, 'rpc_failed', message)
    } finally {
      res.off?.('close', disconnect)
    }
  }

  const dispose = webServer.register({ kind: 'prefix', path: ROUTE_PREFIX, handler })
  return () => {
    shutdown.abort()
    dispose?.()
    // Abort preflight and queued writes, but let an atomic write already on
    // disk finish publishing before a replacement host starts reading it.
    return Promise.allSettled([writes, distilling])
  }
}

export { loadSettings }
