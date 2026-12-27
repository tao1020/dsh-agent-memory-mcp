import assert from 'node:assert/strict'
import fs, { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { apply } from '../index.js'
import {
  DEFAULT_SETTINGS,
  addOpenCodeKey,
  buildStatus,
  loadKeys,
  loadSettings,
  modelSummary,
  normalizeSettings,
  publicSettings,
  removeOpenCodeKey,
  saveKeys,
  saveSettings,
} from '../lib/settings.js'

async function fixture(t) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'agent-memory-settings-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  t.after(async () => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    await rm(home, { recursive: true, force: true })
  })
  const dir = path.join(home, 'agent-memory')
  await mkdir(dir)
  return { home, dir, settings: path.join(dir, 'settings.json'), secrets: path.join(dir, 'secrets.json') }
}

test('only missing files default: corrupt files survive direct saves and key mutations without leaking JSON', async (t) => {
  const { settings, secrets } = await fixture(t)
  const initial = await loadSettings()
  assert.deepEqual(initial.keys, [])
  const invalid = 'not-json-sk-private-example'
  const safeError = (error) => !error.message.includes('private-example') && /settings\.json|secrets\.json/.test(error.message)
  for (const raw of [invalid, '', 'null', '[]', '42', '{"store":{}}', '{"enabled":"false"}', '{"opencodeKey":"sk-misplaced"}']) {
    await writeFile(settings, raw)
    await assert.rejects(saveSettings(initial.settings), safeError)
    await assert.rejects(loadSettings(), safeError)
    assert.equal(await readFile(settings, 'utf8'), raw)
  }
  for (const raw of [
    invalid, '[]', '{"keys":{}}', '{"keys":[{"key":"valid-key"},{}]}', '{"version":2,"keys":[]}',
    '{"opencodeKey":"sk-previous","keys":[{"key":"sk-different"}]}',
    '{"keys":[{"id":"same","key":"first-key"},{"id":"same","key":"second-key"}]}',
    '{"keys":[{"id":"unsafe-example","key":"unsafe-example"}]}',
    '{"keys":[{"createdAt":"unsafe-example","key":"unsafe-example"}]}',
  ]) {
    await writeFile(secrets, raw)
    await assert.rejects(addOpenCodeKey('sk-new-example'), safeError)
    await assert.rejects(saveKeys([]), safeError)
    await assert.rejects(loadKeys(), safeError)
    assert.equal(await readFile(secrets, 'utf8'), raw)
  }
})

test('a broken explicit target cannot fall back to another store or model service', async t => {
  const { settings } = await fixture(t)
  for (const entry of [{ store: ' ' }, { command: ' ' }, { modelBaseUrl: 'bad-url' }, { modelBaseUrl: 'https://user:pw@example.org' }]) {
    await writeFile(settings, JSON.stringify(entry))
    await assert.rejects(loadSettings(), { code: 'INVALID_CONFIG' })
  }
})

test('stale hosts cannot adopt or overwrite a changed store or executable on unrelated edits', async t => {
  await fixture(t)
  const initial = await loadSettings()
  for (const patch of [{ store: '/new' }, { command: '/other/mem' }]) {
    await saveSettings({ ...initial.settings, ...patch })
    await assert.rejects(saveSettings({ enabled: false }, initial.settings, initial), { status: 409 })
    await assert.rejects(addOpenCodeKey('dummy-key-01', '', initial), { status: 409 })
    assert.equal((await loadSettings()).settings.enabled, initial.settings.enabled)
  }
})

test('removing a saved override or the entire file cannot revive a previous target', async t => {
  const { settings } = await fixture(t)
  const config = { store: '/patch', command: '/patch/mem' }
  for (const patch of [{ store: '/prior' }, { command: '/prior/mem' }, { modelBaseUrl: 'https://prior.test' },
    { dshRoute: { provider: 'offline', model: 'prior' } }]) {
    await writeFile(settings, JSON.stringify(patch))
    const initial = await loadSettings(config)
    await writeFile(settings, '{}')
    await assert.rejects(saveSettings({ enabled: false }, initial.settings, initial), { status: 409 })
    assert.equal(await readFile(settings, 'utf8'), '{}')
    await fs.unlink(settings)
    await assert.rejects(addOpenCodeKey('dummy-key-01', '', initial), { status: 409 })
    assert.deepEqual(await loadKeys(), [])
  }
  const fresh = await loadSettings(config)
  assert.equal((await saveSettings({ enabled: false }, fresh.settings, fresh)).store, '/patch')
})

