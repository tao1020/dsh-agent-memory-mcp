import { call, callAsync } from './native.js'

export const { DEFAULT_MODEL_BASE_URL, DEFAULT_MODEL_NAME, DEFAULT_MODEL_TIMEOUT_MS, MAX_MODEL_BYTES } = call('model.constants')

export class ModelError extends Error {
  constructor(message, status, code) {
    super(message)
    this.status = status
    this.code = code
  }
}

// Only hydrate errors produced by the native model policy, never provider errors.
export function modelCall(op, input) {
  const result = call(`model.${op}`, input)
  return checked(result)
}

function checked(result) {
  const error = result?.error
  if (error) throw Object.assign(new ModelError(error.message, error.status, error.code), error)
  return result
}

export const normalizeBaseUrl = (value, fallback) => modelCall('normalize', { value, fallback })
export const safeKeyLabel = (value, records) => modelCall('label', { value, records })

async function complete(client, step, signal) {
  try {
    return await callAsync('model.complete', { client, step }, signal)
  } catch (error) {
    if (signal?.aborted) return modelCall('advance', { aborted: true })
    throw error
  }
}

export function createModelClient({ baseUrl, model, keys, timeoutMs } = {}, execute = complete) {
  const client = modelCall('client', { baseUrl, model, keys, timeoutMs })
  let cursor = 0
  return {
    endpoint: client.endpoint, model: client.model, keyCount: client.keyCount,
    async complete({ system, messages, maxTokens, temperature, signal } = {}) {
      const request = { system, messages, maxTokens, temperature }
      const step = modelCall('start', { client, cursor, request, aborted: signal?.aborted })
      cursor = step.cursor // Reserve the start key before the first await.
      return checked(await execute(client, step, signal)).result
    },
  }
}
