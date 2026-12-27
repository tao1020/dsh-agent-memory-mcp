import path from 'node:path'
import { ModelError, modelCall } from './model-client.js'
import { callAsync } from './native.js'
import { BodyError, readJsonBody, sendJson, requestInfo } from './request-body.js'
import { settingsDir } from './settings.js'

export const { BRIDGE_PREFIX, BRIDGE_ROUTE } = modelCall('constants')
export const bridgeFile = () => path.join(settingsDir(), 'bridge.json')
export const modelName = value => modelCall('bridge.name', value)
export const parseOpenAiRequest = (body, settings) => modelCall('bridge.parse', { body, settings }).value
export const openAiPayload = result => modelCall('bridge.payload', result)

function sendError(res, status, message, code = 'bridge_error') {
  sendJson(res, status, { error: { message, type: 'invalid_request_error', code } })
}

export async function collectCompletion(runtime, request, signal) {
  if (typeof runtime?.modelClient?.complete !== 'function') {
    throw new ModelError('model client is not initialized', 503, 'model_client_unavailable')
  }
  const { system, messages, maxTokens, temperature } = request
  const { text, usage, finishReason, model } = await runtime.modelClient.complete({ system, messages, maxTokens, temperature, signal })
  return { text, usage, finishReason, model }
}

export function createBridgeHandler(runtime, token, shutdown) {
  return async (req, res) => {
    const controller = new AbortController()
    const disconnect = () => controller.abort()
    const disconnected = () => controller.signal.aborted || req.aborted || res.destroyed || res.writableEnded
    try {
      if (disconnected()) return
      modelCall('bridge.authorize', { ...requestInfo(req), authorization: req.headers?.authorization, token })
      // IncomingMessage 'close' also fires after a normal request body.
      req.once?.('aborted', disconnect)
      res.once?.('close', disconnect)
      const signal = shutdown ? AbortSignal.any([controller.signal, shutdown]) : controller.signal
      const body = await readJsonBody(req, signal)
      if (disconnected()) return
      signal.throwIfAborted()
      const request = parseOpenAiRequest(body, runtime.settings)
      const result = await collectCompletion(runtime, request, signal)
      signal.throwIfAborted()
      if (!disconnected()) sendJson(res, 200, openAiPayload({ ...result, model: result.model || request.model }))
    } catch (error) {
      if (disconnected() || res.headersSent) return
      if (shutdown?.aborted) sendError(res, 503, 'model bridge stopped', 'bridge_stopped')
      else if (error instanceof ModelError || error instanceof BodyError) sendError(res, error.status, error.message, error.code)
      else sendError(res, 502, 'bridge request failed')
    } finally {
      req.off?.('aborted', disconnect)
      res.off?.('close', disconnect)
    }
  }
}

// Preserve Cordis effect order even when a replacement starts before disposal settles.
let bridgeUpdate = Promise.resolve()
function updateBridgeFile(ctx, operation) {
  bridgeUpdate = bridgeUpdate.then(operation).catch(() => {
    ctx?.logger?.warn?.('[agent-memory] cannot update bridge info')
  })
  return bridgeUpdate
}

export function registerBridge(ctx, runtime) {
  const webServer = ctx?.get?.('webServer') ?? ctx?.webServer
  if (typeof webServer?.register !== 'function' || typeof webServer.getOrigin !== 'function') {
    ctx?.logger?.warn?.('[agent-memory] webServer unavailable; model bridge disabled')
    return undefined
  }
  let info
  try { info = modelCall('bridge.create', String(webServer.getOrigin())) } catch {
    ctx?.logger?.warn?.('[agent-memory] cannot resolve web origin')
    return undefined
  }
  const shutdown = new AbortController()
  const handler = createBridgeHandler(runtime, info.token, shutdown.signal)
  const disposeRoute = webServer.register({ kind: 'prefix', path: BRIDGE_PREFIX, handler, auth: 'anonymous' })
  const file = bridgeFile()
  const update = op => callAsync(`model.bridge.${op}`, { file, info })
  const published = updateBridgeFile(ctx, async () => {
    if (shutdown.signal.aborted) return
    await update('publish')
    ctx?.logger?.info?.('[agent-memory] model bridge registered')
  })
  runtime.ownsBridge = async () => {
    await published
    return await update('owns') && !shutdown.signal.aborted
  }
  let cleanup
  return drained => {
    if (cleanup) return cleanup
    shutdown.abort()
    cleanup = updateBridgeFile(ctx, async () => {
      // Keep discovery until distill settles so its reasoner cannot change route.
      await drained
      await update('remove')
    })
    disposeRoute?.()
    return cleanup
  }
}
