import { createModelClient } from './lib/model-client.js'
import { createDshClient, modelCatalog } from './lib/dsh-model.js'
import { createRecallHandler } from './lib/recall.js'
import { registerBridge } from './lib/bridge.js'
import { loadSettings } from './lib/settings.js'
import { registerRpc } from './lib/rpc.js'

export const inject = ['webServer']

function registerEndpoints(ctx, runtime) {
  const start = () => {
    const stopRpc = registerRpc(ctx, runtime)
    const stopBridge = registerBridge(ctx, runtime)
    return () => {
      // Stop accepting both kinds of work before waiting for any disk I/O.
      const drained = stopRpc?.()
      return Promise.all([drained, stopBridge?.(drained)])
    }
  }
  if (typeof ctx.effect === 'function') ctx.effect(start)
  else start()
}

/**
 * Host half of the bundle. The MCP row still owns the nine memory tools; this
 * plugin owns automatic recall, the settings/status endpoint, and an
 * OpenAI-compatible bridge backed by a saved DSH route or custom API keys.
 * Nothing here reads DSH provider credentials.
 */
export async function apply(ctx, config = {}) {
  const lifecycle = ctx.fiber?.signal
  let loaded
  try {
    loaded = await loadSettings(config)
  } catch {
    if (lifecycle?.aborted) return
    // Never guess a different store or overwrite a damaged configuration.
    ctx.logger?.warn?.('[agent-memory] 无法读取配置；请检查 settings.json 和 secrets.json 后重启 DSH。')
    // A missing bridge tells the external reasoner to try a different service.
    // Keep a rejecting route, without a model client or credentials.
    registerEndpoints(ctx, { configError: true, settings: {} })
    return
  }
  // Settings I/O can outlive this activation. Never register on a stale fiber.
  if (lifecycle?.aborted) return
  const { settings } = loaded
  const getLlm = () => ctx.get?.('llm')
  const runtime = { ...loaded, modelClient: null, getLlm, catalog: () => modelCatalog(ctx) }
  runtime.rebuildModel = () => {
    if (runtime.settings.dshRoute) {
      runtime.modelClient = createDshClient(getLlm, runtime.settings.dshRoute)
      return
    }
    runtime.modelClient = createModelClient({
      baseUrl: runtime.settings.modelBaseUrl,
      model: runtime.settings.modelModel,
      keys: runtime.keys,
    })
  }
  runtime.rebuildModel()

  // Always register the listener; `enabled` is checked per step so the UI can
  // turn recall off without requiring a host restart.
  const recall = createRecallHandler(settings, { lifecycle })
  runtime.recallStats = recall.stats
  ctx.on('agent/pre-step', recall)
  ctx.on('session/event', recall.onSessionEvent)

  registerEndpoints(ctx, runtime)

  ctx.logger?.info?.(
    `[agent-memory] recall ${settings.enabled ? 'enabled' : 'disabled'}; ` +
    `keys=${runtime.keys.length}`,
  )
}

export { registerRpc }
