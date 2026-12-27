import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { registerRpc } from '../lib/rpc.js'
import { normalizeSettings } from '../lib/settings.js'

function fakeResponse() {
  const state = { status: 0, headers: {}, body: '' }
  return {
    state,
    writeHead(status, headers) { state.status = status; state.headers = headers },
    end(body) { state.body = String(body ?? '') },
  }
}

function fakeRequest(body, { origin = 'http://127.0.0.1:63316', url = '/agent-memory/rpc/status' } = {}) {
  const req = Readable.from([Buffer.from(JSON.stringify(body ?? {}))])
  req.method = 'POST'
  req.url = url
  req.headers = { host: '127.0.0.1:63316', origin }
  return req
}

function fakeCtx(onHandler) {
  return {
    get(name) {
      if (name !== 'webServer') return undefined
      return {
        host: '127.0.0.1',
        register(options) {
          assert.equal(options.kind, 'prefix')
          assert.equal(options.path, '/agent-memory/rpc')
          onHandler(options.handler)
          return () => {}
        },
      }
    },
    logger: { warn: () => {}, info: () => {} },
  }
}

/**
 * Use a real SQLite snapshot and reject any attempt to run the mutating inspect.
 */
async function fakeMemScript(home, { proposalsError = false } = {}) {
  const dir = path.join(home, 'fake-mem')
  await mkdir(dir, { recursive: true })
  const index = path.join(home, 'store', '.index')
  await mkdir(index, { recursive: true })
  const db = new DatabaseSync(path.join(index, 'index.db'))
  db.exec(`CREATE TABLE records(name TEXT PRIMARY KEY, invalid_at TEXT);
    INSERT INTO records VALUES ('a',NULL), ('b',NULL), ('old','2020-01-01');
    CREATE TABLE files(name TEXT); INSERT INTO files VALUES ('a'),('a'),('b'),('old');`)
  db.close()
  await writeFile(path.join(dir, 'proposals.json'), JSON.stringify({
    proposals: [
      { id: 'p1', kind: 'supersede', reason: 'abstracts overlap above the proposal threshold', targets: ['a', 'b'], evidence: 'similarity=0.75' },
      { id: 'p2', kind: 'abstract-review', reason: 'abstract needs review', targets: ['c'], evidence: 'similarity=0.6' },
      { id: 'p3', kind: 'merge', reason: 'duplicate facts', targets: ['d', 'e'], evidence: 'exact match' },
    ],
  }))
  await writeFile(path.join(dir, 'dream.json'), JSON.stringify({
    status: 'idle',
    sessions_since: 38,
    completed_sessions: 38,
    last_completed_at: '',
    last_error: '',
    write_settled: false,
  }))
  const proposalsCase = proposalsError
    ? '  proposals) echo "proposals exploded" >&2; exit 2 ;;'
    : `  proposals) cat "${dir}/proposals.json" ;;`
  const script = path.join(dir, 'mem')
  await writeFile(script, `#!/bin/sh
case "$1" in
  --help) echo 'mem' ;;
${proposalsCase}
  dream-status) cat "${dir}/dream.json" ;;
  *) echo "unexpected command: $1" >&2; exit 3 ;;
esac
`)
  await chmod(script, 0o755)
  return script
}

async function withHandler(settings, run) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'agent-memory-rpc-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    let handler
    const dispose = registerRpc(fakeCtx((value) => { handler = value }), { settings, keys: [], modelClient: null })
    try { await run(handler) } finally { await dispose() }
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    await rm(home, { recursive: true, force: true })
  }
}

test('RPC status is same-origin and returns sanitized settings', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'agent-memory-rpc-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const settings = normalizeSettings({
      enabled: true,
      command: '/bin/true',
      store: path.join(home, 'store'),
    })
    let handler
    registerRpc(fakeCtx((value) => { handler = value }), {
      settings,
      keys: [{ id: 'k1', label: '主账号', key: 'sk-secret-value' }],
      modelClient: null,
    })

    const ok = fakeResponse()
    await handler(fakeRequest({}), ok)
    assert.equal(ok.state.status, 200)
    const parsed = JSON.parse(ok.state.body)
    assert.equal(parsed.ok, true)
    assert.equal(parsed.value.settings.keyCount, 1)
    assert.equal(parsed.value.settings.keys[0].masked, 'sk-s…alue')
    assert.equal(parsed.value.settings.keys[0].key, undefined)
    assert.equal(parsed.value.settings.opencodeKey, undefined)

    const evil = fakeResponse()
    await handler(fakeRequest({}, { origin: 'https://evil.example' }), evil)
    assert.equal(evil.state.status, 403)

    const notFound = fakeResponse()
    await handler(fakeRequest({}, { url: '/agent-memory/rpc/nope' }), notFound)
    assert.equal(notFound.state.status, 404)
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    await rm(home, { recursive: true, force: true })
  }
})

