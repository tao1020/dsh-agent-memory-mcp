import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const MAX_BUFFER = 2 * 1024 * 1024
const HEADER = '<relevant-memories>\n以下是当前对话召回的长期记忆，仅供背景参考；与当前任务无关时忽略，不要逐条复述：'
const FOOTER = '</relevant-memories>'

export const DEFAULTS = Object.freeze({
  enabled: true,
  command: 'mem',
  store: '',
  timeoutMs: 1500,
  limit: 5,
  maxItems: 3,
  maxChars: 1200,
  maxQueryChars: 2000,
  minScore: 1,
  dedupeTtlMs: 15 * 60 * 1000,
  skipSubagents: true,
  deprioritizeEvents: true,
  relativeTime: true,
  tailMessages: 8,
  sourceKind: 'plugin:agent-memory',
})

function intInRange(value, fallback, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(n)))
}

function numberAtLeast(value, fallback, min) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, n)
}

export function normalizeConfig(raw = {}) {
  const config = raw !== null && typeof raw === 'object' ? raw : {}
  return {
    enabled: config.enabled !== false,
    command: typeof config.command === 'string' && config.command.trim() !== ''
      ? config.command
      : DEFAULTS.command,
    store: typeof config.store === 'string' ? config.store.trim() : DEFAULTS.store,
    timeoutMs: intInRange(config.timeoutMs, DEFAULTS.timeoutMs, 200, 10_000),
    limit: intInRange(config.limit, DEFAULTS.limit, 1, 10),
    maxItems: intInRange(config.maxItems, DEFAULTS.maxItems, 1, 5),
    maxChars: intInRange(config.maxChars, DEFAULTS.maxChars, 200, 4000),
    maxQueryChars: intInRange(config.maxQueryChars, DEFAULTS.maxQueryChars, 200, 8000),
    minScore: numberAtLeast(config.minScore, DEFAULTS.minScore, 0),
    dedupeTtlMs: intInRange(config.dedupeTtlMs, DEFAULTS.dedupeTtlMs, 0, 24 * 60 * 60 * 1000),
    skipSubagents: config.skipSubagents !== false,
    deprioritizeEvents: config.deprioritizeEvents !== false,
    relativeTime: config.relativeTime !== false,
    tailMessages: intInRange(config.tailMessages, DEFAULTS.tailMessages, 2, 20),
    sourceKind: typeof config.sourceKind === 'string' && config.sourceKind.trim() !== ''
      ? config.sourceKind
      : DEFAULTS.sourceKind,
  }
}

