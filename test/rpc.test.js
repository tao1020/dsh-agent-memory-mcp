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
    const ctx = {
      get(name) {
        if (name !== 'webServer') return undefined
        return {
          host: '127.0.0.1',
          register(options) {
            assert.equal(options.kind, 'prefix')
            assert.equal(options.path, '/agent-memory/rpc')
            handler = options.handler
            return () => {}
          },
        }
      },
      logger: { warn: () => {}, info: () => {} },
    }
    const runtime = { settings, opencodeKeySet: false }
    const dispose = registerRpc(ctx, runtime)
    assert.equal(typeof dispose, 'function')
    assert.equal(typeof handler, 'function')

    const ok = fakeResponse()
    await handler(fakeRequest({}), ok)
    assert.equal(ok.state.status, 200)
    const parsed = JSON.parse(ok.state.body)
    assert.equal(parsed.ok, true)
    assert.equal(parsed.value.settings.opencodeKeySet, false)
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