test('RPC test-model uses the independent model client', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'agent-memory-model-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    let handler
    let seen
    const settings = normalizeSettings({
      command: '/bin/true',
      store: path.join(home, 'store'),
      modelModel: 'deepseek-v4.1-flash',
    })
    const runtime = {
      settings,
      keys: [{ id: 'k1', label: '主账号', key: 'sk-secret-value' }],
      modelClient: {
        async complete(options) {
          seen = options
          return { text: 'OK', model: 'deepseek-v4.1-flash', keyLabel: '主账号', attempts: 1 }
        },
      },
      rebuildModel() {},
    }
    registerRpc(fakeCtx((value) => { handler = value }), runtime)
    const res = fakeResponse()
    await handler(fakeRequest({}, { url: '/agent-memory/rpc/test-model' }), res)
    assert.equal(res.state.status, 200)
    const parsed = JSON.parse(res.state.body)
    assert.equal(parsed.value.text, 'OK')
    assert.equal(parsed.value.model, 'deepseek-v4.1-flash')
    assert.equal(parsed.value.keyCount, 1)
    assert.equal(seen.messages[0].role, 'user')
    assert.equal(seen.messages[0].content, 'Reply with exactly: OK')
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    await rm(home, { recursive: true, force: true })
  }
})

test('RPC test-model surfaces model failures', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'agent-memory-model-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    let handler
    const settings = normalizeSettings({
      command: '/bin/true',
      store: path.join(home, 'store'),
    })
    const runtime = {
      settings,
      keys: [{ id: 'k1', label: '主账号', key: 'sk-secret-value' }],
      modelClient: {
        async complete() {
          throw new Error('quota exhausted')
        },
      },
      rebuildModel() {},
    }
    registerRpc(fakeCtx((value) => { handler = value }), runtime)
    const res = fakeResponse()
    await handler(fakeRequest({}, { url: '/agent-memory/rpc/test-model' }), res)
    assert.equal(res.state.status, 500)
    assert.match(JSON.parse(res.state.body).error.message, /quota exhausted/)
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    await rm(home, { recursive: true, force: true })
  }
})

test('quick health skips index reads and proposal generation even when both would fail', async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'agent-memory-quick-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const command = await fakeMemScript(home, { proposalsError: true })
  await writeFile(path.join(home, 'store/.index/index.db'), 'invalid')
  await withHandler(normalizeSettings({ command, store: path.join(home, 'store') }), async handler => {
    const { value } = await request(handler, 'health', { quick: true })
    assert.equal(value.inspect, null)
    assert.equal(value.dream.status, 'idle')
    assert.equal(value.proposals, null)
    assert.equal(value.quick, true)
    assert.deepEqual(value.errors, [])
    const full = await request(handler, 'health')
    assert.deepEqual(full.value.errors.map(e => e.cmd), ['inspect', 'proposals'])
    assert.equal(full.value.dream.status, 'idle')
  })
})

test('a stale panel cannot send manual queries to a changed target', async () => {
  await withHandler(normalizeSettings({ command: '/bin/false', store: '/new' }), async handler => {
    for (const [expectedStore, expectedCommand] of [['/old', '/bin/false'], ['/new', '/old/mem']]) {
      const result = await request(handler, 'recall', { query: 'private', expectedStore, expectedCommand })
      assert.equal(result.status, 409)
      assert.doesNotMatch(JSON.stringify(result), /private/)
    }
  })
})

test('a path write rejects stale command or store from another panel on the same host', async () => {
  await withHandler(normalizeSettings({ command: 'mem', store: '/new' }), async handler => {
    for (const [expectedCommand, expectedStore] of [['mem', '/old'], ['wrong', '/new']]) {
      const reply = await request(handler, 'settings-set', { settings: { store: '/proposed' }, expectedCommand, expectedStore })
      assert.equal(reply.status, 409)
      assert.doesNotMatch(JSON.stringify(reply), /proposed/)
      assert.equal((await request(handler, 'settings-get')).value.settings.store, '/new')
    }
    const saved = await request(handler, 'settings-set', { settings: { store: '/proposed' }, expectedCommand: 'mem', expectedStore: '/new' })
    assert.equal(saved.value.settings.store, '/proposed')
  })
})

