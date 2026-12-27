import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { apply } from '../index.js'
import { loadSettings, saveSettings } from '../lib/settings.js'
import { bridgeFile, collectCompletion } from '../lib/bridge.js'
import { createDshClient, modelCatalog, requireModel, sessionOnly, validRoute } from '../lib/dsh-model.js'

const route = { provider: 'openai-codex', model: 'same/id' }

test('route IDs enforce UTF-16 limits and the exact Loop provider pattern', () => {
  assert.equal(validRoute({ ...route, model: '🎈'.repeat(256) }), true)
  assert.equal(validRoute({ ...route, model: '🎈'.repeat(257) }), false)
  assert.equal(validRoute({ ...route, model: 'a\0b' }), false)
  assert.equal(sessionOnly(`loop-${'a'.repeat(24)}`), true)
  assert.equal(sessionOnly(`loop-${'a'.repeat(25)}`), false)
})
const prompt = { messages: [{ role: 'user', content: 'hello' }] }
const groups = ['deepseek', route.provider].map(id => ({ id, name: id, models: [{ id: route.model, name: 'Same', private: 'hidden' }] }))

function service(chunks, calls) {
  return {
    async listModels(id) { return groups.find(g => g.id === id)?.models ?? [] },
    async prepareCall(config) {
      return { config, async *stream(options) { calls.push(options); yield* chunks } }
    },
  }
}
const reply = [
  { type: 'reasoning-delta', index: 0, text: 'hidden' },
  { type: 'text-delta', index: 1, text: 'O' },
  { type: 'block-end', index: 1, block: { type: 'text', text: 'OK' } },
  { type: 'finish', reason: { kind: 'stop' } },
]

test('saved Host route works without custom keys, survives restart, and never overwrites direct settings', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'agent-memory-dsh-'))
  const before = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  t.after(async () => {
    if (before === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = before
    await rm(dir, { recursive: true, force: true })
  })
  const calls = []
  const llm = service(reply, calls)
  const command = path.join(dir, 'mem')
  await writeFile(command, `#!/bin/sh\n[ "$1" = distill ] || exit 1\necho '{"drained":[]}'\n`, { mode: 0o700 })
  let handler
  const services = {
    webServer: { register(options) { handler = options.handler } },
    llm,
    modelController: { async catalog() { return { groups, failures: [{ message: 'hidden' }] } } },
  }
  const disposers = []
  const ctx = { get: key => services[key], on() {}, effect(fn) { disposers.push(fn()) } }
  const config = { command, store: dir, modelModel: 'old-model' }
  await apply(ctx, config)
  async function rpc(method, payload = {}) {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(payload))]), {
      headers: { host: 'localhost' }, method: 'POST', url: `/agent-memory/rpc/${method}`,
    })
    let result
    await handler(req, { writeHead() {}, end(text) { result = JSON.parse(text) } })
    return result
  }
  const catalog = await rpc('models')
  assert.equal(catalog.value.groups.length, 2)
  assert.doesNotMatch(JSON.stringify(catalog), /hidden/)
  assert.equal((await rpc('test-model')).ok, false)
  const set = dshRoute => rpc('settings-set', { settings: { dshRoute } })
  assert.equal((await set({ ...route, model: 'missing' })).ok, false)
  assert.equal((await set(route)).ok, true)
  assert.deepEqual((await loadSettings(config)).settings.dshRoute, route)
  const target = { expectedStore: dir, expectedCommand: command, expectedRoute: route }
  assert.equal((await rpc('distill', target)).ok, false, 'never drain without the bridge')
  assert.equal((await rpc('key-add', { key: 'dummy-key' })).ok, false)
  await disposers.pop()()
  const released = []
  services.webServer = {
    getOrigin: () => 'http://127.0.0.1:1234',
    register(options) {
      if (options.path.endsWith('/rpc')) handler = options.handler
      return () => released.push(options.path)
    },
  }
  await apply(ctx, config)
  assert.equal((await rpc('status')).value.status.model.source, 'dsh')
  assert.equal((await rpc('test-model', { expectedRoute: route })).value.text, 'OK')
  assert.equal(calls[0].provider, route.provider)
  assert.equal(calls[0].model, route.model)
  assert.equal((await rpc('distill', { ...target, expectedRoute: null })).ok, false)
  assert.equal((await rpc('distill', target)).ok, true)
  await writeFile(bridgeFile(), '{}')
  assert.equal((await rpc('distill', target)).ok, false, 'another instance replaced our bridge')
  llm.listModels = async () => []
  assert.equal((await rpc('distill', target)).ok, false)
  assert.equal((await rpc('test-model', { expectedRoute: route })).ok, false)
  assert.equal(calls.length, 1)
  assert.equal((await set(null)).value.settings.modelModel, 'old-model')
  assert.equal((await rpc('test-model')).ok, false)
  assert.equal((await rpc('key-add', { key: 'dummy-key', expectedRoute: { baseUrl: 'https://other.test', model: 'old-model' } })).ok, false)
  const cleanup = disposers.pop()()
  const stoppedTogether = [...released]
  await cleanup
  assert.deepEqual(stoppedTogether.sort(), ['/agent-memory/rpc', '/agent-memory/v1'])
  await assert.rejects(saveSettings({ dshRoute: { ...route, key: 'hidden' } }))
})

