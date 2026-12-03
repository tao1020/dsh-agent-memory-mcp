import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

test('client bundle registers one Memory settings section', async () => {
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

  let spec
  let component
  const ctx = {
    slots: {
      inject(owner, callback) {
        assert.equal(owner, 'settings.section')
        callback()
      },
      register(value, view) {
        spec = value
        component = view
      },
    },
  }
  module.apply(ctx)
  assert.equal(spec.name, 'settings.section')
  assert.equal(spec.id, 'agent-memory')
  assert.equal(spec.order, 200)
  assert.equal(spec.label, '记忆')
  assert.equal(typeof component, 'function')
  assert.equal(typeof spec.inject().rpc, 'function')
})