test('RPC health aggregates inspect, proposals and dream status', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'agent-memory-health-'))
  try {
    const command = await fakeMemScript(home)
    const settings = normalizeSettings({ command, store: path.join(home, 'store') })
    let handler
    registerRpc(fakeCtx((value) => { handler = value }), { settings, keys: [], modelClient: null })

    const res = fakeResponse()
    await handler(fakeRequest({}, { url: '/agent-memory/rpc/health' }), res)
    assert.equal(res.state.status, 200)
    const value = JSON.parse(res.state.body).value

    assert.equal(value.proposals.count, 3)
    assert.deepEqual(value.proposals.byKind, { supersede: 1, 'abstract-review': 1, merge: 1 })
    assert.equal(value.proposals.sample.length, 3)
    assert.deepEqual(value.proposals.sample[0], {
      id: 'p1',
      kind: 'supersede',
      reason: 'abstracts overlap above the proposal threshold',
      targets: ['a', 'b'],
      evidence: 'similarity=0.75',
    })
    assert.deepEqual(value.inspect, { total: 3, active: 2, invalid: 1, duplicates: 1, files: 4, dangling: null, unreadable: null })
    assert.deepEqual(value.dream, {
      status: 'idle',
      sessionsSince: 38,
      completedSessions: 38,
      lastCompletedAt: null,
      lastError: null,
      writeSettled: false,
    })
    assert.deepEqual(value.errors, [])
    assert.ok(Number.isFinite(value.elapsedMs))
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('RPC health keeps partial data when one command fails', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'agent-memory-health-'))
  try {
    const command = await fakeMemScript(home, { proposalsError: true })
    const settings = normalizeSettings({ command, store: path.join(home, 'store') })
    let handler
    registerRpc(fakeCtx((value) => { handler = value }), { settings, keys: [], modelClient: null })

    const res = fakeResponse()
    await handler(fakeRequest({}, { url: '/agent-memory/rpc/health' }), res)
    assert.equal(res.state.status, 200)
    const value = JSON.parse(res.state.body).value

    assert.equal(value.proposals, null)
    assert.equal(value.inspect.total, 3)
    assert.equal(value.inspect.invalid, 1)
    assert.equal(value.dream.status, 'idle')
    assert.equal(value.errors.length, 1)
    assert.equal(value.errors[0].cmd, 'proposals')
    assert.match(value.errors[0].message, /退出码 2/)
    assert.doesNotMatch(value.errors[0].message, /proposals exploded/)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('RPC test-connection returns inspect counts', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'agent-memory-health-'))
  try {
    const command = await fakeMemScript(home)
    const settings = normalizeSettings({ command, store: path.join(home, 'store') })
    let handler
    registerRpc(fakeCtx((value) => { handler = value }), { settings, keys: [], modelClient: null })

    const res = fakeResponse()
    await handler(fakeRequest({}, { url: '/agent-memory/rpc/test-connection' }), res)
    assert.equal(res.state.status, 200)
    const value = JSON.parse(res.state.body).value
    assert.deepEqual(value.summary, { total: 3, active: 2, invalid: 1 })
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

async function request(handler, method, payload = {}) {
  const res = fakeResponse()
  await handler(fakeRequest(payload, { url: `/agent-memory/rpc/${method}` }), res)
  return { status: res.state.status, ...JSON.parse(res.state.body) }
}

test('concurrent partial edits and key additions survive, including after a rejected update', async () => {
  const settings = normalizeSettings({ command: '/bin/true', store: '/tmp/no-store' })
  await withHandler(settings, async handler => {
    const updates = await Promise.all([
      request(handler, 'settings-set', { settings: { maxChars: 765 } }),
      request(handler, 'settings-set', { settings: { maxItems: 1 } }),
      request(handler, 'key-add', { key: 'dummy-key-01' }),
      request(handler, 'key-add', { key: 'dummy-key-01' }),
      request(handler, 'key-add', { key: 'dummy-key-02' }),
    ])
    assert.equal(updates.filter(r => r.ok).length, 4)
    const { value } = await request(handler, 'settings-get')
    assert.equal(value.settings.maxChars, 765)
    assert.equal(value.settings.maxItems, 1)
    assert.equal(value.settings.keyCount, 2)
  })
})

test('manual distill needs keys, malformed command output is not a successful test', async () => {
  await withHandler(normalizeSettings({ command: '/bin/true' }), async handler => {
    assert.equal((await request(handler, 'distill')).status, 400)
    assert.equal((await request(handler, 'test-connection')).ok, false)
    assert.equal((await request(handler, 'recall', { query: 'hello' })).ok, false)
    assert.equal((await request(handler, 'recall')).status, 400)
  })
})

test('RPC does not forward child stderr, argv or query in recall errors and logs', async () => {
  let handler
  const ctx = fakeCtx(fn => { handler = fn })
  const logs = []
  ctx.logger.warn = line => logs.push(line)
  registerRpc(ctx, { settings: normalizeSettings({ command: '/bin/false' }), keys: [] })
  const error = await request(handler, 'recall', { query: 'private-subject' })
  assert.equal(error.ok, false)
  assert.doesNotMatch(JSON.stringify([logs, error]), /private-subject/)
})

test('RPC rejects a remote peer and a protocol mismatch even with a local Host header', async () => {
  await withHandler(normalizeSettings(), async handler => {
    for (const props of [{ socket: { remoteAddress: '192.0.2.1' } }, { headers: { host: '127.0.0.1:63316', origin: 'https://127.0.0.1:63316' } }]) {
      const res = fakeResponse()
      await handler(Object.assign(fakeRequest({}), props), res)
      assert.equal(res.state.status, 403)
    }
  })
})

test('RPC stops reading an incomplete upload on shutdown and can return 413 without destroying the socket', async () => {
  let handler
  const dispose = registerRpc(fakeCtx(fn => { handler = fn }), { settings: normalizeSettings(), keys: [] })
  const req = fakeRequest({})
  function upload() {
    return Object.assign(new Readable({ read() {} }), { headers: req.headers, method: req.method, url: '/agent-memory/rpc/settings-get' })
  }
  const big = upload(), largeResponse = fakeResponse()
  big.push(Buffer.alloc(1024 * 1024 + 1))
  await handler(big, largeResponse)
  assert.equal(largeResponse.state.status, 413)
  assert.equal(big.destroyed, false)
  big.push(null)
  const partial = upload(), res = fakeResponse()
  const task = handler(partial, res)
  partial.push('{')
  await new Promise(setImmediate)
  await dispose()
  await new Promise(setImmediate)
  const beforeEnd = res.state.status
  partial.push(null)
  await task
  assert.equal(beforeEnd, 503)
})

test('a custom endpoint change requires confirmation before reusing keys', async () => {
  const settings = normalizeSettings({ modelBaseUrl: 'https://a.test' })
  await withHandler(settings, async handler => {
    const first = await request(handler, 'key-add', { key: 'dummy-key-01' })
    assert.equal(first.ok, true)
    const change = { settings: { modelBaseUrl: 'https://b.test' } }
    assert.equal((await request(handler, 'settings-set', change)).status, 409)
    const confirmed = { ...change, confirmKeyReuse: 'https://b.test' }
    assert.equal((await request(handler, 'settings-set', confirmed)).status, 409)
    assert.equal((await request(handler, 'settings-set', { ...confirmed, expectedKeyIds: first.value.keys.map(k => k.id) })).ok, true)
    const stale = { expectedRoute: { baseUrl: 'https://a.test', model: settings.modelModel } }
    assert.equal((await request(handler, 'test-model', stale)).status, 409)
    assert.equal((await request(handler, 'distill', stale)).status, 409)
  })
})

test('a reuse confirmation cannot transfer a replaced key from a second window', async () => {
  const settings = normalizeSettings({ modelBaseUrl: 'https://a.test' })
  await withHandler(settings, async handler => {
    const first = await request(handler, 'key-add', { key: 'dummy-key-01' })
    const change = {
      settings: { modelBaseUrl: 'https://b.test' }, confirmKeyReuse: 'https://b.test',
      expectedRoute: { baseUrl: 'https://a.test', model: settings.modelModel },
      expectedKeyIds: first.value.keys.map(k => k.id),
    }
    await request(handler, 'key-remove', { id: change.expectedKeyIds[0] })
    const second = await request(handler, 'key-add', { key: 'dummy-key-02' })
    assert.equal((await request(handler, 'settings-set', change)).status, 409)
    assert.equal(settings.modelBaseUrl, 'https://a.test')
    change.expectedKeyIds = second.value.keys.map(k => k.id)
    assert.equal((await request(handler, 'settings-set', change)).ok, true)
  })
})

test('stale hosts cannot reassign keys or add keys for an obsolete endpoint', async () => {
  const change = { settings: { modelBaseUrl: 'https://b.test' } }
  for (const keysFirst of [true, false]) {
    const settings = normalizeSettings({ modelBaseUrl: 'https://a.test' })
    await withHandler(settings, async first => {
      let second
      registerRpc(fakeCtx(fn => { second = fn }), { settings: { ...settings }, keys: [] })
      if (keysFirst) {
        assert.equal((await request(first, 'key-add', { key: 'dummy-key-01' })).status, 200)
        assert.equal((await request(second, 'settings-set', change)).status, 409)
        assert.equal((await request(second, 'settings-set', { ...change, confirmKeyReuse: 'https://b.test' })).status, 409)
      } else {
        assert.equal((await request(first, 'settings-set', change)).status, 200)
        assert.equal((await request(second, 'key-add', { key: 'dummy-key-01' })).status, 409)
      }
    })
  }
})

test('direct distill requires the current host to own the bridge', async () => {
  const settings = normalizeSettings({ command: '/bin/false', store: '/dummy' })
  for (const ownsBridge of [undefined, async () => false]) {
    let handler
    registerRpc(fakeCtx(fn => { handler = fn }), { settings, keys: [{ key: 'dummy-key' }], ownsBridge })
    const result = await request(handler, 'distill', { expectedStore: settings.store, expectedCommand: settings.command })
    assert.equal(result.status, 412)
  }
})

test('shutdown interrupts a pending distill preflight before starting the worker', async () => {
  const dshRoute = { provider: 'offline', model: 'local' }
  const settings = normalizeSettings({ dshRoute, command: '/bin/false' })
  const started = Promise.withResolvers()
  const gate = Promise.withResolvers()
  let handler, checkedBridge = false
  const dispose = registerRpc(fakeCtx(fn => { handler = fn }), {
    settings, keys: [], ownsBridge() { checkedBridge = true; return true },
    getLlm: () => ({ prepareCall() {}, listModels() { started.resolve(); return gate.promise } }),
  })
  const task = request(handler, 'distill', { expectedRoute: dshRoute, expectedStore: settings.store, expectedCommand: settings.command })
  await started.promise
  await dispose()
  gate.resolve([{ id: 'local' }])
  assert.equal((await task).ok, false)
  assert.equal(checkedBridge, false)
})

test('shutdown cancels model validation and queued writes before they reach disk', async () => {
  const settings = normalizeSettings({ command: '/bin/true' })
  await withHandler(settings, async reader => {
    const started = Promise.withResolvers()
    const gate = Promise.withResolvers()
    let handler
    const dispose = registerRpc(fakeCtx(fn => { handler = fn }), {
      settings, keys: [], getLlm: () => ({ prepareCall() {}, listModels() { started.resolve(); return gate.promise } }),
    })
    const route = { provider: 'offline', model: 'local' }
    const save = request(handler, 'settings-set', { settings: { dshRoute: route } })
    await started.promise
    const add = request(handler, 'key-add', { key: 'fixture-value' })
    await new Promise(setImmediate)
    await dispose()
    gate.resolve([{ id: 'local' }])
    for (const result of await Promise.all([save, add, request(handler, 'settings-set', { settings: { enabled: false } })])) {
      assert.equal(result.ok, false)
    }
    assert.equal(settings.enabled, true)
    assert.equal(settings.dshRoute, null)
    assert.equal((await request(reader, 'key-add', { key: 'fixture-value' })).ok, true)
  })
})

test('health and connection checks reject a different displayed target, even during shared health work', async () => {
  const settings = normalizeSettings({ command: '/bin/true', store: '/new' })
  await withHandler(settings, async handler => {
    const first = request(handler, 'health', { quick: true })
    for (const method of ['health', 'test-connection']) {
      const stale = await request(handler, method, { quick: true, expectedStore: '/old', expectedCommand: settings.command })
      assert.equal(stale.status, 409)
    }
    assert.equal((await first).ok, true)
  })
})

test('a target change during a health or connection check suppresses the old result', async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'agent-memory-target-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const command = await fakeMemScript(home)
  const store = path.join(home, 'store')
  for (const method of ['health', 'test-connection']) {
    const settings = normalizeSettings({ command, store })
    await withHandler(settings, async handler => {
      const req = fakeRequest({ expectedStore: store, expectedCommand: command }, { url: `/agent-memory/rpc/${method}` })
      const res = fakeResponse()
      const task = handler(req, res)
      // The body is admitted, but the real fixture subprocess has not exited.
      await once(req, 'end')
      settings.store = '/another-store'
      await task
      assert.equal(res.state.status, 409)
      assert.doesNotMatch(res.state.body, /abstracts overlap|"summary"/)
    })
  }
})

