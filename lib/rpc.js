import {
  addOpenCodeKey, buildStatus, modelSummary, publicKeys, publicSettings,
  removeOpenCodeKey, saveSettings, settingsFileInfo,
} from './settings.js'
import { previewRecall } from './recall.js'
import { requireModel } from './dsh-model.js'
import { readJsonBody, requestInfo, sendJson } from './request-body.js'
import { call, callAsync, unwrap } from './native.js'

export { loadSettings } from './settings.js'
const ROUTE_PREFIX = '/agent-memory/rpc'
const { lookupMs } = call('model.constants')

function fail(res, status, code, message) {
  sendJson(res, status, { ok: false, error: { code, message } })
}

// Snapshot after queued edits, before the first await. Only pass the specific
// capability needed by each operation, not the host or the model client.
function prepare(runtime, method, payload) {
  const settings = { ...runtime.settings }
  const keys = runtime.keys ?? []
  const plan = unwrap(call('rpc.plan', {
    method, payload, settings, configError: runtime.configError,
    keyCount: keys.length, hasClient: typeof runtime.modelClient?.complete === 'function',
  }))
  return { settings, keys, plan, method, payload }
}

async function dispatch(runtime, { method, plan, payload, settings, keys }, signal) {
  signal.throwIfAborted()
  if (plan.verify != null) {
    await requireModel(runtime.getLlm?.(), plan.verify, AbortSignal.any([signal, AbortSignal.timeout(lookupMs)]))
    signal.throwIfAborted()
  }
  const snapshot = { settings, defaults: runtime.defaults, keys }
  const current = () => unwrap(call('rpc.current', { before: settings, after: runtime.settings }))
  switch (method) {
    case 'models': return runtime.catalog()
    case 'status': return {
      recallStats: { ...runtime.recallStats },
      status: await buildStatus(settings, modelSummary(settings, keys)),
      settings: publicSettings(settings, keys), files: settingsFileInfo(),
    }
    case 'settings-get': return { settings: publicSettings(settings, keys), files: settingsFileInfo() }
    case 'settings-set': {
      const next = await saveSettings(payload.settings, runtime.defaults ?? settings, {
        ...snapshot, confirmKeyReuse: payload.confirmKeyReuse, expectedKeyIds: payload.expectedKeyIds,
      })
      Object.assign(runtime.settings, next)
      if (call('rpc.rebuild', { before: settings, after: next })) runtime.rebuildModel?.()
      return { settings: publicSettings(next, keys), saved: true }
    }
    case 'keys-list': return { keys: publicKeys(keys), keyCount: keys.length }
    case 'key-add':
    case 'key-remove': {
      const next = method === 'key-add'
        ? await addOpenCodeKey(payload.key, payload.label, snapshot)
        : await removeOpenCodeKey(String(payload.id ?? ''), snapshot)
      runtime.keys = next
      runtime.rebuildModel?.()
      return { keys: publicKeys(next), keyCount: next.length }
    }
    case 'test-model': {
      const started = Date.now()
      const { attempts, text } = await runtime.modelClient.complete({ ...plan.request, signal })
      return { ...modelSummary(settings, keys), ...call('rpc.tested', { text, attempts }), elapsedMs: Date.now() - started }
    }
    case 'recall': {
      const response = await previewRecall(plan.query, settings, signal)
      current()
      return unwrap(response)
    }
    case 'test-connection':
    case 'health':
    case 'distill': {
      const ownsBridge = plan.checkBridge ? await runtime.ownsBridge?.() : undefined
      const response = await callAsync('rpc.execute', { method, settings, ownsBridge, quick: payload.quick, max: payload.max }, signal)
      current()
      return unwrap(response)
    }
    default: throw new Error('unknown endpoint')
  }
}

export function registerRpc(ctx, runtime) {
  const server = ctx?.get?.('webServer') ?? ctx?.webServer
  if (typeof server?.register !== 'function') {
    ctx?.logger?.warn?.('[agent-memory] webServer unavailable; settings panel disabled')
    return undefined
  }
  // These promises also include DSH LLM callbacks and publication of live
  // settings. Disposing the Cordis effect must drain the whole sequence.
  const shutdown = new AbortController()
  let writes = Promise.resolve(), pendingWrites = 0, distilling
  const health = new Map()
  function execute({ method, kind }, payload, signal) {
    unwrap(call('rpc.admit', { kind, pendingWrites, distilling: !!distilling }))
    const run = () => dispatch(runtime, prepare(runtime, method, payload), signal)
    if (kind === 'write') {
      pendingWrites++
      const task = writes.then(run).finally(() => { pendingWrites-- })
      writes = task.catch(() => {}) // the handler below reports the original rejection
      return task
    }
    if (kind === 'distill') {
      distilling = run().finally(() => { distilling = undefined })
      return distilling
    }
    if (kind === 'health') {
      const input = prepare(runtime, method, payload)
      const key = JSON.stringify(input.plan.scan)
      if (!health.has(key)) health.set(key, dispatch(runtime, input, signal).finally(() => health.delete(key)))
      return health.get(key)
    }
    return run()
  }

  const handler = async (req, res) => {
    const route = call('rpc.endpoint', requestInfo(req))
    if (route.error) return fail(res, route.error.status, route.error.code, route.error.message)
    let payload
    try { payload = await readJsonBody(req, shutdown.signal) } catch (error) {
      if (!res.destroyed && !res.writableEnded) fail(res, error.status ?? 400, 'bad_request', error.message)
      return
    }
    if (res.destroyed || res.writableEnded) return
    const controller = new AbortController()
    const disconnect = () => controller.abort()
    if (route.kind === 'cancelable') res.once?.('close', disconnect)
    try {
      const value = await execute(route, payload, AbortSignal.any([shutdown.signal, controller.signal]))
      if (!res.destroyed && !res.writableEnded) sendJson(res, 200, { ok: true, value })
    } catch (error) {
      if (res.destroyed || res.writableEnded) return
      const status = Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599 ? error.status : 500
      ctx?.logger?.warn?.(`[agent-memory] rpc ${route.method} failed: ${status}`)
      fail(res, status, 'rpc_failed', error?.message ?? 'request failed')
    } finally { res.off?.('close', disconnect) }
  }
  const dispose = server.register({ kind: 'prefix', path: ROUTE_PREFIX, handler })
  return () => {
    shutdown.abort()
    dispose?.()
    return Promise.allSettled([writes, distilling])
  }
}
