import { randomBytes } from 'node:crypto'
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { settingsDir } from './settings.js'

export const BRIDGE_PREFIX = '/agent-memory/v1'
export const BRIDGE_ROUTE = `${BRIDGE_PREFIX}/chat/completions`
const MAX_BODY = 1024 * 1024
const BRIDGE_TIMEOUT_MS = 300_000

export function bridgeFile() {
  return path.join(settingsDir(), 'bridge.json')
}

function isLoopbackAddress(address) {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

function isLoopbackHost(host) {
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(String(host ?? ''))
}

function sendJson(res, status, value) {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

function sendError(res, status, message, code = 'bridge_error') {
  sendJson(res, status, { error: { message, type: 'invalid_request_error', code } })
}

async function readJsonBody(req) {
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY) {
      throw Object.assign(new Error('request body too large'), { status: 413 })
    }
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

function contentText(content) {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  return content
    .filter((part) => part?.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join('\n')
    .trim()
}

function integer(value, fallback, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(n)))
}

/**
 * Map an OpenAI model name onto a DSH provider route. `mem` stores
 * `opencode-go/deepseek-v4.1-flash`; the installed provider route is
 * `dsh-opencode-go`, so that prefix is translated rather than passed through.
 */
export function resolveRoute(ctx, settings, requestedModel) {
  const selected = (() => {
    try {
      return ctx?.get?.('agentDefaultModel')?.currentSelection?.() ?? null
    } catch {
      return null
    }
  })()
  let provider = String(settings?.modelProvider ?? '').trim() || String(selected?.provider ?? '')
  let model = String(settings?.modelModel ?? '').trim() || String(selected?.model ?? '')
  const requested = String(requestedModel ?? '').trim()

  if (requested.includes('/')) {
    const slash = requested.indexOf('/')
    const prefix = requested.slice(0, slash)
    const rest = requested.slice(slash + 1)
    if (prefix === 'opencode-go' || prefix === 'dsh-opencode-go') {
      provider = 'dsh-opencode-go'
      model = rest
    } else if (prefix === 'opencode' || prefix === 'dsh-opencode-free') {
      provider = 'dsh-opencode-free'
      model = rest
    } else if (prefix !== '') {
      provider = prefix
      model = rest
    }
  } else if (requested !== '') {
    model = requested
  }

  if (settings?.modelProvider) provider = String(settings.modelProvider).trim()
  if (settings?.modelModel) model = String(settings.modelModel).trim()
  return { provider, model }
}

export function parseOpenAiRequest(body, ctx, settings) {
  if (body?.stream === true) {
    throw Object.assign(new Error('streaming is not supported by this bridge'), {
      status: 400,
      code: 'streaming_not_supported',
    })
  }
  const rawMessages = Array.isArray(body?.messages) ? body.messages : []
  if (rawMessages.length === 0) {
    throw Object.assign(new Error('messages must be a non-empty array'), {
      status: 400,
      code: 'invalid_messages',
    })
  }

  const system = []
  const turns = []
  for (const message of rawMessages) {
    const text = contentText(message?.content)
    if (text === '') continue
    const role = String(message?.role ?? 'user')
    if (role === 'system' || role === 'developer') {
      system.push(text)
    } else {
      turns.push({ role: role === 'assistant' ? 'assistant' : 'user', text })
    }
  }
  if (turns.length === 0) {
    throw Object.assign(new Error('messages contain no user or assistant text'), {
      status: 400,
      code: 'empty_prompt',
    })
  }

  const route = resolveRoute(ctx, settings, body?.model)
  if (route.provider === '' || route.model === '') {
    throw Object.assign(
      new Error('no model route: set a model in the plugin settings or configure a DSH default model'),
      { status: 400, code: 'no_model_route' },
    )
  }

  const prompt = turns.length === 1
    ? turns[0].text
    : turns.map((turn) => `[${turn.role}]\n${turn.text}`).join('\n\n')
  const systemText = system.join('\n\n')
  const maxTokens = integer(body?.max_tokens ?? body?.max_completion_tokens, undefined, 1, 32_768)
  const temperature = Number.isFinite(Number(body?.temperature))
    ? Math.min(2, Math.max(0, Number(body.temperature)))
    : undefined

  return {
    provider: route.provider,
    model: route.model,
    system: systemText === '' ? undefined : systemText,
    messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
    maxTokens,
    temperature,
  }
}

export function openAiPayload({ id, model, text, usage, finishReason, created }) {
  const input = Number(usage?.inputTokens ?? usage?.prompt_tokens ?? 0)
  const output = Number(usage?.outputTokens ?? usage?.completion_tokens ?? 0)
  return {
    id: id ?? `chatcmpl-agent-memory-${Date.now()}`,
    object: 'chat.completion',
    created: created ?? Math.floor(Date.now() / 1000),
    model,
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content: text },
        finish_reason: finishReason ?? 'stop',
      },
    ],
    usage: {
      prompt_tokens: input,
      completion_tokens: output,
      total_tokens: Number(usage?.totalTokens ?? input + output),
    },
  }
}

