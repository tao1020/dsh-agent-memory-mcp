// The kernel logs successful lookups. Never use tool output or other plugins'
// injected messages as search text. Pattern filtering is not a secret scanner.
export function cleanQuery(text) {
  return text
    .replace(/<relevant-memories>[\s\S]*?(?:<\/relevant-memories>|$)/gi, ' ')
    .replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/g, ' ')
    .replace(/-----BEGIN [^-\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-\n]*PRIVATE KEY-----|$)/gi, ' ')
    .replace(/\b[a-z][\w+.-]*:\/\/[^\s/@]+:[^\s/]*@\S*/gi, ' ')
    .replace(/--(?:password|token|api[-_]key|secret)(?:\s+|=)[^\n]*/gi, ' ')
    .replace(/\b(?:authorization|cookie|(?:[\w-]+_)?(?:api[ _-]?key|secret_access_key|access_key_id|token|password|secret))['"]?\s*[:=][^\n]*/gi, ' ')
    .replace(/\b(?:bearer\s+\S+|(?:sk-|gh[pousr]_|github_pat_)[\w-]{8,})/gi, ' ')
    .replace(/[\s\0]+/g, ' ').trim()
}

export function extractText(message) {
  const content = message?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.filter(part => part?.type === 'text' && typeof part.text === 'string')
    .map(part => part.text).join('\n')
}

export function isUserMessage(message) {
  return message?.role === 'user' && message?.source?.kind === 'user'
}

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })
const filler = /^(这个|那个|什么|怎么|如何|一下|就是|之前|以前|可以|只要|帮我|很多|哪些|需要|the|and|how|what|with|this|that|for|can|you|please)$/i

export function topicTerms(query) {
  const terms = new Map()
  for (const term of query.match(/[a-z][a-z0-9]*(?:[._-][a-z0-9]+)+|[a-z]{3,}/gi) ?? []) {
    if (terms.size >= 12) break
    if (!filler.test(term) && term.length < 48) terms.set(term, 4)
  }
  let previous = ''
  for (const { segment } of segmenter.segment(query)) {
    if (terms.size >= 40) break
    if (!/^\p{Script=Han}{2,}$/u.test(segment) || filler.test(segment)) {
      previous = ''
      continue
    }
    terms.set(segment, 1)
    if (previous) terms.set(previous + segment, 3)
    previous = segment
  }
  return terms
}

export function userInput(decision) {
  const current = Array.isArray(decision?.messages) ? decision.messages.filter(isUserMessage) : []
  return { current, question: cleanQuery(current.map(extractText).join('\n')) }
}

export function composeQuery(payload, decision, options, topics, now, input = userInput(decision)) {
  const { current, question } = input
  if (!question || /^(?:好[的吧]?|行|收到|谢谢|ok|thanks)[!！。.,，\s]*$/i.test(question)) return ''
  const { maxQueryChars, tailMessages } = options
  const session = payload?.agent?.session ?? payload?.agent
  const remember = topics && session && typeof session === 'object'
  const priorTopic = remember && topics.get(session)
  const followUp = /^(?:(?:帮我|查一下|看看|优化一下)\s*){0,2}(?:这[个些里次]|那[个些里]|继续|刚才|上面|之前|再帮|它|怎么改|what about\b|and\b)/i.test(question)
  const fresh = priorTopic && priorTopic.store === options.store && now - priorTopic.at < 900_000
  // DSH normally passes only the claimed inbox. Keep a short-lived topic,
  // not a transcript. Never chain a previous augmented query into the next.
  if (remember && (!followUp || !fresh)) {
    const terms = [...topicTerms(question.slice(0, 320))].filter(([, weight]) => weight !== 3)
    const text = terms.slice(0, 12).map(([term]) => term).join(' ').slice(0, 160)
    topics.set(session, { store: options.store, at: now, text })
  }
  // Keep both the subject at the start and the final request after a long paste.
  if (question.length > maxQueryChars) {
    const prefix = Math.floor(maxQueryChars / 2)
    return `${question.slice(0, prefix)} ${question.slice(prefix + 1 - maxQueryChars)}`.toWellFormed()
  }
  const room = Math.min(160, maxQueryChars - question.length - 1)
  if (!followUp || room < 1) return question
  if (fresh && priorTopic.text) return `${priorTopic.text.slice(0, room)} ${question}`.toWellFormed()
  // Live turns may only reuse scoped terms, never unscoped history.
  if (topics || !Array.isArray(payload?.messages)) return question
  const ids = new Set(current.map(m => m.id).filter(Boolean))
  for (const msg of payload.messages.slice(-tailMessages).reverse()) {
    if (!isUserMessage(msg) || current.includes(msg) || ids.has(msg.id)) continue
    const prior = cleanQuery(extractText(msg))
    if (!prior || prior === question) continue
    return `${prior.slice(0, room)} ${question}`.toWellFormed()
  }
  return question
}
