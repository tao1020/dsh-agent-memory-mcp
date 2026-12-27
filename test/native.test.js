import assert from 'node:assert/strict'
import test from 'node:test'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { createModelClient } from '../lib/model-client.js'
import { call, callAsync, runMem } from '../lib/native.js'

const fixture = { command: process.execPath, store: '/tmp/memory fixture 样本' }
const run = (script, ...options) => runMem(fixture, ['-e', script], ...options)

test('native transport rejects unknown calls without reflecting inputs', async () => {
  assert.throws(() => call('invalid', 'sensitive'), /unknown operation/)
  await assert.rejects(callAsync('invalid', 'sensitive'), /unknown operation/)
})

test('native RPC admission excludes conflicting writes and requires verified bridge ownership', async () => {
  const check = (kind, pendingWrites, distilling) => call('rpc.admit', { kind, pendingWrites, distilling })
  assert.equal(check('write', 2, false).value, true)
  assert.equal(check('read', 0, true).value, true)
  assert.equal(check('distill', 0, false).value, true)
  for (const input of [['write', 0, true], ['distill', 1, false], ['distill', 0, true]]) {
    assert.equal(check(...input).error.status, 409)
  }
  for (const ownsBridge of [false, undefined, 'true']) {
    const result = await callAsync('rpc.execute', { method: 'distill', settings: { command: '/bin/false' }, ownsBridge })
    assert.equal(result.error.status, 412)
  }
})

test('native recall bounds CLI hits and returns only the selected preview fields to the panel', async t => {
  const store = await mkdtemp(join(tmpdir(), 'memory-lookup-'))
  t.after(() => rm(store, { recursive: true, force: true }))
  const command = join(store, 'fake mem')
  await writeFile(command, `#!/bin/sh
[ "$#" = 6 ] && [ "$1 $2 $3 $4 $5" = 'recall --json --limit 2 --' ] && [ "$6" = '--测试 123' ] || exit 2
printf '%s' '{"hits":[{"name":"first","score":4,"abstract":"visible","content":"not public"},{"name":"filtered","score":0,"abstract":"not public"},{"name":"extra","score":9,"abstract":"not public"}]}'
`, { mode: 0o700 })
  const input = { query: '--测试 123', options: { command, store, limit: 2, timeoutMs: 2000 }, segments: [] }
  const { value: preview } = await callAsync('recall.preview', input)
  assert.equal(preview.count, 2)
  assert.deepEqual(preview.ids, ['first'])
  assert.match(preview.text, /visible/)
  assert.doesNotMatch(JSON.stringify(preview), /not public|extra|filtered/)
  assert.ok(preview.elapsedMs >= 0)
  const { value: hits } = await callAsync('recall.lookup', input)
  assert.deepEqual(hits.map(h => h.name), ['first', 'filtered'])
})

test('native process passes the store and arguments literally, never via a shell', async () => {
  const text = await runMem(fixture, ['-e', 'console.log(process.env.AGENT_MEMORY_STORE, process.argv[1])', '--', '$HOME; echo test'], 5000)
  assert.equal(text.trim(), `${fixture.store} $HOME; echo test`)
})

test('child errors do not expose argv, stdout or stderr', async () => {
  await assert.rejects(run(`console.error('private');console.log('secret');process.exitCode=23`, 5000), error => {
    assert.equal(error.code, 23)
    assert.doesNotMatch(error.message, /private|secret|console/)
    return true
  })
  for (const stream of ['stdout', 'stderr']) {
    await assert.rejects(run(`process.${stream}.write('x'.repeat(200000))`, 5000, undefined, 32), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' })
  }
  await assert.rejects(runMem({ command: '/missing/agent-memory-bin' }, [], 1000), { code: 'ENOENT' })
})

test('native worker cancels pending and running commands and enforces its own timeout', async () => {
  const loop = 'setInterval(() => {}, 1000)'
  await assert.rejects(run(loop, 50), { killed: true })
  await assert.rejects(run(loop, 5000, AbortSignal.abort()), { name: 'AbortError' })
  const controller = new AbortController()
  const work = run(loop, 5000, controller.signal)
  setTimeout(() => controller.abort(), 60)
  await assert.rejects(work, { name: 'AbortError' })
})

test('model transport bounds decoded bytes, rejects redirects and cancels pending bodies', async t => {
  const paths = []
  const server = createServer((req, res) => {
    paths.push(req.url)
    if (req.url === '/redirect') return res.writeHead(307, { location: '/unexpected' }).end()
    if (req.url === '/oversize') return res.writeHead(200, { 'content-encoding': 'gzip' }).end(gzipSync('x'.repeat(10000)))
    if (req.url === '/slow') return res.write('partial')
    if (req.url === '/ok') return res.end(req.method)
    res.writeHead(401).end('private metadata')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  const post = (path, timeoutMs = 5000, signal) => callAsync('http.model', {
    endpoint: `http://127.0.0.1:${server.address().port}${path}`,
    init: { headers: { authorization: 'Bearer dummy' }, body: '{}' }, maxBytes: 128, timeoutMs,
  }, signal)
  assert.deepEqual(await post('/ok'), { text: 'POST' })
  assert.deepEqual(await post('/denied'), { status: 401 })
  assert.deepEqual(await post('/redirect'), { failure: 'network' })
  assert.equal(paths.includes('/unexpected'), false)
  assert.deepEqual(await post('/oversize'), { failure: 'large' })
  assert.deepEqual(await post('/slow', 80), { failure: 'timeout' })
  await assert.rejects(post('/slow', 5000, AbortSignal.timeout(80)), { name: 'TimeoutError' })
})

test('real native client rotates once on 401, stops on 400, and cancels without fallback', async t => {
  const keys = [{ key: 'demo-first' }, { key: 'demo-second' }]
  const seen = []
  const pending = Promise.withResolvers()
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    seen.push([req.url, req.headers.authorization, JSON.parse(body).messages[0].content])
    switch (seen.length) {
      case 1: return res.writeHead(401).end('private')
      case 2: return res.end(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }))
      case 3: return res.writeHead(400).end('private')
      default: res.write('partial'); pending.resolve()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  const model = createModelClient({ keys, baseUrl: `http://127.0.0.1:${server.address().port}/v1`, timeoutMs: 2000 })
  const messages = [{ role: 'user', content: 'demo' }]
  const first = await model.complete({ messages })
  assert.equal(first.attempts, 2)
  assert.equal(first.text, 'OK')
  await assert.rejects(model.complete({ messages }), { status: 400 })
  const controller = new AbortController()
  const last = model.complete({ messages, signal: controller.signal })
  await pending.promise
  controller.abort(new Error('private'))
  await assert.rejects(last, { code: 'aborted', name: 'AbortError' })
  assert.deepEqual(seen, [0, 1, 1, 0].map(i => ['/v1/chat/completions', `Bearer ${keys[i].key}`, 'demo']))
})
