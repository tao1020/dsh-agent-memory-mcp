import { call, callAsync, createRecallState, unwrap } from './native.js'
import { composeQuery, composition, segments, isUserMessage, userInput } from './query.js'
export { extractText } from './query.js'

export const DEFAULTS = Object.freeze(call('recall.defaults'))
// The host settings object also contains unrelated fields. Only send recall options.
function project(options) {
  return Object.fromEntries(Object.keys(DEFAULTS).map(k => {
    const value = options?.[k]
    return [k, typeof value === 'number' && !Number.isFinite(value) ? undefined : value]
  }))
}
export const normalizeConfig = raw => call('recall.normalize', project(raw))
export const hasNewUserMessage = messages => Array.isArray(messages) && messages.some(isUserMessage)
export const buildQuery = (payload, decision, options = DEFAULTS) => composeQuery(payload, decision, project(options))
export const formatAge = (iso, now = Date.now()) => Number.isFinite(Number(now)) ? call('recall.age', { iso, now: Number(now) }) : ''

export function sortHits(hits, options = DEFAULTS) {
  if (!Array.isArray(hits)) return []
  return call('recall.sort', { hits: hits.map(hit => ({ type: hit?.type })), options: project(options) }).map(i => hits[i])
}

export function formatHits(hits, options = DEFAULTS, seen = new Map(), now = Date.now(), query = '') {
  return call('recall.format', { hits, options: project(options), seen: [...seen.keys()], now, query, segments: segments(query.toLowerCase()) }) ?? undefined
}

export async function recallWithCli(query, options = DEFAULTS, signal) {
  return unwrap(await callAsync('recall.lookup', { query, options: project(options) }, signal))
}

export function previewRecall(query, options, signal) {
  return callAsync('recall.preview', { query, options: project(options), segments: segments(query.toLowerCase()) }, signal)
}

// Bound even a custom provider that ignores cancellation. Always detach the
// parent listener so it cannot retain the query after the request is done.
async function lookup(recall, query, snapshot, parent) {
  const controller = new AbortController()
  const cancel = () => controller.abort()
  const timer = setTimeout(() => controller.abort(new DOMException('Recall timeout', 'TimeoutError')), snapshot.timeoutMs)
  const stopped = new Promise((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true })
  })
  parent?.addEventListener?.('abort', cancel, { once: true })
  try {
    return await Promise.race([recall(query, snapshot, controller.signal), stopped])
  } finally {
    clearTimeout(timer)
    parent?.removeEventListener?.('abort', cancel)
  }
}

export function createRecallHandler(options, deps = {}) {
  const recall = deps.recall ?? recallWithCli
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now()
  const state = createRecallState()
  const stats = state.call('stats')
  const topics = new WeakMap()
  const sessions = new WeakMap()
  let nextSession = 0

  async function onPreStep(payload, next) {
    const decision = await next()
    let signal = payload?.signal
    let plan
    try {
      if (deps.lifecycle) signal = signal ? AbortSignal.any([deps.lifecycle, signal]) : deps.lifecycle
      if (!options.enabled || decision?.kind !== 'enter' || signal?.aborted || !hasNewUserMessage(decision.messages)) return decision
      const positioned = Number.isSafeInteger(payload?.turn) && Number.isSafeInteger(payload?.step)
      if (positioned && !Array.isArray(payload.messages)) return decision
      const session = payload?.agent?.session
      const header = session?.header
      const input = userInput(decision, positioned ? payload.messages : undefined)
      const snapshot = project(options)
      plan = state.call('begin', {
        ...composition(payload, snapshot, topics, now(), input), ids: input.current.map(m => m.id),
        agent: session?.id ?? payload?.agent?.id ?? 'unknown', sessionId: session?.id,
        header: { origin: header?.origin, depth: header?.delegationDepth, parent: !!header?.parentSession },
      })
      if (!plan) return decision
      Object.assign(stats, state.call('stats'))
      if (plan.topic) topics.set(session ?? payload.agent, plan.topic)
      snapshot.timeoutMs = plan.timeoutMs
      const hits = await lookup(recall, plan.query, snapshot, signal)
      if (session && typeof session === 'object' && !sessions.has(session)) sessions.set(session, ++nextSession)
      const injection = state.call('finish', {
        id: plan.id, query: plan.query, segments: segments(plan.query.toLowerCase()), hits,
        options: project(options), session: sessions.get(session), now: now(), aborted: !!signal?.aborted,
        uuid: typeof deps.uuid === 'function' ? deps.uuid() : undefined,
      })
      return injection ? { ...decision, messages: [injection, ...decision.messages] } : decision
    } catch (error) {
      // A failed lookup must never block the user's turn or retain its slot.
      state.call('finish', { id: plan?.id, now: now(), failed: true, aborted: !!signal?.aborted,
        name: error?.name, code: error?.code, killed: error?.killed, signal: error?.signal })
      return decision
    } finally {
      Object.assign(stats, state.call('stats'))
    }
  }
  onPreStep.stats = stats
  onPreStep.onSessionEvent = (session, event) => {
    if (!sessions.has(session)) return
    const data = event?.data
    state.call('event', { session: sessions.get(session), type: event?.type, seq: event?.seq, op: event?.surfaceOp?.op,
      id: data?.id, kind: data?.source?.kind, sourceId: data?.source?.compactionId,
      compactionId: data?.compactionId, shadowedSeqs: data?.shadowedSeqs })
  }
  return onPreStep
}
