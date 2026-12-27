const credential = /\b(?:authorization|cookie|(?:[\w-]{1,64}[_-])?(?:api[ _-]?key|secret_access_key|access_key_id|(?:access|refresh|id)?token|password|(?:client)?secret))['"]?\s*[:=]\s*(.*)$/i

// Remove common folded assignments and indented block scalars. Do not let a
// multiline credential consume the next unrelated, unindented question.
function stripAssignments(text) {
  const lines = text.replace(/\r\n?|\u2028|\u2029/g, '\n')
    .replace(/\\[ \t]*\n[ \t]*/g, ' ') // Join shell continuations before inspecting a credential.
    .replace(/\n(?=[^\S\n]*[:=])/g, ' ').split('\n')
  const output = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const match = credential.exec(line)
    if (!match) { output.push(line); continue }
    output.push(line.slice(0, match.index))
    const indent = line.length - line.trimStart().length
    const block = /^[|>][1-9+-]{0,2}\s*(?:#.*)?$/.test(match[1])
    // A scheme alone is not the credential. The value can be folded onto
    // the next line (including an unindented line in a pasted command).
    if (!block && match[1] && !/^(?:bearer|basic)\s*$/i.test(match[1])) continue
    let removed = false
    while (i + 1 < lines.length) {
      const next = lines[i + 1]
      if (!next.trim()) { i++; continue }
      const indented = next.length - next.trimStart().length > indent
      if (!indented && (block || removed)) break
      i++
      removed = true
      if (!indented) break
    }
  }
  return output.join('\n')
}

// The kernel logs successful lookups. Never use tool output or other plugins'
// injected messages as search text. Pattern filtering is not a secret scanner.
export function cleanQuery(text) {
  // A redacted inline value is not a folded assignment. Keep a marker until
  // the line scan has decided which continuation lines belong to the field.
  return stripAssignments(text
    .replace(/<relevant-memories>[\s\S]*?(?:<\/relevant-memories>|$)/gi, '\0')
    .replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/g, '\0')
    .replace(/-----BEGIN [^-\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-\n]*PRIVATE KEY-----|$)/gi, '\0'))
    // Start only once per possible scheme, not at every dotted component
    // of a long paste. Strip userinfo and signed parameters in one pass.
    .replace(/(?<![\w+.-])[\w+.-]+:\/\/\S+/g, url => {
      const visible = url.split(/[?#]/, 1)[0]
      // Pasted links can be adjacent without spaces. Check every authority.
      return /:\/\/[^/?#]*@/.test(visible) ? ' ' : visible
    })
    .replace(/\bbasic[ \t]+([a-z0-9+/]+={0,2})/gi, (match, value) =>
      value.endsWith('=') || Buffer.from(value, 'base64').includes(0x3a) ? ' ' : match)
    .replace(/(?:^|\s)(?:(?:-u|--user)(?:[ \t]+|=)|-u(?=[^\s:]+:))[^\n]*/g, ' ')
    .replace(/--(?:password|(?:(?:access|refresh|id)[-_]?)?token|api[-_]?key|(?:client[-_]?)?secret)(?:\s+|=)[^\n]*/gi, ' ')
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

export function userInput(decision, claimed) {
  // In a positioned pre-step, only use messages both claimed from the human
  // inbox and admitted by the other listeners. Never restore removed text.
  const ids = Array.isArray(claimed) ? new Set(claimed.filter(isUserMessage).map(m => m.id).filter(Boolean)) : null
  const current = Array.isArray(decision?.messages)
    ? decision.messages.filter(m => isUserMessage(m) && (!ids || ids.has(m.id))) : []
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
  const fresh = priorTopic && priorTopic.store === options.store && priorTopic.command === options.command && now - priorTopic.at < 900_000
  // DSH normally passes only the claimed inbox. Keep a short-lived topic,
  // not a transcript. Never chain a previous augmented query into the next.
  if (remember && (!followUp || !fresh)) {
    const terms = [...topicTerms(question.slice(0, 320))].filter(([, weight]) => weight !== 3)
    const hint = terms.slice(0, 12).map(([term]) => term)
    // A single identifier or a short sequence of terms may be the whole question.
    if (hint.join('') === question.replaceAll(' ', '')) hint.pop()
    const text = hint.join(' ').slice(0, 160)
    topics.set(session, { store: options.store, command: options.command, at: now, text })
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
