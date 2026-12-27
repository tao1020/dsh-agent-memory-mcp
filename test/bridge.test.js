import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import { Readable } from 'node:stream'
import test from 'node:test'
import { createModelClient } from '../lib/model-client.js'
import {
  bridgeFile,
  collectCompletion,
  createBridgeHandler,
  modelName,
  openAiPayload,
  parseOpenAiRequest,
  registerBridge,
} from '../lib/bridge.js'

function fakeRuntime({ text = 'OK', model = 'deepseek-v4.1-flash' } = {}) {
  return {
    settings: { modelModel: 'deepseek-v4.1-flash' },
    modelClient: {
      async complete() {
        return {
          text,
          model,
          usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
          finishReason: 'stop',
        }
      },
    },
  }
}

test('modelName strips only known routing prefixes', () => {
  assert.equal(modelName('opencode-go/deepseek-v4.1-flash'), 'deepseek-v4.1-flash')
  assert.equal(modelName('opencode/mimo-v2.6-flash-free'), 'mimo-v2.6-flash-free')
  assert.equal(modelName('deepseek-v4.1-flash'), 'deepseek-v4.1-flash')
})

test('parseOpenAiRequest keeps system and user text and rejects streaming', () => {
  const parsed = parseOpenAiRequest(
    {
      model: 'opencode-go/deepseek-v4.1-flash',
      messages: [
        { role: 'system', content: 'You are terse.' },
        { role: 'user', content: 'Hello' },
      ],
      max_tokens: 64,
      temperature: 0.2,
    },
    { modelModel: 'deepseek-v4.1-flash' },
  )
  assert.equal(parsed.model, 'deepseek-v4.1-flash')
  assert.equal(parsed.system, 'You are terse.')
  assert.equal(parsed.messages[0].content, 'Hello')
  assert.equal(parsed.maxTokens, 64)
  assert.equal(parsed.temperature, 0.2)

  assert.throws(
    () => parseOpenAiRequest({ messages: [{ role: 'user', content: 'x' }], stream: true }, { modelModel: 'm' }),
    /streaming/,
  )
  assert.throws(() => parseOpenAiRequest({ messages: [] }, { modelModel: 'm' }), /non-empty/)
})

test('collectCompletion delegates to the independent model client', async () => {
  const runtime = fakeRuntime()
  const request = parseOpenAiRequest(
    { model: 'opencode-go/deepseek-v4.1-flash', messages: [{ role: 'user', content: 'hi' }] },
    { modelModel: 'deepseek-v4.1-flash' },
  )
  const result = await collectCompletion(runtime, request)
  assert.equal(result.text, 'OK')
  assert.equal(result.usage.totalTokens, 5)
  assert.equal(result.finishReason, 'stop')
})

test('openAiPayload preserves the OpenAI choices and usage shape', () => {
  const payload = openAiPayload({
    model: 'deepseek-v4.1-flash',
    text: 'OK',
    usage: { inputTokens: 3, outputTokens: 2 },
    finishReason: 'stop',
    created: 7,
  })
  assert.equal(payload.object, 'chat.completion')
  assert.equal(payload.created, 7)
  assert.equal(payload.choices[0].message.content, 'OK')
  assert.equal(payload.usage.prompt_tokens, 3)
  assert.equal(payload.usage.completion_tokens, 2)
  assert.equal(payload.usage.total_tokens, 5)
})

function exchange(token = 'test-token', body = JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] })) {
  const res = Object.assign(new EventEmitter(), {
    writeHead(status) { this.status = status },
    end(text) { this.payload = JSON.parse(text) },
  })
  const req = Object.assign(Readable.from([Buffer.from(body)]), {
    method: 'POST',
    url: '/agent-memory/v1/chat/completions',
    headers: {
      host: '127.0.0.1:43210',
      authorization: `Bearer ${token}`,
    },
    socket: { remoteAddress: '127.0.0.1' },
  })
  return { req, res }
}

