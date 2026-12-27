import { call } from './native.js'

// Never serialize DSH messages or image parts. Project metadata first, then
// read text only from messages admitted by both the inbox and the waterfall.
const meta = m => ({ id: m?.id, role: m?.role, kind: m?.source?.kind })
export const cleanQuery = text => call('recall.clean', text.toWellFormed())
export const isUserMessage = m => call('recall.human', meta(m))

export function extractText(message) {
  const content = message?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.filter(part => part?.type === 'text' && typeof part.text === 'string')
    .map(part => part.text).join('\n')
}

// Use the host's ICU dictionary for word boundaries; Rust assigns weights.
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })
export const segments = text => Array.from(segmenter.segment(text), s => s.segment.toWellFormed())
export const topicTerms = query => new Map(call('recall.terms', { query, segments: segments(query) }))

export function userInput(decision, claimed) {
  const messages = Array.isArray(decision?.messages) ? decision.messages : []
  const indices = call('recall.indices', {
    messages: messages.map(meta), claims: Array.isArray(claimed) ? claimed.map(meta) : undefined,
  })
  const current = indices.map(i => messages[i])
  const cleaned = call('recall.question', current.map(m => extractText(m).toWellFormed()))
  return { current, ...cleaned }
}

export function composition(payload, options, topics, now, { current, question, topicPrefix }) {
  const session = payload?.agent?.session ?? payload?.agent
  const remember = !!(topics && session && typeof session === 'object')
  const history = []
  if (!topics && Array.isArray(payload?.messages)) {
    const ids = new Set(current.map(m => m.id).filter(Boolean))
    for (const msg of payload.messages.slice(-options.tailMessages).reverse()) {
      if (isUserMessage(msg) && !current.includes(msg) && !ids.has(msg.id)) history.push(extractText(msg).toWellFormed())
    }
  }
  return { question, options, now, remember, live: !!topics, prior: remember ? topics.get(session) : undefined,
    history, topicPrefix, segments: remember ? segments(topicPrefix) : [] }
}

export function composeQuery(payload, decision, options, topics, now, input = userInput(decision)) {
  const plan = call('recall.compose', composition(payload, options, topics, now, input))
  if (plan.topic) topics.set(payload.agent.session ?? payload.agent, plan.topic)
  return plan.query
}
