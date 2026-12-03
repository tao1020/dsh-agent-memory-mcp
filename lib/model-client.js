import { randomUUID } from 'node:crypto'

export const DEFAULT_MODEL_BASE_URL = 'https://opencode.ai/inference/go/openai/v1'
export const DEFAULT_MODEL_NAME = 'deepseek-v4.1-flash'
export const DEFAULT_MODEL_TIMEOUT_MS = 300_000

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

function responseError(body, status) {
  const message = body?.error?.message ?? body?.message ?? body?.error?.type ?? `HTTP ${status}`
  return Object.assign(new Error(String(message)), {
    status,
    code: body?.error?.type ?? `http_${status}`,
    retryable: retryableStatus(status),
  })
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

function keyLabel(key, index) {
  const label = typeof key?.label === 'string' ? key.label.trim() : ''
  return label === '' ? `Key ${index + 1}` : label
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
        throw Object.assign(new Error('请先在“模型”页添加至少一个 API Key。'), {
          status: 400,
          code: 'no_keys',
        })
      }
      const apiMessages = toApiMessages(system, messages)
      if (apiMessages.length === 0 || !apiMessages.some((message) => message.role !== 'system')) {
        throw Object.assign(new Error('模型请求没有可发送的用户文本。'), {
          status: 400,
          code: 'empty_prompt',
        })
      }
      if (typeof fetchImpl !== 'function') {
        throw new Error('当前运行环境没有 fetch，无法调用模型 API。')
      }

      const start = cursor % list.length
      cursor = (cursor + 1) % list.length
      const failures = []
      for (let offset = 0; offset < list.length; offset += 1) {
        if (signal?.aborted) {
          throw Object.assign(new Error('模型调用已取消。'), { name: 'AbortError', code: 'aborted' })
        }
        const index = (start + offset) % list.length
        const key = list[index]
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(new Error('模型请求超时')), timeoutMs)
        const forwardAbort = () => controller.abort(signal?.reason)
        signal?.addEventListener('abort', forwardAbort, { once: true })
        try {
          const response = await fetchImpl(endpoint, {
            method: 'POST',
            headers: {
              authorization: `Bearer ${key.key.trim()}`,
              'content-type': 'application/json',
              accept: 'application/json',
              'x-opencode-session': randomUUID(),
            },
            body: JSON.stringify({
              model,
              messages: apiMessages,
              stream: false,
              ...(Number.isFinite(Number(maxTokens)) ? { max_tokens: Math.trunc(Number(maxTokens)) } : {}),
              ...(Number.isFinite(Number(temperature)) ? { temperature: Number(temperature) } : {}),
            }),
            signal: controller.signal,
          })
          const text = await response.text()
          let body = null
          try {
            body = text === '' ? null : JSON.parse(text)
          } catch {
            body = null
          }
          if (!response.ok) {
            const error = responseError(body, response.status)
            if (!error.retryable) throw error
            failures.push({ label: keyLabel(key, index), status: response.status, message: error.message })
            continue
          }
          const choice = body?.choices?.[0]
          const content = typeof choice?.message?.content === 'string'
            ? choice.message.content
            : textContent(choice?.message?.content)
          if (typeof content !== 'string' || content.trim() === '') {
            throw Object.assign(new Error('模型返回了空文本。'), { code: 'empty_response' })
          }
          return {
            text: content,
            model: typeof body?.model === 'string' && body.model !== '' ? body.model : model,
            usage: usageOf(body?.usage),
            finishReason: typeof choice?.finish_reason === 'string' ? choice.finish_reason : 'stop',
            keyId: key.id ?? '',
            keyLabel: keyLabel(key, index),
            attempts: offset + 1,
          }
        } catch (error) {
          if (error?.name === 'AbortError' && signal?.aborted) {
            throw Object.assign(new Error('模型调用已取消。'), { name: 'AbortError', code: 'aborted' })
          }
          if (error?.retryable === false) throw error
          failures.push({
            label: keyLabel(key, index),
            status: error?.status ?? 0,
            message: error?.message ?? String(error),
          })
        } finally {
          clearTimeout(timer)
          signal?.removeEventListener('abort', forwardAbort)
        }
      }

      const summary = failures
        .map((failure) => `${failure.label}: ${failure.status === 0 ? failure.message : `HTTP ${failure.status} ${failure.message}`}`)
        .join('；')
      throw Object.assign(new Error(`所有 API Key 都失败了：${summary}`), {
        status: 502,
        code: 'all_keys_failed',
        failures,
      })
    },
  }
}
