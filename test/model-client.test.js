import assert from 'node:assert/strict'
import test from 'node:test'
import { createModelClient, normalizeBaseUrl } from '../lib/model-client.js'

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
