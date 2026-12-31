/**
 * Pure memory engine: token accounting, heat/lifecycle, layered snapshot
 * selection and rendering. No filesystem or DSH access lives here.
 */
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { KIND_LABELS } from './config.js'

const CJK_PATTERN = /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/
const LATIN_PATTERN = /[A-Za-z0-9]/

/** Conservative token estimate: CJK 1 char = 1 token, Latin/digits 4 chars = 1. */
export function estimateTokens(text) {
  if (!text) return 0
  let cjk = 0
  let latin = 0
  let other = 0
  for (const ch of String(text)) {
    if (CJK_PATTERN.test(ch)) cjk += 1
    else if (LATIN_PATTERN.test(ch)) latin += 1
    else other += 1
  }
  return Math.ceil(cjk + latin / 4 + other / 4)
}

/** Lexical tokens: lowercased Latin/digit runs plus CJK bigrams. Keeps repeats for TF. */
export function tokenList(text) {
  const out = []
  if (!text) return out
  const lower = String(text).toLowerCase()
  const words = lower.match(/[a-z0-9]{2,}/g)
  if (words) out.push(...words)
  const runs = lower.match(/[\u3400-\u9fff\uf900-\ufaff]+/g)
  if (runs) {
    for (const run of runs) {
      if (run.length === 1) out.push(run)
      for (let i = 0; i + 1 < run.length; i += 1) out.push(run.slice(i, i + 2))
    }
  }
  return out
}

export function tokenize(text) {
  return new Set(tokenList(text))
}

export function lexicalSimilarity(a, b) {
  const left = tokenize(a)
  const right = tokenize(b)
  if (left.size === 0 || right.size === 0) return 0
  let inter = 0
  for (const token of left) if (right.has(token)) inter += 1
  const union = left.size + right.size - inter
  return union > 0 ? inter / union : 0
}

