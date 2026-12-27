import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const file = `../native/${process.platform}-${process.arch}.node`
let binding
try {
  binding = require(file)
} catch (cause) {
  throw new Error(`[agent-memory] 无法加载 ${file}；请在插件目录运行 npm run build 后完全退出并重开 DSH。`, { cause })
}

// Use JSON text rather than N-API property access: no prototype setters on
// dynamic keys and no Rust references to live DSH objects across an await.
export function call(name, input = null) {
  return JSON.parse(binding.call(name, JSON.stringify(input)))
}

export async function callAsync(name, input = null, signal) {
  signal?.throwIfAborted()
  const job = new binding.Request()
  const abort = () => job.abort()
  signal?.addEventListener('abort', abort, { once: true })
  try {
    const result = await job.run(name, JSON.stringify(input))
    signal?.throwIfAborted()
    return JSON.parse(result)
  } finally {
    signal?.removeEventListener('abort', abort)
  }
}

export function unwrap({ value, error }) {
  if (error) throw Object.assign(new Error(error.message), error)
  return value
}

export async function runMem({ command, store }, args, timeoutMs, signal, maxBuffer = 2 * 1024 * 1024) {
  return unwrap(await callAsync('process.run', { command, store, args, timeoutMs, maxBuffer }, signal))
}

export function createRecallState() {
  const state = new binding.RecallState()
  return { call: (op, input = null) => JSON.parse(state.call(op, JSON.stringify(input))) }
}