test('an active distill prevents switching targets, adding keys and double submits', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'am-distill-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const command = path.join(dir, 'mem')
  await writeFile(command, `#!/bin/sh\n[ "$1" = distill ] || exit 1\nsleep 0.2\necho '{"drained":[{}]}'\n`, { mode: 0o700 })
  const settings = normalizeSettings({ command, store: dir })
  let handler
  registerRpc(fakeCtx(fn => { handler = fn }), { settings, keys: [{ key: 'dummy-key' }], ownsBridge: () => true })
  const payload = { expectedStore: dir, expectedCommand: command }
  const first = request(handler, 'distill', payload)
  await new Promise(setImmediate)
  assert.equal((await request(handler, 'distill', payload)).status, 409)
  assert.equal((await request(handler, 'settings-set', { settings: { store: '/different' } })).status, 409)
  assert.equal((await request(handler, 'key-add', { key: 'dummy-key' })).status, 409)
  assert.equal((await first).value.count, 1)
  assert.equal(settings.store, dir)
})

test('distill rejects a stale or missing displayed store before executing anything', async () => {
  let handler
  const settings = normalizeSettings({ store: '/new', command: '/bin/false' })
  registerRpc(fakeCtx(fn => { handler = fn }), { settings, keys: [{ key: 'dummy-key' }] })
  for (const payload of [{}, { expectedStore: '/old', expectedCommand: settings.command }, { expectedStore: settings.store, expectedCommand: '/old' }]) {
    assert.equal((await request(handler, 'distill', payload)).status, 409)
  }
})

