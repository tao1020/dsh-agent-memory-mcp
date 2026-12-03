import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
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