test('bridge handler enforces loopback and token then returns a completion', async () => {
  const handle = createBridgeHandler(fakeRuntime(), 'test-token')
  const { req, res } = exchange()
  await handle(req, res)
  assert.equal(res.status, 200)
  assert.equal(res.payload.choices[0].message.content, 'OK')
  assert.equal(res.payload.model, 'deepseek-v4.1-flash')
  assert.equal(res.listenerCount('close'), 0)

  const denied = exchange('wrong')
  await handle(denied.req, denied.res)
  assert.equal(denied.res.status, 401)
  const remote = exchange()
  remote.req.socket.remoteAddress = '192.0.2.1'
  await handle(remote.req, remote.res)
  assert.equal(remote.res.status, 403)
})

test('bridge disconnect during a response body cancels the model without retry or write', async () => {
  const { req, res } = exchange()
  const runtime = fakeRuntime()
  const signals = []
  runtime.modelClient = createModelClient({
    keys: [{ key: 'first' }, { key: 'second' }],
    fetchImpl: async (_, { signal }) => {
      signals.push(signal)
      return { ok: true, async text() { res.emit('close'); throw new Error('socket closed') } }
    },
  })
  await createBridgeHandler(runtime, 'test-token')(req, res)
  assert.equal(signals.length, 1)
  assert.equal(signals[0].aborted, true)
  assert.equal(res.status, undefined)
  assert.equal(req.listenerCount('aborted'), 0)
})

test('oversized upload gets a 413 before closing the request stream', async () => {
  const { req, res } = exchange()
  const upload = Readable.from([Buffer.alloc(1024 * 1024 + 1), Buffer.from('more')], {
    destroy(error, done) {
      if (error) this.emit('aborted')
      done()
    },
  })
  Object.assign(upload, { method: req.method, url: req.url, headers: req.headers, socket: req.socket })
  await createBridgeHandler(fakeRuntime(), 'test-token')(upload, res)
  assert.equal(res.status, 413)
})

test('shutdown releases an unfinished bridge upload without ever starting a model call', async () => {
  const { req, res } = exchange()
  const upload = new Readable({ read() {} })
  Object.assign(upload, { method: req.method, url: req.url, headers: req.headers, socket: req.socket })
  const shutdown = new AbortController()
  const runtime = fakeRuntime()
  let calls = 0
  runtime.modelClient.complete = async () => { calls++ }
  const task = createBridgeHandler(runtime, 'test-token', shutdown.signal)(upload, res)
  upload.push('{')
  await new Promise(setImmediate)
  shutdown.abort()
  await new Promise(setImmediate)
  const beforeEnd = res.status
  upload.push('}')
  upload.push(null)
  await task
  assert.equal(beforeEnd, 503)
  assert.equal(calls, 0)
  assert.equal(res.listenerCount('close'), 0)
})

test('a stalled bridge upload times out, removes listeners and ignores late input', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { req, res } = exchange()
  const upload = new Readable({ read() {} })
  Object.assign(upload, { method: req.method, url: req.url, headers: req.headers, socket: req.socket })
  const task = createBridgeHandler(fakeRuntime(), 'test-token')(upload, res)
  t.mock.timers.tick(15_000)
  await task
  assert.equal(res.status, 408)
  assert.equal(upload.listenerCount('data'), 0)
  upload.push('{}')
  upload.push(null)
})

test('bridge only returns trusted errors and preserves validation errors', async () => {
  const runtime = fakeRuntime()
  runtime.modelClient.complete = async () => {
    throw Object.assign(new Error('private token'), { code: 'private code', status: 700 })
  }
  const handle = createBridgeHandler(runtime, 'test-token')
  const { req, res } = exchange()
  await handle(req, res)
  assert.equal(res.status, 502)
  assert.doesNotMatch(JSON.stringify(res.payload), /private/)
  const invalid = exchange('test-token', '{')
  await handle(invalid.req, invalid.res)
  assert.equal(invalid.res.status, 400)
})

