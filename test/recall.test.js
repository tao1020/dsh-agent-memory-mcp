import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  buildQuery,
  createRecallHandler,
  formatAge,
  formatHits,
  hasNewUserMessage,
  normalizeConfig,
  sortHits,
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
  deprioritizeEvents: true,
  relativeTime: true,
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

test('fiber unload cancels in-flight recall without cancelling the user turn', async () => {
  const fiber = new AbortController()
  const turn = new AbortController()
  const decision = { kind: 'enter', messages: [userMessage('hello')], startsRequestSeries: true }
  let lookupSignal
  const handler = createRecallHandler(options, {
    lifecycle: fiber.signal,
    async recall(query, snapshot, signal) {
      lookupSignal = signal
      fiber.abort()
      return [hit('late', 'stale memory')]
    },
  })
  const payload = { agent: { id: 'agent-1' }, signal: turn.signal }
  assert.equal(await handler(payload, async () => decision), decision)
  assert.equal(lookupSignal.aborted, true)
  assert.equal(turn.signal.aborted, false)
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

// Persisted values override the plugin defaults. Never read a developer's
// settings or invoke their configured memory CLI from these entrypoint tests.
async function isolatedHost(t) {
  const home = await mkdtemp(path.join(tmpdir(), 'agent-memory-host-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  t.after(async () => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    await rm(home, { recursive: true, force: true })
  })
  const listeners = new Map()
  const ctx = {
    on(name, handler) {
      listeners.set(name, handler)
      return () => {}
    },
  }
  return { ctx, listeners, store: home }
}

test('unload during settings read skips late listener and endpoint registration', async t => {
  const { ctx, listeners, store } = await isolatedHost(t)
  const fiber = new AbortController()
  ctx.fiber = { signal: fiber.signal }
  ctx.effect = () => assert.fail('unexpected endpoint registration')
  const pending = apply(ctx, { store })
  fiber.abort()
  await pending
  assert.equal(listeners.size, 0)
})

test('apply registers exactly one pre-step listener', async t => {
  const { ctx, listeners, store } = await isolatedHost(t)
  await apply(ctx, { enabled: true, command: '/bin/true', store })
  assert.equal(listeners.size, 2)
  assert.equal(typeof listeners.get('session/event'), 'function')
  assert.equal(typeof listeners.get('agent/pre-step'), 'function')
})

test('disabled config keeps the listener but does not inject', async t => {
  const { ctx, listeners, store } = await isolatedHost(t)
  await apply(ctx, { enabled: false, command: '/bin/true', store })
  assert.equal(listeners.size, 2)
  const decision = { kind: 'enter', messages: [userMessage('hello')] }
  const result = await listeners.get('agent/pre-step')(
    { agent: { id: 'agent-1' }, messages: [userMessage('hello')], signal: { aborted: false } },
    async () => decision,
  )
  assert.equal(result, decision)
})

test('formatHits skips an over-budget hit and still packs a later short one', () => {
  const result = formatHits(
    [hit('long', 'x'.repeat(500)), hit('short', 'short one')],
    { ...options, maxItems: 3, maxChars: 400 },
    new Map(),
    0,
  )
  assert.ok(result)
  assert.deepEqual(result.ids, ['short'])
  assert.match(result.text, /short one/)
  assert.doesNotMatch(result.text, /x{20}/)
  assert.ok(result.text.length <= 400)
})

test('formatHits truncates a lone over-budget hit and still caps maxItems', () => {
  const truncated = formatHits(
    [hit('long', 'y'.repeat(500))],
    { ...options, maxItems: 1, maxChars: 300 },
    new Map(),
    0,
  )
  assert.ok(truncated)
  assert.deepEqual(truncated.ids, ['long'])
  assert.match(truncated.text, /…/)
  assert.ok(truncated.text.length <= 300)

  const capped = formatHits(
    [hit('a', 'one'), hit('b', 'two'), hit('c', 'three')],
    { ...options, maxItems: 2, maxChars: 1200 },
    new Map(),
    0,
  )
  assert.deepEqual(capped.ids, ['a', 'b'])
  assert.doesNotMatch(capped.text, /three/)
})

test('sortHits moves event hits last and keeps the order within each group', () => {
  const hits = [
    hit('event-a', 'e1', { type: 'event', score: 99 }),
    hit('fact-b', 'f1', { score: 5 }),
    hit('event-c', 'e2', { type: 'event', score: 3 }),
    hit('fact-d', 'f2', { score: 1 }),
  ]
  const sorted = sortHits(hits, { ...options, deprioritizeEvents: true })
  assert.deepEqual(sorted.map((h) => h.name), ['fact-b', 'fact-d', 'event-a', 'event-c'])

  const unsorted = sortHits(hits, { ...options, deprioritizeEvents: false })
  assert.deepEqual(unsorted.map((h) => h.name), ['event-a', 'fact-b', 'event-c', 'fact-d'])
})

test('sortHits does not mutate the input array', () => {
  const hits = [
    hit('event-a', 'e1', { type: 'event' }),
    hit('fact-b', 'f1'),
  ]
  const before = hits.slice()
  const sorted = sortHits(hits, options)
  assert.notEqual(sorted, hits)
  assert.deepEqual(hits, before)
  assert.deepEqual(sorted.map((h) => h.name), ['fact-b', 'event-a'])
})

test('formatHits puts a lower-scored fact before a higher-scored event', () => {
  const result = formatHits(
    [
      hit('event-high', 'event body', { type: 'event', score: 99 }),
      hit('fact-low', 'fact body', { score: 1 }),
    ],
    { ...options, deprioritizeEvents: true, relativeTime: false },
    new Map(),
    0,
  )
  assert.ok(result)
  assert.deepEqual(result.ids, ['fact-low', 'event-high'])
  assert.ok(result.text.indexOf('fact body') < result.text.indexOf('event body'))
})

test('formatAge reports relative ages at every tier', () => {
  const now = Date.parse('2026-01-01T00:00:00.000Z')
  const at = (ms) => new Date(now - ms).toISOString()
  assert.equal(formatAge(at(0), now), '刚刚')
  assert.equal(formatAge(at(59_000), now), '刚刚')
  assert.equal(formatAge(at(60_000), now), '1 分钟前')
  assert.equal(formatAge(at(59 * 60_000), now), '59 分钟前')
  assert.equal(formatAge(at(60 * 60_000), now), '1 小时前')
  assert.equal(formatAge(at(23 * 3_600_000), now), '23 小时前')
  assert.equal(formatAge(at(24 * 3_600_000), now), '1 天前')
  assert.equal(formatAge(at(29 * 86_400_000), now), '29 天前')
  assert.equal(formatAge(at(30 * 86_400_000), now), '1 个月前')
  assert.equal(formatAge(at(364 * 86_400_000), now), '12 个月前')
  assert.equal(formatAge(at(365 * 86_400_000), now), '1 年前')
  assert.equal(formatAge(at(800 * 86_400_000), now), '2 年前')
  assert.equal(formatAge(at(-60_000), now), '刚刚')
  assert.equal(formatAge('', now), '')
  assert.equal(formatAge('not-a-date', now), '')
  assert.equal(formatAge(undefined, now), '')
  assert.equal(formatAge(null, now), '')
})

test('formatHits annotates fact age but never event age', () => {
  const now = Date.parse('2026-01-01T00:00:00.000Z')
  const updated = new Date(now - 2 * 3_600_000).toISOString()
  const result = formatHits(
    [
      hit('fact-a', 'fact body', { updated }),
      hit('event-a', '2025-12-31 event body', { type: 'event', updated }),
    ],
    { ...options, relativeTime: true },
    new Map(),
    now,
  )
  assert.ok(result)
  assert.match(result.text, /- \[fact · 2 小时前\] fact body/)
  assert.match(result.text, /- \[event\] 2025-12-31 event body/)
  assert.doesNotMatch(result.text, /event ·/)
})

test('formatHits omits age annotations when relativeTime is false', () => {
  const now = Date.parse('2026-01-01T00:00:00.000Z')
  const updated = new Date(now - 2 * 3_600_000).toISOString()
  const result = formatHits(
    [hit('fact-a', 'fact body', { updated })],
    { ...options, relativeTime: false },
    new Map(),
    now,
  )
  assert.ok(result)
  assert.match(result.text, /- \[fact\] fact body/)
  assert.doesNotMatch(result.text, /- \[fact ·/)
})

test('formatHits keeps inactive, low-score, duplicate and seen filters', () => {
  const seen = new Map([['seen-one', 1]])
  const result = formatHits(
    [
      hit('inactive', 'inactive body', { status: 'archived' }),
      hit('low', 'low body', { score: 0.5 }),
      hit('dup', 'first dup'),
      hit('dup', 'second dup'),
      hit('seen-one', 'already injected'),
      hit('ok', 'kept'),
    ],
    { ...options, maxItems: 5, maxChars: 1200 },
    seen,
    0,
  )
  assert.ok(result)
  assert.deepEqual(result.ids, ['dup', 'ok'])
  assert.doesNotMatch(result.text, /inactive body|low body|second dup|already injected/)
})
