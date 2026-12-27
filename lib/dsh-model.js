import { modelCall, ModelError } from './model-client.js'

const { catalogMs, lookupMs, dshMs } = modelCall('constants')
const dsh = (op, input) => modelCall(`dsh.${op}`, input)
export const sessionOnly = provider => dsh('sessionOnly', { provider })
export const validRoute = route => dsh('valid', { route })

// The catalog and lookup APIs cannot take a signal. Also bound providers
// that ignore cancellation during prepareCall or stream iteration.
async function bounded(task, signal) {
  const stopped = Promise.withResolvers()
  const abort = () => stopped.reject(signal.reason)
  signal.addEventListener('abort', abort, { once: true })
  if (signal.aborted) abort()
  try { return await Promise.race([task, stopped.promise]) } finally {
    signal.removeEventListener('abort', abort)
  }
}

export async function modelCatalog(ctx) {
  try {
    const catalog = await bounded(ctx.get('modelController').catalog(), AbortSignal.timeout(catalogMs))
    const groups = catalog.groups.map(({ id, name, models }) => ({
      id, name, models: models.map(({ id, name }) => ({ id, name })),
    }))
    return dsh('catalog', { groups, failureCount: catalog.failures?.length })
  } catch { return dsh('error', { unavailable: true }) }
}

export async function requireModel(llm, route, signal = AbortSignal.timeout(lookupMs)) {
  dsh('check', { route })
  try {
    signal.throwIfAborted()
    const models = await bounded(llm.listModels(route.provider), signal)
    dsh('available', { route, ids: models.map(m => m.id), canPrepare: typeof llm.prepareCall === 'function' })
  } catch { return dsh('error', { unavailable: true }) }
}

async function generate(llm, route, request, signal, id) {
  await requireModel(llm, route, AbortSignal.any([signal, AbortSignal.timeout(lookupMs)]))
  signal.throwIfAborted()
  const { config, options } = dsh('request', { route, request })
  const call = await llm.prepareCall(config, signal)
  signal.throwIfAborted()
  for await (const part of call.stream({ ...call.config, ...options, signal })) {
    signal.throwIfAborted()
    // Keep provider errors, tool arguments and reasoning out of the binding.
    const { type, index, usage } = part
    dsh('push', {
      id, type, index, blockType: part.block?.type ?? part.blockType,
      text: type === 'text-delta' ? part.text : part.block?.type === 'text' ? part.block.text : undefined,
      finish: part.reason?.kind,
      usage: usage && {
        inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, totalTokens: usage.totalTokens,
        prompt_tokens: usage.prompt_tokens, completion_tokens: usage.completion_tokens, total_tokens: usage.total_tokens,
        input_tokens: usage.input_tokens, output_tokens: usage.output_tokens,
      },
    })
  }
  signal.throwIfAborted()
  return dsh('finish', { id, route })
}

export function createDshClient(getLlm, route) {
  return {
    async complete({ signal: caller, system, messages, maxTokens, temperature }) {
      dsh('check', { route })
      const timeout = AbortSignal.timeout(dshMs)
      const signal = caller ? AbortSignal.any([timeout, caller]) : timeout
      const id = dsh('open')
      try {
        signal.throwIfAborted()
        const request = { system, messages, maxTokens, temperature }
        return await bounded(generate(getLlm(), route, request, signal, id), signal)
      } catch (error) {
        return dsh('error', {
          timeout: timeout.aborted, aborted: caller?.aborted,
          code: error instanceof ModelError ? error.code : undefined,
        })
      } finally {
        dsh('drop', { id })
      }
    },
  }
}
