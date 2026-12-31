/**
 * Transcript archive: turns DSH Session events into durable, searchable
 * development conversation excerpts. Only visible user/assistant text is kept;
 * injected `<system-reminder>` context, tool results, reasoning and tool calls
 * are never archived. Obvious credentials are redacted before persistence.
 */

export const ARCHIVED_EVENT_TYPES = ['user/message', 'assistant/message']

/** Text that indicates the message is harness-injected rather than human-authored. */
export const INJECTED_MARKERS = [
  '【研发记忆快照】',
  '【研发记忆策略',
  '【陪伴记忆快照】',
  '【陪伴记忆策略',
  'Current runtime context.',
  'Time sampled while preparing',
]

// Harness notices are delivered in a user-role envelope. Newer DSH versions
// mark them with a non-"user" source kind (schedule/subagent-settled/…), but
// older archives and some job notices may lack that marker. Match the stable
// text prefixes as a second line of defence so they never become "user"
// preferences or clutter archive recall.
const SYNTHETIC_USER_PATTERNS = [
  /^\[SCHEDULE (?:REMINDER BATCH|CHANGE)\]/i,
  /^\[GOAL (?:ROUND|UPDATE|NOTICE)\]/i,
  /^This is a scheduled message from the user\b/i,
  /^The user changed the (?:approval|permission|sandbox|model|profile|preset)\b/i,
  /^background job [A-Za-z0-9_-]+ \(/i,
  /^Background subagent /i,
  /^Subagent .+ (?:finished|failed|completed)\b/i,
]

/** True for harness-injected user-role notices that are not human speech. */
export function isSyntheticUserText(text) {
  const value = String(text ?? '').trimStart()
  if (!value) return false
  return SYNTHETIC_USER_PATTERNS.some((pattern) => pattern.test(value))
}

const REDACTION_RULES = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED PRIVATE KEY]'],
  [/\b(?:sk|pk|rk)-(?:ant-)?[A-Za-z0-9_-]{12,}\b/g, '[REDACTED_KEY]'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, '[REDACTED_TOKEN]'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, '[REDACTED_TOKEN]'],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, '[REDACTED_TOKEN]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[REDACTED_KEY]'],
  [/\bAIza[0-9A-Za-z_-]{30,}\b/g, '[REDACTED_KEY]'],
  [/(Bearer)\s+[A-Za-z0-9._~+\/-]{10,}=*/gi, '$1 [REDACTED]'],
  [
    /((?:api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|client[_-]?secret|secret|password|passwd|authorization)\s*["']?\s*[:=]\s*["']?)([^\s"'`,;]{6,})/gi,
    '$1[REDACTED]',
  ],
]

export function redactSecrets(text) {
  let value = String(text ?? '')
  let redacted = false
  for (const [pattern, replacement] of REDACTION_RULES) {
    pattern.lastIndex = 0
    const next = value.replace(pattern, replacement)
    if (next !== value) redacted = true
    value = next
  }
  return { text: value, redacted }
}

/** Remove synthetic harness blocks that wrap genuine user text. */
export function stripInjectedBlocks(text) {
  let value = String(text ?? '')
  // Runtime context, environment facts and injected memory snapshots live in
  // <system-reminder> blocks. A real user message can share the same text block
  // with them, so remove only the reminders instead of discarding the message.
  value = value.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, '\n')
  value = value.replace(/<system-reminder>[\s\S]*$/i, '\n')
  // Defensive: if an older harness inlined the snapshot without a reminder,
  // drop a leading memory snapshot block up to its trailing recall hint.
  value = value.replace(/^【(?:研发|陪伴)记忆快照】[\s\S]*?(?:本轮无召回[^\n]*|（本轮无召回[^\n]*)\n?/m, '')
  return value.replace(/\n{3,}/g, '\n\n').trim()
}

export function looksLikeInjectedContext(text) {
  if (typeof text !== 'string' || text.length === 0) return false
  const head = text.slice(0, 500)
  if (/^\s*<system-reminder>/i.test(head)) return true
  return INJECTED_MARKERS.some((marker) => head.includes(marker))
}

/** Track turn/step while folding events, so each archived row has coordinates. */
export function advanceCursor(cursor, event) {
  const data = event && event.data && typeof event.data === 'object' ? event.data : {}
  if (event && event.type === 'turn/start' && typeof data.turn === 'number') {
    cursor.turn = data.turn
    cursor.step = null
  } else if (event && event.type === 'step/start') {
    if (typeof data.turn === 'number') cursor.turn = data.turn
    if (typeof data.step === 'number') cursor.step = data.step
  }
  return cursor
}

function blocksOf(message) {
  if (!message || typeof message !== 'object') return []
  for (const key of ['content', 'blocks', 'parts']) {
    if (Array.isArray(message[key])) return message[key]
  }
  return []
}

/** Visible text blocks only; reasoning/tool-call blocks are ignored. */
export function messageText(message) {
  const parts = []
  for (const block of blocksOf(message)) {
    if (block && block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
      parts.push(block.text)
    }
  }
  return parts.join('\n').trim()
}

/**
 * Convert one committed event into an archive row, or null when the event is
 * not a visible transcript turn (or contains only injected context).
 * `options.maxChars` caps stored text; `options.now` is injectable for tests.
 */
export function deriveTurnEntry(event, session, cursor, options = {}) {
  if (!event || typeof event !== 'object') return null
  if (!ARCHIVED_EVENT_TYPES.includes(event.type)) return null
  const data = event.data && typeof event.data === 'object' ? event.data : {}

  let message = null
  try {
    if (session && typeof session.deriveEventMessage === 'function') message = session.deriveEventMessage(event)
  } catch {
    message = null
  }
  if (!message) message = data.message ?? data

  const raw = messageText(message)
  if (!raw) return null

  const isUser = event.type === 'user/message'
  const sourceKind = message && message.source && typeof message.source === 'object'
    ? message.source.kind
    : data && data.source && typeof data.source === 'object'
      ? data.source.kind
      : undefined
  // A user-role message can be synthetic (goal rounds, skill invocations,
  // system-prompt context). Only human-authored user messages may become
  // "confirmed" user statements or feed preferences/decisions.
  if (isUser && typeof sourceKind === 'string' && sourceKind !== 'user') return null
  if (isUser && isSyntheticUserText(raw)) return null
  let text = isUser ? stripInjectedBlocks(raw) : raw
  if (!text) return null
  if (looksLikeInjectedContext(text)) return null

  const seq = Number(event.seq)
  if (!Number.isFinite(seq)) return null
  const maxChars = Number.isFinite(options.maxChars) && options.maxChars > 0 ? options.maxChars : 8000
  const redacted = redactSecrets(text)
  text = redacted.text
  // Redact before truncating: cutting through a PEM block or token first would
  // leave its prefix unredacted and unrecognisable to the patterns.
  if (text.length > maxChars) text = `${text.slice(0, maxChars - 1).trimEnd()}…`

  const cwd = session && session.header && typeof session.header.cwd === 'string' ? session.header.cwd : null
  const at = new Date(typeof event.time === 'number' ? event.time : options.now ?? Date.now()).toISOString()
  const entry = {
    kind: 'turn',
    session_id: session && session.id !== undefined ? String(session.id) : null,
    seq,
    at,
    turn: typeof data.turn === 'number' ? data.turn : cursor && typeof cursor.turn === 'number' ? cursor.turn : null,
    step: typeof data.step === 'number' ? data.step : cursor && typeof cursor.step === 'number' ? cursor.step : null,
    speaker: isUser ? 'user' : 'assistant',
    text,
    redacted: redacted.redacted,
    cwd: cwd || null,
    workspace_key: cwd ? cwd.replace(/[\\/]+$/g, '').toLowerCase() : null,
    origin: session && session.header ? session.header.origin || 'user' : 'user',
    interrupted: data.interrupted === true,
    memory_id: null,
  }
  return entry
}
