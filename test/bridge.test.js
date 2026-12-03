import assert from 'node:assert/strict'
import test from 'node:test'
import {
  collectCompletion,
  createBridgeHandler,
  openAiPayload,
  parseOpenAiRequest,
  resolveRoute,
} from '../lib/bridge.js'

function fakeCtx(chunks = [{ type: 'text-delta', text: 'OK' }, { type: 'finish', reason: { kind: 'stop' } }]) {
  return {
    get(name) {
      if (name === 'agentDefaultModel') {
        return { currentSelection: () => ({ provider: 'dsh-opencode-go', model: 'deepseek-v4.1-flash' }) }
      }
      return undefined
    },
    llm: {
      async *stream() {
        for (const chunk of chunks) yield chunk
      },
    },
  }
}

test('resolveRoute maps OpenCode aliases onto DSH provider routes', () => {
  const ctx = fakeCtx()
  assert.deepEqual(resolveRoute(ctx, {}, 'opencode-go/deepseek-v4.1-flash'), {
    provider: 'dsh-opencode-go',
    model: 'deepseek-v4.1-flash',
  })
  assert.deepEqual(resolveRoute(ctx, {}, 'opencode/mimo-v2.6-flash-free'), {
    provider: 'dsh-opencode-free',
    model: 'mimo-v2.6-flash-free',
  })
  assert.deepEqual(resolveRoute(ctx, { modelProvider: 'custom', modelModel: 'm1' }, 'opencode-go/x'), {
    provider: 'custom',
    model: 'm1',
  })
})

test('parseOpenAiRequest keeps system and user text and rejects streaming', () => {
  const ctx = fakeCtx()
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
    ctx,
    {},
  )
  assert.equal(parsed.provider, 'dsh-opencode-go')
  assert.equal(parsed.model, 'deepseek-v4.1-flash')
  assert.equal(parsed.system, 'You are terse.')
  assert.equal(parsed.messages[0].content[0].text, 'Hello')
  assert.equal(parsed.maxTokens, 64)
  assert.equal(parsed.temperature, 0.2)

  assert.throws(
    () => parseOpenAiRequest({ messages: [{ role: 'user', content: 'x' }], stream: true }, ctx, {}),
    /streaming/,
  )
  assert.throws(() => parseOpenAiRequest({ messages: [] }, ctx, {}), /non-empty/)
})

test('collectCompletion joins text deltas and reports usage', async () => {
  const ctx = fakeCtx([
    { type: 'text-delta', text: 'O' },
    { type: 'text-delta', text: 'K' },
    { type: 'usage', usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ])
  const request = parseOpenAiRequest(
    { model: 'opencode-go/deepseek-v4.1-flash', messages: [{ role: 'user', content: 'hi' }] },
    ctx,
    {},
  )
  const result = await collectCompletion(ctx, request)
  assert.equal(result.text, 'OK')
  assert.equal(result.usage.totalTokens, 5)
  assert.equal(result.finishReason, 'stop')
})

test('openAiPayload preserves the OpenAI choices and usage shape', () => {
  const payload = openAiPayload({
    model: 'dsh-opencode-go/deepseek-v4.1-flash',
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

test('bridge handler enforces loopback and token then returns a completion', async () => {
  const token = 'test-token'
  const ctx = fakeCtx()
  const body = JSON.stringify({
    model: 'opencode-go/deepseek-v4.1-flash',
    messages: [{ role: 'user', content: 'hi' }],
  })
  let status = 0
  let payload = null
  const response = {
    writeHead(code) { status = code },
    end(text) { payload = JSON.parse(text) },
  }
  const request = {
    method: 'POST',
    url: '/agent-memory/v1/chat/completions',
    headers: {
      host: '127.0.0.1:43210',
      authorization: `Bearer ${token}`,
    },
    socket: { remoteAddress: '127.0.0.1' },
    async *[Symbol.asyncIterator]() {
      yield Buffer.from(body)
    },
  }
  await createBridgeHandler(ctx, { settings: {} }, token)(request, response)
  assert.equal(status, 200)
  assert.equal(payload.choices[0].message.content, 'OK')
  assert.equal(payload.model, 'dsh-opencode-go/deepseek-v4.1-flash')

  const deniedRequest = { ...request, headers: { ...request.headers, authorization: 'Bearer wrong' } }
  await createBridgeHandler(ctx, { settings: {} }, token)(deniedRequest, response)
  assert.equal(status, 401)
})
