import assert from 'node:assert/strict'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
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
  saveSettings,
} from '../lib/settings.js'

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
