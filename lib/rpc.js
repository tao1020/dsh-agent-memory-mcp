import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  buildStatus,
  loadSettings,
  modelSummary,
  normalizeSettings,
  publicSettings,
  saveOpencodeKey,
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
  'test-connection',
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

function chunkText(chunk) {
  if (chunk === null || chunk === undefined) return ''
  if (typeof chunk === 'string') return chunk
  if (typeof chunk.text === 'string') return chunk.text
  if (typeof chunk.textDelta === 'string') return chunk.textDelta
  if (typeof chunk.delta?.text === 'string') return chunk.delta.text
  if (typeof chunk.content === 'string') return chunk.content
  if (Array.isArray(chunk.content)) {
    return chunk.content
      .filter((part) => part?.type === 'text' && typeof part.text === 'string')
      .map((part) => part.text)
      .join('')
  }
  return ''
}

async function testModel(ctx, settings, payload) {
  const model = modelSummary(ctx, settings)
  const provider = typeof payload.provider === 'string' && payload.provider.trim() !== ''
    ? payload.provider.trim()
    : model.provider
  const name = typeof payload.model === 'string' && payload.model.trim() !== ''
    ? payload.model.trim()
    : model.model
  if (provider === '' || name === '') {
    throw new Error('没有可用的模型路由：请先在设置里选择 provider/model，或配置 DSH 默认模型。')
  }
  const llm = ctx?.llm ?? ctx?.get?.('llm')
  if (!llm || typeof llm.stream !== 'function') throw new Error('当前 DSH 没有暴露 ctx.llm.stream。')

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 30_000)
  const started = Date.now()
  try {
    let stream = llm.stream({
      provider,
      model: name,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Reply with exactly: OK' }] }],
      maxTokens: 32,
      signal: controller.signal,
    })
    if (stream && typeof stream.then === 'function') stream = await stream
    if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') {
      throw new Error('ctx.llm.stream 没有返回可迭代流，DSH 版本可能不匹配。')
    }
    let text = ''
    for await (const chunk of stream) {
      if (chunk?.type === 'finish') {
        const kind = chunk.reason?.kind
        if (kind === 'error' || kind === 'aborted') {
          const failure = chunk.reason?.failure
          throw new Error(`模型调用未完成：${failure?.message ?? failure?.code ?? kind}`)
        }
      }
      text += chunkText(chunk)
    }
    return {
      provider,
      model: name,
      text: preview(text || '(模型返回了空文本)', 2000),
      elapsedMs: Date.now() - started,
    }
  } finally {
    clearTimeout(timer)
  }
}

async function dispatch(ctx, runtime, method, payload) {
  const settings = runtime.settings

  if (method === 'status') {
    return {
      status: await buildStatus(settings, modelSummary(ctx, settings)),
      settings: publicSettings(settings, runtime.opencodeKeySet),
      files: settingsFileInfo(),
    }
  }

  if (method === 'settings-get') {
    return {
      settings: publicSettings(settings, runtime.opencodeKeySet),
      files: settingsFileInfo(),
    }
  }

  if (method === 'settings-set') {
    const next = normalizeSettings({ ...settings, ...(payload.settings ?? {}) }, settings)
    if (typeof payload.opencodeKey === 'string' && payload.opencodeKey.trim() !== '') {
      if (payload.opencodeKey.length > 8000) throw new Error('OpenCode key 太长。')
      await saveOpencodeKey(payload.opencodeKey.trim())
      runtime.opencodeKeySet = true
      settings.opencodeKey = payload.opencodeKey.trim()
    }
    if (payload.clearOpencodeKey === true) {
      await saveOpencodeKey('')
      runtime.opencodeKeySet = false
      settings.opencodeKey = ''
    }
    await saveSettings(next)
    Object.assign(settings, next)
    return {
      settings: publicSettings(settings, runtime.opencodeKeySet),
      saved: true,
    }
  }

  if (method === 'test-connection') {
    const started = Date.now()
    const result = await runMem(settings, ['inspect', '--json'], 5000)
    const parsed = parseJson(result.stdout)
    return {
      elapsedMs: Date.now() - started,
      summary: parsed?.summary ?? parsed?.counts ?? null,
      preview: parsed ? null : preview(result.stdout),
    }
  }

  if (method === 'test-model') {
    return testModel(ctx, settings, payload)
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
    return {
      elapsedMs: Date.now() - started,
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
      const message = method === 'test-connection' || method === 'distill'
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
