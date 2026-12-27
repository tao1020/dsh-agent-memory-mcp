import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizeBaseUrl } from '../lib/model-client.js'
import { createModelClient } from '../test-support/model.js'

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return typeof body === 'string' ? body : JSON.stringify(body)
    },
  }
}

function keys(...values) {
  return values.map((value, index) => ({ id: `key-${index}`, label: `Key ${index}`, key: value }))
}

const prompt = { messages: [{ role: 'user', content: 'hi' }] }

test('transient statuses, malformed JSON and blank text advance the same retry plan', async () => {
  const replies = [403, 408, 409, 425, 500].map(status => response(status, 'private'))
  replies.push(response(200, '{'), response(200, { choices: [{ message: { content: ' ' } }] }),
    response(200, { choices: [{ message: { content: [{ type: 'text', text: ' done ' }] } }] }))
  const client = createModelClient({ keys: keys(...replies.map((_, i) => `dummy-${i}`)), fetchImpl: async () => replies.shift() })
  const result = await client.complete(prompt)
  assert.equal(result.attempts, 8)
  assert.equal(result.text, 'done')
})

test('successful completions cannot echo active or other configured keys', async () => {
  for (const field of ['content', 'model', 'finish_reason']) {
    const body = { choices: [{ message: { content: 'OK' } }] }
    if (field === 'content') body.choices[0].message.content = [{ type: 'text', text: 'echo fake-active' }]
    else if (field === 'model') body.model = 'prefix-fake-other'
    else body.choices[0].finish_reason = 'fake-other'
    let calls = 0
    const client = createModelClient({ keys: keys('fake-active', ' fake-other '), fetchImpl: async () => {
      calls++
      return response(200, body)
    } })
    await assert.rejects(client.complete(prompt), error => {
      assert.equal(error.status, 502)
      assert.doesNotMatch(`${error.message} ${JSON.stringify(error)}`, /fake-active|fake-other/)
      return true
    })
    assert.equal(calls, 1)
  }
})

test('a stalled response body times out and the next key can finish', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const reading = Promise.withResolvers()
  const stalled = Promise.withResolvers()
  const calls = []
  const client = createModelClient({
    keys: keys('first', 'second'),
    timeoutMs: 50,
    fetchImpl: async (_, { signal }) => {
      calls.push(signal)
      if (calls.length > 1) return response(200, { choices: [{ message: { content: 'recovered' } }] })
      return { ok: true, text() { reading.resolve(); return stalled.promise } }
    },
  })
  const result = client.complete(prompt)
  await reading.promise
  t.mock.timers.tick(50)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(calls[0].aborted, true)
  assert.equal(calls.length, 2)
  assert.equal((await result).text, 'recovered')
})

test('aborting a stalled stream cancels and unlocks its reader, even if fetch ignores abort', async () => {
  const controller = new AbortController()
  const reading = Promise.withResolvers()
  let cancelled = 0
  const stream = new ReadableStream({ pull() { reading.resolve() }, cancel() { cancelled++ } }, { highWaterMark: 0 })
  const client = createModelClient({ keys: keys('dummy-value'), fetchImpl: async () => new Response(stream) })
  const task = client.complete({ ...prompt, signal: controller.signal })
  await reading.promise
  controller.abort()
  await assert.rejects(task, { code: 'aborted' })
  await new Promise(setImmediate)
  assert.equal(cancelled, 1)
  assert.equal(stream.locked, false)
})

test('key rotation shares one five-minute deadline even when the wall clock moves back', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let elapsed = 0
  t.mock.method(performance, 'now', () => elapsed)
  t.mock.method(Date, 'now', () => 800_000 - elapsed)
  const calls = []
  const client = createModelClient({ keys: keys('first', 'second', 'third'), fetchImpl: async (_, { signal }) => {
    calls.push(signal)
    return new Promise(() => {})
  } })
  const result = assert.rejects(client.complete(prompt), { status: 504, code: 'model_timeout' })
  for (let i = 0; i < 2; i++) {
    elapsed += 150_000
    t.mock.timers.tick(150_000)
    await new Promise(resolve => setImmediate(resolve))
  }
  assert.equal(calls.length, 2)
  assert.ok(calls.every(signal => signal.aborted))
  await result
})

