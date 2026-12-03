import { createRecallHandler } from './lib/recall.js'
import { loadSettings } from './lib/settings.js'
import { registerRpc } from './lib/rpc.js'

export const inject = ['webServer', 'llm']

/**
 * Host half of the bundle. The MCP row still owns the nine memory tools; this
 * plugin owns automatic recall and the small settings/status endpoint used by
 * the Client panel. Settings persist under $DSH_HOME/agent-memory so bundle
 * upgrades do not overwrite the user's choices.
 */
export async function apply(ctx, config = {}) {
  const { settings, opencodeKeySet } = await loadSettings(config)
  const runtime = { settings, opencodeKeySet }

  // Always register the listener; `enabled` is checked per step so the UI can
  // turn recall off without requiring a host restart.
  ctx.on('agent/pre-step', createRecallHandler(settings))

  const rpc = () => registerRpc(ctx, runtime)
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => {
      const dispose = rpc()
      return typeof dispose === 'function' ? dispose : () => {}
    })
  } else {
    rpc()
  }

  ctx.logger?.info?.(
    `[agent-memory] recall ${settings.enabled ? 'enabled' : 'disabled'}; store=${settings.store}`,
  )
}

export { registerRpc }