test('session-only providers cannot be saved or run by the background bridge', async () => {
  const restricted = { provider: 'loop-model-offline', model: 'loop/glm-5.4' }
  const providers = [restricted.provider, 'custom']
  const catalog = await modelCatalog({ get: () => ({ catalog: async () => ({ groups: providers.map(id => ({ id, models: [{ id: restricted.model }] })) }) }) })
  assert.deepEqual(catalog.groups.map(g => g.id), ['custom'])
  const calls = []
  const llm = { ...service(reply, calls), listModels: async () => [{ id: restricted.model }] }
  await assert.rejects(requireModel(llm, restricted), { code: 'session_required' })
  await assert.rejects(createDshClient(() => llm, restricted).complete(prompt), { code: 'session_required' })
  assert.equal(calls.length, 0)
  await requireModel(llm, { ...restricted, provider: 'custom' })
})

test('bridge sends only to the selected route and collects final text once', async () => {
  const calls = []
  const modelClient = createDshClient(() => service(reply, calls), route)
  const result = await collectCompletion({ modelClient }, { ...prompt, model: 'untrusted', system: 'rules', maxTokens: 500 })
  assert.equal(result.text, 'OK')
  assert.equal(result.model, `${route.provider}/${route.model}`)
  assert.equal(calls[0].system, 'rules')
  assert.equal(calls[0].messages[0].content[0].text, 'hello')
  assert.equal(calls[0].maxTokens, 500)
  assert.doesNotMatch(JSON.stringify(calls), /untrusted/)
})

test('interleaved blocks retain opening order and ignore late deltas', async () => {
  const parts = [
    { type: 'block-start', index: 1, blockType: 'text' },
    { type: 'block-start', index: 3, blockType: 'text' },
    { type: 'block-end', index: 3, block: { type: 'text', text: 'K' } },
    { type: 'block-end', index: 1, block: { type: 'text', text: 'O' } },
    { type: 'text-delta', index: 3, text: 'late' }, reply.at(-1),
  ]
  const result = await createDshClient(() => service(parts, []), route).complete(prompt)
  assert.equal(result.text, 'OK')
})

test('DSH output is bounded by UTF-8 bytes across deltas and completed blocks', async () => {
  const half = '🎈'.repeat(512 * 1024)
  const delta = { type: 'text-delta', index: 0, text: half }
  const end = { type: 'block-end', index: 0, block: { type: 'text', text: half } }
  const complete = parts => createDshClient(() => service([...parts, reply.at(-1)], []), route).complete(prompt)
  assert.equal((await complete([delta, end, { ...delta, index: 1 }])).text.length, half.length * 2)
  await assert.rejects(complete([delta, delta, { ...delta, text: 'x' }]), { code: 'model_response_too_large' })
  await assert.rejects(complete([end, { ...end, index: 1 }, { ...end, index: 2 }]), { code: 'model_response_too_large' })
})

test('a cancelled provider lookup never starts a model request', async () => {
  const calls = []
  const pending = Promise.withResolvers()
  const llm = { ...service(reply, calls), listModels: () => pending.promise }
  const controller = new AbortController()
  const request = createDshClient(() => llm, route).complete({ ...prompt, signal: controller.signal })
  controller.abort()
  await assert.rejects(request, { code: 'cancelled' })
  pending.resolve(groups[1].models)
  await new Promise(setImmediate)
  assert.equal(calls.length, 0)
})

test('DSH adapter failures, partial text, missing providers and cancellation fail closed', async () => {
  for (const chunks of [reply.slice(0,-1), [...reply.slice(0,-1), { type: 'finish', reason: { kind: 'error', failure: { message: 'hidden' } } }], [reply.at(-1)]]) {
    const client = createDshClient(() => service(chunks, []), route)
    await assert.rejects(client.complete(prompt), error => !error.message.includes('hidden'))
  }
  await assert.rejects(createDshClient(() => undefined, route).complete(prompt))
  const calls = []
  await assert.rejects(createDshClient(() => service(reply, calls), route).complete({ ...prompt, signal: AbortSignal.abort() }))
  assert.equal(calls.length, 0)
})
