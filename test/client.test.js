import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

test('client bundle registers settings, sidebar and main entries', async () => {
  let registration
  const React = {
    createElement: () => null,
    useCallback: () => () => {},
    useEffect: () => {},
    useMemo: () => ({}),
    useRef: () => ({ current: null }),
    useState: () => [null, () => {}],
  }
  const sandbox = {
    window: { __ModuleLoader__: { load: (value) => { registration = value } } },
    require: (id) => (id === 'react' ? React : {}),
  }
  vm.runInNewContext(await readFile(new URL('../client.js', import.meta.url), 'utf8'), sandbox)
  assert.equal(registration.id, '@local/agent-memory-mcp')

  const module = registration.factory((id) => (id === 'react' ? React : {}))
  assert.equal(module.inject.length, 1)
  assert.equal(module.inject[0], 'slots')

  const registrations = []
  const ctx = {
    slots: {
      inject(owner, callback) {
        assert.ok(['settings.section', 'sidebar.panellist', 'main'].includes(owner))
        callback()
      },
      register(value, view) {
        registrations.push({ spec: value, view })
      },
    },
  }
  module.apply(ctx)
  assert.equal(registrations.length, 3)
  const settings = registrations.find(({ spec }) => spec.name === 'settings.section')
  const sidebar = registrations.find(({ spec }) => spec.name === 'sidebar.panellist')
  const main = registrations.find(({ spec }) => spec.name === 'main')
  assert.equal(settings.spec.id, 'agent-memory')
  assert.equal(settings.spec.order, 5)
  assert.equal(settings.spec.label, '记忆')
  assert.equal(typeof settings.spec.inject().rpc, 'function')
  assert.equal(sidebar.spec.id, 'agent-memory')
  assert.equal(sidebar.spec.label, '记忆')
  assert.equal(typeof sidebar.view, 'function')
  assert.equal(main.spec.key, 'agent-memory')
  assert.equal(typeof main.view, 'function')
})
