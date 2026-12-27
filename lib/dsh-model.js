import { MAX_MODEL_BYTES, ModelError } from './model-client.js'

const unavailable = () => new ModelError('所选 DSH 模型不可用，请刷新模型列表或检查登录状态。', 503, 'model_unavailable')
const outputLimit = Symbol('output limit')

// Loop authorizes these providers only inside an admitted session or its children.
// Neither the global settings panel nor the background bridge owns such a session.
export function sessionOnly(provider) {
  return typeof provider === 'string' && (provider.startsWith('loop-model-') || /^loop-[a-f0-9]{24}$/.test(provider))
}

function requireBackgroundRoute(route) {
  if (sessionOnly(route?.provider)) throw new ModelError('此 Loop 模型仅限会话，不能用于后台记忆整理。请选择其他服务商。', 422, 'session_required')
}

export function validRoute(route) {
  return route && typeof route === 'object' && Object.keys(route).length === 2 &&
    [route.provider, route.model].every(id => typeof id === 'string' && id.length > 0 && id.length <= 512 &&
      id.trim() === id && !/[\x00-\x1f\x7f]/.test(id))
}

// The catalog and listModels APIs have no signal parameter. Don't let a slow
// provider hold a settings write or the distill lock indefinitely.
async function bounded(task, signal) {
  let abort
  const stopped = new Promise((_, reject) => {
    abort = () => reject(unavailable())
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
  })
  try { return await Promise.race([task, stopped]) } finally { signal.removeEventListener('abort', abort) }
}

export async function modelCatalog(ctx) {
  try {
    // Same catalog as remote.models.catalog(), without provider errors or private metadata.
    const catalog = await bounded(ctx.get('modelController').catalog(), AbortSignal.timeout(12000))
    const groups = catalog.groups.filter(group => !sessionOnly(group.id)).map(group => ({
      id: group.id, name: group.name || group.id,
      models: group.models.filter(m => validRoute({ provider: group.id, model: m.id }))
        .map(m => ({ id: m.id, name: m.name || m.id })),
    })).filter(group => group.models.length)
    return { groups, partial: !!catalog.failures?.length }
  } catch { throw unavailable() }
}

export async function requireModel(llm, route, signal = AbortSignal.timeout(8000)) {
  requireBackgroundRoute(route)
  try {
    if (!validRoute(route) || typeof llm?.prepareCall !== 'function') throw unavailable()
    const models = await bounded(llm.listModels(route.provider), signal)
    if (!models.some(item => item.id === route.model)) throw unavailable()
  } catch { throw unavailable() }
}

async function generate(llm, route, request, signal) {
  signal.throwIfAborted()
  await requireModel(llm, route, AbortSignal.any([signal, AbortSignal.timeout(8000)]))
  const { system, messages, maxTokens, temperature } = request
  const call = await llm.prepareCall({ ...route, maxTokens, temperature }, signal)
  signal.throwIfAborted()
  const options = {
    ...call.config, system, signal, purpose: 'agent-memory',
    messages: messages.map(({ content }) => ({ role: 'user', content: [{ type: 'text', text: content }] })),
  }
  const blocks = new Map()
  const closed = new Set()
  let bytes = 0
  function writeText(index, text, append) {
    const previous = blocks.get(index) ?? ''
    // A final block replaces its deltas. Only recount the old text on
    // replacement; rescanning a growing block for every delta is quadratic.
    bytes += Buffer.byteLength(text) - (append ? 0 : Buffer.byteLength(previous))
    if (bytes > MAX_MODEL_BYTES) throw outputLimit
    blocks.set(index, append ? previous + text : text)
  }
  let finish, usage
  for await (const part of call.stream(options)) {
    signal.throwIfAborted()
    if (closed.has(part.index)) continue
    if (blocks.size > 4096 || closed.size > 4096) throw outputLimit
    if (part.type === 'block-start' && part.blockType === 'text' && !blocks.has(part.index)) blocks.set(part.index, '')
    if (part.type === 'text-delta') writeText(part.index, part.text, true)
    if (part.type === 'block-end') {
      closed.add(part.index)
      if (part.block.type === 'text') writeText(part.index, part.block.text, false)
      else {
        bytes -= Buffer.byteLength(blocks.get(part.index) ?? '')
        blocks.delete(part.index)
      }
    }
    if (part.type === 'usage') usage = part.usage
    if (part.type === 'finish') finish = part.reason.kind
  }
  const text = [...blocks.values()].join('')
  if (finish !== 'stop' || !text.trim()) throw new Error('Incomplete model output')
  return { text, usage, model: `${route.provider}/${route.model}`, finishReason: 'stop', attempts: 1 }
}

export function createDshClient(getLlm, route) {
  return {
    async complete(request) {
      requireBackgroundRoute(route)
      const timeout = AbortSignal.timeout(110000)
      const signal = request.signal ? AbortSignal.any([timeout, request.signal]) : timeout
      try {
        return await bounded(generate(getLlm(), route, request, signal), signal)
      } catch (error) {
        if (timeout.aborted) throw new ModelError('DSH 模型请求超时。', 504, 'model_timeout')
        if (request.signal?.aborted) throw new ModelError('请求已取消。', 499, 'cancelled')
        if (error === outputLimit) throw new ModelError('DSH 模型响应过大。', 502, 'model_response_too_large')
        if (error instanceof ModelError && error.code === 'model_unavailable') throw unavailable()
        // Provider failures can include request content and credentials.
        throw new ModelError('DSH 模型未返回完整文本，请检查模型授权或额度。', 502, 'model_failed')
      }
    },
  }
}