function mockHost(t) {
  const files = new Map()
  const routes = new Set()
  const modes = []
  t.mock.method(fs, 'mkdir', async () => {})
  t.mock.method(fs, 'writeFile', async (file, data, options) => {
    modes.push(options.mode)
    files.set(file, data)
  })
  t.mock.method(fs, 'rename', async (from, to) => {
    files.set(to, files.get(from))
    files.delete(from)
  })
  t.mock.method(fs, 'readFile', async (file) => {
    if (!files.has(file)) throw Object.assign(new Error('not found'), { code: 'ENOENT' })
    return files.get(file)
  })
  t.mock.method(fs, 'unlink', async (file) => files.delete(file))
  const webServer = {
    getOrigin: () => 'http://127.0.0.1:1234',
    register(route) {
      routes.add(route)
      return () => assert.equal(routes.delete(route), true)
    },
  }
  return { webServer, routes, files, modes }
}

test('immediate disposal cannot leave stale bridge credentials', async (t) => {
  const ctx = mockHost(t)
  const dispose = registerBridge(ctx, fakeRuntime())
  await dispose()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(ctx.routes.size, 0)
  assert.equal(ctx.files.size, 0)
  await dispose()
})

test('shutdown closes the route immediately but keeps bridge discovery until distill settles', async t => {
  const ctx = mockHost(t)
  const runtime = fakeRuntime()
  const stop = registerBridge(ctx, runtime)
  assert.equal(await runtime.ownsBridge(), true)
  const drain = Promise.withResolvers()
  const stopped = stop(drain.promise)
  assert.equal(ctx.routes.size, 0)
  await new Promise(setImmediate)
  const stillPublished = ctx.files.has(bridgeFile())
  drain.resolve()
  await stopped
  assert.equal(stillPublished, true)
  assert.equal(ctx.files.size, 0)
})

test('failed publication removes the temporary token and reports a safe warning', async (t) => {
  const ctx = mockHost(t)
  const warnings = []
  ctx.logger = { warn: (message) => warnings.push(message) }
  fs.rename.mock.mockImplementationOnce(async () => {
    throw Object.assign(new Error('private text'), { code: 'ENOENT' })
  })
  const dispose = registerBridge(ctx, fakeRuntime())
  await new Promise((resolve) => setImmediate(resolve))
  await dispose()
  assert.equal(ctx.files.size, 0)
  assert.equal(warnings.length, 1)
  assert.doesNotMatch(warnings[0], /private text/)
})

test('disposing a bridge cancels its calls but preserves a newer bridge token', async (t) => {
  const ctx = mockHost(t)
  const runtime = fakeRuntime()
  const started = Promise.withResolvers()
  const pending = Promise.withResolvers()
  runtime.modelClient.complete = ({ signal }) => {
    started.resolve(signal)
    return pending.promise
  }
  const dispose = registerBridge(ctx, runtime)
  await new Promise((resolve) => setImmediate(resolve))
  const [route] = ctx.routes
  assert.equal(route.auth, 'anonymous')
  const info = JSON.parse(ctx.files.get(bridgeFile()))
  assert.equal(info.url, 'http://127.0.0.1:1234/agent-memory/v1')
  const { req, res } = exchange(info.token)
  const request = route.handler(req, res)
  const signal = await started.promise
  const disposeNew = registerBridge(ctx, fakeRuntime())
  await new Promise((resolve) => setImmediate(resolve))
  const newer = ctx.files.get(bridgeFile())
  assert.notEqual(JSON.parse(newer).token, info.token)
  assert.deepEqual(ctx.modes, [0o600, 0o600])
  await dispose()
  pending.resolve({ text: 'late result' })
  await request
  assert.equal(signal.aborted, true)
  assert.equal(res.status, 503)
  assert.equal(ctx.files.get(bridgeFile()), newer)
  await disposeNew()
  assert.equal(ctx.files.size, 0)
})
