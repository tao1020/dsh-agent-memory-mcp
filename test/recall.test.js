import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildQuery,
  createRecallHandler,
  formatHits,
  hasNewUserMessage,
  normalizeConfig,
} from '../lib/recall.js'
import { apply } from '../index.js'

const userMessage = (text, id = 'u1') => ({
  id,
  role: 'user',
  source: { kind: 'user' },
  content: [{ type: 'text', text }],
})

const options = {
  enabled: true,
  command: 'mem',
  store: '',
  timeoutMs: 1500,
  limit: 5,
  maxItems: 3,
  maxChars: 1200,
  maxQueryChars: 2000,
  minScore: 1,
  dedupeTtlMs: 60_000,
  skipSubagents: true,
  tailMessages: 8,
  sourceKind: 'plugin:agent-memory',
}

const hit = (name, abstract, extra = {}) => ({
  name,
  abstract,
  type: 'fact',
  status: 'active',
  score: 10,
  ...extra,
})

test('normalizeConfig clamps values and keeps safe defaults', () => {
  const config = normalizeConfig({
    timeoutMs: 99,
    maxItems: 99,
    maxChars: 10,
    minScore: -1,
    dedupeTtlMs: -5,
    command: '  ',
  })
  assert.equal(config.timeoutMs, 200)
  assert.equal(config.maxItems, 5)
  assert.equal(config.maxChars, 200)
  assert.equal(config.minScore, 0)
  assert.equal(config.dedupeTtlMs, 0)
  assert.equal(config.command, 'mem')
})

test('hasNewUserMessage only accepts user-source messages', () => {
  assert.equal(hasNewUserMessage([userMessage('hi')]), true)
  assert.equal(hasNewUserMessage([{ role: 'user', source: { kind: 'tool' }, content: [] }]), false)
  assert.equal(hasNewUserMessage([{ role: 'assistant', source: { kind: 'model' }, content: [] }]), false)
})

test('buildQuery uses the tail and ignores injected recall messages', () => {
  const messages = [
    { id: 'old', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'old' }] },
    userMessage('new question'),
    { id: 'inj', role: 'user', source: { kind: 'plugin:agent-memory' }, content: [{ type: 'text', text: 'injected' }] },
  ]
  const query = buildQuery({ messages }, { messages }, { ...options, tailMessages: 2 })
  assert.match(query, /new question/)
  assert.doesNotMatch(query, /injected/)
})

test('formatHits filters inactive, low-score, duplicate and over-budget hits', () => {
  const seen = new Map()
  const result = formatHits([
    hit('a', 'first'),
    hit('b', 'inactive', { status: 'invalid' }),
    hit('c', 'low', { score: 0.1 }),
    hit('a', 'duplicate'),
    hit('d', 'second'),
    hit('e', 'third'),
  ], { ...options, maxItems: 2, maxChars: 400 }, seen)
  assert.ok(result)
  assert.match(result.text, /first/)
  assert.match(result.text, /second/)
  assert.doesNotMatch(result.text, /inactive|low|third/)
  assert.deepEqual(result.ids, ['a', 'd'])
  assert.equal(seen.size, 0)
})

test('formatHits respects maxItems before adding another line', () => {
  const result = formatHits([
    hit('a', 'first'),
    hit('b', 'second'),
  ], { ...options, maxItems: 1, maxChars: 1200 }, new Map())
  assert.ok(result)
  assert.deepEqual(result.ids, ['a'])
  assert.doesNotMatch(result.text, /second/)
})

test('formatHits returns undefined when all hits are seen', () => {
  const seen = new Map([['a', Date.now()]])
  assert.equal(formatHits([hit('a', 'already seen')], options, seen), undefined)
})

test('createRecallHandler injects one message and preserves decision fields', async () => {
  const handler = createRecallHandler(options, {
    recall: async () => [hit('memory-a', 'A useful fact')],
    now: () => 1000,
    uuid: () => 'injection-1',
  })
  const decision = { kind: 'enter', messages: [userMessage('hello')], startsRequestSeries: true }
  const result = await handler(
    { agent: { id: 'agent-1' }, messages: [userMessage('hello')], signal: { aborted: false } },
    async () => decision,
  )
  assert.equal(result.startsRequestSeries, true)
  assert.equal(result.messages.length, 2)
  assert.equal(result.messages[0].id, 'injection-1')
  assert.equal(result.messages[0].source.kind, 'plugin:agent-memory')
  assert.match(result.messages[0].content[0].text, /A useful fact/)
  assert.equal(result.messages[1], decision.messages[0])
})

test('createRecallHandler suppresses a memory already injected for the same agent', async () => {
  let calls = 0
  const handler = createRecallHandler(options, {
    recall: async () => {
      calls += 1
      return [hit('memory-a', 'A useful fact')]
    },
    now: () => 1000,
  })
  const decision = { kind: 'enter', messages: [userMessage('hello')] }
  const payload = { agent: { id: 'agent-1' }, messages: [userMessage('hello')], signal: { aborted: false } }
  const first = await handler(payload, async () => decision)
  const second = await handler(payload, async () => decision)
  assert.equal(first.messages.length, 2)
  assert.equal(second.messages.length, 1)
  assert.equal(calls, 2)
})

test('createRecallHandler fails open on recall errors', async () => {
  const handler = createRecallHandler(options, {
    recall: async () => { throw new Error('index unavailable') },
  })
  const decision = { kind: 'enter', messages: [userMessage('hello')] }
  const result = await handler(
    { agent: { id: 'agent-1' }, messages: [userMessage('hello')], signal: { aborted: false } },
    async () => decision,
  )
  assert.equal(result, decision)
})

test('createRecallHandler skips subagents and steps without new user text', async () => {
  let calls = 0
  const handler = createRecallHandler(options, {
    recall: async () => { calls += 1; return [hit('memory-a', 'A useful fact')] },
  })
  const decision = { kind: 'enter', messages: [userMessage('hello')] }
  const subagent = await handler(
    {
      agent: { id: 'child', session: { id: 'child', header: { parentSession: 'parent' } } },
      messages: [userMessage('hello')],
      signal: { aborted: false },
    },
    async () => decision,
  )
  const toolStep = await handler(
    { agent: { id: 'agent-1' }, messages: [{ role: 'user', source: { kind: 'tool' }, content: [] }] },
    async () => ({ kind: 'enter', messages: [{ role: 'user', source: { kind: 'tool' }, content: [] }] }),
  )
  assert.equal(subagent, decision)
  assert.equal(toolStep.messages.length, 1)
  assert.equal(calls, 0)
})

test('apply registers exactly one pre-step listener', async () => {
  const listeners = new Map()
  const ctx = {
    on(name, handler) {
      listeners.set(name, handler)
      return () => {}
    },
  }
  await apply(ctx, { enabled: true, command: '/bin/true' })
  assert.equal(listeners.size, 1)
  assert.equal(typeof listeners.get('agent/pre-step'), 'function')
})

test('disabled config keeps the listener but does not inject', async () => {
  const listeners = new Map()
  const ctx = { on(name, handler) { listeners.set(name, handler); return () => {} } }
  await apply(ctx, { enabled: false, command: '/bin/true' })
  assert.equal(listeners.size, 1)
  const decision = { kind: 'enter', messages: [userMessage('hello')] }
  const result = await listeners.get('agent/pre-step')(
    { agent: { id: 'agent-1' }, messages: [userMessage('hello')], signal: { aborted: false } },
    async () => decision,
  )
  assert.equal(result, decision)
})
