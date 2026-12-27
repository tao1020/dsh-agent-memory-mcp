import { randomUUID } from 'node:crypto'
import { STATUS_CODES } from 'node:http'

export const DEFAULT_MODEL_BASE_URL = 'https://opencode.ai/inference/go/openai/v1'
export const DEFAULT_MODEL_NAME = 'deepseek-v4.1-flash'
export const DEFAULT_MODEL_TIMEOUT_MS = 300_000
export const MAX_MODEL_BYTES = 4 * 1024 * 1024

function textContent(content) {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  return content
    .filter((part) => part?.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join('\n')
    .trim()
}

function toApiMessages(system, messages) {
  const result = []
  const systemText = typeof system === 'string' ? system.trim() : ''
  if (systemText !== '') result.push({ role: 'system', content: systemText })
  for (const message of Array.isArray(messages) ? messages : []) {
    const content = textContent(message?.content)
    if (content === '') continue
    const role = message?.role === 'assistant' ? 'assistant' : 'user'
    result.push({ role, content })
  }
  return result
}

function usageOf(usage) {
  const input = Number(usage?.inputTokens ?? usage?.prompt_tokens ?? usage?.input_tokens ?? 0)
  const output = Number(usage?.outputTokens ?? usage?.completion_tokens ?? usage?.output_tokens ?? 0)
  const total = Number(usage?.totalTokens ?? usage?.total_tokens ?? input + output)
  return {
    inputTokens: Number.isFinite(input) ? input : 0,
    outputTokens: Number.isFinite(output) ? output : 0,
    totalTokens: Number.isFinite(total) ? total : 0,
  }
}

function retryableStatus(status) {
  return status === 401 || status === 403 || status === 408 || status === 409 || status === 425 ||
    status === 429 || (Number.isInteger(status) && status >= 500)
}

// Only locally constructed errors are safe to surface through RPC or the bridge.
export class ModelError extends Error {
  constructor(message, status, code) {
    super(message)
    this.status = status
    this.code = code
  }
}

export function normalizeBaseUrl(value, fallback = DEFAULT_MODEL_BASE_URL) {
  const raw = typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback
  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error('模型 API Base URL 不是合法 URL。')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('模型 API Base URL 必须是 http(s)。')
  }
  parsed.hash = ''
  parsed.search = ''
  let pathname = parsed.pathname.replace(/\/+$/, '')
  if (pathname.endsWith('/chat/completions')) pathname = pathname.slice(0, -'/chat/completions'.length)
  parsed.pathname = pathname === '' ? '/' : pathname
  return parsed.toString().replace(/\/$/, '')
}

// Inspect the original value before clipping. Older versions saved only the
// first 80 characters, sometimes ending halfway through another account's key.
export function safeKeyLabel(value, records) {
  const label = typeof value === 'string' ? value.trim() : ''
  if (!label) return ''
  for (const record of records) {
    const key = typeof record?.key === 'string' ? record.key.trim() : ''
    if (!key) continue
    if (label.includes(key)) return ''
    if (label.length === 80) {
      for (let n = 8; n <= Math.min(80, key.length); n++) {
        if (label.endsWith(key.slice(0, n))) return ''
      }
    }
  }
  return label.slice(0, 80)
}

function cancelled() {
  return Object.assign(new Error('模型调用已取消。'), { name: 'AbortError', code: 'aborted' })
}

// Some fetch adapters ignore abort while reading the body. Stop waiting as
// well as cancelling the underlying I/O, with one deadline per key.
async function fetchText(fetchImpl, endpoint, init, signal, timeoutMs) {
  const controller = new AbortController()
  const aborted = Promise.withResolvers()
  const abort = () => {
    controller.abort()
    aborted.reject(controller.signal.reason)
  }
  const timer = setTimeout(abort, timeoutMs)
  signal?.addEventListener('abort', abort, { once: true })
  try {
    const pending = async () => {
      const response = await fetchImpl(endpoint, { ...init, redirect: 'error', signal: controller.signal })
      controller.signal.throwIfAborted()
      if (!response.ok) {
        // Never relay provider error bodies: they can echo keys and prompts.
        response.body?.cancel().catch(() => {})
        return { status: response.status }
      }
      // Count decompressed bytes as they arrive; Content-Length is optional.
      const tooLarge = { failure: '模型响应过大。' }
      if (!response.body?.getReader) {
        const text = await response.text()
        return Buffer.byteLength(text) > MAX_MODEL_BYTES ? tooLarge : { text }
      }
      const reader = response.body.getReader()
      const cancelReader = () => reader.cancel().catch(() => {})
      controller.signal.addEventListener('abort', cancelReader, { once: true })
      const chunks = []
      let size = 0
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) return { text: Buffer.concat(chunks, size).toString('utf8') }
          size += value.byteLength
          if (size > MAX_MODEL_BYTES) {
            cancelReader()
            return tooLarge
          }
          chunks.push(value)
        }
      } finally {
        controller.signal.removeEventListener('abort', cancelReader)
        reader.releaseLock()
      }
    }
    return await Promise.race([pending(), aborted.promise])
  } catch {
    if (signal?.aborted) throw cancelled()
    return { failure: controller.signal.aborted ? '模型请求超时' : '模型网络请求失败' }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}

