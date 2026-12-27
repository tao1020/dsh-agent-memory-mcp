// Controlled streams and virtual clocks drive the same native start/advance policy
// as production. Real HTTP, cancellation and rotation run separately in native.test.js.
import { createModelClient as client, modelCall } from '../lib/model-client.js'

// Only injected fetch implementations use this adapter. Production I/O is native.
async function injectedFetch(fetchImpl, { endpoint, init, maxBytes, timeoutMs }, signal) {
  const controller = new AbortController()
  const stopped = Promise.withResolvers()
  const abort = () => {
    controller.abort()
    stopped.resolve({ failure: 'timeout' })
  }
  const timer = setTimeout(abort, timeoutMs)
  signal?.addEventListener('abort', abort, { once: true })
  async function read() {
    const response = await fetchImpl(endpoint, { ...init, signal: controller.signal })
    controller.signal.throwIfAborted()
    if (!response.ok) {
      response.body?.cancel().catch(() => {})
      return { status: response.status }
    }
    if (!response.body?.getReader) return { text: await response.text() }
    const reader = response.body.getReader()
    const cancel = () => reader.cancel().catch(() => {})
    controller.signal.addEventListener('abort', cancel, { once: true })
    const chunks = []
    let size = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) return { text: Buffer.concat(chunks, size).toString('utf8') }
        size += value.byteLength
        if (size > maxBytes) {
          cancel()
          return { failure: 'large' }
        }
        chunks.push(value)
      }
    } finally {
      controller.signal.removeEventListener('abort', cancel)
      reader.releaseLock()
    }
  }
  try { return await Promise.race([read(), stopped.promise]) } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}

export function createModelClient({ fetchImpl, ...options }) {
  if (!fetchImpl) return client(options)
  return client(options, async (client, step, signal) => {
    const { body } = step
    const start = performance.now()
    while (step.plan) {
      const { plan, state } = step
      plan.init.body = body
      let reply
      try {
        reply = await injectedFetch(fetchImpl, plan, signal)
      } catch {
        reply = { failure: 'network' }
      }
      step = modelCall('advance', {
        client, state, reply,
        elapsed: performance.now() - start, aborted: signal?.aborted,
      })
    }
    return step
  })
}