export function normalizeWhitespace(text) {
  return String(text ?? '').replace(/\r\n/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}

export function clip(text, max) {
  const value = String(text ?? '').trim()
  if (!max || value.length <= max) return value
  return `${value.slice(0, Math.max(0, max - 1)).trimEnd()}…`
}

export function normalizeWorkspacePath(input) {
  if (typeof input !== 'string' || !input.trim()) return ''
  let resolved
  try {
    resolved = path.resolve(input.trim())
  } catch {
    return ''
  }
  resolved = resolved.replace(/[\\/]+$/g, '')
  if (/^[A-Za-z]:$/.test(resolved)) resolved += path.sep
  return resolved
}

/** Stable comparison key for a workspace path (Windows paths are case-insensitive). */
export function workspaceKey(input) {
  const normalized = normalizeWorkspacePath(input)
  return normalized ? normalized.toLowerCase() : ''
}

/** Normalize a path for comparisons, resolving slash direction on the current platform. */
function comparablePath(input) {
  return normalizeWorkspacePath(input).replace(/\//g, '\\').toLowerCase()
}

/** True when `cwd` is the workspace root or anything inside it. */
export function isPathWithin(cwd, root) {
  const child = comparablePath(cwd)
  const parent = comparablePath(root).replace(/\\+$/g, '')
  if (!child || !parent) return false
  return child === parent || child.startsWith(`${parent}\\`)
}

export function isExcludedWorkspace(cwd, excludeWorkspaces) {
  if (!Array.isArray(excludeWorkspaces) || excludeWorkspaces.length === 0) return false
  for (const root of excludeWorkspaces) {
    if (isPathWithin(cwd, root)) return true
  }
  return false
}

export function newRecordId(prefix = 'dm') {
  return `${prefix}-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`
}

export function dayKey(timestamp) {
  const date = new Date(timestamp)
  if (!Number.isFinite(date.getTime())) return ''
  return date.toISOString().slice(0, 10)
}

export function isoNow(now = Date.now()) {
  return new Date(now).toISOString()
}

export function confidenceOf(record) {
  if (!record || record.confidence !== 'inferred') return 1
  const strength = typeof record.strength === 'number' ? record.strength : 0.4
  return Math.min(0.85, 0.4 + 0.45 * Math.max(0, Math.min(1, strength)))
}

/**
 * heat = 0.50 * recency(last used / updated, 14d half-life)
 *      + 0.30 * usage (saturates at 6 recalls)
 *      + 0.20 * confidence (confirmed = 1, inferred = 0.55)
 */
export function computeHeat(record, now, heatConfig) {
  const weights = heatConfig.weights
  const last = Date.parse(record.lastUsedAt || record.updatedAt || record.createdAt)
  const days = Number.isFinite(last) ? Math.max(0, (now - last) / 86400000) : heatConfig.recencyHalfLifeDays * 4
  const recency = Math.pow(2, -days / heatConfig.recencyHalfLifeDays)
  const usage = Math.min(1, Math.max(0, Number(record.useCount) || 0) / heatConfig.usageSaturation)
  const confidence = confidenceOf(record)
  const heat = weights.recency * recency + weights.usage * usage + weights.confidence * confidence
  return {
    heat: Math.max(0, Math.min(1, heat)),
    recency,
    usage,
    confidence,
    daysSinceUse: days,
  }
}

function lastActivityOf(record) {
  const at = Date.parse(record.lastUsedAt || record.updatedAt || record.createdAt)
  return Number.isFinite(at) ? at : 0
}

/**
 * Lazy lifecycle pass. Pinned stays pinned; recall-only stays cold; ordinary
 * cards cool after `coldAfterDays` of inactivity and low heat. A cold card
 * warms again as soon as it is recalled/confirmed. Capacity overflows demote
 * the least useful hot cards instead of deleting them.
 */
export function runLifecycle(store, config, now) {
  const changes = []
  const records = store.list().filter((record) => record && record.status === 'valid')
  for (const record of records) {
    const computed = computeHeat(record, now, config.heat)
    record.heat = Number(computed.heat.toFixed(4))
    record.heatAt = isoNow(now)
    if (record.pinned) {
      record.tier = 'pinned'
      continue
    }
    if (record.recallOnly) {
      if (record.tier !== 'cold') {
        changes.push({ id: record.id, from: record.tier, to: 'cold', reason: 'recall_only' })
      }
      record.tier = 'cold'
      continue
    }
    if (record.tier === 'cold' && computed.daysSinceUse <= 7 && (Number(record.useCount) || 0) > 0) {
      record.tier = 'hot'
      changes.push({ id: record.id, from: 'cold', to: 'hot', reason: 'recent_use' })
      continue
    }
    if (
      computed.daysSinceUse >= config.lifecycle.coldAfterDays &&
      computed.heat < config.lifecycle.coldHeatBelow &&
      record.tier !== 'cold'
    ) {
      changes.push({
        id: record.id,
        from: record.tier,
        to: 'cold',
        reason: computed.heat < config.lifecycle.coldHeatBelow ? 'low_heat' : 'inactive',
      })
      record.tier = 'cold'
    }
  }

  const hotPool = records.filter((record) => !record.pinned && !record.recallOnly && record.tier !== 'cold')
  if (hotPool.length > config.selection.maxHotPool) {
    hotPool.sort((a, b) => (a.heat ?? 0) - (b.heat ?? 0) || (a.id < b.id ? -1 : 1))
    for (const record of hotPool.slice(0, hotPool.length - config.selection.maxHotPool)) {
      record.tier = 'cold'
      changes.push({ id: record.id, from: 'hot', to: 'cold', reason: 'capacity_eviction' })
    }
  }
  store.state.lastLifecycleAt = now
  return { changes, hotPoolSize: hotPool.length, at: isoNow(now) }
}

export function recordKindLabel(record) {
  return KIND_LABELS[record.kind] || record.kind || '笔记'
}

/** One compact model-facing line for a memory card. */
export function renderRecordLine(record, maxContent = 1800) {
  const title = clip(record.title || '未命名记忆', 120)
  const content = clip(record.content || '', maxContent)
  const body = content && content !== title ? `：${content}` : ''
  const meta = [recordKindLabel(record)]
  const tags = Array.isArray(record.tags) ? record.tags.slice(0, 4) : []
  if (tags.length > 0) meta.push(tags.map((tag) => `#${tag}`).join(' '))
  const paths = Array.isArray(record.paths) ? record.paths.slice(0, 2) : []
  if (paths.length > 0) meta.push(`路径 ${paths.join('、')}`)
  if (record.confidence === 'inferred') meta.push('推断')
  if (record.origin === 'auto') meta.push('自动')
  if (record.origin === 'reflection') meta.push('反思')
  return `- [${record.id}] ${record.scope === 'global' ? '全局' : '项目'}·${meta.join('｜')}｜${title}${body}`
}

/** Lines describing the current workspace for the injected profile. */
export function workspaceProfileLines(workspace) {
  if (!workspace || !workspace.path) {
    return ['- 未绑定工作区：本轮只加载全局偏好与全局活跃记忆。']
  }
  const lines = []
  const title = workspace.title && workspace.title !== path.basename(workspace.path)
    ? `（${workspace.title}）`
    : ''
  lines.push(`- 路径：${workspace.path}${title}`)
  const detected = workspace.detected || {}
  const bits = []
  if (detected.packageName) bits.push(`工程 ${detected.packageName}${detected.version ? `@${detected.version}` : ''}`)
  if (detected.packageManager) bits.push(`包管理 ${detected.packageManager}`)
  if (Array.isArray(detected.scripts) && detected.scripts.length > 0) {
    bits.push(`脚本 ${detected.scripts.slice(0, 10).join('/')}`)
  }
  if (Array.isArray(detected.stacks) && detected.stacks.length > 0) bits.push(`栈 ${detected.stacks.slice(0, 6).join('+')}`)
  if (detected.gitBranch) bits.push(`分支 ${detected.gitBranch}`)
  if (bits.length > 0) lines.push(`- ${bits.join('｜')}`)
  if (workspace.mixedHint) lines.push(`- 注意：${workspace.mixedHint}`)
  return lines
}

function recordSortForPinned(a, b) {
  return lastActivityOf(b) - lastActivityOf(a) || (a.id < b.id ? -1 : 1)
}

function recordSortForActive(a, b) {
  const sa = a.origin === 'auto' ? 0 : 1
  const sb = b.origin === 'auto' ? 0 : 1
  if (sa !== sb) return sb - sa
  const ha = typeof a.heat === 'number' ? a.heat : 0
  const hb = typeof b.heat === 'number' ? b.heat : 0
  return hb - ha || lastActivityOf(b) - lastActivityOf(a) || (a.id < b.id ? -1 : 1)
}

function pickPinned(records, budget, maxItems, now, overflow) {
  const items = []
  let used = 0
  for (const record of records) {
    if (items.length >= maxItems) {
      overflow.push(record.id)
      continue
    }
    const line = renderRecordLine(record)
    const cost = estimateTokens(line) + 8
    if (used + cost > budget) {
      // A long card must not vanish because its full body exceeds the layer
      // budget: retry with the title + a compact excerpt before declaring overflow.
      const shortLine = renderRecordLine(record, 90)
      const shortCost = estimateTokens(shortLine) + 8
      if (items.length < maxItems && used + shortCost <= budget) {
        used += shortCost
        items.push({ id: record.id, line: shortLine, kind: record.kind, tier: 'pinned', record, compacted: true })
        continue
      }
      overflow.push(record.id)
      continue
    }
    used += cost
    items.push({ id: record.id, line, kind: record.kind, tier: 'pinned', record })
  }
  return { items, used, overflow }
}

/**
 * Build the per-turn snapshot for one workspace.
 * Four independent budgets: global preferences / project pinned / active
 * (including workspace profile) / on-demand recall.
 */
export function buildSnapshot({ records, workspace, config, now = Date.now(), ring = null, resonance = {} }) {
  const valid = records.filter((record) => record && record.status === 'valid')
  const key = workspace && workspace.key ? workspace.key : ''
  const budgets = config.budgets
  const selection = config.selection

  const globalPinnedPool = valid
    .filter((record) => record.pinned && record.scope === 'global')
    .sort(recordSortForPinned)
  const projectPinnedPool = key
    ? valid.filter((record) => record.pinned && record.scope === 'workspace' && record.workspaceKey === key).sort(recordSortForPinned)
    : []

  const globalOverflow = []
  const projectOverflow = []
  const globalPinned = pickPinned(globalPinnedPool, budgets.globalPinned, selection.maxGlobalPinned, now, globalOverflow)
  const projectPinned = pickPinned(projectPinnedPool, budgets.workspacePinned, selection.maxWorkspacePinned, now, projectOverflow)
  let ringItem = null
  if (ring && ring.summary && ring.workspaceKey === key) {
    const line = `- [经验年轮 v${ring.version}] ${ring.summary}（可靠度 ${Number(ring.reliability ?? 0.5).toFixed(2)}）`
    const cost = estimateTokens(line) + 8
    if (projectPinned.used + cost <= budgets.workspacePinned) {
      projectPinned.used += cost
      ringItem = { version: ring.version, line, builtAt: ring.builtAt || null, reliability: ring.reliability ?? null, sourceIds: ring.sourceIds || [] }
    }
  }

  const profileLines = workspaceProfileLines(workspace)
  const activeBudget = budgets.active
  let activeUsed = estimateTokens(profileLines.join('\n'))
  const active = []
  const perKind = new Map()
  let autoCount = 0
  const activeHardCap = selection.maxActiveProject + selection.maxActiveGlobal + 2

  const addActive = (record) => {
    if (active.length >= activeHardCap) return false
    if ((record.origin === 'auto' || record.origin === 'reflection') && autoCount >= selection.maxActiveAuto) return false
    const kind = record.kind || 'note'
    if ((perKind.get(kind) ?? 0) >= selection.maxPerKind) return false
    const line = renderRecordLine(record)
    const cost = estimateTokens(line) + 8
    let useLine = line
    let useCost = cost
    if (activeUsed + cost > activeBudget) {
      useLine = renderRecordLine(record, 80)
      useCost = estimateTokens(useLine) + 8
      if (activeUsed + useCost > activeBudget) return false
    }
    activeUsed += useCost
    perKind.set(kind, (perKind.get(kind) ?? 0) + 1)
    if (record.origin === 'auto' || record.origin === 'reflection') autoCount += 1
    active.push({
      id: record.id,
      line: useLine,
      kind,
      tier: record.tier,
      heat: record.heat,
      topic: kind,
      record,
    })
    return true
  }

  const projectHot = key
    ? valid
        .filter(
          (record) =>
            record.scope === 'workspace' &&
            record.workspaceKey === key &&
            !record.pinned &&
            !record.recallOnly &&
            record.tier !== 'cold',
        )
        .sort(recordSortForActive)
    : []
  let projectCount = 0
  for (const record of projectHot) {
    if (projectCount >= selection.maxActiveProject) break
    if (addActive(record)) projectCount += 1
  }

  const globalHot = valid
    .filter((record) => record.scope === 'global' && !record.pinned && !record.recallOnly && record.tier !== 'cold')
    .sort(recordSortForActive)
  let globalCount = 0
  for (const record of globalHot) {
    if (globalCount >= selection.maxActiveGlobal) break
    if (addActive(record)) globalCount += 1
  }

  // Hermes-inspired resonance preloading: cards repeatedly recalled together
  // form a weak bond. Once a bonded partner is already in this snapshot, bring
  // in up to two related hot cards if budget allows. This is an association
  // hint only; bonds never promote cold, pinned-removed or recall-only cards.
  try {
    const selectedIds = new Set([
      ...globalPinned.items.map((item) => item.id),
      ...projectPinned.items.map((item) => item.id),
      ...active.map((item) => item.id),
    ])
    const partnerScore = new Map()
    for (const [pair, bond] of Object.entries(resonance || {})) {
      if (!bond || (Number(bond.strength) || 0) < 2) continue
      const [a, b] = String(pair).split('|')
      if (!a || !b) continue
      if (selectedIds.has(a) && !selectedIds.has(b)) partnerScore.set(b, Math.max(partnerScore.get(b) || 0, bond.strength))
      if (selectedIds.has(b) && !selectedIds.has(a)) partnerScore.set(a, Math.max(partnerScore.get(a) || 0, bond.strength))
    }
    if (partnerScore.size > 0) {
      const candidates = [...partnerScore.entries()]
        .map(([id, score]) => ({ record: valid.find((record) => record.id === id), score }))
        .filter(({ record, score }) => {
          if (!record || score < 2) return false
          if (record.pinned || record.recallOnly || record.tier === 'cold') return false
          if (record.scope === 'global') return true
          return Boolean(key) && record.workspaceKey === key
        })
        .sort((a, b) => b.score - a.score || (a.record.id < b.record.id ? -1 : 1))
      let partners = 0
      for (const { record } of candidates) {
        if (partners >= 2) break
        if (addActive(record)) {
          partners += 1
          selectedIds.add(record.id)
        }
      }
    }
  } catch {
    // Resonance is an optional association hint; never fail snapshot assembly.
  }

  const snapshot = {
    now,
    workspace: workspace
      ? {
          key: workspace.key || '',
          path: workspace.path || '',
          title: workspace.title || '',
          detected: workspace.detected || {},
          mixedHint: workspace.mixedHint || '',
        }
      : null,
    profileLines,
    continuity: {
      current_state: workspace && workspace.mixedHint ? workspace.mixedHint : '',
    },
    globalPinned: globalPinned.items,
    projectPinned: projectPinned.items,
    ring: ringItem,
    active,
    tokens: {
      mode: 'estimated',
      globalPinned: globalPinned.used,
      projectPinned: projectPinned.used,
      active: activeUsed,
      ring: ringItem ? estimateTokens(ringItem.line) + 8 : 0,
      profile: estimateTokens(profileLines.join('\n')),
      budgets: {
        globalPinned: budgets.globalPinned,
        workspacePinned: budgets.workspacePinned,
        active: activeBudget,
        recall: budgets.recall,
        snapshot:
          budgets.globalPinned + budgets.workspacePinned + budgets.active + budgets.recall,
      },
    },
    overflow: {
      globalPinned: globalOverflow,
      projectPinned: projectOverflow,
      globalPinnedTotal: globalPinnedPool.length,
      projectPinnedTotal: projectPinnedPool.length,
    },
  }
  return snapshot
}

export function isRecallLive(recall, now, config) {
  return Boolean(
    recall &&
      Array.isArray(recall.items) &&
      recall.items.length > 0 &&
      typeof recall.at === 'number' &&
      now - recall.at <= config.recall.permitMs,
  )
}

/** Render the model-facing memory snapshot. Cold archive text never appears here. */
export function renderSnapshotText(snapshot, recall, now, config) {
  const tokens = snapshot.tokens
  const b = tokens.budgets
  const lines = []
  lines.push(
    `【研发记忆快照】估算预算 ${b.snapshot} tokens（estimated）：全局偏好 ${b.globalPinned} / 项目要点 ${b.workspacePinned} / 活跃（含工作区档案）${b.active} / 召回 ${b.recall}，互不借用。`,
  )
  lines.push(`■ 工作区档案（计入活跃预算 ${tokens.active}/${b.active}）`)
  lines.push(...snapshot.profileLines)

  lines.push(`■ 全局偏好（固定，${tokens.globalPinned}/${b.globalPinned} tokens）`)
  if (snapshot.globalPinned.length === 0) lines.push('（空）')
  else lines.push(...snapshot.globalPinned.map((item) => item.line))
  if (snapshot.overflow.globalPinned.length > 0) {
    lines.push(
      `⚠ 全局固定项超限未注入：${snapshot.overflow.globalPinned.join('、')}（共 ${snapshot.overflow.globalPinnedTotal} 条）。请合并、取消固定或调高预算，不要静默忽略。`,
    )
  }

  lines.push(`■ 项目要点与经验年轮（固定，${tokens.projectPinned}/${b.workspacePinned} tokens）`)
  if (snapshot.projectPinned.length === 0 && !snapshot.ring) lines.push('（空）')
  else {
    lines.push(...snapshot.projectPinned.map((item) => item.line))
    if (snapshot.ring) lines.push(snapshot.ring.line)
  }
  if (snapshot.overflow.projectPinned.length > 0) {
    lines.push(
      `⚠ 项目固定项超限未注入：${snapshot.overflow.projectPinned.join('、')}（共 ${snapshot.overflow.projectPinnedTotal} 条）。请合并、取消固定或调高预算。`,
    )
  }

  lines.push(`■ 活跃记忆（工作区优先，${tokens.active}/${b.active} tokens）/ 按热度与类型配额选取，不是配额填充`)
  if (snapshot.active.length === 0) lines.push('（空）')
  else lines.push(...snapshot.active.map((item) => item.line))

  const live = isRecallLive(recall, now, config) ? recall : null
  if (live) {
    lines.push(
      `■ 本线索召回（状态 ${live.status}，线索「${clip(live.cue, 80)}」，${live.items.length} 条，${live.tokens}/${b.recall} tokens）`,
    )
    lines.push(...live.items.map((item) => item.line))
  } else {
    lines.push(`■ 本线索召回（${b.recall} tokens 上限）`)
    lines.push('（本轮无召回。只有用户给出具体线索或需要旧决策/旧报错时调用 devmem_recall。）')
  }
  return lines.join('\n')
}

/** Short public shape for tools and HTTP responses. */
export function publicRecord(record) {
  return {
    id: record.id,
    title: record.title,
    content: record.content,
    kind: record.kind,
    kindLabel: recordKindLabel(record),
    scope: record.scope,
    workspace: record.workspace || null,
    workspaceKey: record.workspaceKey || null,
    tags: Array.isArray(record.tags) ? record.tags : [],
    paths: Array.isArray(record.paths) ? record.paths : [],
    evidence: record.evidence || '',
    confidence: record.confidence || 'inferred',
    confirmedBy: record.confirmedBy || null,
    pinned: record.pinned === true,
    recallOnly: record.recallOnly === true,
    tier: record.tier,
    status: record.status,
    supersedes: record.supersedes || null,
    supersededBy: record.supersededBy || null,
    conflictWith: record.conflictWith || null,
    relatedIds: Array.isArray(record.relatedIds) ? record.relatedIds : [],
    revision: Number(record.revision) || 0,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    lastUsedAt: record.lastUsedAt || null,
    useCount: record.useCount || 0,
    heat: typeof record.heat === 'number' ? record.heat : null,
    heatAt: record.heatAt || null,
    origin: record.origin || 'tool',
    strength: typeof record.strength === 'number' ? record.strength : null,
    supportCount: record.supportCount || 1,
    lastVerifiedAt: record.lastVerifiedAt || null,
    evidenceList: Array.isArray(record.evidenceList) ? record.evidenceList.slice(-8) : [],
    auto: record.origin === 'auto',
    sourceSessionId: record.sourceSessionId || null,
    sourceCwd: record.sourceCwd || null,
    sourceRefs: Array.isArray(record.sourceRefs) ? record.sourceRefs : [],
  }
}

export function recordCounts(records) {
  const counts = {
    total: 0,
    valid: 0,
    pinned: 0,
    hot: 0,
    cold: 0,
    recallOnly: 0,
    candidates: 0,
    superseded: 0,
    global: 0,
    workspace: 0,
    auto: 0,
    reflection: 0,
  }
  for (const record of records) {
    counts.total += 1
    if (record.status === 'superseded') counts.superseded += 1
    if (record.status === 'candidate') counts.candidates += 1
    if (record.status !== 'valid') continue
    counts.valid += 1
    if (record.pinned) counts.pinned += 1
    else if (record.tier === 'cold') counts.cold += 1
    else counts.hot += 1
    if (record.recallOnly) counts.recallOnly += 1
    if (record.scope === 'global') counts.global += 1
    else counts.workspace += 1
    if (record.origin === 'auto') counts.auto += 1
    if (record.origin === 'reflection') counts.reflection += 1
  }
  return counts
}
