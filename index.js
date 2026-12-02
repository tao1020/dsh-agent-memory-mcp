import { createRecallHandler, normalizeConfig, recallWithCli } from './lib/recall.js'

/**
 * DSH Host plugin entry.
 *
 * The plugin is deliberately small: it only adds an `agent/pre-step` listener.
 * The Python agent-memory kernel remains the owner of records, indexing, and
 * distillation; this layer turns an explicit `mem recall` call into one
 * model-visible user message before the step starts.
 */
export function apply(ctx, config = {}) {
  const options = normalizeConfig(config)
  if (!options.enabled) return

  const handler = createRecallHandler(options, {
    recall: (query) => recallWithCli(query, options),
  })

  // `ctx.on` registrations are owned by this plugin's context and are removed
  // when the plugin unloads. No timer, no background process, no state outside
  // the in-memory dedupe map.
  ctx.on('agent/pre-step', handler)
}