test('key metadata cannot echo a credential even after removing the referenced key', async t => {
  await fixture(t)
  const [first] = await addOpenCodeKey('first-example')
  await addOpenCodeKey('second-example', 'copy first-example')
  const remaining = await removeOpenCodeKey(first.id)
  assert.doesNotMatch(JSON.stringify(publicSettings({}, remaining)), /first-example/)
  await assert.rejects(addOpenCodeKey('invalid\nexample'))
})

test('changing the endpoint checks persisted keys even for a direct settings save', async t => {
  await fixture(t)
  const initial = await loadSettings()
  await addOpenCodeKey('dummy-key-01')
  await assert.rejects(saveSettings({ modelBaseUrl: 'https://other.test' }, initial.settings), { status: 409 })
  assert.equal((await loadSettings()).settings.modelBaseUrl, initial.settings.modelBaseUrl)
})

test('concurrent direct key mutations never report success while losing an addition', async t => {
  await fixture(t)
  const tasks = await Promise.allSettled(Array.from({ length: 5 }, (_, i) => addOpenCodeKey(`dummy-key-${i}`)))
  const saved = tasks.filter(task => task.status === 'fulfilled')
  assert.ok(saved.length > 0)
  assert.equal((await loadKeys()).length, saved.length)
  for (const task of tasks) if (task.status === 'rejected') assert.equal(task.reason.status, 409)
})

test('corrupt startup config cannot select a default store or block DSH startup', async t => {
  const { settings } = await fixture(t)
  await writeFile(settings, 'private malformed settings')
  const warnings = []
  const ctx = { on() { assert.fail('must not start automatic recall') }, logger: { warn(text) { warnings.push(text) } } }
  await apply(ctx)
  assert.ok(warnings.length)
  assert.doesNotMatch(warnings.join(''), /private malformed/)
  assert.equal(await readFile(settings, 'utf8'), 'private malformed settings')
})

test('legacy settings and single key stay usable without rewriting on read', async (t) => {
  const { home, settings, secrets } = await fixture(t)
  const old = { store: path.join(home, 'original'), enabled: false, dedupeTtlMs: 0, modelProvider: 'legacy', modelModel: 'custom' }
  const secret = JSON.stringify({ opencodeKey: 'sk-legacy-example' })
  await writeFile(settings, JSON.stringify(old))
  await writeFile(secrets, secret)
  const first = await loadSettings({ store: path.join(home, 'different') })
  const visible = publicSettings(first.settings, first.keys)
  assert.equal(visible.keyCount, 1)
  assert.equal(visible.modelProvider, undefined)
  assert.equal(JSON.stringify(visible).includes('sk-legacy-example'), false)
  assert.equal(await readFile(secrets, 'utf8'), secret)
  assert.equal(await readFile(settings, 'utf8'), JSON.stringify(old))
  assert.deepEqual(await removeOpenCodeKey(visible.keys[0].id), [])
  await saveSettings({ maxItems: 2, keys: first.keys, extraSecret: 'sk-legacy-example' })
  const updated = JSON.parse(await readFile(settings, 'utf8'))
  assert.deepEqual(updated, { ...old, maxItems: 2 })
  assert.deepEqual((await loadSettings()).keys, [])
})

test('atomic saves secure existing directories, keep the previous file on failure and do not replace links', async (t) => {
  const { dir, secrets, settings } = await fixture(t)
  await chmod(dir, 0o755)
  await addOpenCodeKey('sk-previous-value')
  const before = await readFile(secrets, 'utf8')
  const rename = t.mock.method(fs, 'rename', async () => { throw new Error('mock rename failure') })
  syncBuiltinESMExports()
  try {
    await assert.rejects(addOpenCodeKey('sk-another-value'), /mock rename failure/)
  } finally {
    rename.mock.restore()
    syncBuiltinESMExports()
  }
  assert.equal(await readFile(secrets, 'utf8'), before)
  assert.deepEqual(await readdir(dir), ['secrets.json'])
  assert.equal((await stat(dir)).mode & 0o777, 0o700)
  await symlink('missing-target', settings)
  await assert.rejects(saveSettings({ enabled: true }), /settings\.json/)
  assert.ok((await lstat(settings)).isSymbolicLink())
})

