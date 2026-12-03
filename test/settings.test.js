import assert from 'node:assert/strict'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  DEFAULT_SETTINGS,
  buildStatus,
  loadSettings,
  normalizeSettings,
  publicSettings,
  saveOpencodeKey,
  saveSettings,
} from '../lib/settings.js'

test('settings round-trip keeps secrets out of the public payload', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'agent-memory-settings-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const defaults = { enabled: true, command: '/bin/true', store: path.join(home, 'store') }
    const { settings } = await loadSettings(defaults)
    await saveSettings({ ...settings, maxItems: 4, modelProvider: 'dsh-opencode-go' })
    await saveOpencodeKey('sk-test-value')

    const loaded = await loadSettings(defaults)
    assert.equal(loaded.settings.maxItems, 4)
    assert.equal(loaded.settings.modelProvider, 'dsh-opencode-go')
    assert.equal(loaded.opencodeKeySet, true)
    assert.equal(loaded.settings.opencodeKey, 'sk-test-value')
    assert.equal(publicSettings(loaded.settings, loaded.opencodeKeySet).opencodeKey, undefined)

    const info = await stat(path.join(home, 'agent-memory', 'secrets.json'))
    assert.equal(info.mode & 0o777, 0o600)

    const status = await buildStatus(loaded.settings, { provider: 'p', model: 'm' })
    assert.equal(status.command, '/bin/true')
    assert.equal(status.model.model, 'm')
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    await rm(home, { recursive: true, force: true })
  }
})

test('normalizeSettings can clear the model override', () => {
  const cleared = normalizeSettings({ modelProvider: '', modelModel: '' }, {
    ...DEFAULT_SETTINGS,
    modelProvider: 'dsh-opencode-go',
    modelModel: 'deepseek-v4.1-flash',
  })
  assert.equal(cleared.modelProvider, '')
  assert.equal(cleared.modelModel, '')
})

test('normalizeSettings clamps numbers and rejects unsafe docs URLs', () => {
  const value = normalizeSettings({
    maxItems: 99,
    maxChars: 1,
    timeoutMs: 5,
    docsUrl: 'javascript:alert(1)',
    modelProvider: '  dsh-opencode-go  ',
  }, { enabled: true, command: 'mem', store: '/tmp/store' })
  assert.equal(value.maxItems, 5)
  assert.equal(value.maxChars, 200)
  assert.equal(value.timeoutMs, 200)
  assert.match(value.docsUrl, /^https:\/\//)
  assert.equal(value.modelProvider, 'dsh-opencode-go')
})