test('RPC rejects methods outside the whitelist', async () => {
  const settings = normalizeSettings({ command: '/bin/true', store: '/tmp/agent-memory-store' })
  for (const method of ['healthz', 'nope']) {
    await withHandler(settings, async (handler) => {
      const res = fakeResponse()
      await handler(fakeRequest({}, { url: `/agent-memory/rpc/${method}` }), res)
      assert.equal(res.state.status, 404)
      assert.equal(JSON.parse(res.state.body).error.code, 'not_found')
    })
  }
})

test('RPC only accepts canonical local hosts and exact origins', async () => {
  await withHandler(normalizeSettings(), async handler => {
    for (const [host, origin, status] of [
      ['[::1]:9000', 'http://[::1]:9000', 200], ['localhost:80', 'http://localhost', 200],
      ['localhost:80', 'http://localhost/private', 403], ['127.1', '', 403], ['localhost:', '', 403],
      ['127.0.0.1:9000', 'http://127.0.0.1:9001', 403], ['localhost@127.0.0.1', '', 403],
    ]) {
      const res = fakeResponse()
      const req = fakeRequest({}, { url: '/agent-memory/rpc/settings-get' })
      req.headers = { host, origin }
      await handler(req, res)
      assert.equal(res.state.status, status, host)
    }
  })
})

test('missing index stays missing; malformed command results only drop their own sections', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'am-missing-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const command = path.join(dir, 'mem')
  await mkdir(path.join(dir, '.index'))
  await writeFile(command, `#!/bin/sh\ncase "$1" in\n dream-status) echo '{"status":"idle","last_error":"private"}' ;;\n proposals) echo '{"proposals":{}}' ;;\n *) exit 1 ;;\nesac\n`, { mode: 0o700 })
  await withHandler(normalizeSettings({ command, store: dir }), async handler => {
    const { value } = await request(handler, 'health')
    assert.deepEqual(value.errors.map(e => e.cmd), ['inspect', 'proposals'])
    assert.equal(value.dream.status, 'idle')
    assert.doesNotMatch(JSON.stringify(value), /private/)
    assert.deepEqual(await readdir(path.join(dir, '.index')), [])
  })
})
