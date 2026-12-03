import { createModelClient } from './lib/model-client.js'
import { createRecallHandler } from './lib/recall.js'
import { registerBridge } from './lib/bridge.js'
import { loadSettings } from './lib/settings.js'
import { registerRpc } from './lib/rpc.js'

export const inject = ['webServer']

/**
 * Host half of the bundle. The MCP row still owns the nine memory tools; this
 * plugin owns automatic recall, the settings/status endpoint, and an
 * independent OpenAI-compatible model bridge backed by user-supplied keys.
 * Nothing here reads DSH provider credentials.
 */
export async function apply(ctx, config = {}) {
  const { settings, keys } = await loadSettings(config)
  const runtime = { settings, keys, modelClient: null }
  runtime.rebuildModel = () => {
    runtime.modelClient = createModelClient({
      baseUrl: runtime.settings.modelBaseUrl,
      model: runtime.settings.modelModel,
      keys: runtime.keys,
    })
  }
  runtime.rebuildModel()

  // Always register the listener; `enabled` is checked per step so the UI can
  // turn recall off without requiring a host restart.
  ctx.on('agent/pre-step', createRecallHandler(settings))

  const rpc = () => registerRpc(ctx, runtime)
  const bridge = () => registerBridge(ctx, runtime)
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => {
      const disposeRpc = rpc()
      const disposeBridge = bridge()
      return () => {
        if (typeof disposeRpc === 'function') disposeRpc()
        if (typeof disposeBridge === 'function') disposeBridge()
      }
    })
  } else {
    rpc()
    bridge()
  }

  ctx.logger?.info?.(
    `[agent-memory] recall ${settings.enabled ? 'enabled' : 'disabled'}; ` +
    `model=${settings.modelModel}; keys=${runtime.keys.length}; store=${settings.store}`,
  )
}

export { registerRpc }