function finishReason(reason) {
  if (reason?.kind === 'max-tokens') return 'length'
  if (reason?.kind === 'tool-calls') return 'tool_calls'
  return 'stop'
}

export async function collectCompletion(ctx, request) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), BRIDGE_TIMEOUT_MS)
  let text = ''
  let usage = null
  let reason = null
  try {
    let stream = ctx.llm.stream({
      provider: request.provider,
      model: request.model,
      system: request.system,
      messages: request.messages,
      maxTokens: request.maxTokens,
      temperature: request.temperature,
      signal: controller.signal,
    })
    if (stream && typeof stream.then === 'function') stream = await stream
    if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') {
      throw new Error('ctx.llm.stream did not return an async iterable')
    }
    for await (const chunk of stream) {
      if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') {
        text += chunk.text
      } else if (chunk?.type === 'usage') {
        usage = chunk.usage ?? usage
      } else if (chunk?.type === 'finish') {
        reason = chunk.reason ?? null
        if (reason?.kind === 'error' || reason?.kind === 'aborted') {
          const failure = reason.failure
          throw new Error(`model call failed: ${failure?.message ?? failure?.code ?? reason.kind}`)
        }
      }
    }
  } finally {
    clearTimeout(timer)
  }
  if (text.trim() === '') throw new Error('model returned an empty response')
  return { text, usage, finishReason: finishReason(reason) }
}

export function createBridgeHandler(ctx, runtime, token) {
  return async (req, res) => {
    try {
      if (!isLoopbackAddress(req.socket?.remoteAddress) || !isLoopbackHost(req.headers?.host)) {
        sendError(res, 403, 'bridge is loopback-only', 'forbidden')
        return
      }
      if (req.method !== 'POST') {
        sendError(res, 405, 'POST required', 'method_not_allowed')
        return
      }
      const authorization = String(req.headers?.authorization ?? '')
      if (authorization !== `Bearer ${token}`) {
        sendError(res, 401, 'invalid bridge token', 'unauthorized')
        return
      }
      const url = new URL(req.url ?? '/', 'http://localhost')
      if (url.pathname !== BRIDGE_ROUTE) {
        sendError(res, 404, 'not found', 'not_found')
        return
      }
      const body = await readJsonBody(req)
      const request = parseOpenAiRequest(body, ctx, runtime.settings)
      const result = await collectCompletion(ctx, request)
      sendJson(res, 200, openAiPayload({
        model: `${request.provider}/${request.model}`,
        text: result.text,
        usage: result.usage,
        finishReason: result.finishReason,
      }))
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 502
      sendError(res, status, error?.message ?? 'bridge request failed', error?.code ?? 'bridge_error')
    }
  }
}

async function writeBridgeInfo(info) {
  const file = bridgeFile()
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`
  await writeFile(temp, `${JSON.stringify(info, null, 2)}\n`, { mode: 0o600 })
  await rename(temp, file)
  await chmod(file, 0o600).catch(() => {})
}

async function removeBridgeInfo(token) {
  const file = bridgeFile()
  try {
    const current = JSON.parse(await readFile(file, 'utf8'))
    if (current?.token === token) await unlink(file)
  } catch {
    // Missing or replaced by a newer instance; leave it alone.
  }
}

/**
 * Register a loopback-only OpenAI-compatible endpoint and publish its URL and
 * one-time token in `$DSH_HOME/agent-memory/bridge.json`. The Python worker
 * still talks to the reasoner on 8777; only the reasoner reads this file.
 */
export function registerBridge(ctx, runtime) {
  const webServer = ctx?.get?.('webServer') ?? ctx?.webServer
  if (!webServer || typeof webServer.register !== 'function' || typeof webServer.getOrigin !== 'function') {
    ctx?.logger?.warn?.('[agent-memory] webServer unavailable; model bridge disabled')
    return undefined
  }
  let origin
  try {
    origin = webServer.getOrigin()
  } catch (error) {
    ctx?.logger?.warn?.(`[agent-memory] cannot resolve web origin: ${error?.message ?? error}`)
    return undefined
  }

  const token = randomBytes(32).toString('hex')
  const handler = createBridgeHandler(ctx, runtime, token)
  const disposeRoute = webServer.register({
    kind: 'prefix',
    path: BRIDGE_PREFIX,
    handler,
    auth: 'anonymous',
  })
  const info = {
    url: `${String(origin).replace(/\/$/, '')}${BRIDGE_PREFIX}`,
    token,
    updatedAt: new Date().toISOString(),
  }
  writeBridgeInfo(info).catch((error) => {
    ctx?.logger?.warn?.(`[agent-memory] cannot write bridge info: ${error?.message ?? error}`)
  })
  ctx?.logger?.info?.(`[agent-memory] model bridge at ${info.url}`)

  return () => {
    if (typeof disposeRoute === 'function') disposeRoute()
    removeBridgeInfo(token).catch(() => {})
  }
}