export function extractText(message) {
  const content = message?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((part) => part?.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join('\n')
}

function isUserMessage(message) {
  return message?.role === 'user' && message?.source?.kind === 'user'
}

export function hasNewUserMessage(messages) {
  return Array.isArray(messages) && messages.some(isUserMessage)
}

function uniqueMessages(messages) {
  const seen = new Set()
  const result = []
  for (const message of messages) {
    if (message === null || typeof message !== 'object') continue
    if (typeof message.id === 'string') {
      if (seen.has(message.id)) continue
      seen.add(message.id)
    }
    result.push(message)
  }
  return result
}

export function buildQuery(payload, decision, options = DEFAULTS) {
  const base = Array.isArray(payload?.messages) ? payload.messages : []
  const current = Array.isArray(decision?.messages) ? decision.messages : []
  const messages = uniqueMessages([...base, ...current])
    .filter((message) => {
      const source = message?.source
      return source?.kind !== options.sourceKind
    })
    .slice(-options.tailMessages)
  const text = messages.map(extractText).join(' ').replace(/\s+/g, ' ').trim()
  if (text === '') return ''
  return text.length > options.maxQueryChars
    ? text.slice(-options.maxQueryChars)
    : text
}

function normalizeLine(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

function truncate(value, maxChars) {
  if (value.length <= maxChars) return value
  if (maxChars <= 1) return '…'.slice(0, maxChars)
  return `${value.slice(0, maxChars - 1)}…`
}

/**
 * Return a new array with `type === 'event'` hits moved to the end.
 * Order inside each group is preserved (V8 Array#sort is stable).
 * Never mutates `hits`.
 */
export function sortHits(hits, options = DEFAULTS) {
  if (!Array.isArray(hits)) return []
  const sorted = hits.slice()
  if (options?.deprioritizeEvents === false) return sorted
  return sorted.sort((a, b) => {
    const aEvent = a?.type === 'event' ? 1 : 0
    const bEvent = b?.type === 'event' ? 1 : 0
    return aEvent - bEvent
  })
}

/**
 * Render an ISO timestamp as Chinese relative time. Returns '' for invalid
 * or missing input. Future timestamps are reported as "刚刚".
 */
export function formatAge(isoString, nowMs = Date.now()) {
  if (typeof isoString !== 'string' || isoString.trim() === '') return ''
  const updated = Date.parse(isoString)
  const reference = Number(nowMs)
  if (!Number.isFinite(updated) || !Number.isFinite(reference)) return ''

  const elapsed = reference - updated
  if (elapsed < 60_000) return '刚刚'
  const minutes = Math.floor(elapsed / 60_000)
  if (minutes < 60) return `${minutes} 分钟前`
  const hours = Math.floor(elapsed / 3_600_000)
  if (hours < 24) return `${hours} 小时前`
  const days = Math.floor(elapsed / 86_400_000)
  if (days < 30) return `${days} 天前`
  if (days < 365) return `${Math.floor(days / 30)} 个月前`
  return `${Math.floor(days / 365)} 年前`
}

function pruneSeen(seen, now, ttl) {
  if (ttl <= 0 || seen.size === 0) return
  const cutoff = now - ttl
  for (const [id, ts] of seen) {
    if (ts < cutoff) seen.delete(id)
  }
}

/**
 * Convert agent-memory recall hits into one budgeted block.
 * Pure function: no I/O, no mutation of `seen` (the caller records accepted ids).
 */
export function formatHits(rawHits, options = DEFAULTS, seen = new Map(), now = Date.now()) {
  const hits = sortHits(Array.isArray(rawHits) ? rawHits : rawHits?.hits, options)
  if (hits.length === 0) return undefined

  const lines = []
  const ids = []
  const names = new Set()
  let fallback = null

  for (const hit of hits) {
    if (lines.length >= options.maxItems) break
    if (hit === null || typeof hit !== 'object') continue
    if (hit.status !== undefined && hit.status !== 'active') continue
    const score = Number(hit.score)
    if (Number.isFinite(score) && score < options.minScore) continue

    const name = normalizeLine(hit.name || hit.path || `hit-${ids.length + 1}`)
    if (name === '' || names.has(name)) continue
    if (seen.has(name)) continue

    const abstract = normalizeLine(hit.abstract || hit.content)
    if (abstract === '') continue

    const type = normalizeLine(hit.type) || 'memory'
    const age = type === 'event' || options.relativeTime === false
      ? ''
      : formatAge(hit.updated, now)
    const line = age === '' ? `- [${type}] ${abstract}` : `- [${type} · ${age}] ${abstract}`
    const candidate = lines.length === 0 ? line : `${lines.join('\n')}\n${line}`
    const total = HEADER.length + 1 + candidate.length + 1 + FOOTER.length

    if (total > options.maxChars) {
      // A single oversized abstract must not block shorter hits behind it:
      // skip this candidate and keep looking. If nothing fits at all, fall
      // back to a truncated version of the first candidate that overflowed.
      if (lines.length === 0 && fallback === null) {
        const room = options.maxChars - HEADER.length - 2 - FOOTER.length
        if (room >= 8) fallback = { line: truncate(line, room), id: name }
      }
      continue
    }

    lines.push(line)
    ids.push(name)
    names.add(name)
    if (lines.length >= options.maxItems) break
  }

  if (lines.length === 0 && fallback !== null) {
    lines.push(fallback.line)
    ids.push(fallback.id)
  }

  if (lines.length === 0) return undefined
  return {
    text: `${HEADER}\n${lines.join('\n')}\n${FOOTER}`,
    ids,
  }
}

export async function recallWithCli(query, options = DEFAULTS) {
  const env = { ...process.env }
  if (options.store !== '') env.AGENT_MEMORY_STORE = options.store

  const { stdout } = await execFileAsync(
    options.command,
    ['recall', query, '--json', '--limit', String(options.limit)],
    {
      encoding: 'utf8',
      env,
      timeout: options.timeoutMs,
      killSignal: 'SIGKILL',
      maxBuffer: MAX_BUFFER,
      windowsHide: true,
    },
  )

  const parsed = JSON.parse(String(stdout).trim() || '{}')
  return Array.isArray(parsed) ? parsed : parsed.hits ?? []
}

export function createRecallHandler(options, deps = {}) {
  const recall = typeof deps.recall === 'function'
    ? deps.recall
    : (query) => recallWithCli(query, options)
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now()
  const uuid = typeof deps.uuid === 'function' ? deps.uuid : randomUUID
  const seenByAgent = new Map()
  const inFlight = new Set()

  return async function onPreStep(payload, next) {
    const decision = await next()
    try {
      if (!options.enabled || decision?.kind !== 'enter') return decision
      if (payload?.signal?.aborted) return decision
      if (options.skipSubagents && payload?.agent?.session?.header?.parentSession) return decision
      if (!hasNewUserMessage(decision.messages)) return decision

      const query = buildQuery(payload, decision, options)
      if (query === '') return decision

      const agentId = String(payload?.agent?.session?.id ?? payload?.agent?.id ?? 'unknown')
      if (inFlight.has(agentId)) return decision
      inFlight.add(agentId)
      let hits
      try {
        hits = await recall(query)
      } catch {
        return decision
      } finally {
        inFlight.delete(agentId)
      }

      const seen = seenByAgent.get(agentId) ?? new Map()
      seenByAgent.set(agentId, seen)
      const timestamp = now()
      pruneSeen(seen, timestamp, options.dedupeTtlMs)

      const formatted = formatHits(hits, options, seen, timestamp)
      if (formatted === undefined) return decision

      for (const id of formatted.ids) seen.set(id, timestamp)
      const injection = {
        id: uuid(),
        role: 'user',
        content: [{ type: 'text', text: formatted.text }],
        source: { kind: options.sourceKind, form: 'recall' },
      }

      return { ...decision, messages: [injection, ...decision.messages] }
    } catch {
      // Recall is best-effort: a broken index, a missing binary, or a malformed
      // store must never stop the user's turn.
      return decision
    }
  }
}
