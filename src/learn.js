/**
 * Self-learning helpers: conservative experience extraction from archived
 * turns, fuzzy evidence fusion, and growth-ring summaries.
 *
 * This is intentionally deterministic and local. It catches explicit, reusable
 * signals (preferences, decisions, pitfalls, runbooks, environment facts) and
 * leaves higher-level synthesis to the model through `devmem_reflect`. Auto
 * memories are marked as such and can be confirmed, corrected or deleted from
 * the UI; reflecting on them never grants them instruction authority.
 */
import { KIND_LABELS } from './config.js'
import { clip, normalizeWhitespace, tokenize } from './engine.js'

const HEDGE_PATTERN = /可能|也许|大概|似乎|不确定|猜测|应该可以|maybe|perhaps|probably|might be/i
const QUESTION_PATTERN = /[?？]\s*$|(?:吗|呢)\s*[。！!]?\s*$|^(?:为什么|怎么|如何|能不能|可不可以|what|how|why|can we|should we)\b/i
const META_PATTERN = /devmem_|研发记忆快照|研发记忆策略|陪伴记忆快照|记忆系统插件|memory system/i
/** Explicit user corrections that usually supersede an older value. */
export const CORRECTION_PATTERN = /(?:改用|改成|换成|改为|不再用|不再使用|别再?用|取消(?:使用|掉)?|更正|纠正|instead of|switch(?:ing)? to|move to|no longer use|stop using)/i

