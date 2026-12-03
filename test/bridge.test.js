import assert from 'node:assert/strict'
import test from 'node:test'
import {
  collectCompletion,
  createBridgeHandler,
  modelName,
  openAiPayload,
  parseOpenAiRequest,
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

test('bridge handler enforces loopback and token then returns a completion', async () => {
  const token = 'test-token'
  const runtime = fakeRuntime()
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
  await createBridgeHandler(runtime, token)(request, response)
  assert.equal(status, 200)
  assert.equal(payload.choices[0].message.content, 'OK')
  assert.equal(payload.model, 'deepseek-v4.1-flash')

  const deniedRequest = { ...request, headers: { ...request.headers, authorization: 'Bearer wrong' } }
  await createBridgeHandler(runtime, token)(deniedRequest, response)
  assert.equal(status, 401)
})