test('model feedback never includes a truncated label from another key', async () => {
  const key = 'fake-only-prefix-'.padEnd(120, 'x')
  const list = [{ key: 'other-value', label: `用户 ${key}`.slice(0, 80) }, { key }]
  const failed = createModelClient({ keys: list, fetchImpl: async () => response(503, {}) })
  await assert.rejects(failed.complete(prompt), error => {
    assert.doesNotMatch(`${error.message} ${JSON.stringify(error)}`, /fake-only-prefix/)
    return true
  })
  const ok = createModelClient({ keys: list, fetchImpl: async () => response(200, { choices: [{ message: { content: 'ok' } }] }) })
  assert.equal((await ok.complete(prompt)).keyLabel, 'Key 1')
})

test('model errors never relay provider text, credentials, or raw transport errors', async () => {
  const privateText = 'private-prompt Bearer fake-secret'
  const client = createModelClient({
    keys: [{ key: 'fake-secret', label: 'label: fake-secret' }, { key: 'backup' }],
    fetchImpl: async (_, { headers }) => {
      if (headers.authorization === 'Bearer backup') throw new Error(privateText)
      return response(503, { error: { type: privateText, message: privateText } })
    },
  })
  await assert.rejects(client.complete(prompt), (error) => {
    assert.equal(error.code, 'all_keys_failed')
    assert.match(error.message, /HTTP 503/)
    assert.doesNotMatch(`${error.message} ${JSON.stringify(error)}`, /private-prompt|fake-secret/)
    return true
  })
  const invalid = createModelClient({
    keys: keys('fake-secret', 'backup'),
    fetchImpl: async () => response(400, { error: { type: privateText, message: privateText } }),
  })
  await assert.rejects(invalid.complete(prompt), (error) => {
    assert.equal(error.status, 400)
    assert.doesNotMatch(`${error.message} ${error.code}`, /private-prompt|fake-secret/)
    return true
  })
})

test('concurrent calls reserve starting keys before awaiting and cancellation stops retries', async () => {
  const controller = new AbortController()
  const seen = []
  const client = createModelClient({
    keys: keys('first', 'second'),
    fetchImpl: async (_, { headers, signal }) => {
      seen.push(headers.authorization)
      if (seen.length === 1) {
        return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('private'))))
      }
      return response(200, { choices: [{ message: { content: 'ok' } }] })
    },
  })
  await assert.rejects(client.complete({ ...prompt, signal: AbortSignal.abort() }), { code: 'aborted' })
  const first = client.complete({ ...prompt, signal: controller.signal })
  const second = client.complete(prompt)
  controller.abort(new Error('private'))
  await assert.rejects(first, { name: 'AbortError', code: 'aborted' })
  assert.equal((await second).attempts, 1)
  assert.deepEqual(seen, ['Bearer first', 'Bearer second'])
})

test('normalizeBaseUrl strips a pasted chat/completions suffix', () => {
  assert.equal(
    normalizeBaseUrl('https://opencode.ai/inference/go/openai/v1/chat/completions'),
    'https://opencode.ai/inference/go/openai/v1',
  )
  assert.throws(() => normalizeBaseUrl('file:///tmp/key'), /http/)
})