/**
 * A very small OpenAI-compatible chat client owned by the plugin. It never
 * looks at DSH providers or credentials; every request carries one of the
 * user-supplied keys and rotates to the next key when that key is rejected,
 * rate-limited, or the provider has a transient failure.
 */
export function createModelClient({
  baseUrl = DEFAULT_MODEL_BASE_URL,
  model = DEFAULT_MODEL_NAME,
  keys = [],
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_MODEL_TIMEOUT_MS,
} = {}) {
  const endpoint = `${normalizeBaseUrl(baseUrl)}/chat/completions`
  const list = Array.isArray(keys) ? keys.filter((key) => typeof key?.key === 'string' && key.key.trim() !== '') : []
  let cursor = 0

  return {
    endpoint,
    model,
    keyCount: list.length,
    async complete({ system, messages, maxTokens, temperature, sessionId, signal } = {}) {
      if (list.length === 0) {
        throw new ModelError('请先在“模型”页添加至少一个 API Key。', 400, 'no_keys')
      }
      const apiMessages = toApiMessages(system, messages)
      if (apiMessages.length === 0 || !apiMessages.some((message) => message.role !== 'system')) {
        throw new ModelError('模型请求没有可发送的用户文本。', 400, 'empty_prompt')
      }
      if (typeof fetchImpl !== 'function') {
        throw new Error('当前运行环境没有 fetch，无法调用模型 API。')
      }

      if (signal?.aborted) throw cancelled()
      const payload = JSON.stringify({
        model,
        messages: apiMessages,
        stream: false,
        ...(Number.isFinite(Number(maxTokens)) ? { max_tokens: Math.trunc(Number(maxTokens)) } : {}),
        ...(Number.isFinite(Number(temperature)) ? { temperature: Number(temperature) } : {}),
      })
      const start = cursor % list.length
      cursor = (cursor + 1) % list.length
      const failures = []
      // Reserve time for a second key, but never multiply the total wait by key count.
      const deadline = performance.now() + DEFAULT_MODEL_TIMEOUT_MS
      const perKey = Math.min(timeoutMs, DEFAULT_MODEL_TIMEOUT_MS / Math.min(list.length, 2))
      const timedOut = () => new ModelError('模型请求超时。', 504, 'model_timeout')
      for (let offset = 0; offset < list.length; offset += 1) {
        if (signal?.aborted) throw cancelled()
        const remaining = deadline - performance.now()
        if (remaining <= 0) throw timedOut()
        const index = (start + offset) % list.length
        const key = list[index]
        const label = safeKeyLabel(key.label, list) || `Key ${index + 1}`
        const { text, status, failure } = await fetchText(fetchImpl, endpoint, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${key.key.trim()}`,
            'content-type': 'application/json',
            accept: 'application/json',
            'x-opencode-session': randomUUID(),
          },
          body: payload,
        }, signal, Math.min(remaining, perKey))
        if (signal?.aborted) throw cancelled()
        if (performance.now() >= deadline) throw timedOut()
        if (status !== undefined) {
          const reason = STATUS_CODES[status]?.toLowerCase()
          const message = reason ? `HTTP ${status}: ${reason}` : `HTTP ${status}`
          if (!retryableStatus(status)) throw new ModelError(message, status, `http_${status}`)
          failures.push({ label, status, message })
          continue
        }
        if (failure) {
          failures.push({ label, status: 0, message: failure })
          continue
        }
        let body
        try {
          body = JSON.parse(text)
        } catch {
          failures.push({ label, status: 0, message: '模型返回了无效 JSON。' })
          continue
        }
        const choice = body?.choices?.[0]
        const content = typeof choice?.message?.content === 'string'
          ? choice.message.content
          : textContent(choice?.message?.content)
        if (!content.trim()) {
          failures.push({ label, status: 0, message: '模型返回了空文本。' })
          continue
        }
        const responseModel = typeof body?.model === 'string' && body.model !== '' ? body.model : model
        const finishReason = typeof choice?.finish_reason === 'string' ? choice.finish_reason : 'stop'
        // Even a 200 response is untrusted. Reject rather than retrying the
        // prompt with another credential or persisting an echoed key.
        if (list.some(({ key }) => [content, responseModel, finishReason].some(value => value.includes(key.trim())))) {
          throw new ModelError('模型响应包含密钥，已拦截。', 502, 'unsafe_response')
        }
        return {
          text: content,
          model: responseModel,
          usage: usageOf(body?.usage),
          finishReason,
          keyId: key.id ?? '',
          keyLabel: label,
          attempts: offset + 1,
        }
      }

      const summary = failures.map(({ label, message }) => `${label}: ${message}`).join('；')
      throw Object.assign(new ModelError(`所有 API Key 都失败了：${summary}`, 502, 'all_keys_failed'), { failures })
    },
  }
}