test('settings round-trip keeps keys out of settings.json and the public payload', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'agent-memory-settings-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const defaults = { enabled: true, command: '/bin/true', store: path.join(home, 'store') }
    const first = await loadSettings(defaults)
    assert.equal(first.keys.length, 0)

    await saveSettings({ ...first.settings, maxItems: 4, modelModel: 'custom-model' })
    const added = await addOpenCodeKey('sk-test-value', '主账号')
    assert.equal(added.length, 1)
    assert.equal(added[0].label, '主账号')

    const loaded = await loadSettings(defaults)
    assert.equal(loaded.settings.maxItems, 4)
    assert.equal(loaded.settings.modelModel, 'custom-model')
    assert.equal(loaded.keys.length, 1)
    const visible = publicSettings(loaded.settings, loaded.keys)
    assert.equal(visible.keyCount, 1)
    assert.equal(visible.keys[0].label, '主账号')
    assert.match(visible.keys[0].masked, /^sk-t…alue$/)
    assert.equal(visible.opencodeKey, undefined)
    assert.equal(visible.keys[0].key, undefined)

    const info = await stat(path.join(home, 'agent-memory', 'secrets.json'))
    assert.equal(info.mode & 0o777, 0o600)

    const status = await buildStatus(loaded.settings, modelSummary(loaded.settings, loaded.keys))
    assert.equal(status.command, '/bin/true')
    assert.equal(status.model.keyCount, 1)
    assert.equal(status.model.hasKeys, true)

    const remaining = await removeOpenCodeKey(loaded.keys[0].id)
    assert.equal(remaining.length, 0)
    assert.equal((await loadKeys()).length, 0)
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    await rm(home, { recursive: true, force: true })
  }
})

test('scrub raw and already truncated labels against current, other and removed keys', async t => {
  const { secrets } = await fixture(t)
  const mixed = publicSettings({}, [{ key: 42 }, null, { key: 'sample-only-key', label: '普通备注' }])
  assert.deepEqual(mixed.keys.map(k => k.label), ['普通备注'])
  for (const length of [81, 84, 120]) {
    const key = 'sample-only-'.padEnd(length, 'z')
    const prefix = `备份 ${key}`.slice(0, 80)
    const added = await addOpenCodeKey(key, key)
    assert.equal(added.at(-1).label, '')
    const other = { key: `another-sample-${length}`, label: prefix }
    assert.equal(publicSettings({}, [other, { key }]).keys[0].label, '')
    await writeFile(secrets, JSON.stringify({ keys: [{ key, label: key.slice(0, 80) }, other] }))
    assert.deepEqual((await loadKeys()).map(k => k.label), ['', ''])
    await saveKeys([{ ...other, label: `备注 ${key}` }])
    assert.equal((await loadKeys())[0].label, '')
    await saveKeys([{ ...other, label: '普通备注'.repeat(24) }])
    assert.equal((await loadKeys())[0].label, '普通备注'.repeat(20))
  }
})

test('key add rejects duplicates and short values', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'agent-memory-keys-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    await addOpenCodeKey('sk-duplicate-value')
    await assert.rejects(() => addOpenCodeKey('sk-duplicate-value'), /已经存在/)
    await assert.rejects(() => addOpenCodeKey('short'), /太短/)
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    await rm(home, { recursive: true, force: true })
  }
})