const RULES = [
  {
    kind: 'preference',
    priority: 1,
    cue: /记住(?!["“])|记一下|记下来|以后(?:都|要|不要|别|用|直接)|以后.{0,16}(?:改用|改成|换成|改为|不再用|不再使用|别再?用)|今后|从今往后|每次(?:都)?(?:要|不要|别|用)|一律|我(?:的)?(?:习惯|偏好|喜欢|不喜欢)|我(?:希望|要求)你|优先(?:使用|用)|默认(?:使用|用)|always use|never use|from now on|remember to/i,
    fromAssistant: false,
  },
  {
    kind: 'decision',
    priority: 3,
    cue: /(?:我们|我|团队|最终|已经?)决定|决定(?:用|采用|改用|选)|(?:方案|结论)(?:是|用|定为)|最终(?:用|选|决定)|就按|定了|we decided|let(?:'|’)s (?:use|go with)|going with/i,
    fromAssistant: false,
  },
  {
    kind: 'pitfall',
    priority: 4,
    cue: /根因|根本原因|原因(?:是|在于)|问题(?:出在|在于)|(?:问题|报错|错误|失败|bug|failure).{0,16}(?:原因|出在|在于)|踩坑|坑(?:是|在于)|修复方法|修复方案|解决办法|解决方式|解决方法|workaround|root cause|fixed by/i,
    fromAssistant: true,
  },
  {
    kind: 'convention',
    priority: 2,
    cue: /(?:这个项目|本项目|本仓库|代码库|项目里).{0,24}(?:(?:统一|一律)(?:使用|用|采用)?|(?:规范|约定)(?:是|为|用)?|必须(?:使用|用|采用))|(?:统一|一律)(?:使用|用|采用)/i,
    fromAssistant: false,
  },
]

/**
 * Executable command shapes only. Loose prose that merely mentions npm/node
 * (status reports, "go ahead and restart…") must never become a runbook.
 */
const COMMAND_LINE = /^(?:(?:cd|Set-Location|Push-Location)\s+[^\s&]+(?:\s*&&\s*|\s*;\s*))?(?:(?:pnpm|npm|npx|yarn)\s+(?:run\s+)?(?:install|add|remove|exec|dlx|ci|build|test|start|dev|typecheck|lint|verify|reset|create|approve|audit|init|pack|publish|preview|update|outdated|why|ls|node|tsx|tsc|vite|vitest|eslint)\b|npx\s+[A-Za-z0-9@/._-]+|node\s+(?:--[a-z-]+\s+)*[^\s]+|python3?\s+[^\s]+|pytest\b|uv\s+(?:run|sync|pip)\b|pip\s+(?:install|list|show)\b|git\s+(?:status|diff|log|add|commit|push|pull|fetch|switch|checkout|branch|stash|restore|show|rev-parse)\b|go\s+(?:test|run|build|vet|mod|get)\b|cargo\s+(?:test|run|build|check|fmt|clippy)\b|dotnet\s+(?:test|build|run|restore)\b)/i

const TECH_TAGS = [
  ['pnpm', 'pnpm'], ['npm', 'npm'], ['yarn', 'yarn'], ['node', 'node'], ['python', 'python'],
  ['pytest', 'pytest'], ['react', 'react'], ['vite', 'vite'], ['typescript', 'typescript'],
  ['dsh', 'dsh'], ['git', 'git'], ['powershell', 'powershell'], ['wsl', 'wsl'],
  ['端口', '端口'], ['测试', '测试'], ['构建', '构建'], ['部署', '部署'],
]

function cleanSentence(text) {
  return normalizeWhitespace(
    String(text ?? '')
      .replace(/^[\s>*#\-–—]+/, '')
      .replace(/^\d+[.、)]\s*/, '')
      .replace(/`+/g, '')
      .replace(/^["'“”‘’]+|["'“”‘’]+$/g, ''),
  )
}

/** Split a message into candidate statements without crossing code blocks. */
export function splitStatements(text) {
  const value = String(text ?? '')
  const statements = []
  const codeBlocks = []
  const withoutFences = value.replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, (_all, _lang, body) => {
    for (const line of String(body).split('\n')) {
      const cleaned = cleanSentence(line)
      if (cleaned.length >= 4) codeBlocks.push(cleaned)
    }
    return '\n'
  })
  const lines = withoutFences.split('\n')
  let buffer = ''
  const flush = () => {
    const cleaned = cleanSentence(buffer)
    if (cleaned) {
      for (const part of cleaned.split(/(?<=[。！？!?；;])\s*/)) {
        const piece = cleanSentence(part)
        if (piece) statements.push(piece)
      }
    }
    buffer = ''
  }
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) {
      flush()
      continue
    }
    // List items and headings are their own units.
    if (/^(?:[-*+]\s+|\d+[.、)]\s+|#{1,6}\s+)/.test(trimmed)) {
      flush()
      buffer = trimmed
    } else {
      buffer += (buffer ? ' ' : '') + trimmed
    }
    if (/[。！？!?；;]$/.test(trimmed)) flush()
  }
  flush()
  return { statements: statements.filter((s) => s.length >= 8 && s.length <= 420), codeBlocks }
}

/**
 * Parse one fenced-code line into a runnable command, dropping shell prompts,
 * inline comments and explanatory output annotations. Returns '' for prose.
 */
export function parseCommandLine(line) {
  let value = String(line ?? '').trim()
  if (!value || value.startsWith('#') || value.startsWith('//')) return ''
  value = value.replace(/^[$>]\s+/, '')
  value = value.split(/\s+(?:→|=>)\s+/)[0]
  value = value.replace(/\s+#.*$/, '')
  value = value.split(/:\s+/)[0]
  value = value.replace(/[。；;，,]+$/, '').trim()
  if (value.length < 5 || value.length > 180) return ''
  if (!COMMAND_LINE.test(value)) return ''
  // Reject obvious prose tails after the first line; commands are one line only.
  if (/[。！？!?]$/.test(value) && !/["']/.test(value)) return ''
  if (/[A-Za-z]\.$/.test(value)) return ''
  return value
}

function techTags(text) {
  const lower = String(text).toLowerCase()
  const tags = []
  for (const [needle, tag] of TECH_TAGS) {
    if (lower.includes(needle) && !tags.includes(tag)) tags.push(tag)
    if (tags.length >= 4) break
  }
  return tags
}

function deriveTitle(kind, text) {
  let cleaned = cleanSentence(text)
  let previous = ''
  while (cleaned !== previous) {
    previous = cleaned
    cleaned = cleaned.replace(
      /^(?:请|帮我|麻烦|以后都?|今后|从今往后|记住|记一下|记下来|我们|大家|这个项目|本项目|项目里|注意|我觉得|其实|另外|然后|所以|但是|不过|而且|还有)[，,：:\s]*/,
      '',
    )
  }
  cleaned = cleaned.replace(/\s+/g, ' ')
  const title = clip(cleaned, 46)
  if (kind === 'runbook') return `命令：${clip(cleaned, 44)}`
  return title || KIND_LABELS[kind] || '经验'
}

function scopeFor(kind, text) {
  if (kind !== 'preference') return 'workspace'
  const wantsProject = /这个项目|本项目|项目里|仓库|代码库|该目录|这里|this project|this repo|this repository/i.test(text)
  const explicitlyEverywhere = /全局|所有项目|任何项目|所有仓库|每个项目|every project|all projects/i.test(text)
  if (wantsProject && !explicitlyEverywhere) return 'workspace'
  return 'global'
}

/**
 * Extract conservative experience candidates from archived turns.
 * @param entries - turn archive rows (already filtered to allowed workspaces).
 * @param options - { now: number, limitPerEntry?: number, maxCandidates?: number }.
 */
export function extractExperience(entries, options = {}) {
  const now = options.now || Date.now()
  const limitPerEntry = options.limitPerEntry || 2
  const maxCandidates = options.maxCandidates || 24
  const out = []
  const seen = new Set()
  for (const entry of entries) {
    if (out.length >= maxCandidates) break
    if (!entry || entry.kind !== 'turn' || !entry.session_id || entry.seq === null || entry.seq === undefined) continue
    // Intentionally ignored turns (system speakers / instruction-like text) are
    // still fully consumed: advance the watermark so they are not re-scanned on
    // every consolidate and do not starve later turns.
    if ((entry.speaker !== 'user' && entry.speaker !== 'assistant') || META_PATTERN.test(entry.text || '')) {
      if (typeof options.onProcessed === 'function') options.onProcessed(entry)
      continue
    }
    const { statements, codeBlocks } = splitStatements(entry.text || '')
    const local = []
    const push = (kind, content, command = '') => {
      const cleaned = cleanSentence(content)
      if (cleaned.length < 10 || cleaned.length > 320) return
      if (QUESTION_PATTERN.test(cleaned)) return
      if (META_PATTERN.test(cleaned)) return
      if (kind === 'pitfall' && (/\[[^\]]+\]\(/.test(cleaned) || /记录在|完整状态|TODO|详见|参见/.test(cleaned))) return
      const key = `${kind}:${cleaned.toLowerCase().replace(/\s+/g, '')}`
      if (seen.has(key) || local.some((item) => item.key === key)) return
      const hedged = HEDGE_PATTERN.test(cleaned)
      const userSpoken = entry.speaker === 'user'
      const confidence = userSpoken && (kind === 'preference' || kind === 'decision' || kind === 'convention') ? 'confirmed' : 'inferred'
      local.push({
        key,
        kind,
        title: deriveTitle(kind, command || cleaned),
        content: command || cleaned,
        command: command || undefined,
        scope: scopeFor(kind, cleaned),
        confidence,
        autoPromote: !hedged,
        hedged,
        tags: techTags(command || cleaned),
        sourceSessionId: entry.session_id,
        sourceSeq: entry.seq,
        sourceAt: entry.at || new Date(now).toISOString(),
        sourceCwd: entry.cwd || '',
        workspaceKey: entry.workspace_key || '',
        sourceSpeaker: entry.speaker,
        sourceText: clip(cleaned, 180),
        correction: CORRECTION_PATTERN.test(cleaned),
      })
    }
    // Only fenced code blocks are eligible for runbook memory. At most one
    // executable command is taken per turn to avoid dumping whole scripts.
    const entryLimit = entry.speaker === 'assistant' ? Math.min(1, limitPerEntry) : limitPerEntry
    for (const blockLine of codeBlocks) {
      const command = parseCommandLine(blockLine)
      if (command) push('runbook', command, command)
      if (local.length >= entryLimit) break
    }
    // Sentence-level cues. Preferences/decisions come only from the user's own
    // statements; pitfalls/fixes may come from either side when explicitly
    // framed as cause or remedy. No generic "fact" scraping.
    for (const statement of statements) {
      if (local.length >= entryLimit) break
      let matched = null
      for (const rule of RULES) {
        if (rule.fromAssistant === false && entry.speaker !== 'user') continue
        if (rule.cue.test(statement)) {
          matched = rule
          break
        }
      }
      if (matched) {
        push(matched.kind, statement)
      }
    }
    let fullyProcessed = true
    for (const item of local.slice(0, entryLimit)) {
      if (out.length >= maxCandidates) {
        fullyProcessed = false
        break
      }
      seen.add(item.key)
      out.push(item)
    }
    if (!fullyProcessed) break
    // Only entries fully consumed may advance the learned watermark; a cap
    // truncation leaves the remaining entries for the next run.
    if (typeof options.onProcessed === 'function') options.onProcessed(entry)
  }
  return out
}

/** Jaccard similarity over lexical tokens, used to fuse duplicate experience. */
export function similarity(a, b) {
  const left = tokenize(a)
  const right = tokenize(b)
  if (left.size === 0 || right.size === 0) return 0
  let inter = 0
  for (const token of left) if (right.has(token)) inter += 1
  const union = left.size + right.size - inter
  return union > 0 ? inter / union : 0
}

export function normalizeEvidenceKey(text) {
  return String(text ?? '').toLowerCase().replace(/\s+/g, '').replace(/[，。；：、！？,.!?;:]/g, '').slice(0, 240)
}

/** Filler-insensitive key for fusing two auto-extracted statements. Negations are preserved. */
export function mergeKey(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/以后都?|今后|从今往后|记住|记一下|记下来|请|帮我|麻烦|这个项目|本项目|项目里|统一|全部|我们|大家|注意|其实|另外|然后|所以|但是|不过|而且|还有|的|了|吧|呀|啊|呢/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '')
}

const REFERENCE_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'this', 'that', 'these', 'those', 'use', 'using', 'used',
  'not', 'instead', 'project', 'repo', 'repository', 'code', 'file', 'files', 'switch', 'switchto',
  'move', 'moveto', 'longer', 'stop', 'stops', 'no', 'to', 'of', 'in', 'on', 'at', 'is', 'are',
  'be', 'it', 'its', 'we', 'our', 'my', 'your', 'you', 'should', 'must', 'will', 'can', 'do', 'does',
  'no', 'longer', 'an', 'a', 'by', 'as', 'or', 'if', 'then', 'than', 'all', 'any', 'only', 'new',
  'old', 'now', 'change', 'changed', 'correct', 'fix', 'fixed', 'update', 'updated',
])

/**
 * Distinctive identifiers in a memory statement (package names, ports, paths,
 * flags…) used to recognise an explicit correction such as “改用 yarn，不再用
 * pnpm”. Pure-Chinese prose has no such anchor; those corrections stay additive
 * instead of risking a wrong automatic supersede.
 */
export function correctionReferenceTokens(text) {
  const matches = String(text ?? '').match(/[A-Za-z][A-Za-z0-9_.\-\/]{1,}|(?:\d{2,5}(?::\d+)?)/g) || []
  return [...new Set(matches.map((token) => token.toLowerCase()).filter((token) => token.length >= 2 && !REFERENCE_STOPWORDS.has(token)))]
}

/**
 * Pick the most likely existing auto/reflection preference-like record that an
 * explicit user correction refers to. Manual/user-confirmed records are never
 * chosen for silent replacement (callers turn that into a review candidate).
 */
export function pickCorrectionTarget(candidate, records, { scope, workspaceKey } = {}) {
  if (!candidate || candidate.correction !== true || candidate.sourceSpeaker !== 'user') return null
  const newText = `${candidate.title || ''} ${candidate.content || ''} ${candidate.sourceText || ''}`
  let best = null
  for (const record of records || []) {
    if (!record || record.status !== 'valid' || record.recallOnly === true) continue
    if (record.scope !== scope || (record.workspaceKey || '') !== (workspaceKey || '')) continue
    if (!['preference', 'convention', 'decision'].includes(record.kind)) continue
    if (record.origin !== 'auto' && record.origin !== 'reflection') continue
    const referenceTokens = correctionReferenceTokens(`${record.title || ''} ${record.content || ''}`)
    const hits = referenceTokens.filter((token) => newText.toLowerCase().includes(token))
    if (hits.length === 0) continue
    const score =
      hits.reduce((sum, token) => sum + Math.min(token.length, 16), 0) +
      similarity(`${record.title || ''} ${record.content || ''}`, `${candidate.title || ''} ${candidate.content || ''}`) * 4
    if (!best || score > best.score) best = { record, score, hits }
  }
  return best && best.score >= 2 ? best : null
}

/**
 * Build a growth-ring digest for one workspace from its strongest project cards.
 * A ring is a compact, versioned summary — the deterministic counterpart of a
 * model reflection. Previous versions stay in ring history.
 */
export function buildGrowthRing({ workspace, records, reflections = [], previous = null, now = Date.now() }) {
  const key = workspace && workspace.key ? workspace.key : ''
  if (!key) return null
  const valid = records
    .filter(
      (record) =>
        record &&
        record.status === 'valid' &&
        record.scope === 'workspace' &&
        record.workspaceKey === key &&
        record.recallOnly !== true &&
        // One-off inferred auto lessons stay cold until confirmed or repeated;
        // they must not dominate the project digest.
        (record.confidence === 'confirmed' || record.pinned || record.tier !== 'cold'),
    )
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
      const sa = (a.heat ?? 0) + (a.strength ?? 0) * 0.25
      const sb = (b.heat ?? 0) + (b.strength ?? 0) * 0.25
      return sb - sa || (a.id < b.id ? -1 : 1)
    })
  const latestReflection = reflections
    .filter((item) => item && item.workspaceKey === key)
    .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))[0]
  if (valid.length === 0 && !latestReflection) return null
  const top = valid.slice(0, 5)
  const parts = []
  if (latestReflection && latestReflection.summary) {
    parts.push(`近期总结：${clip(latestReflection.summary, 110)}`)
  }
  if (top.length > 0) {
    const cards = top.map((record) => `${KIND_LABELS[record.kind] || record.kind}：${clip(record.title, 34)}${record.confidence === 'inferred' ? '（推断）' : ''}`)
    parts.push(`经验要点：${cards.join('；')}`)
  }
  const themeCounts = new Map()
  for (const record of top) {
    for (const tag of Array.isArray(record.tags) ? record.tags : []) {
      const value = String(tag || '').trim().replace(/^#/, '')
      if (!value) continue
      themeCounts.set(value, (themeCounts.get(value) || 0) + 1)
    }
  }
  const themes = [...themeCounts.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, 4)
    .map(([tag]) => tag)
  if (themes.length > 0) parts.push(`主题：${themes.join('/')}`)
  const summary = clip(parts.join('｜'), 360)
  const reliability = top.length > 0
    ? Number(
        (
          top.reduce((sum, record) => sum + (record.confidence === 'confirmed' ? 1 : 0.55) * 0.6 + (record.strength ?? 0.4) * 0.4, 0) /
          top.length
        ).toFixed(3),
      )
    : 0.3
  const version = (previous?.version || 0) + 1
  return {
    workspaceKey: key,
    version,
    summary,
    sourceIds: top.map((record) => record.id),
    themes,
    reliability,
    builtAt: new Date(now).toISOString(),
    keywords: [...new Set(top.flatMap((record) => [...(record.tags || []), record.kind]).filter(Boolean))].slice(0, 8),
  }
}
