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

function loadModule(sandbox = {}) {
  let registration
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useCallback: () => () => {},
    useEffect: () => {},
    useMemo: () => ({}),
    useRef: () => ({ current: null }),
    useState: () => [null, () => {}],
  }
  const context = {
    window: { __ModuleLoader__: { load: (value) => { registration = value } } },
    require: (id) => (id === 'react' ? React : {}),
    ...sandbox,
  }
  return Promise.resolve().then(async () => {
    vm.runInNewContext(await readFile(new URL('../client.js', import.meta.url), 'utf8'), context)
    return registration.factory((id) => (id === 'react' ? React : {}))
  })
}

function applyModule(module) {
  const registrations = []
  const ctx = {
    slots: {
      inject(owner, callback) {
        callback()
      },
      register(value, view) {
        registrations.push({ spec: value, view })
      },
    },
  }
  module.apply(ctx)
  return registrations
}

test('sidebar entry sizes its glyph from the host size prop', async () => {
  const module = await loadModule()
  const sidebar = applyModule(module).find(({ spec }) => spec.name === 'sidebar.panellist')
  assert.equal(typeof sidebar.view, 'function')

  const sized = sidebar.view({ size: 22, active: false })
  assert.equal(sized.type, 'svg')
  assert.equal(sized.props.width, 22)
  assert.equal(sized.props.height, 22)

  const fallback = sidebar.view({})
  assert.equal(fallback.props.width, 17)
  assert.equal(fallback.props.height, 17)
})

test('client bundle injects panel styles as soon as it applies', async () => {
  const head = {
    children: [],
    appendChild(node) { this.children.push(node) },
  }
  const document = {
    head,
    getElementById: () => null,
    createElement: () => ({ id: '', textContent: '' }),
  }
  const module = await loadModule({ document })
  applyModule(module)
  assert.equal(head.children.length, 1)
  assert.equal(head.children[0].id, 'agent-memory-panel-style')
  assert.ok(head.children[0].textContent.includes('.am-side-icon'))
})