test('status separates proposals from active and historical write jobs', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'agent-memory-status-'))
  const store = path.join(home, 'store')
  await mkdir(path.join(store, '.state/pending'), { recursive: true })
  await mkdir(path.join(store, '.state/write-jobs'), { recursive: true })
  await writeFile(path.join(store, '.state/pending/p1.json'), JSON.stringify({ op: 'new', type: 'fact' }))
  await writeFile(path.join(store, '.state/pending/p2.json'), JSON.stringify({ op: 'supersede', type: 'fact' }))
  for (const [name, state] of [['a', 'running'], ['b', 'succeeded'], ['c', 'dead'], ['d', 'cancelled']]) {
    await writeFile(path.join(store, `.state/write-jobs/${name}.json`), JSON.stringify({ state }))
  }
  try {
    const status = await buildStatus({ enabled: true, command: '/bin/true', store })
    assert.equal(status.pending.files, 2)
    assert.equal(status.pending.proposals, 2)
    assert.equal(status.jobs.files, 4)
    assert.equal(status.jobs.active, 1)
    assert.equal(status.jobs.succeeded, 1)
    assert.equal(status.jobs.failed, 1)
    assert.equal(status.jobs.cancelled, 1)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('status reuses unchanged job states, notices replacements and does not follow links', async (t) => {
  const { home: store } = await fixture(t)
  const jobs = path.join(store, '.state/write-jobs')
  const config = { store, command: '/bin/true' }
  await mkdir(jobs, { recursive: true })
  const job = path.join(jobs, 'job.json')
  await writeFile(job, '{"state":"running"}')
  await writeFile(path.join(jobs, 'unknown.json'), '{"state":"future"}')
  await writeFile(path.join(jobs, 'bad.json'), 'not json')
  await symlink(job, path.join(jobs, 'link'))
  const reads = t.mock.method(fs, 'readFile')
  const lists = t.mock.method(fs, 'readdir')
  syncBuiltinESMExports()
  try {
    const first = await buildStatus(config)
    assert.equal(first.jobs.files, 3)
    assert.equal(first.jobs.active, 2)
    assert.equal(first.jobs.other, 1)
    assert.equal(first.jobs.bytes, 19 + 18 + 8)
    assert.deepEqual((await buildStatus(config)).jobs, first.jobs)
    assert.equal(lists.mock.calls.filter(({ arguments: [dir] }) => dir === jobs).length, 2)
    const jobReads = () => reads.mock.calls.filter(({ arguments: [file] }) => file === job).length
    assert.equal(jobReads(), 1)
    const replacement = path.join(store, 'replacement')
    await writeFile(replacement, '{"state":"failed" }')
    await fs.rename(replacement, job)
    const updated = await buildStatus(config)
    assert.equal(updated.jobs.failed, 1)
    assert.equal(updated.jobs.active, 1)
    assert.equal(jobReads(), 2)
  } finally {
    reads.mock.restore()
    lists.mock.restore()
    syncBuiltinESMExports()
  }
})

test('concurrent status requests share only in-flight store scans, not models or paths', async t => {
  const { home: store } = await fixture(t)
  const executable = path.join(store, 'fixture-mem')
  await writeFile(executable, '#!/bin/sh\nexit 0\n', { mode: 0o700 })
  const previous = process.env.PATH
  process.env.PATH = store
  t.after(() => {
    if (previous === undefined) delete process.env.PATH
    else process.env.PATH = previous
  })
  const jobs = path.join(store, '.state/write-jobs')
  await mkdir(jobs, { recursive: true })
  const job = path.join(jobs, 'job.json')
  await writeFile(job, '{"state":"running"}')
  const reads = t.mock.method(fs, 'readFile')
  const lists = t.mock.method(fs, 'readdir')
  syncBuiltinESMExports()
  try {
    const configs = ['fixture-mem', executable, path.join(store, 'missing')].map(command => ({ store, command }))
    const values = await Promise.all(configs.map((config, i) => buildStatus(config, { model: String(i) })))
    assert.equal(lists.mock.calls.filter(({ arguments: [dir] }) => dir === jobs).length, 1)
    assert.equal(reads.mock.calls.filter(({ arguments: [file] }) => file === job).length, 1)
    assert.deepEqual(values.map(s => s.model.model), ['0', '1', '2'])
    assert.deepEqual(values.map(s => s.commandExists), [true, true, false])
    await writeFile(job, '{"state":"succeeded"}')
    const [next, other] = await Promise.all([buildStatus(configs[0]), buildStatus({ store: jobs, command: store })])
    assert.equal(next.jobs.succeeded, 1)
    assert.equal(other.jobs.succeeded, 0)
    assert.equal(other.commandExists, false)
    assert.equal((await buildStatus({ store: job, command: job })).storeExists, false)
    assert.equal((await buildStatus({ store, command: job })).commandExists, false)
  } finally {
    reads.mock.restore()
    lists.mock.restore()
    syncBuiltinESMExports()
  }
})

test('unreadable queues are distinct from absent queues and recover on the next scan', async t => {
  const { home: store } = await fixture(t)
  const config = { store, command: '/bin/true' }
  const jobs = path.join(store, '.state/write-jobs')
  const pending = path.join(store, '.state/pending')
  await mkdir(jobs, { recursive: true })
  await writeFile(pending, 'not a directory')
  await writeFile(path.join(jobs, 'job.json'), '{"state":"running"}')
  const failure = t.mock.method(fs, 'lstat', async () => { throw Object.assign(new Error('private'), { code: 'EACCES' }) })
  syncBuiltinESMExports()
  try {
    const status = await buildStatus(config)
    assert.equal(status.jobs, null)
    assert.equal(status.pending, null)
  } finally {
    failure.mock.restore()
    syncBuiltinESMExports()
  }
  await fs.unlink(pending)
  const recovered = await buildStatus(config)
  assert.equal(recovered.jobs.active, 1)
  assert.equal(recovered.pending.files, 0)
})

test('normalizeSettings keeps the independent model defaults and rejects unsafe URLs', () => {
  const value = normalizeSettings({
    maxItems: 99,
    maxChars: 1,
    timeoutMs: 5,
    docsUrl: 'javascript:alert(1)',
    modelBaseUrl: 'file:///tmp/model',
    modelModel: '  deepseek-v4.1-flash  ',
  }, { enabled: true, command: 'mem', store: '/tmp/store' })
  assert.equal(value.maxItems, 5)
  assert.equal(value.maxChars, 200)
  assert.equal(value.timeoutMs, 200)
  assert.match(value.docsUrl, /^https:\/\//)
  assert.equal(value.modelBaseUrl, DEFAULT_SETTINGS.modelBaseUrl)
  assert.equal(value.modelModel, 'deepseek-v4.1-flash')
  assert.equal(value.modelProvider, undefined)
})
