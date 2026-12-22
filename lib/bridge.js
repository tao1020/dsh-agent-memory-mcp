import { randomBytes, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { ModelError } from './model-client.js'
import { settingsDir } from './settings.js'

export const BRIDGE_PREFIX = '/agent-memory/v1'
export const BRIDGE_ROUTE = `${BRIDGE_PREFIX}/chat/completions`
const MAX_BODY = 1024 * 1024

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
  // Default async iteration destroys IncomingMessage on early return, which
  // can close the socket before the caller receives its 413 response.
  const stream = req.iterator?.({ destroyOnReturn: false }) ?? req
  for await (const chunk of stream) {
    size += chunk.length
    if (size > MAX_BODY) {
      req.resume?.()
      throw new ModelError('request body too large', 413, 'bridge_error')
    }
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (text === '') return {}
  try {
    const parsed = JSON.parse(text)
    return parsed !== null && typeof parsed === 'object' ? parsed : {}
  } catch {
    throw new ModelError('invalid JSON body', 400, 'bridge_error')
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
 * `mem` stores a label-like model such as `opencode-go/deepseek-v4.1-flash`.
 * The direct API wants just the model id, so strip the known routing prefixes
 * without ever turning them back into a DSH provider.
 */
export function modelName(value) {
  const raw = String(value ?? '').trim()
  if (raw === '') return ''
  const slash = raw.indexOf('/')
  if (slash === -1) return raw
  const prefix = raw.slice(0, slash)
  if (['opencode-go', 'dsh-opencode-go', 'opencode', 'dsh-opencode-free'].includes(prefix)) {
    return raw.slice(slash + 1)
  }
  return raw
}

export function parseOpenAiRequest(body, settings) {
  if (body?.stream === true) {
    throw new ModelError('streaming is not supported by this bridge', 400, 'streaming_not_supported')
  }
  const rawMessages = Array.isArray(body?.messages) ? body.messages : []
  if (rawMessages.length === 0) {
    throw new ModelError('messages must be a non-empty array', 400, 'invalid_messages')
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
    throw new ModelError('messages contain no user or assistant text', 400, 'empty_prompt')
  }

  const model = settings?.dshRoute ? `${settings.dshRoute.provider}/${settings.dshRoute.model}`
    : modelName(settings?.modelModel) || modelName(body?.model)
  if (model === '') {
    throw new ModelError('no model configured: set the model in the plugin settings', 400, 'no_model')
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
    model,
    system: systemText === '' ? undefined : systemText,
    messages: [{ role: 'user', content: prompt }],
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

export async function collectCompletion(runtime, request, signal) {
  if (!runtime?.modelClient || typeof runtime.modelClient.complete !== 'function') {
    throw new ModelError('model client is not initialized', 503, 'model_client_unavailable')
  }
  const result = await runtime.modelClient.complete({
    system: request.system,
    messages: request.messages,
    maxTokens: request.maxTokens,
    temperature: request.temperature,
    signal,
  })
  return {
    text: result.text,
    usage: result.usage,
    finishReason: result.finishReason,
    model: result.model,
  }
}

export function createBridgeHandler(runtime, token, shutdown) {
  return async (req, res) => {
    const controller = new AbortController()
    const disconnect = () => controller.abort()
    const disconnected = () => controller.signal.aborted || req.aborted || res.destroyed || res.writableEnded
    try {
      if (disconnected()) return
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
      // IncomingMessage 'close' also fires after a normal request body. The
      // response 'close' event covers disconnects while the model is working.
      req.once?.('aborted', disconnect)
      res.once?.('close', disconnect)
      const body = await readJsonBody(req)
      if (disconnected()) return
      const signal = shutdown ? AbortSignal.any([controller.signal, shutdown]) : controller.signal
      signal.throwIfAborted()
      const request = parseOpenAiRequest(body, runtime.settings)
      const result = await collectCompletion(runtime, request, signal)
      signal.throwIfAborted()
      if (disconnected()) return
      sendJson(res, 200, openAiPayload({
        model: result.model || request.model,
        text: result.text,
        usage: result.usage,
        finishReason: result.finishReason,
      }))
    } catch (error) {
      if (disconnected() || res.headersSent) return
      if (shutdown?.aborted) sendError(res, 503, 'model bridge stopped', 'bridge_stopped')
      else if (error instanceof ModelError) sendError(res, error.status, error.message, error.code)
      else sendError(res, 502, 'bridge request failed')
    } finally {
      req.off?.('aborted', disconnect)
      res.off?.('close', disconnect)
    }
  }
}

// Host effects can be disposed and registered again without awaiting cleanup.
// Serialize publication and token-checked removal in registration order.
let bridgeUpdate = Promise.resolve()
function updateBridgeFile(ctx, operation) {
  bridgeUpdate = bridgeUpdate.then(operation).catch(() => {
    ctx?.logger?.warn?.('[agent-memory] cannot update bridge info')
  })
  return bridgeUpdate
}

async function writeBridgeInfo(file, info) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const temp = `${file}.${randomUUID()}.tmp`
  try {
    await fs.writeFile(temp, `${JSON.stringify(info, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
    await fs.rename(temp, file)
  } catch (error) {
    if (error.code !== 'EEXIST') await fs.unlink(temp).catch(() => {})
    throw error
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
  } catch {
    ctx?.logger?.warn?.('[agent-memory] cannot resolve web origin')
    return undefined
  }

  const token = randomBytes(32).toString('hex')
  const shutdown = new AbortController()
  const handler = createBridgeHandler(runtime, token, shutdown.signal)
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
  const file = bridgeFile()
  const published = updateBridgeFile(ctx, async () => {
    if (shutdown.signal.aborted) return
    await writeBridgeInfo(file, info)
    ctx?.logger?.info?.('[agent-memory] model bridge registered')
  })

  // The external reasoner can take another route if this file is absent.
  runtime.ownsBridge = async () => {
    await published
    try {
      const current = JSON.parse(await fs.readFile(file, 'utf8'))
      return !shutdown.signal.aborted && current?.token === token && current.url === info.url
    } catch { return false }
  }

  let cleanup
  return () => {
    if (cleanup) return cleanup
    shutdown.abort()
    cleanup = updateBridgeFile(ctx, async () => {
      try {
        const current = JSON.parse(await fs.readFile(file, 'utf8'))
        if (current?.token === token) await fs.unlink(file)
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
      }
    })
    if (typeof disposeRoute === 'function') disposeRoute()
    return cleanup
  }
}
