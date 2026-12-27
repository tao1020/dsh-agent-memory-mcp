import { createModelClient } from './lib/model-client.js'
import { createDshClient, modelCatalog } from './lib/dsh-model.js'
import { createRecallHandler } from './lib/recall.js'
import { registerBridge } from './lib/bridge.js'
import { loadSettings } from './lib/settings.js'
import { registerRpc } from './lib/rpc.js'

export const inject = ['webServer']

/**
 * Host half of the bundle. The MCP row still owns the nine memory tools; this
 * plugin owns automatic recall, the settings/status endpoint, and an
 * OpenAI-compatible bridge backed by a saved DSH route or custom API keys.
 * Nothing here reads DSH provider credentials.
 */
export async function apply(ctx, config = {}) {
  let loaded
  try {
    loaded = await loadSettings(config)
  } catch {
    // Never guess a different store or overwrite a damaged configuration.
    ctx.logger?.warn?.('[agent-memory] 无法读取配置；请检查 settings.json 和 secrets.json 后重启 DSH。')
    const unavailable = () => {
      // A missing bridge tells the external reasoner to try a different service.
      // Keep a rejecting route, without a model client or credentials.
      const disabled = { configError: true, settings: {} }
      const rpc = registerRpc(ctx, disabled)
      const bridge = registerBridge(ctx, disabled)
      return () => { rpc?.(); return bridge?.() }
    }
    if (typeof ctx.effect === 'function') ctx.effect(unavailable)
    else unavailable()
    return
  }
  const { settings, keys } = loaded
  const getLlm = () => ctx.get?.('llm')
  const runtime = { settings, keys, modelClient: null, getLlm, catalog: () => modelCatalog(ctx) }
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
  const recall = createRecallHandler(settings)
  runtime.recallStats = recall.stats
  ctx.on('agent/pre-step', recall)
  ctx.on('session/event', recall.onSessionEvent)

  const rpc = () => registerRpc(ctx, runtime)
  const bridge = () => registerBridge(ctx, runtime)
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => {
      const disposeRpc = rpc()
      const disposeBridge = bridge()
      return async () => {
        if (typeof disposeRpc === 'function') await disposeRpc()
        if (typeof disposeBridge === 'function') await disposeBridge()
      }
    })
  } else {
    rpc()
    bridge()
  }

  ctx.logger?.info?.(
    `[agent-memory] recall ${settings.enabled ? 'enabled' : 'disabled'}; ` +
    `keys=${runtime.keys.length}`,
  )
}

export { registerRpc }
