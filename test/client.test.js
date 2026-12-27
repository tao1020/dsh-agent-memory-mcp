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

function loadModule(sandbox = {}, hooks = {}) {
  let registration
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useCallback: () => () => {},
    useEffect: () => {},
    useMemo: () => ({}),
    useRef: () => ({ current: null }),
    useState: () => [null, () => {}],
    ...hooks,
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

// Exercise the registered Panel's callbacks with isolated hook storage and a
// manual clock. No DOM, real timers, network or Host settings are involved.
async function panel(rpc, document) {
  const slots = []
  const effects = []
  let cursor, tick
  const module = await loadModule({
    setInterval(fn, ms) { assert.equal(ms, 20000); tick = fn; return 1 },
    clearInterval() { tick = null },
    setTimeout() { return 1 }, clearTimeout() {}, URL, AbortController, document,
  }, {
    useId: () => 'fixture-panel',
    useCallback: (fn) => fn,
    useRef(value) { return slots[cursor++] ??= { current: value } },
    useEffect(fn) { effects.push(fn) },
    useState(value) {
      const i = cursor++
      if (!(i in slots)) slots[i] = value
      return [slots[i], (next) => { slots[i] = typeof next === 'function' ? next(slots[i]) : next }]
    },
  })
  const { view } = applyModule(module).find(({ spec }) => spec.name === 'main')
  function read() {
    cursor = 0
    effects.length = 0
    return view({ rpc })
  }
  read()
  const cleanup = effects.map((fn) => fn())
  await new Promise(setImmediate)
  return {
    read, poll: () => tick(), dispose: () => cleanup.forEach((fn) => fn?.()),
    page: () => read().children.find((node) => typeof node?.type === 'function' && (node.props.form || node.props.onReload)),
    select(label) {
      const buttons = read().children.find((node) => node?.props.className === 'am-tabs').children.flat()
      buttons.find((node) => node.children.includes(label)).props.onClick()
    },
  }
}

function snapshot(settings = {}) {
  const saved = { maxItems: 3, limit: 5, command: 'mem', store: '/store', ...settings }
  return {
    settings: saved,
    status: { command: saved.command, store: saved.store, commandExists: true, storeExists: true, model: { hasKeys: true } },
  }
}

test('polls update untouched fields, not drafts; saving one section preserves newer edits and other sections', async () => {
  let current = snapshot()
  const write = Promise.withResolvers()
  const writes = []
  const ui = await panel((method, payload) => {
    if (method === 'status') return current
    assert.equal(method, 'settings-set')
    writes.push(payload.settings)
    return write.promise
  })
  ui.select('设置')
  ui.page().props.update({ command: '/new/mem' })
  ui.select('召回')
  ui.page().props.update({ maxItems: '4' })
  current = snapshot({ limit: 8 })
  await ui.poll()
  assert.equal(ui.page().props.form.maxItems, '4')
  assert.equal(ui.page().props.form.limit, 8)
  const save = ui.page().props.onSave()
  assert.deepEqual(Object.keys(writes[0]), ['maxItems'])
  ui.page().props.update({ maxItems: '2' })
  current = snapshot({ maxItems: 4, limit: 8 })
  write.resolve(current)
  await save
  assert.equal(ui.page().props.form.maxItems, '2')
  ui.select('设置')
  assert.equal(ui.page().props.form.command, '/new/mem')
})

test('duplicate writes are ignored and a late poll cannot undo a successful save', async () => {
  const slow = Promise.withResolvers()
  const saved = snapshot({ enabled: false })
  const states = [snapshot({ enabled: true }), slow.promise, saved]
  const writes = []
  const ui = await panel((method, payload) => {
    if (method === 'status') return states.shift()
    writes.push(payload.settings)
    return saved
  })
  const poll = ui.poll()
  ui.select('召回')
  const { onSave } = ui.page().props
  await Promise.all([onSave({ enabled: false }), onSave({ enabled: false })])
  slow.resolve(snapshot({ enabled: true }))
  await poll
  assert.equal(writes.length, 1)
  assert.equal(ui.page().props.form.enabled, false)
})

test('a background page skips status scans and catches up on return without leaking a listener', async () => {
  const doc = Object.assign(new EventTarget(), { hidden: false })
  let calls = 0
  const ui = await panel(() => { calls++; return snapshot() }, doc)
  assert.equal(calls, 1)
  doc.hidden = true
  doc.dispatchEvent(new Event('visibilitychange'))
  await ui.poll()
  assert.equal(calls, 1)
  doc.hidden = false
  doc.dispatchEvent(new Event('visibilitychange'))
  await new Promise(setImmediate)
  assert.equal(calls, 2)
  ui.dispose()
  doc.dispatchEvent(new Event('visibilitychange'))
  assert.equal(calls, 2)
})

test('invalid numeric drafts stay editable, are described inline and never reach a save', async () => {
  const sent = []
  const ui = await panel((method, payload) => {
    if (method === 'settings-set') sent.push(payload.settings)
    return snapshot({ maxItems: 3, dedupeTtlMs: 60000 })
  })
  for (const [tab, key, bad, valid] of [['召回', 'maxItems', '6', '4'], ['设置', 'dedupeTtlMs', '-1', '0']]) {
    ui.select(tab)
    const before = sent.length
    for (const value of ['', '1.5', bad]) {
      ui.page().props.update({ [key]: value })
      await ui.page().props.onSave()
      assert.equal(sent.length, before)
      const input = pageElements(ui).find(node => node.type === 'input' && node.props.name === key)
      assert.equal(input.props['aria-invalid'], true)
      let focused = false
      const focusInput = { focus() { focused = true } }
      input.props.ref(focusInput)
      assert.equal(focused, true)
      const field = pageElements(ui).find(node => node.props.error)
      assert.equal(field.props.errorId, input.props['aria-describedby'])
      assert.ok(elements(field.type(field.props)).some(el => el.props.id === field.props.errorId && el.props.role === 'alert'))
    }
    ui.page().props.update({ [key]: valid })
    assert.ok(!pageElements(ui).some(node => node.props['aria-invalid']))
    await ui.page().props.onSave()
    assert.equal(Number(sent.at(-1)[key]), Number(valid))
  }
  ui.dispose()
})

test('a model draft cannot silently adopt a different saved endpoint on refresh', async () => {
  let current = snapshot({ modelBaseUrl: 'https://one.test', modelModel: 'one' })
  const writes = []
  const ui = await panel((method, payload) => {
    if (method === 'models') return { groups: [] }
    if (method === 'settings-set') writes.push(payload)
    return current
  })
  ui.select('模型')
  ui.page().props.update({ modelModel: 'new-model' })
  current = snapshot({ modelBaseUrl: 'https://two.test', modelModel: 'two' })
  await ui.poll()
  const button = label => pageElements(ui).find(node => node.children?.includes(label))
  assert.equal(button('保存模型设置').props.disabled, true)
  assert.match(pageText(ui), /模型.*变更/)
  await ui.page().props.onSave('model')
  assert.equal(writes.length, 0)
  button('撤销模型修改').props.onClick()
  assert.equal(ui.page().props.form.modelModel, 'two')
  ui.page().props.update({ modelModel: 'second-edit' })
  await ui.page().props.onSave('model')
  assert.equal(writes[0].expectedRoute.baseUrl, 'https://two.test')
  assert.equal(writes[0].expectedRoute.model, 'two')
  ui.dispose()
})

test('switching to DSH elsewhere does not hide an unfinished custom API draft', async () => {
  let current = snapshot({ modelBaseUrl: 'https://one.test', modelModel: 'old' })
  const ui = await panel(method => method === 'models' ? { groups: [] } : current)
  ui.select('模型')
  ui.page().props.update({ modelBaseUrl: 'https://draft.test' })
  current = snapshot({ dshRoute: { provider: 'provider', model: 'saved' } })
  await ui.poll()
  const draft = pageElements(ui).find(node => node.props.value === 'https://draft.test')
  assert.equal(draft?.props.readOnly, true)
  assert.ok(!draft.props.disabled)
  assert.match(pageText(ui), /provider.*saved/)
  ui.page().props.discardModel()
  assert.equal(ui.page().props.form.dshRoute.model, 'saved')
  ui.dispose()
})

test('connection failures stay near the button and are cleared on retry', async () => {
  let attempts = 0
  const retry = Promise.withResolvers()
  const ui = await panel(method => {
    if (method === 'status') return snapshot()
    if (!attempts++) throw new Error('private CLI error')
    return retry.promise
  })
  ui.select('设置')
  await ui.page().props.onConnect()
  assert.match(pageText(ui), /连接测试失败/)
  assert.doesNotMatch(pageText(ui), /private CLI error/)
  ui.select('概览')
  assert.ok(!elements(ui.read()).some(node => node.props.role === 'alert'))
  ui.select('设置')
  const task = ui.page().props.onConnect()
  assert.doesNotMatch(pageText(ui), /连接测试失败/)
  retry.resolve({ elapsedMs: 1, summary: { active: 0 } })
  await task
  assert.match(pageText(ui), /有效记忆 0 条/)
  ui.dispose()
})

test('connection test and both health modes use the saved target; changing it clears the result', async () => {
  let current = snapshot()
  const requests = []
  const ui = await panel((method, payload) => {
    if (method === 'status') return current
    requests.push({ method, ...payload })
    if (method === 'test-connection') return { elapsedMs: 7, summary: { total: 6, active: 4, invalid: 2 } }
    return { quick: payload.quick }
  })
  ui.select('设置')
  const button = () => pageElements(ui).find(node => node.children?.includes('测试连接'))
  await button().props.onClick()
  assert.match(pageText(ui), /4 条.*7 ms/)
  ui.page().props.update({ store: '/draft' })
  assert.equal(button().props.disabled, true)
  ui.select('体检')
  await ui.page().props.onReload()
  await ui.page().props.onProposals()
  assert.deepEqual(requests.map(r => r.method), ['test-connection', 'health', 'health'])
  for (const r of requests) {
    assert.equal(r.expectedStore, '/store')
    assert.equal(r.expectedCommand, 'mem')
  }
  current = snapshot({ store: '/other' })
  await ui.poll()
  ui.select('设置')
  ui.page().props.discardPaths()
  assert.doesNotMatch(pageText(ui), /4 条.*7 ms/)
  ui.dispose()
})

function elements(node) {
  if (!node || typeof node !== 'object') return []
  return [node, ...elements(node.props.right), ...node.children.flat().flatMap(elements)]
}

test('status errors offer safe retry; closing the panel cancels an outstanding RPC', async () => {
  let calls = 0, signal
  const slow = Promise.withResolvers()
  const ui = await panel((method, payload, abortSignal) => {
    assert.equal(method, 'status')
    signal = abortSignal
    if (++calls === 1) throw new Error('private diagnostic')
    return calls === 2 ? snapshot() : slow.promise
  })
  const failed = elements(ui.read())
  const message = failed.find((node) => node.props.role === 'alert')
  assert.ok(message)
  assert.doesNotMatch(JSON.stringify(failed), /private diagnostic/)
  await failed.find((node) => node.type === 'button' && node.children[0] === '重试').props.onClick()
  assert.equal(ui.page().props.form.command, 'mem')
  const poll = ui.poll()
  ui.dispose()
  assert.equal(signal.aborted, true)
  slow.resolve(snapshot({ command: 'obsolete' }))
  await poll
  assert.equal(ui.page().props.form.command, 'mem')
})

function pageElements(ui) {
  const page = ui.page()
  return elements(page.type(page.props))
}

function pageText(ui) {
  return pageElements(ui).flatMap((node) => node.children.flat()).filter((child) => typeof child === 'string').join(' ')
}

test('model picker selects a provider/model pair without custom API fields or keys', async () => {
  const route = { provider: 'codex', model: 'shared' }
  const current = snapshot({ dshRoute: null, keyCount: 0, modelModel: 'old', modelBaseUrl: 'https://example.test' })
  current.status.model.hasKeys = false
  let groups = ['deepseek', 'codex'].map(id => ({ id, name: id, models: [{ id: 'shared', name: 'Shared' }] }))
  const writes = []
  const ui = await panel((method, payload) => {
    if (method === 'models') return { groups }
    if (method === 'status') return current
    if (method === 'settings-set') {
      writes.push(payload.settings)
      current.settings.dshRoute = route
      current.status.model = { source: 'dsh', provider: 'codex', model: 'shared' }
      return current
    }
    throw new Error('unexpected call')
  })
  ui.select('模型')
  await new Promise(setImmediate)
  const find = type => pageElements(ui).find(node => node.type === type)
  const button = label => pageElements(ui).find(node => node.type === 'button' && node.children.includes(label))
  const choice = pageElements(ui).find(node => node.type === 'option' && node.children.join('').includes('codex'))
  assert.ok(choice)
  ui.page().props.update({ modelBaseUrl: 'https://unsaved.test' })
  find('select').props.onChange({ target: { value: choice.props.value } })
  assert.ok(button('测试模型').props.disabled)
  assert.equal(find('input'), undefined)
  await button('保存模型设置').props.onClick()
  assert.equal(JSON.stringify(writes), JSON.stringify([{ dshRoute: route }]))
  assert.equal(button('测试模型').props.disabled, false)
  assert.equal(find('select').props.value, choice.props.value)
  ui.select('概览')
  assert.equal(button('整理会话').props.disabled, false)
  groups = []
  ui.select('模型')
  await new Promise(setImmediate)
  assert.equal(find('select').props.value, choice.props.value)
  assert.match(pageText(ui), /不可用/)
  assert.equal(button('测试模型').props.disabled, true)
  ui.dispose()
})

test('saved session-only model stays visible but cannot test or drain', async () => {
  const dshRoute = { provider: 'loop-model-offline', model: 'loop/glm-5.4' }
  const current = snapshot({ dshRoute })
  current.status.model = { source: 'dsh', ...dshRoute, sessionOnly: true }
  const ui = await panel(method => method === 'models' ? { groups: [] } : current)
  const disabled = label => pageElements(ui).find(n => n.type === 'button' && n.children.includes(label)).props.disabled
  assert.equal(disabled('整理会话'), true)
  ui.select('模型')
  await new Promise(setImmediate)
  assert.match(pageText(ui), /仅限会话/)
  assert.match(pageText(ui), /glm-5.4/)
  assert.equal(disabled('测试模型'), true)
  ui.dispose()
})

test('a provider change on poll discards late test results and unsaved custom routes lock key edits', async () => {
  const pending = Promise.withResolvers()
  let current = snapshot({ modelBaseUrl: 'https://a.test', modelModel: 'a', keys: [{ id: 'a' }] })
  let signal
  const ui = await panel((method, payload, abort) => {
    if (method === 'models') return { groups: [] }
    if (method === 'status') return current
    signal = abort
    return pending.promise
  })
  ui.select('模型')
  const test = ui.page().props.onTestModel()
  current = snapshot({ ...current.settings, modelBaseUrl: 'https://b.test' })
  await ui.poll()
  pending.resolve({ model: 'a', text: 'OK' })
  await test
  assert.equal(signal.aborted, true)
  assert.equal(ui.page().props.testResult, '')
  ui.page().props.update({ modelBaseUrl: 'https://c.test' })
  assert.equal(pageElements(ui).find(n => n.children.includes('删除')).props.disabled, true)
  ui.dispose()
})

test('custom endpoint confirmation names only the displayed key IDs and resets on replacement', async () => {
  let current = snapshot({ modelBaseUrl: 'https://a.test', modelModel: 'old', keys: [{ id: 'first', label: 'not-in-request' }] })
  let sent
  const ui = await panel((method, payload) => {
    if (method === 'models') return { groups: [] }
    if (method === 'status') return current
    sent = payload
    throw Object.assign(new Error(), { status: 409 })
  })
  ui.select('模型')
  ui.page().props.update({ modelBaseUrl: 'https://b.test' })
  const checkbox = () => pageElements(ui).find(n => n.props.type === 'checkbox')
  checkbox().props.onChange({ target: { checked: true } })
  await ui.page().props.onSave('model')
  assert.equal(sent.confirmKeyReuse, 'https://b.test')
  assert.equal(JSON.stringify(sent.expectedKeyIds), '["first"]')
  assert.doesNotMatch(JSON.stringify(sent), /not-in-request/)
  current = snapshot({ ...current.settings, keys: [{ id: 'replacement' }] })
  await ui.poll()
  assert.equal(checkbox().props.checked, false)
  ui.dispose()
})

test('dashboard distinguishes missing, idle and historical counts without suggesting live failures', async () => {
  const data = snapshot()
  const ui = await panel(() => data)
  const stat = (name) => pageElements(ui).find((node) => node.props.label === name).props
  const track = () => pageElements(ui).find((node) => node.props.className === 'am-track')
  assert.equal(stat('活跃任务').value, '—')
  assert.equal(stat('待确认建议').value, '—')
  assert.equal(stat('索引大小').value, '—')
  assert.equal(track(), undefined)
  data.status.jobs = { active: 0, succeeded: 0, failed: 0, cancelled: 0 }
  await ui.poll()
  assert.equal(stat('活跃任务').value, 0)
  assert.equal(track(), undefined)
  data.status.jobs.failed = 5
  await ui.poll()
  assert.equal(stat('活跃任务').note, '无活跃任务')
  assert.match(pageText(ui), /失败 5/)
  assert.equal(track().children.flat().filter(Boolean).length, 1)
  data.status.jobs.active = 4
  await ui.poll()
  assert.equal(stat('活跃任务').value, 4)
  assert.equal(track().children.flat().filter(Boolean).length, 1)
  data.status.storeExists = false
  data.status.jobs.active = 0
  data.status.pending = { files: 0 }
  await ui.poll()
  assert.equal(stat('活跃任务').value, '—')
  assert.equal(stat('待确认建议').value, '—')
  assert.equal(track(), undefined)
  ui.dispose()
})

test('overview starts with named search, keeps results before workflow and discloses paths on demand', async () => {
  const queries = []
  const ui = await panel((method, payload) => {
    if (method === 'status') return snapshot()
    assert.equal(method, 'recall')
    queries.push(payload.query)
    return { count: 1, ids: ['hit'], text: 'result', elapsedMs: 5 }
  })
  const search = pageElements(ui)[0].children[0]
  assert.equal(search.type, 'search')
  const heading = elements(search).find(node => node.props.title === '搜索长期记忆')
  const labels = elements(heading.type(heading.props))
  const input = () => pageElements(ui).find(node => node.props.type === 'search').props
  assert.ok(labels.some(n => n.type === 'h3' && n.props.id === input()['aria-labelledby']))
  assert.ok(labels.some(n => n.props.id === input()['aria-describedby'] && n.children.includes(heading.props.desc)))
  input().onChange({ target: { value: '  测试  ' } })
  input().onKeyDown({ key: 'Enter', repeat: true })
  input().onKeyDown({ key: 'Enter', keyCode: 229 })
  input().onKeyDown({ key: 'Enter' })
  await new Promise(setImmediate)
  assert.deepEqual(queries, ['测试'])
  const nodes = pageElements(ui)
  const result = nodes.findIndex(n => n.type === 'pre' && n.children.includes('result'))
  assert.ok(result > 0 && result < nodes.findIndex(n => n.props.title === '会话整理'))
  const details = nodes.find(n => n.type === 'details')
  assert.equal(details.props.open, undefined)
  assert.equal(details.children[0].type, 'summary')
  assert.ok(elements(details).some(n => n.children.includes('/store')))
  ui.dispose()
})

test('overview discloses the saved model and cannot distill through an unsaved path', async () => {
  const data = snapshot({ modelModel: 'demo-model', modelBaseUrl: 'https://demo.test' })
  Object.assign(data.status.model, { source: 'plugin', model: 'demo-model' })
  const calls = []
  const ui = await panel(method => { calls.push(method); return data })
  const desc = () => pageElements(ui).find(n => n.props.title === '会话整理').props.desc
  assert.match(desc(), /demo-model/)
  assert.match(desc(), /会话内容/)
  ui.select('设置')
  ui.page().props.update({ store: '/different' })
  ui.select('概览')
  assert.match(pageText(ui), /路径尚未保存/)
  assert.equal(pageElements(ui).find(n => n.children[0] === '整理会话').props.disabled, true)
  await ui.page().props.onDistill()
  assert.deepEqual(calls, ['status'])
  ui.dispose()
})

test('search errors stay with the search, retry distinguishes filtered hits from no match', async () => {
  let first = true
  const ui = await panel(method => {
    if (method === 'status') return snapshot()
    if (first) { first = false; throw new Error('private') }
    return { count: 3, ids: [], text: 'hidden', elapsedMs: 5 }
  })
  ui.page().props.setRecallQuery('query')
  await ui.page().props.onTestRecall()
  assert.match(pageText(ui), /搜索失败/)
  ui.select('文档')
  assert.doesNotMatch(JSON.stringify(ui.read()), /搜索失败/)
  ui.select('概览')
  await ui.page().props.onTestRecall()
  assert.match(pageText(ui), /3 条候选.*召回参数/)
  assert.doesNotMatch(pageText(ui), /搜索失败|没有命中|hidden/)
  ui.dispose()
})

test('saving a path marks only its own action busy', async () => {
  const write = Promise.withResolvers()
  const ui = await panel(method => method === 'status' ? snapshot() : write.promise)
  ui.select('设置')
  ui.page().props.update({ store: '/different' })
  const saving = ui.page().props.onSave('paths')
  assert.equal(pageElements(ui).filter(n => n.children[0] === '保存中…').length, 1)
  write.resolve(snapshot({ store: '/different' }))
  await saving
  assert.match(JSON.stringify(ui.read()), /路径已保存/)
  ui.dispose()
})

test('task ring uses only completed history and omits incomplete distributions', async () => {
  const data = snapshot()
  data.status.jobs = { active: 90, succeeded: 7, failed: 2, cancelled: 1, other: 30 }
  const ui = await panel(() => data)
  const ring = () => pageElements(ui).find(n => n.props.className === 'am-track')
  assert.equal(ring().props['aria-hidden'], true)
  const segments = elements(ring()).filter(n => n.type === 'circle')
  assert.ok(segments.every(n => n.props.pathLength === 10))
  assert.deepEqual(segments.map(n => n.props.strokeDasharray), ['7 3', '2 8', '1 9'])
  assert.equal(segments[2].props.strokeDashoffset, -9)
  delete data.status.jobs.failed
  await ui.poll()
  assert.equal(ring(), undefined)
  assert.match(pageText(ui), /失败 —/)
  ui.dispose()
})

test('each setting has local, named disclosure with mouse preview, pin and Escape', async () => {
  const ui = await panel(() => snapshot())
  ui.select('召回')
  const nodes = pageElements(ui)
  const field = nodes.find((node) => node.props.label === 'CLI 超时 (ms)')
  const wrapper = field.type({ ...field.props, children: field.children[0] })
  assert.equal(wrapper.children[0].type, 'label')
  const details = wrapper.children[1]
  const [summary, explanation] = details.children
  assert.equal(details.type, 'details')
  assert.equal(details.props.open, undefined)
  assert.equal(summary.type, 'summary')
  assert.equal(summary.props['aria-label'], 'CLI 超时 (ms)说明')
  assert.match(explanation.children[0], /1500.*10000/)
  assert.equal(new Set(nodes.filter((n) => n.type === 'summary').map((n) => n.props['aria-label'])).size, 4)
  const node = { open: false, dataset: {} }
  const currentTarget = { parentElement: node }
  const leave = () => wrapper.props.onPointerLeave({ currentTarget: { querySelector: () => node.dataset.preview && node } })
  summary.props.onPointerEnter({ currentTarget, pointerType: 'touch' })
  assert.equal(node.open, false)
  summary.props.onPointerEnter({ currentTarget, pointerType: 'mouse' })
  assert.equal(node.open, true)
  leave()
  assert.equal(node.open, false)
  summary.props.onPointerEnter({ currentTarget, pointerType: 'mouse' })
  let pinned = false
  summary.props.onClick({ currentTarget, preventDefault: () => { pinned = true } })
  leave()
  assert.ok(pinned && node.open)
  summary.props.onClick({ currentTarget, preventDefault: () => assert.fail('native close suppressed') })
  details.props.onKeyDown({ currentTarget: node, key: 'Escape', stopPropagation() {} })
  assert.equal(node.open, false)
  ui.dispose()
})

test('automatic recall counters are optional; test previews track the current query only', async () => {
  const first = Promise.withResolvers()
  const queries = []
  const current = snapshot()
  const ui = await panel((method, payload) => {
    if (method === 'status') return current
    assert.equal(method, 'recall')
    assert.equal(payload.expectedStore, '/store')
    assert.equal(payload.expectedCommand, 'mem')
    queries.push(payload.query)
    return queries.length === 1 ? first.promise : { count: 0, ids: [], elapsedMs: 2, text: '' }
  })
  assert.doesNotMatch(pageText(ui), /请求 0|NaN|undefined/)
  current.recallStats = { requests: 12, injected: 4, items: 7, empty: 3, skipped: 5, failed: 2, timedOut: 1, lastMs: 17 }
  await ui.poll()
  for (const text of ['请求 12', '注入 4 次', '7 条', '无结果 3', '跳过 5', '失败 2', '其中超时 1', '17 ms']) {
    assert.ok(pageText(ui).includes(text), text)
  }
  const input = () => pageElements(ui).find((node) => node.type === 'input').props
  input().onKeyDown({ key: 'Enter' })
  ui.page().props.setRecallQuery('  first  ')
  input().onKeyDown({ key: 'Enter', nativeEvent: { isComposing: true } })
  assert.deepEqual(queries, [])
  const old = ui.page().props.onTestRecall()
  ui.page().props.setRecallQuery('second')
  await ui.page().props.onTestRecall()
  first.resolve({ count: 1, ids: ['old'], text: 'wrong preview', elapsedMs: 10 })
  await old
  assert.deepEqual(queries, ['first', 'second'])
  assert.match(pageText(ui), /没有命中/)
  assert.doesNotMatch(pageText(ui), /wrong preview/)
})

test('path drafts retain the original target across polls; discard accepts the new target only', async () => {
  let current = snapshot()
  const writes = []
  const ui = await panel((method, payload) => {
    if (method === 'status') return current
    writes.push(payload)
    throw Object.assign(new Error('conflict'), { status: 409 })
  })
  ui.select('设置')
  ui.page().props.update({ docsUrl: 'https://draft.test' })
  ui.page().props.update({ store: '/draft' })
  current = snapshot({ command: '/other/mem', store: '/other' })
  await ui.poll()
  ui.page().props.update({ store: '/draft-2' })
  await ui.page().props.onSave('paths')
  assert.equal(writes[0].expectedStore, '/store')
  assert.equal(writes[0].expectedCommand, 'mem')
  assert.equal(ui.page().props.form.store, '/draft-2')
  pageElements(ui).find(node => node.children[0] === '撤销路径修改').props.onClick()
  assert.equal(ui.page().props.form.store, '/other')
  assert.equal(ui.page().props.form.docsUrl, 'https://draft.test')
  ui.page().props.update({ command: '/new/mem' })
  await ui.page().props.onSave('paths')
  assert.equal(writes[1].expectedStore, '/other')
  assert.equal(writes[1].expectedCommand, '/other/mem')
})

test('saving a path drops cached results before the status refresh; external changes invalidate pending reads', async () => {
  const pending = Promise.withResolvers()
  const refresh = Promise.withResolvers()
  const next = snapshot({ store: '/next' })
  let current = snapshot(), slow = false
  const ui = await panel((method) => {
    if (method === 'status') return current
    if (method === 'settings-set') return { settings: next.settings }
    if (slow) return pending.promise
    return { count: 1, ids: ['one'], elapsedMs: 1, text: 'cached' }
  })
  ui.page().props.setRecallQuery('query')
  await ui.page().props.onTestRecall()
  assert.match(pageText(ui), /cached/)
  ui.select('体检')
  await ui.page().props.onReload()
  assert.ok(ui.page().props.health)
  ui.select('设置')
  ui.page().props.update({ store: '/next' })
  current = refresh.promise
  await ui.page().props.onSave('paths')
  ui.select('体检')
  assert.equal(ui.page().props.health, null)
  ui.select('概览')
  assert.equal(ui.page().props.recallResult, null)
  assert.equal(ui.page().props.recallQuery, '')
  assert.ok(pageElements(ui).find((node) => node.children[0] === '整理会话').props.disabled)
  refresh.resolve(next)
  await new Promise(setImmediate)
  slow = true
  ui.page().props.setRecallQuery('new query')
  const recall = ui.page().props.onTestRecall()
  ui.select('体检')
  const health = ui.page().props.onReload()
  current = snapshot({ store: '/next', command: '/other/mem' })
  await ui.poll()
  pending.resolve({ count: 1, ids: ['late'], elapsedMs: 1, text: 'late' })
  await Promise.all([recall, health])
  assert.equal(ui.page().props.health, null)
  ui.select('概览')
  assert.equal(ui.page().props.recallResult, null)
  assert.equal(ui.page().props.recallQuery, '')
})

test('distill is bound to the displayed target, requires a Key and asks for refresh on conflict', async () => {
  let current = snapshot()
  current.status.model.hasKeys = false
  const writes = []
  const ui = await panel((method, payload) => {
    if (method === 'status') return current
    writes.push({ method, ...payload })
    throw Object.assign(new Error('private detail'), { status: 409 })
  })
  const button = () => pageElements(ui).find((node) => node.children[0] === '整理会话')
  assert.ok(button().props.disabled)
  assert.match(pageText(ui), /模型.*添加.*Key/)
  await ui.page().props.onDistill()
  assert.equal(writes.length, 0)
  current = snapshot({ store: '/new', command: '/bin/mem' })
  await ui.poll()
  assert.match(pageText(ui), /整理目标.*\/new/)
  assert.equal(button().props.disabled, false)
  await button().props.onClick()
  assert.deepEqual(writes, [{ method: 'distill', max: 3, expectedStore: '/new', expectedCommand: '/bin/mem', expectedRoute: undefined }])
  assert.match(JSON.stringify(ui.read()), /409.*刷新.*确认/)
})

test('distill feedback stays beside the target, clears on retry and never follows a store change', async () => {
  let current = snapshot()
  let calls = 0
  const ui = await panel((method) => {
    if (method === 'status') return current
    if (++calls === 1) throw new Error('untrusted')
    return { count: 2, elapsedMs: 23 }
  })
  await ui.page().props.onDistill()
  assert.equal(ui.page().props.feedback.props.role, 'alert')
  await ui.page().props.onDistill()
  await ui.poll()
  assert.equal(ui.page().props.feedback.props.role, 'status')
  assert.match(pageText(ui), /已处理 2 个任务/)
  current = snapshot({ store: '/other' })
  await ui.poll()
  assert.equal(ui.page().props.feedback, null)
  ui.dispose()
})

test('recall switches have distinct names, report checked state and lock while saving', async () => {
  const save = Promise.withResolvers()
  const ui = await panel((method) => method === 'status' ? snapshot({ enabled: true }) : save.promise)
  ui.select('召回')
  const switches = () => pageElements(ui).filter((node) => node.props.onChange && typeof node.type === 'function')
    .map((node) => node.type(node.props).props)
  const controls = switches()
  assert.equal(controls.length, 4)
  assert.equal(new Set(controls.map((control) => control['aria-label'])).size, 4)
  assert.equal(controls[0].role, 'switch')
  assert.equal(controls[0]['aria-checked'], true)
  const writing = controls[0].onClick()
  assert.ok(switches().every((control) => control.disabled))
  save.resolve(snapshot({ enabled: false }))
  await writing
  assert.ok(switches().every((control) => !control.disabled))
})

test('quick health and proposal generation are separate, explicit requests', async () => {
  const modes = []
  const ui = await panel((method, payload) => {
    if (method === 'status') return snapshot()
    modes.push(payload.quick)
    return { quick: payload.quick, inspect: payload.quick ? null : { total: 5, invalid: 0 } }
  })
  ui.select('体检')
  await ui.page().props.onReload()
  assert.deepEqual(modes, [true])
  assert.match(pageElements(ui).find(({ props }) => props.label === '失效记忆').props.note, /计算提案/)
  await ui.page().props.onProposals()
  assert.deepEqual(modes, [true, false])
})

test('health reports index duplicates and recall explains the timeout limits and access records', async () => {
  let inspect = { total: 18, invalid: 2, duplicates: 3 }
  const ui = await panel((method) => method === 'status' ? snapshot() : { inspect })
  assert.ok(pageElements(ui).some(({ props }) => /访问记录/.test(props.desc)))
  ui.select('召回')
  assert.ok(pageElements(ui).some(({ props }) => /1500.*10000/.test(props.hint)))
  ui.select('体检')
  const note = async () => {
    await ui.page().props.onReload()
    return pageElements(ui).find(({ props }) => props.label === '失效记忆').props.note
  }
  assert.equal(await note(), '索引 18 条 · 同名额外文件 3 份')
  assert.ok(pageElements(ui).some(({ props }) => /只读 SQLite.*proposals.*dream-status/.test(props.desc)))
  inspect = { total: 0, invalid: 0 }
  assert.equal(await note(), '索引 0 条 · 同名额外文件 0 份')
  inspect = null
  assert.equal(await note(), '索引不可读')
})