test('model client sends the selected key and OpenCode session header', async () => {
  const calls = []
  const client = createModelClient({
    baseUrl: 'http://127.0.0.1:9/v1',
    model: 'deepseek-v4.1-flash',
    keys: keys('sk-a'),
    fetchImpl: async (url, init) => {
      calls.push({ url, init })
      return response(200, {
        model: 'deepseek-v4.1-flash',
        choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
      })
    },
  })
  const result = await client.complete({
    messages: [{ role: 'user', content: 'hi' }],
    maxTokens: 8,
  })
  assert.equal(result.text, 'OK')
  assert.equal(result.usage.totalTokens, 5)
  assert.equal(result.keyLabel, 'Key 0')
  assert.equal(calls[0].url, 'http://127.0.0.1:9/v1/chat/completions')
  assert.equal(calls[0].init.headers.authorization, 'Bearer sk-a')
  assert.match(calls[0].init.headers['x-opencode-session'], /^[0-9a-f-]{36}$/)
  assert.equal(JSON.parse(calls[0].init.body).model, 'deepseek-v4.1-flash')
})

test('refuse oversized streams and disallow following redirects with memory content', async () => {
  let cancelled = false
  const client = createModelClient({ keys: keys('example'), fetchImpl: async (_, init) => {
    assert.equal(init.redirect, 'error')
    return new Response(new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(4 * 1024 * 1024 + 1)) },
      cancel() { cancelled = true },
    }))
  } })
  await assert.rejects(client.complete(prompt), /过大/)
  assert.equal(cancelled, true)
})

test('model client rotates to the next key on 401 and 429', async () => {
  const seen = []
  const client = createModelClient({
    baseUrl: 'http://127.0.0.1:9/v1',
    keys: keys('sk-a', 'sk-b', 'sk-c'),
    fetchImpl: async (url, init) => {
      seen.push(init.headers.authorization)
      if (seen.length === 1) return response(401, { error: { message: 'Invalid credential' } })
      if (seen.length === 2) return response(429, { error: { message: 'quota' } })
      return response(200, { choices: [{ message: { content: 'third' } }] })
    },
  })
  const result = await client.complete({ messages: [{ role: 'user', content: 'hi' }] })
  assert.equal(result.text, 'third')
  assert.equal(result.attempts, 3)
  assert.deepEqual(seen, ['Bearer sk-a', 'Bearer sk-b', 'Bearer sk-c'])
})

test('model client does not rotate on a malformed 400', async () => {
  let calls = 0
  const client = createModelClient({
    baseUrl: 'http://127.0.0.1:9/v1',
    keys: keys('sk-a', 'sk-b'),
    fetchImpl: async () => {
      calls += 1
      return response(400, { error: { message: 'bad request' } })
    },
  })
  await assert.rejects(() => client.complete({ messages: [{ role: 'user', content: 'hi' }] }), /bad request/)
  assert.equal(calls, 1)
})

test('model client reports all-key failure and missing keys clearly', async () => {
  const client = createModelClient({
    baseUrl: 'http://127.0.0.1:9/v1',
    keys: keys('sk-a', 'sk-b'),
    fetchImpl: async () => response(503, { error: { message: 'upstream down' } }),
  })
  await assert.rejects(
    () => client.complete({ messages: [{ role: 'user', content: 'hi' }] }),
    (error) => error.code === 'all_keys_failed' && /Key 0/.test(error.message) && /Key 1/.test(error.message),
  )

  const empty = createModelClient({ baseUrl: 'http://127.0.0.1:9/v1', keys: [] })
  await assert.rejects(
    () => empty.complete({ messages: [{ role: 'user', content: 'hi' }] }),
    (error) => error.code === 'no_keys',
  )
})

test('model client round-robins the starting key across requests', async () => {
  const seen = []
  const client = createModelClient({
    baseUrl: 'http://127.0.0.1:9/v1',
    keys: keys('sk-a', 'sk-b'),
    fetchImpl: async (url, init) => {
      seen.push(init.headers.authorization)
      return response(200, { choices: [{ message: { content: 'ok' } }] })
    },
  })
  await client.complete({ messages: [{ role: 'user', content: '1' }] })
  await client.complete({ messages: [{ role: 'user', content: '2' }] })
  assert.deepEqual(seen, ['Bearer sk-a', 'Bearer sk-b'])
})
