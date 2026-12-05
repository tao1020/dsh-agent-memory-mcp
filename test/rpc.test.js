import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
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
 * Write a stand-in `mem` executable that answers the three health commands with
 * fixed JSON. Passing proposalsError makes that one command exit non-zero.
 */
async function fakeMemScript(home, { proposalsError = false } = {}) {
  const dir = path.join(home, 'fake-mem')
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, 'inspect.json'), JSON.stringify({
    total: 1992,
    active: 1992,
    invalid: 168,
    dangling_links: [],
    unreadable: [],
  }))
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
  inspect) cat "${dir}/inspect.json" ;;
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
    registerRpc(fakeCtx((value) => { handler = value }), { settings, keys: [], modelClient: null })
    await run(handler)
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
    assert.deepEqual(value.inspect, { total: 1992, active: 1992, invalid: 168, dangling: 0, unreadable: 0 })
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
    assert.equal(value.inspect.total, 1992)
    assert.equal(value.inspect.invalid, 168)
    assert.equal(value.dream.status, 'idle')
    assert.equal(value.errors.length, 1)
    assert.equal(value.errors[0].cmd, 'proposals')
    assert.match(value.errors[0].message, /proposals exploded/)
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
    assert.deepEqual(value.summary, { total: 1992, active: 1992, invalid: 168 })
  } finally {
    await rm(home, { recursive: true, force: true })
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
