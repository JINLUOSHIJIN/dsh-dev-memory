/**
 * Dev Memory service: the single implementation of every memory operation.
 * Agent tools, Web UI routes and tests all call these methods, so validation,
 * scope rules, recall gating and deletion semantics cannot drift between callers.
 */
import path from 'node:path'
import {
  CONFIDENCE,
  KIND_LABELS,
  MEMORY_KINDS,
  SCOPES,
  exportConfig,
} from './config.js'
import {
  buildSnapshot,
  clip,
  computeHeat,
  estimateTokens,
  isExcludedWorkspace,
  isoNow,
  newRecordId,
  normalizeWhitespace,
  normalizeWorkspacePath,
  publicRecord,
  recordCounts,
  renderRecordLine,
  renderSnapshotText,
  runLifecycle,
  tokenize,
  workspaceKey,
} from './engine.js'
import { recallCards } from './recall.js'
import { advanceCursor, deriveTurnEntry, isSyntheticUserText } from './archive.js'
import { buildGrowthRing, extractExperience, mergeKey, normalizeEvidenceKey, pickCorrectionTarget, similarity } from './learn.js'

const TITLE_MAX = 160
const CONTENT_MAX = 4000
const MAX_SUPPRESSIONS = 500
const EVIDENCE_MAX = 2000
const TAG_MAX = 30
const PATH_ITEM_MAX = 300
const MAX_TAGS = 8
const MAX_PATHS = 8
const MAX_SOURCE_REFS = 8

function ok(value) {
  return { ok: true, ...value }
}

export function fail(code, message) {
  return { ok: false, error: { code, message } }
}

function clean(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function cleanList(value, maxItems, maxLen, { stripHash = false } = {}) {
  if (!Array.isArray(value)) return []
  const out = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    let text = item.trim()
    if (stripHash) text = text.replace(/^#+/, '').trim()
    if (!text) continue
    if (text.length > maxLen) text = text.slice(0, maxLen)
    if (!out.includes(text)) out.push(text)
    if (out.length >= maxItems) break
  }
  return out
}

function normalizeTitleKey(title) {
  return String(title ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
}

function publicWorkspace(info) {
  if (!info) return null
  return {
    key: info.key || '',
    path: info.path || '',
    title: info.title || '',
    name: info.name || '',
    mixedHint: info.mixedHint || '',
    detected: info.detected || {},
    detectedAt: info.detectedAt || null,
  }
}

/**
 * @param options - {
 *   config, store, archiveIndex, workspaceDirectory,
 *   now?: () => number,
 *   getSessionQuery?: () => service | undefined,
 * }
 */
export class MemoryService {
  constructor(options) {
    this.config = options.config
    this.store = options.store
    this.archiveIndex = options.archiveIndex
    this.workspaces = options.workspaceDirectory
    this.now = options.now || (() => Date.now())
    this.getSessionQuery = options.getSessionQuery || (() => undefined)
    this.recallStates = new Map()
    this.mutationChain = Promise.resolve()
    this.lifecycleAt = 0
    this.ready = false
    this.disposed = false
  }

  async init() {
    await this.store.load()
    await this.workspaces.refreshAll(this.extraWorkspacePaths(), { refresh: true })
    this.runLifecycle(true)
    await this.store.saveState()
    this.ready = true
    return this
  }

  extraWorkspacePaths() {
    const paths = new Set()
    for (const record of this.store.list()) {
      if (record && record.scope === 'workspace' && record.workspace) paths.add(record.workspace)
    }
    return [...paths]
  }

  withMutation(task) {
    const guarded = async () => {
      if (this.disposed) return fail('disposed', '研发记忆插件正在卸载或重载，本次写入已取消。')
      return task()
    }
    const run = this.mutationChain.then(guarded, guarded)
    this.mutationChain = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  /** Stop accepting queued writes and wait for the in-flight mutation to settle. */
  dispose() {
    this.disposed = true
    return this.mutationChain.catch(() => undefined)
  }

  resolveWorkspace(cwd, { refresh = false } = {}) {
    const root = normalizeWorkspacePath(cwd)
    if (!root) return null
    return this.workspaces.getSync(root)
  }

  /** True when a session cwd is excluded from development-memory capture/injection. */
  isExcludedCwd(cwd) {
    return Boolean(cwd) && isExcludedWorkspace(cwd, this.config.archive.excludeWorkspaces)
  }

  // ---------------------------------------------------------------------------
  // Forget tombstones: a deleted/superseded value must not come back from old
  // archive turns on the next consolidation or relearn. New statements after
  // the tombstone timestamp can be learned again.
  // ---------------------------------------------------------------------------

  suppressionKey(record) {
    return mergeKey(`${record?.title || ''} ${record?.content || ''}`)
  }

  addSuppression(record, reason, at) {
    if (!record) return
    const key = this.suppressionKey(record)
    if (!key) return
    const state = this.store.state
    const list = Array.isArray(state.suppressions) ? state.suppressions : (state.suppressions = [])
    const entry = {
      key,
      contentKey: normalizeEvidenceKey(record.content || ''),
      workspaceKey: record.workspaceKey || '',
      kind: record.kind || 'note',
      at,
      reason: reason || 'forget',
    }
    const index = list.findIndex((item) => item.key === entry.key && (item.workspaceKey || '') === entry.workspaceKey)
    if (index >= 0) {
      const prior = list[index]
      list[index] = {
        ...prior,
        ...entry,
        at: String(entry.at || '') > String(prior.at || '') ? entry.at : prior.at,
        reason: entry.reason || prior.reason,
      }
    } else {
      list.push(entry)
    }
    state.suppressions = list.slice(-MAX_SUPPRESSIONS)
  }

  isSuppressedCandidate(candidate, scope, workspaceKey) {
    const list = this.store.state.suppressions
    if (!Array.isArray(list) || list.length === 0) return false
    const key = mergeKey(`${candidate.title || ''} ${candidate.content || ''}`)
    const contentKey = normalizeEvidenceKey(candidate.content || '')
    const candidateAt = Date.parse(candidate.sourceAt || candidate.at || '') || this.now()
    return list.some((item) => {
      if (!item) return false
      if ((item.workspaceKey || '') !== (workspaceKey || '')) return false
      if (item.key !== key && item.contentKey !== contentKey) return false
      const tombstoneAt = Date.parse(item.at || '') || 0
      return candidateAt <= tombstoneAt
    })
  }

  async ensureWorkspace(cwd) {
    const root = normalizeWorkspacePath(cwd)
    if (!root) return null
    return this.workspaces.ensure(root)
  }

  /** Run the throttled lifecycle pass; persistence is owned by callers. */
  runLifecycle(force = false) {
    const now = this.now()
    if (!force && now - this.lifecycleAt < 60000) return { changes: [], hotPoolSize: 0, throttled: true }
    this.lifecycleAt = now
    try {
      return runLifecycle(this.store, this.config, now)
    } catch (error) {
      return { changes: [], hotPoolSize: 0, failed: String(error?.message || error) }
    }
  }

  snapshotFor(cwd, sessionId = null, { persistLifecycle = false } = {}) {
    const now = this.now()
    if (persistLifecycle) this.runLifecycle(false)
    else this.runLifecycle(false)
    const workspace = this.resolveWorkspace(cwd)
    const ring = workspace ? this.store.state.rings?.[workspace.key] || null : null
    const snapshot = buildSnapshot({
      records: this.store.list(),
      workspace,
      config: this.config,
      now,
      ring,
      resonance: this.store.state.resonance || {},
    })
    const recall = sessionId ? this.liveRecall(sessionId, now) : null
    return {
      workspace: publicWorkspace(workspace),
      snapshot,
      ring,
      tokens: snapshot.tokens,
      text: renderSnapshotText(snapshot, recall, now, this.config),
      recall: recall ? { status: recall.status, cue: recall.cue, items: recall.items.length, tokens: recall.tokens } : null,
    }
  }

  // ---------------------------------------------------------------------------
  // Remember
  // ---------------------------------------------------------------------------

  async remember(input, context = {}) {
    return this.withMutation(() => this._remember(input, context))
  }

  async _remember(input, context) {
    const args = input && typeof input === 'object' ? input : {}
    const origin = context.origin || 'tool'
    const now = this.now()
    const at = isoNow(now)
    const sessionCwd = normalizeWorkspacePath(context.cwd || '')
    const idArg = clean(args.id)
    const evidenceArg = clean(args.evidence ?? args.source_excerpt)
    const existingById = idArg ? this.store.get(idArg) : undefined
    if (idArg && (!existingById || existingById.status === 'superseded')) {
      return fail('not_found', `没有可更新的记忆 ${idArg}。`)
    }
    if (idArg && existingById && existingById.status !== 'valid' && existingById.status !== 'candidate') {
      return fail('not_editable', `记忆 ${idArg} 当前状态为 ${existingById.status}，不能编辑；请新建一条。`)
    }
    if (sessionCwd && isExcludedWorkspace(sessionCwd, this.config.archive.excludeWorkspaces)) {
      return fail('excluded_workspace', '当前工作区已从研发记忆中排除（见 archive.excludeWorkspaces）；请到未被排除的开发会话或面板中写入。')
    }
    const seed = existingById
    const title = args.title !== undefined ? clip(normalizeWhitespace(args.title), TITLE_MAX) : seed?.title || ''
    const content = args.content !== undefined ? clip(normalizeWhitespace(args.content), CONTENT_MAX) : seed?.content || ''
    const kind = clean(args.kind) || seed?.kind || 'note'
    let scope = clean(args.scope)
    if (!SCOPES.includes(scope)) scope = seed?.scope || (sessionCwd ? 'workspace' : 'global')
    let workspace = ''
    if (scope === 'workspace') {
      if (clean(args.workspace)) workspace = normalizeWorkspacePath(args.workspace)
      else if (seed?.scope === 'workspace' && seed.workspace) workspace = normalizeWorkspacePath(seed.workspace)
      else workspace = sessionCwd
      if (!workspace) {
        return fail('missing_workspace', '工作区记忆需要当前会话的 cwd，或显式传入 workspace 路径；跨项目偏好请用 scope=global。')
      }
      if (isExcludedWorkspace(workspace, this.config.archive.excludeWorkspaces)) {
        return fail('excluded_workspace', '目标工作区已从研发记忆中排除（见 archive.excludeWorkspaces）。')
      }
    }
    const key = scope === 'workspace' ? workspaceKey(workspace) : ''
    if (!title) return fail('invalid_title', 'title 不能为空。')
    if (!content) return fail('invalid_content', 'content 不能为空。')
    if (!MEMORY_KINDS.includes(kind)) {
      return fail('invalid_kind', `kind 必须是：${MEMORY_KINDS.join(' / ')}。`)
    }
    const confidence = clean(args.confidence) || seed?.confidence || (origin === 'ui' ? 'confirmed' : 'inferred')
    if (!CONFIDENCE.includes(confidence)) {
      return fail('invalid_confidence', 'confidence 只能是 confirmed 或 inferred。')
    }
    let existing = existingById
    let deduped = false
    if (!existing) {
      const factKey = clean(args.fact_key)
      if (factKey) {
        existing = this.store
          .list()
          .find(
            (record) =>
              record.status === 'valid' &&
              record.factKey === factKey &&
              record.scope === scope &&
              (record.workspaceKey || '') === key,
          )
      }
      if (!existing) {
        const titleKey = normalizeTitleKey(title)
        existing = this.store
          .list()
          .find(
            (record) =>
              record.status === 'valid' &&
              record.titleKey === titleKey &&
              record.scope === scope &&
              (record.workspaceKey || '') === key,
          )
      }
      deduped = Boolean(existing)
    }
    if (!existing && !evidenceArg) {
      return fail(
        'missing_evidence',
        '新建记忆必须提供 evidence：用户原话、文件路径/行号、命令输出摘要或确认来源；不要把模型猜测写成无来源事实。',
      )
    }
    if (args.supersedes && clean(args.supersedes) === (existing ? existing.id : '')) {
      return fail('invalid_supersedes', 'supersedes 不能指向被更新的同一条记忆。')
    }

    const tags = args.tags !== undefined ? cleanList(args.tags, MAX_TAGS, TAG_MAX, { stripHash: true }) : Array.isArray(existing?.tags) ? [...existing.tags] : []
    const paths = args.paths !== undefined ? cleanList(args.paths, MAX_PATHS, PATH_ITEM_MAX) : Array.isArray(existing?.paths) ? [...existing.paths] : []
    const factKey = clean(args.fact_key) || existing?.factKey || null
    const conflictWith = clean(args.conflict_with) || existing?.conflictWith || null
    const initialStatus = args.status === 'candidate' || args.candidate === true ? 'candidate' : 'valid'
    const initialTier = initialStatus === 'candidate' || args.tier === 'cold' ? 'cold' : 'hot'
    const strengthArg = Number.isFinite(args.strength) ? Math.max(0, Math.min(1, args.strength)) : null
    const record = existing ?? {
      id: newRecordId(),
      owner: 'local-user',
      createdAt: at,
      updatedAt: at,
      lastUsedAt: null,
      useCount: 0,
      status: initialStatus,
      tier: initialTier,
      pinned: false,
      pinnedAt: null,
      recallOnly: false,
      supersedes: null,
      supersededBy: null,
      sourceRefs: [],
      evidenceList: [],
      supportCount: 1,
      strength: strengthArg ?? (confidence === 'confirmed' ? 0.6 : 0.4),
      lastVerifiedAt: at,
      revision: 0,
    }
    // User edits/corrections of an auto/reflection card must stick: remember
    // the old wording as a tombstone so old archive turns cannot recreate it.
    if (
      existing &&
      (origin === 'ui' || origin === 'tool') &&
      (existing.origin === 'auto' || existing.origin === 'reflection') &&
      (existing.title !== title || existing.content !== content)
    ) {
      this.addSuppression(
        { title: existing.title, content: existing.content, workspaceKey: existing.workspaceKey, kind: existing.kind },
        'edit',
        at,
      )
    }
    record.title = title
    record.titleKey = normalizeTitleKey(title)
    record.content = content
    record.kind = kind
    record.scope = scope
    record.workspace = scope === 'workspace' ? workspace : null
    record.workspaceKey = key || null
    record.tags = tags
    record.paths = paths
    record.factKey = factKey
    record.conflictWith = conflictWith
    record.evidence = evidenceArg || existing?.evidence || ''
    record.confidence = confidence
    record.origin = existing?.origin || origin
    if (record.origin === 'auto' && (args.confirm === true || origin === 'ui' || origin === 'tool')) {
      record.confirmedBy = 'user'
    }
    if (!existing) {
      record.status = initialStatus
      record.tier = initialTier
      record.strength = strengthArg ?? record.strength
      record.lastVerifiedAt = at
    } else {
      if (strengthArg !== null) record.strength = Math.max(Number(record.strength) || 0, strengthArg)
      if (record.status === 'candidate' && args.confirm === true) {
        record.status = 'valid'
        record.tier = 'hot'
        record.confidence = 'confirmed'
        record.lastVerifiedAt = at
      }
      if (confidence === 'confirmed') record.lastVerifiedAt = at
    }
    if (evidenceArg) {
      const evKey = normalizeEvidenceKey(evidenceArg)
      const list = Array.isArray(record.evidenceList) ? record.evidenceList : []
      if (!list.some((item) => normalizeEvidenceKey(item.text || '') === evKey)) {
        list.push({
          text: clip(evidenceArg, 600),
          sessionId: context.sessionId ? String(context.sessionId) : null,
          at,
          origin,
        })
      }
      record.evidenceList = list.slice(-12)
    }
    record.revision = (Number(existing?.revision) || 0) + 1
    record.updatedAt = at
    if (context.sessionId) record.sourceSessionId = String(context.sessionId)
    if (sessionCwd) record.sourceCwd = sessionCwd
    if (context.sessionId || context.cwd) {
      const seq = Number.isFinite(Number(context.sourceSeq)) ? Number(context.sourceSeq) : null
      const ref = {
        sessionId: context.sessionId ? String(context.sessionId) : null,
        seq,
        cwd: sessionCwd || null,
        at: context.sourceAt || at,
        recordedAt: at,
        origin,
        excerpt: context.excerpt ? clip(String(context.excerpt), 160) : null,
      }
      const prior = Array.isArray(record.sourceRefs) ? record.sourceRefs : []
      const sameRef = (item) =>
        item &&
        item.sessionId === ref.sessionId &&
        (seq !== null ? item.seq === seq : !item.sessionId && !item.seq && item.at === ref.at)
      record.sourceRefs = [...prior.filter((item) => !sameRef(item)), ref].slice(-MAX_SOURCE_REFS)
    }
    if (args.pinned === true) {
      record.pinned = true
      record.pinnedAt = record.pinnedAt || at
      record.tier = 'pinned'
    } else if (args.pinned === false) {
      record.pinned = false
      record.pinnedAt = null
      if (record.tier === 'pinned') record.tier = 'hot'
    }
    if (args.recall_only === true) {
      record.recallOnly = true
      record.pinned = false
      record.pinnedAt = null
      record.tier = 'cold'
    } else if (args.recall_only === false && existing) {
      record.recallOnly = false
      if (!record.pinned && record.tier === 'cold') record.tier = 'hot'
    }

    const supersedes = clean(args.supersedes)
    if (supersedes) {
      const previous = this.store.get(supersedes)
      if (!previous) return fail('not_found', `要更正的旧记忆 ${supersedes} 不存在。`)
      if (previous.id === record.id) return fail('invalid_supersedes', '不能更正自己。')
      previous.status = 'superseded'
      previous.supersededBy = record.id
      previous.supersededAt = at
      previous.tier = 'cold'
      previous.pinned = false
      previous.pinnedAt = null
      previous.updatedAt = at
      this.addSuppression(previous, 'superseded', at)
      await this.store.put(previous)
      record.supersedes = previous.id
    }

    const computed = computeHeat(record, now, this.config.heat)
    record.heat = Number(computed.heat.toFixed(4))
    record.heatAt = at
    const affectedKeys = new Set()
    if (existing && existing.workspaceKey) affectedKeys.add(existing.workspaceKey)
    if (record.workspaceKey) affectedKeys.add(record.workspaceKey)
    await this.store.put(record)
    if (existing) this.invalidateRecall(record.id)
    this.runLifecycle(true)
    if (!context.skipRing && affectedKeys.size > 0) await this.rebuildRings([...affectedKeys])
    await this.store.saveState()
    return ok({
      id: record.id,
      created: !existing,
      deduped,
      record: publicRecord(record),
      note: existing
        ? deduped
          ? '同一作用域已有相同标题/事实键，已更新原条而不是新增重复记忆。'
          : '已更新原记忆。'
        : '已写入记忆。',
    })
  }

  // ---------------------------------------------------------------------------
  // Recall
  // ---------------------------------------------------------------------------

  async recall(input, context = {}) {
    // Reads are lock-free; touch bookkeeping happens inside one mutation slot.
    const result = await this._recall(input, context)
    return result
  }

  async _recall(input, context) {
    const args = input && typeof input === 'object' ? input : {}
    const cue = normalizeWhitespace(args.cue ?? args.query ?? '')
    if (!cue) return fail('missing_cue', 'cue 不能为空；没有用户线索时不要检索。')
    this.runLifecycle(false)
    const now = this.now()
    const cwd = normalizeWorkspacePath(context.cwd || args.workspace || '')
    const key = workspaceKey(cwd)
    let scope = clean(args.scope) || 'auto'
    if (!['auto', 'all', 'global', 'workspace'].includes(scope)) scope = 'auto'
    const fromUi = context.origin === 'ui'
    // Tool recalls stay at the small per-turn cap (default 3). The panel's
    // search is an explicit exploration surface and may show a wider result set.
    const maxAllowed = Math.max(1, fromUi ? Math.max(this.config.selection.maxRecalled, 8) : this.config.selection.maxRecalled)
    const defaultLimit = fromUi ? Math.min(6, maxAllowed) : this.config.selection.maxRecalled
    const limit = Math.max(1, Math.min(maxAllowed, Number(args.limit) || defaultLimit))
    if (!fromUi && cwd && isExcludedWorkspace(cwd, this.config.archive.excludeWorkspaces)) {
      return fail('excluded_workspace', '当前工作区已从研发记忆中排除（见 archive.excludeWorkspaces）。')
    }
    if (scope === 'workspace' && !key && !fromUi) {
      return fail('missing_workspace', 'scope=workspace 需要当前会话工作区或显式 workspace；跨全部工作区请用 scope=all。')
    }
    const workspace = this.resolveWorkspace(cwd)
    if (workspace) {
      // Ensure the cached title/detection is available for snippet labels.
    }

    const cards = recallCards(this.store.list(), cue, this.config, {
      scope,
      workspaceKey: key,
      limit,
    })

    let archiveResult = null
    if (this.archiveIndex && this.config.archiveIndex.enabled) {
      try {
        await this.archiveIndex.ensureFresh(this.store)
        const archiveScope =
          args.archiveScope ||
          (scope === 'global'
            ? 'global'
            : scope === 'all'
              ? 'all'
              : scope === 'workspace'
                ? key
                  ? 'workspace'
                  : fromUi
                    ? 'all'
                    : 'workspace'
                : key
                  ? 'workspace'
                  : 'global')
        archiveResult = this.archiveIndex.search(cue, {
          limit,
          scope: archiveScope,
          workspaceKey: key,
        })
      } catch {
        archiveResult = null
      }
    }

    const budget = this.config.budgets.recall
    const merged = []
    let used = 0
    const push = (item) => {
      if (merged.length >= limit) return false
      const cost = estimateTokens(item.line) + 8
      if (used + cost > budget) return false
      used += cost
      merged.push({ ...item, cost })
      return true
    }

    const touched = []
    for (const item of cards.items) {
      let line = item.line
      if (used + estimateTokens(line) + 8 > budget) {
        // Do not drop a strong match just because its full body is long; retry
        // with a compact excerpt inside the recall budget.
        line = renderRecordLine(item.record, 80)
      }
      const added = push({
        source: 'card',
        record: item.record,
        id: item.record.id,
        line,
        strong: item.strong,
        score: item.score,
      })
      if (added) touched.push(item.record)
    }

    const archiveAccepted = Boolean(archiveResult && archiveResult.accepted)
    if (archiveAccepted) {
      for (const item of archiveResult.items) {
        const atLabel = typeof item.at === 'string' ? item.at.slice(0, 10) : '日期未知'
        const who = item.speaker === 'user' ? '用户' : item.speaker === 'assistant' ? '助手' : String(item.speaker || '记录')
        let line = `- [${item.id}] 归档·${who} ${atLabel}：${item.excerpt}`
        if (used + estimateTokens(line) + 8 > budget) {
          line = `- [${item.id}] 归档·${who} ${atLabel}：${clip(item.excerpt, 60)}`
        }
        push({
          source: 'archive',
          archive: item,
          id: item.id,
          line,
          strong: false,
          score: item.score,
        })
      }
    }

    // A-MEM-style associative expansion: after direct matches and archive
    // excerpts, follow one hop of precomputed related links if budget remains.
    const directIds = merged.filter((item) => item.source === 'card' && !item.related).map((item) => item.id)
    for (const id of directIds) {
      if (merged.length >= limit) break
      const origin = this.store.get(id)
      for (const relatedId of Array.isArray(origin?.relatedIds) ? origin.relatedIds : []) {
        if (merged.length >= limit) break
        if (merged.some((item) => item.id === relatedId)) continue
        const related = this.store.get(relatedId)
        if (!related || related.status !== 'valid' || related.recallOnly === true) continue
        if (related.scope !== origin.scope || (related.workspaceKey || '') !== (origin.workspaceKey || '')) continue
        let line = renderRecordLine(related, 160)
        if (used + estimateTokens(line) + 8 > budget) line = renderRecordLine(related, 60)
        const added = push({
          source: 'card',
          record: related,
          id: related.id,
          line,
          strong: false,
          related: true,
          relatedTo: id,
          score: 0,
        })
        if (added) touched.push(related)
      }
    }

    const allCandidates = [
      ...cards.candidates,
      ...(archiveResult
        ? archiveResult.candidates.map((item) => ({
            source: 'archive',
            id: item.id,
            sessionId: item.session_id,
            seq: item.seq,
            at: item.at,
            speaker: item.speaker,
            score: item.score,
            coverage: item.coverage,
            excerpt: item.excerpt,
          }))
        : []),
    ]

    let status = 'not_found'
    if (merged.length > 0) status = 'matched'
    else if (allCandidates.length > 0) status = 'ambiguous'
    // A confirmed match does not need a wall of near-misses in the model's
    // context; keep only a few for orientation. Ambiguous/not_found keep the
    // fuller candidate list so the user can be asked a precise follow-up.
    const candidates = allCandidates.slice(
      0,
      status === 'matched' ? Math.min(3, this.config.selection.maxCandidates) : this.config.selection.maxCandidates,
    )

    const touch = context.touch !== false && args.touch !== false
    if (touch && touched.length > 0) {
      await this.withMutation(async () => {
        const touchNow = this.now()
        const stamp = isoNow(touchNow)
        for (const record of touched) {
          const live = this.store.get(record.id)
          if (!live || live.status !== 'valid') continue
          live.useCount = (Number(live.useCount) || 0) + 1
          live.lastUsedAt = stamp
          if (live.recallOnly) live.tier = 'cold'
          else if (live.pinned) live.tier = 'pinned'
          else live.tier = 'hot'
          const heat = computeHeat(live, touchNow, this.config.heat)
          live.heat = Number(heat.heat.toFixed(4))
          live.heatAt = stamp
        }
        const ids = [...new Set(touched.map((record) => record.id))].slice(0, 6)
        if (ids.length >= 2) {
          const resonance = this.store.state.resonance || (this.store.state.resonance = {})
          for (let i = 0; i < ids.length; i += 1) {
            for (let j = i + 1; j < ids.length; j += 1) {
              const pair = [ids[i], ids[j]].sort().join('|')
              const bond = resonance[pair] || { strength: 0, lastAt: null, count: 0 }
              bond.strength = Math.min(10, (Number(bond.strength) || 0) + 1)
              bond.count = (Number(bond.count) || 0) + 1
              bond.lastAt = stamp
              resonance[pair] = bond
            }
          }
        }
        await this.store.saveRecords()
        await this.store.saveState()
      })
    }

    const degraded = archiveResult?.degraded
      ? `archive_index_${archiveResult.degraded}`
      : archiveResult
        ? 'lexical_bm25+field_scoring'
        : 'field_scoring'

    const sessionId = context.sessionId ? String(context.sessionId) : null
    if (sessionId && context.recordRecall !== false) {
      this.recallStates.set(sessionId, {
        at: now,
        cue,
        status,
        tokens: used,
        degraded,
        items: merged.map((item) => ({
          source: item.source,
          id: item.id,
          line: item.line,
          recordId: item.source === 'card' ? item.id : null,
        })),
      })
    }

    return ok({
      status,
      cue,
      scope,
      workspace: cwd || null,
      items: merged.map((item) =>
        item.source === 'card'
          ? {
              source: 'card',
              id: item.id,
              title: item.record.title,
              kind: item.record.kind,
              scope: item.record.scope,
              workspace: item.record.workspace || null,
              summary: clip(item.record.content, 300),
              line: item.line,
              score: item.score,
              strong: item.strong,
              ...(item.related ? { related: true, relatedTo: item.relatedTo || null } : {}),
            }
          : {
              source: 'archive',
              id: item.id,
              sessionId: item.archive.session_id,
              seq: item.archive.seq,
              at: item.archive.at,
              speaker: item.archive.speaker,
              excerpt: item.archive.excerpt,
              line: item.line,
              score: item.archive.score,
            },
      ),
      candidates,
      channels: {
        cards: { status: cards.status, items: cards.items.length, candidates: cards.candidates.length, scored: cards.scored },
        archive: archiveResult
          ? {
              entries: archiveResult.scored,
              items: archiveResult.items.length,
              candidates: archiveResult.candidates.length,
              bestScore: archiveResult.bestScore,
              bestCoverage: archiveResult.bestCoverage,
              minScore: this.config.archiveIndex.minScore,
              minCoverage: this.config.archiveIndex.minCoverage,
              hasLatinCue: archiveResult.hasLatinCue,
              rareHit: archiveResult.rareHit,
              accepted: archiveAccepted,
              ms: archiveResult.ms,
              degraded: archiveResult.degraded,
            }
          : { enabled: false },
      },
      tokens: { used, budget },
      degraded,
      hint:
        status === 'matched'
          ? '只用这些已核验的条目接续；不要补充记录里没有的细节。卡片命中只计一次使用，不等于固定。'
          : status === 'ambiguous'
            ? '命中多条或只命中弱相关：只给用户极短候选让他补一句线索，不要猜。'
            : '未定位到：如实说明没找到并问一句补充线索；不要编造，也不要声称已经想起来。',
    })
  }

  /** Return a session's still-valid recent recall, filtered against live status. */
  liveRecall(sessionId, now = this.now()) {
    const state = this.recallStates.get(String(sessionId))
    if (!state) return null
    if (now - state.at > this.config.recall.permitMs) {
      this.recallStates.delete(String(sessionId))
      return null
    }
    const alive = []
    for (const item of state.items) {
      if (item.source === 'card') {
        const record = this.store.get(item.recordId || item.id)
        if (record && record.status === 'valid') alive.push(item)
      } else if (item.source === 'archive') {
        if (this.archiveIndex && this.archiveIndex.byId.has(item.id)) alive.push(item)
      }
    }
    if (alive.length === 0) {
      this.recallStates.delete(String(sessionId))
      return null
    }
    if (alive.length !== state.items.length) {
      const tokens = alive.reduce((total, item) => total + estimateTokens(item.line) + 8, 0)
      state.items = alive
      state.tokens = tokens
    }
    return state
  }

  invalidateRecall(id) {
    for (const [sessionId, state] of this.recallStates) {
      const before = state.items.length
      state.items = state.items.filter((item) => !(item.source === 'card' && item.id === id))
      if (state.items.length !== before) {
        state.tokens = state.items.reduce((total, item) => total + estimateTokens(item.line) + 8, 0)
        if (state.items.length === 0) this.recallStates.delete(sessionId)
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Forget / state changes
  // ---------------------------------------------------------------------------

  async forget(input) {
    return this.withMutation(() => this._forget(input))
  }

  async _forget(input) {
    const args = input && typeof input === 'object' ? input : {}
    const id = clean(args.id)
    const mode = clean(args.mode)
    const reason = clean(args.reason)
    const record = this.store.get(id)
    if (!record) return fail('not_found', `没有 id 为 ${id} 的记忆。`)
    const at = isoNow(this.now())

    if (mode === 'delete') {
      this.addSuppression(record, 'delete', at)
      await this.store.remove(id)
      this.invalidateRecall(id)
      this.runLifecycle(true)
      if (record.workspaceKey) await this.rebuildRings([record.workspaceKey])
      await this.store.saveState()
      return ok({
        id,
        status: 'deleted',
        note: '记忆卡已删除，后续注入与召回不再包含它；历史对话归档由 archive 控制，不受此操作影响。',
      })
    }
    if (mode === 'supersede') {
      this.addSuppression(record, 'superseded', at)
      record.status = 'superseded'
      record.tier = 'cold'
      record.pinned = false
      record.pinnedAt = null
      record.supersededAt = at
      record.supersededBy = clean(args.superseded_by) || null
      record.updatedAt = at
      await this.store.put(record)
      this.invalidateRecall(id)
      this.runLifecycle(true)
      if (record.workspaceKey) await this.rebuildRings([record.workspaceKey])
      await this.store.saveState()
      return ok({
        id,
        status: 'superseded',
        supersededBy: record.supersededBy,
        note: '旧版本已退出注入与召回，历史关系保留；如需替代内容请先 remember 新条再 supersede。',
      })
    }
    if (mode === 'recall_only') {
      record.recallOnly = true
      record.pinned = false
      record.pinnedAt = null
      record.tier = 'cold'
      record.updatedAt = at
      await this.store.put(record)
      this.invalidateRecall(id)
      this.runLifecycle(true)
      if (record.workspaceKey) await this.rebuildRings([record.workspaceKey])
      await this.store.saveState()
      return ok({
        id,
        status: 'recall_only',
        tier: 'cold',
        note: '已转为「问到再说」：不再进入固定/活跃快照，只有线索召回能取回。',
      })
    }
    if (mode === 'allow_normal') {
      if (!reason) return fail('missing_reason', '解除「问到再说」需要用户明确解除的依据（reason）。')
      record.recallOnly = false
      record.tier = record.pinned ? 'pinned' : 'hot'
      record.lastUsedAt = at
      record.updatedAt = at
      await this.store.put(record)
      this.invalidateRecall(id)
      this.runLifecycle(true)
      if (record.workspaceKey) await this.rebuildRings([record.workspaceKey])
      await this.store.saveState()
      return ok({ id, status: 'allow_normal', tier: record.tier, note: '限制已解除，按正常热度参与；不会自动恢复固定。' })
    }
    if (mode === 'unpin') {
      record.pinned = false
      record.pinnedAt = null
      if (record.tier === 'pinned' || record.tier === 'hot') record.tier = record.recallOnly ? 'cold' : 'hot'
      record.updatedAt = at
      await this.store.put(record)
      this.invalidateRecall(id)
      this.runLifecycle(true)
      if (record.workspaceKey) await this.rebuildRings([record.workspaceKey])
      await this.store.saveState()
      return ok({ id, status: 'unpinned', tier: record.tier })
    }
    if (mode === 'pin') {
      record.pinned = true
      record.pinnedAt = record.pinnedAt || at
      record.recallOnly = false
      record.tier = 'pinned'
      record.updatedAt = at
      await this.store.put(record)
      this.invalidateRecall(id)
      this.runLifecycle(true)
      if (record.workspaceKey) await this.rebuildRings([record.workspaceKey])
      await this.store.saveState()
      return ok({ id, status: 'pinned', tier: 'pinned' })
    }
    if (mode === 'confirm') {
      if (record.status !== 'candidate' && record.status !== 'valid') {
        return fail('not_confirmable', `记忆 ${id} 当前状态为 ${record.status}，不能确认。`)
      }
      let resolvedConflict = null
      const conflictId = clean(record.conflictWith)
      if (conflictId) {
        const prior = this.store.get(conflictId)
        if (prior && prior.status === 'valid' && prior.id !== record.id) {
          prior.status = 'superseded'
          prior.supersededBy = record.id
          prior.supersededAt = at
          prior.tier = 'cold'
          prior.pinned = false
          prior.pinnedAt = null
          prior.updatedAt = at
          this.addSuppression(prior, 'superseded', at)
          await this.store.put(prior)
          this.invalidateRecall(prior.id)
          record.supersedes = prior.id
          resolvedConflict = prior.id
        }
        record.conflictWith = null
      }
      record.status = 'valid'
      record.confidence = 'confirmed'
      record.confirmedBy = 'user'
      record.tier = record.pinned ? 'pinned' : 'hot'
      record.strength = Math.min(1, Math.max(Number(record.strength) || 0.4, 0.6) + 0.1)
      record.supportCount = Math.max(1, Number(record.supportCount) || 1)
      record.lastVerifiedAt = at
      record.updatedAt = at
      const computed = computeHeat(record, this.now(), this.config.heat)
      record.heat = Number(computed.heat.toFixed(4))
      record.heatAt = at
      await this.store.put(record)
      this.invalidateRecall(id)
      this.runLifecycle(true)
      if (record.workspaceKey) await this.rebuildRings([record.workspaceKey])
      await this.store.saveState()
      return ok({ id, status: 'confirmed', tier: record.tier, record: publicRecord(record), resolvedConflict })
    }
    return fail('invalid_mode', 'mode 必须是 delete / supersede / recall_only / allow_normal / unpin / pin / confirm。')
  }

  // ---------------------------------------------------------------------------
  // Read views / UI helpers
  // ---------------------------------------------------------------------------

  async getStatus(input, context = {}) {
    this.runLifecycle(false)
    const cwd = normalizeWorkspacePath(context.cwd || input?.workspace || '')
    const workspace = this.resolveWorkspace(cwd)
    const snapshotView = this.snapshotFor(cwd, context.sessionId || null)
    const counts = recordCounts(this.store.list())
    counts.suppressed = Array.isArray(this.store.state.suppressions) ? this.store.state.suppressions.length : 0
    const snapshot = snapshotView.snapshot
    const top = this.store
      .list()
      .filter((record) => record.status === 'valid')
      .sort((a, b) => (b.heat ?? 0) - (a.heat ?? 0) || (a.id < b.id ? -1 : 1))
      .slice(0, Math.max(1, Math.min(20, Number(input?.top) || 8)))
      .map((record) => ({
        id: record.id,
        title: record.title,
        kind: record.kind,
        scope: record.scope,
        tier: record.tier,
        heat: record.heat ?? null,
        lastUsedAt: record.lastUsedAt || null,
        line: record.title,
      }))
    let archive = null
    try {
      archive = await this.store.archiveStats()
    } catch {
      archive = null
    }
    return ok({
      workspace: publicWorkspace(workspace),
      counts,
      tokens: snapshot.tokens,
      snapshot: {
        globalPinned: snapshot.globalPinned.map((item) => item.id),
        projectPinned: snapshot.projectPinned.map((item) => item.id),
        active: snapshot.active.map((item) => item.id),
        ring: snapshot.ring ? { version: snapshot.ring.version, reliability: snapshot.ring.reliability, sourceIds: snapshot.ring.sourceIds } : null,
        overflow: snapshot.overflow,
      },
      ring: snapshotView.ring
        ? {
            version: snapshotView.ring.version,
            summary: snapshotView.ring.summary,
            reliability: snapshotView.ring.reliability,
            builtAt: snapshotView.ring.builtAt,
          }
        : null,
      learning: {
        lastRunAt: this.store.state.learning?.lastRunAt || null,
        candidates: counts.candidates,
        auto: counts.auto,
      },
      top,
      files: {
        records: this.store.size(),
        archiveTurns: archive?.turns ?? 0,
        archiveBytes: archive?.bytes ?? 0,
      },
      archive: archive
        ? {
            turns: archive.turns,
            sessions: archive.sessions,
            workspaces: archive.workspaces,
            redacted: archive.redacted,
            first: archive.first,
            last: archive.last,
          }
        : null,
      archiveIndex: this.archiveIndex?.builtOnce ? this.archiveIndex.stats() : { built: false, enabled: this.config.archiveIndex.enabled },
      lifecycle: { lastAt: this.store.state.lastLifecycleAt ? new Date(this.store.state.lastLifecycleAt).toISOString() : null },
      hint:
        'top 是热度排序，不是注入配额；注入只读取当前工作区与全局记忆，预算互不借用。' +
        (counts.candidates > 0 ? ` 有 ${counts.candidates} 条自动学习候选待确认。` : ''),
    })
  }

  async list(input = {}) {
    const q = clean(input.q).toLowerCase()
    const scope = clean(input.scope) || 'all'
    const kind = clean(input.kind) || ''
    const tier = clean(input.tier) || ''
    const status = clean(input.status) || 'valid'
    const workspaceFilter = workspaceKey(input.workspace || '')
    const items = []
    for (const record of this.store.list()) {
      if (status !== 'all' && record.status !== status) continue
      if (scope !== 'all' && record.scope !== scope) continue
      if (kind && record.kind !== kind) continue
      if (tier === 'pinned' && !record.pinned) continue
      if (tier === 'hot' && (record.pinned || record.tier !== 'hot')) continue
      if (tier === 'cold' && (record.pinned || record.tier !== 'cold')) continue
      if (workspaceFilter) {
        if (record.scope === 'workspace' && record.workspaceKey !== workspaceFilter) continue
        if (record.scope === 'global' && input.strictWorkspace === true) continue
      }
      if (q) {
        const hay = `${record.title} ${record.content} ${(record.tags || []).join(' ')} ${(record.paths || []).join(' ')} ${record.evidence || ''}`.toLowerCase()
        if (!hay.includes(q)) continue
      }
      items.push(record)
    }
    items.sort((a, b) => {
      if (a.status !== b.status) {
        if (a.status === 'candidate') return -1
        if (b.status === 'candidate') return 1
      }
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
      const at = Date.parse(b.updatedAt || b.createdAt || 0) || 0
      const bt = Date.parse(a.updatedAt || a.createdAt || 0) || 0
      return at - bt || (a.id < b.id ? -1 : 1)
    })
    return ok({
      items: items.map(publicRecord),
      count: items.length,
      counts: recordCounts(this.store.list()),
    })
  }

  async search(input = {}) {
    const requestedScope = input.scope || 'all'
    // A concrete workspace filter applies to BOTH cards and archive: on the
    // "all workspaces" tab it narrows the search to that workspace. Without a
    // workspace filter, "workspace" means all workspaces for the UI.
    const effectiveScope = input.workspace && requestedScope === 'all' ? 'workspace' : requestedScope
    return this.recall(
      {
        cue: input.q || input.cue || '',
        scope: effectiveScope,
        workspace: input.workspace || '',
        limit: input.limit || 5,
        archiveScope: effectiveScope === 'global' ? 'global' : input.workspace ? 'workspace' : 'all',
        touch: false,
      },
      { cwd: input.workspace || '', touch: false, recordRecall: false, origin: 'ui' },
    )
  }

  async getSnapshot(input = {}) {
    await this.workspaces.refreshAll(this.extraWorkspacePaths(), { refresh: false })
    const cwd = normalizeWorkspacePath(input.workspace || '')
    const workspace = cwd ? await this.ensureWorkspace(cwd) : null
    const now = this.now()
    const ring = workspace ? this.store.state.rings?.[workspace.key] || null : null
    const snapshot = buildSnapshot({
      records: this.store.list(),
      workspace,
      config: this.config,
      now,
      ring,
      resonance: this.store.state.resonance || {},
    })
    return ok({
      workspace: publicWorkspace(workspace),
      ring,
      tokens: snapshot.tokens,
      snapshot: {
        profileLines: snapshot.profileLines,
        globalPinned: snapshot.globalPinned.map((item) => ({ id: item.id, line: item.line })),
        projectPinned: snapshot.projectPinned.map((item) => ({ id: item.id, line: item.line })),
        ring: snapshot.ring,
        active: snapshot.active.map((item) => ({ id: item.id, line: item.line })),
        overflow: snapshot.overflow,
      },
      text: renderSnapshotText(snapshot, null, now, this.config),
    })
  }

  async listWorkspaces(options = {}) {
    await this.workspaces.refreshAll(this.extraWorkspacePaths(), { refresh: options.refresh === true })
    const archive = await this.store.archiveStats().catch(() => null)
    const memoryCounts = new Map()
    for (const record of this.store.list()) {
      if (record.status !== 'valid' || record.scope !== 'workspace') continue
      memoryCounts.set(record.workspaceKey, (memoryCounts.get(record.workspaceKey) ?? 0) + 1)
    }
    const list = this.workspaces
      .listSync()
      .map((workspace) => ({
        key: workspace.key,
        path: workspace.path,
        title: workspace.title || workspace.name,
        name: workspace.name,
        mixedHint: workspace.mixedHint || '',
        detected: workspace.detected || {},
        detectedAt: workspace.detectedAt || null,
        memoryCount: memoryCounts.get(workspace.key) ?? 0,
        archiveTurns: archive?.byWorkspace?.[workspace.key] ?? 0,
      }))
      .sort((a, b) => {
        const ad = a.path.toLowerCase().includes('default-workspace') ? 0 : 1
        const bd = b.path.toLowerCase().includes('default-workspace') ? 0 : 1
        return ad - bd || a.title.localeCompare(b.title, 'zh-CN')
      })
    return list
  }

  async getState(input = {}) {
    const counts = recordCounts(this.store.list())
    const workspaces = await this.listWorkspaces({ refresh: input.refresh === true })
    let archive = null
    try {
      archive = await this.store.archiveStats()
    } catch {
      archive = null
    }
    return ok({
      dataDir: this.store.dir,
      counts,
      workspaces,
      archive: archive
        ? {
            turns: archive.turns,
            sessions: archive.sessions,
            workspaces: archive.workspaces,
            redacted: archive.redacted,
            first: archive.first,
            last: archive.last,
            bytes: archive.bytes,
            bySpeaker: archive.bySpeaker,
            byWorkspace: archive.byWorkspace,
          }
        : null,
      archiveIndex: this.archiveIndex?.builtOnce ? this.archiveIndex.stats() : { built: false, enabled: this.config.archiveIndex.enabled },
      config: exportConfig(this.config),
      kinds: MEMORY_KINDS.map((id) => ({ id, label: KIND_LABELS[id] })),
      rings: this.store.state.rings || {},
      ringHistory: this.store.state.ringHistory || {},
      recentReflections: (this.store.state.reflections || []).slice(0, 8),
      learning: {
        lastRunAt: this.store.state.learning?.lastRunAt || null,
        totals: this.store.state.learning?.totals || { created: 0, merged: 0, candidates: 0, promoted: 0 },
      },
      lifecycle: { lastAt: this.store.state.lastLifecycleAt ? new Date(this.store.state.lastLifecycleAt).toISOString() : null },
      paths: {
        records: this.store.recordsPath,
        state: this.store.statePath,
        archive: this.store.archivePath,
      },
    })
  }

  // ---------------------------------------------------------------------------
  // Self-learning: consolidation, reflection and growth rings
  // ---------------------------------------------------------------------------

  /**
   * Rebuild growth rings for all or selected workspaces. A ring is unchanged
   * (same version) unless its source cards or latest reflection summary changed.
   */
  async rebuildRings(workspaceKeys = null) {
    const all = await this.workspaces.refreshAll(this.extraWorkspacePaths(), { refresh: false })
    let targets = all
    if (Array.isArray(workspaceKeys) && workspaceKeys.length > 0) {
      const wanted = new Set(workspaceKeys)
      targets = all.filter((workspace) => wanted.has(workspace.key))
    }
    const out = []
    const state = this.store.state
    for (const workspace of targets) {
      const previous = state.rings?.[workspace.key] || null
      const ring = buildGrowthRing({
        workspace,
        records: this.store.list(),
        reflections: state.reflections || [],
        previous,
        now: this.now(),
      })
      if (!ring) {
        if (previous) {
          if (this.config.autoLearn.ringHistorySize > 0) {
            const history = [...(state.ringHistory?.[workspace.key] || []), previous]
            state.ringHistory[workspace.key] = history.slice(-this.config.autoLearn.ringHistorySize)
          }
          delete state.rings[workspace.key]
        }
        continue
      }
      if (
        previous &&
        previous.summary === ring.summary &&
        JSON.stringify(previous.sourceIds || []) === JSON.stringify(ring.sourceIds || [])
      ) {
        out.push(previous)
        continue
      }
      if (previous && this.config.autoLearn.ringHistorySize > 0) {
        const history = [...(state.ringHistory?.[workspace.key] || []), previous]
        state.ringHistory[workspace.key] = history.slice(-this.config.autoLearn.ringHistorySize)
      }
      state.rings[workspace.key] = ring
      out.push(ring)
    }
    return out
  }

  /**
   * "Dream cycle" equivalent: sweep newly archived turns for reusable
   * experience, fuse duplicates into existing cards (accumulating evidence and
   * strength), auto-promote repeated candidates, and rebuild growth rings.
   * Optional `workspace` limits the sweep to one project; otherwise all
   * workspaces since the last learned watermark are processed.
   */
  async consolidate(input = {}, context = {}) {
    return this.withMutation(() => this._consolidate(input, context))
  }

  /**
   * A-MEM-style graph pass: link cards that share tags, paths or wording so
   * recall can follow associative edges in addition to lexical matching.
   * Deterministic and local; no model call. Links are recomputed from scratch.
   */
  async _linkRelated() {
    const valid = this.store.list().filter((record) => record && record.status === 'valid' && record.recallOnly !== true)
    const norm = (value) => String(value || '').toLowerCase().replace(/\\/g, '/')
    let changed = 0
    for (const record of valid) {
      const tags = new Set((Array.isArray(record.tags) ? record.tags : []).map(norm).filter(Boolean))
      const paths = new Set((Array.isArray(record.paths) ? record.paths : []).map(norm).filter(Boolean))
      const scored = []
      for (const other of valid) {
        if (other.id === record.id) continue
        if (other.scope !== record.scope || (other.workspaceKey || '') !== (record.workspaceKey || '')) continue
        const otherTags = (Array.isArray(other.tags) ? other.tags : []).map(norm).filter(Boolean)
        const otherPaths = (Array.isArray(other.paths) ? other.paths : []).map(norm).filter(Boolean)
        let sharedTags = 0
        for (const tag of otherTags) if (tags.has(tag)) sharedTags += 1
        let sharedPaths = 0
        for (const item of otherPaths) {
          if (paths.has(item)) sharedPaths += 1
          else if (/[\\/]/.test(item) && [...paths].some((own) => own.includes(item) || item.includes(own))) sharedPaths += 0.5
        }
        const textSim = similarity(`${record.title || ''} ${record.content || ''}`, `${other.title || ''} ${other.content || ''}`)
        const score = sharedTags * 2 + sharedPaths * 3 + textSim * 1.6 + (record.kind === other.kind ? 0.15 : 0)
        if (score >= 0.6) scored.push({ id: other.id, score })
      }
      scored.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1))
      const nextIds = scored.slice(0, 4).map((item) => item.id)
      const prevIds = Array.isArray(record.relatedIds) ? record.relatedIds : []
      if (JSON.stringify(prevIds) !== JSON.stringify(nextIds)) {
        record.relatedIds = nextIds
        changed += 1
      }
    }
    if (changed > 0) await this.store.saveRecords()
    return changed
  }

  /**
   * ChatGPT-"Dreaming"-inspired deep consolidation: merge near-duplicate
   * auto/reflection cards (preserving provenance + supersede lineage), rebuild
   * associative links and refresh rings. It never touches manual cards or
   * user-confirmed/edited/recall-only cards, and never deletes history.
   */
  async dream(input = {}, context = {}) {
    return this.withMutation(() => this._dream(input, context))
  }

  async _dream(input = {}, context = {}) {
    const now = this.now()
    const at = isoNow(now)
    const workspaceFilter = normalizeWorkspacePath(input.workspace || context.cwd || '')
    const filterKey = workspaceFilter ? workspaceKey(workspaceFilter) : ''
    const eligible = this.store
      .list()
      .filter(
        (record) =>
          record &&
          record.status === 'valid' &&
          (record.origin === 'auto' || record.origin === 'reflection') &&
          record.confirmedBy !== 'user' &&
          record.pinned !== true &&
          record.recallOnly !== true &&
          (!filterKey || record.workspaceKey === filterKey),
      )
    const strengthOf = (record) =>
      (record.pinned ? 10 : 0) + (Number(record.strength) || 0.4) + (Number(record.heat) || 0) * 0.5 + Math.min(3, Number(record.supportCount) || 1) * 0.2
    const considered = eligible.slice().sort((a, b) => strengthOf(b) - strengthOf(a) || (a.id < b.id ? -1 : 1))
    const removedIds = new Set()
    const affected = new Set()
    let merged = 0
    for (let i = 0; i < considered.length; i += 1) {
      const keeper = considered[i]
      if (removedIds.has(keeper.id)) continue
      for (let j = i + 1; j < considered.length; j += 1) {
        const donor = considered[j]
        if (removedIds.has(donor.id)) continue
        if (keeper.scope !== donor.scope || (keeper.workspaceKey || '') !== (donor.workspaceKey || '')) continue
        if (keeper.kind !== donor.kind) continue
        const score = similarity(`${keeper.title || ''} ${keeper.content || ''}`, `${donor.title || ''} ${donor.content || ''}`)
        if (score < 0.82) continue
        const evidence = Array.isArray(keeper.evidenceList) ? keeper.evidenceList : []
        for (const item of Array.isArray(donor.evidenceList) ? donor.evidenceList : []) {
          const key = normalizeEvidenceKey(item.text || '')
          if (!evidence.some((own) => normalizeEvidenceKey(own.text || '') === key)) evidence.push(item)
        }
        keeper.evidenceList = evidence.slice(-12)
        keeper.supportCount = Math.min(50, (Number(keeper.supportCount) || 1) + (Number(donor.supportCount) || 1))
        keeper.strength = Math.min(1, Math.max(Number(keeper.strength) || 0.4, Number(donor.strength) || 0.4) + 0.05)
        keeper.tags = [...new Set([...(keeper.tags || []), ...(donor.tags || [])])].slice(0, 8)
        keeper.paths = [...new Set([...(keeper.paths || []), ...(donor.paths || [])])].slice(0, 8)
        if (donor.confidence === 'confirmed' && keeper.confidence !== 'confirmed') keeper.confidence = 'confirmed'
        if (!keeper.evidence) keeper.evidence = donor.evidence || ''
        keeper.updatedAt = at
        keeper.revision = (Number(keeper.revision) || 0) + 1
        keeper.lastVerifiedAt = at
        const computed = computeHeat(keeper, now, this.config.heat)
        keeper.heat = Number(computed.heat.toFixed(4))
        keeper.heatAt = at
        await this.store.put(keeper)
        donor.status = 'superseded'
        donor.supersededBy = keeper.id
        donor.supersededAt = at
        donor.tier = 'cold'
        donor.pinned = false
        donor.pinnedAt = null
        donor.updatedAt = at
        this.addSuppression(donor, 'merged', at)
        await this.store.put(donor)
        this.invalidateRecall(donor.id)
        removedIds.add(donor.id)
        merged += 1
        if (keeper.workspaceKey) affected.add(keeper.workspaceKey)
      }
    }
    const linked = await this._linkRelated()
    const rings = await this.rebuildRings(affected.size > 0 ? [...affected] : filterKey ? [filterKey] : null)
    const learning = this.store.state.learning || (this.store.state.learning = {})
    learning.dream = { at, examined: considered.length, merged, linked }
    await this.store.saveState()
    return ok({
      at,
      examined: considered.length,
      merged,
      linked,
      rings: rings.map((ring) => ({
        workspaceKey: ring.workspaceKey,
        version: ring.version,
        summary: ring.summary,
        themes: ring.themes || [],
        reliability: ring.reliability,
        builtAt: ring.builtAt,
      })),
      note: `深度整理完成：检查 ${considered.length} 条自动/反思记忆，合并近似重复 ${merged} 条，重建关联 ${linked} 条，并刷新对应经验年轮。手动、用户确认/编辑、固定与问到再说的记忆不会被自动合并。`,
    })
  }

  async _consolidate(input = {}, context = {}) {
    if (!this.config.autoLearn.enabled && input.force !== true) {
      return fail('disabled', '自动学习已在配置中关闭；可用 force 手动执行一次整理。')
    }
    const now = this.now()
    const at = isoNow(now)
    const cwdFilter = normalizeWorkspacePath(input.workspace || context.cwd || '')
    const filterKey = cwdFilter ? workspaceKey(cwdFilter) : ''
    let lines = []
    try {
      lines = await this.store.readArchiveLines()
    } catch (error) {
      return fail('archive_read_failed', `读取归档失败：${String(error?.message || error)}`)
    }
    const learned = this.store.state.learnedWatermarks || (this.store.state.learnedWatermarks = {})
    const newEntries = []
    for (const entry of lines) {
      if (!entry || entry.kind !== 'turn' || !entry.session_id || entry.seq === null || entry.seq === undefined) continue
      if (Number(entry.seq) <= Number(learned[entry.session_id] ?? -1)) continue
      if (filterKey && entry.workspace_key !== filterKey) continue
      newEntries.push(entry)
    }
    let processedTurns = 0
    const processedSessions = new Set()
    const candidates = extractExperience(newEntries, {
      now,
      maxCandidates: this.config.autoLearn.maxCandidatesPerRun,
      onProcessed: (entry) => {
        learned[entry.session_id] = Math.max(Number(learned[entry.session_id] ?? -1), Number(entry.seq) || 0)
        processedTurns += 1
        processedSessions.add(entry.session_id)
      },
    })
    let created = 0
    let merged = 0
    let promoted = 0
    let candidatesQueued = 0
    let suppressed = 0
    let superseded = 0
    let conflictsQueued = 0
    const affectedWorkspaces = new Set()
    for (const candidate of candidates) {
      const cwd = normalizeWorkspacePath(candidate.sourceCwd || cwdFilter)
      const scope = candidate.scope === 'global' ? 'global' : cwd ? 'workspace' : 'global'
      const key = scope === 'workspace' ? workspaceKey(cwd) : ''
      if (scope === 'workspace' && !cwd) continue
      if (this.isSuppressedCandidate(candidate, scope, key)) {
        suppressed += 1
        continue
      }
      const evidenceText = `自动学习 · ${String(candidate.sourceAt || at).slice(0, 10)} · 会话 ${String(candidate.sourceSessionId).slice(0, 18)}#${candidate.sourceSeq}：${candidate.sourceText}`
      const evidenceKey = normalizeEvidenceKey(evidenceText)
      const candidateMergeKey = mergeKey(`${candidate.title} ${candidate.content}`)
      const existingRecords = this.store.list()
      // Explicit user correction (“改用 yarn，不再用 pnpm”): update the old
      // auto/reflection value in place (supersede) or, when the old card was
      // user-confirmed/pinned/manual, queue a conflict candidate for review.
      const correction = pickCorrectionTarget(candidate, existingRecords, { scope, workspaceKey: key })
      let supersedeId = null
      let conflictWith = null
      if (correction) {
        const old = correction.record
        if (old.confirmedBy === 'user' || old.pinned || old.recallOnly === true) conflictWith = old.id
        else supersedeId = old.id
      }
      let target = supersedeId || conflictWith
        ? null
        : existingRecords.find(
          (record) =>
            (record.status === 'valid' || record.status === 'candidate') &&
            record.scope === scope &&
            (record.workspaceKey || '') === key &&
            (record.origin === 'auto' || record.origin === 'reflection') &&
            (Boolean(candidateMergeKey) && mergeKey(`${record.title} ${record.content}`) === candidateMergeKey ||
              similarity(`${record.title} ${record.content}`, `${candidate.title} ${candidate.content}`) >= 0.58),
        ) || null
      // Auto-fusion only targets auto/reflection cards. Manual user cards stay
      // untouched by the background learner (no hidden evidence/strength edits).
      if (target) {
        const list = Array.isArray(target.evidenceList) ? target.evidenceList : []
        const hasEvidence = list.some((item) => normalizeEvidenceKey(item.text || '') === evidenceKey)
        if (!hasEvidence) {
          list.push({
            text: clip(evidenceText, 600),
            sessionId: candidate.sourceSessionId,
            seq: candidate.sourceSeq,
            at: candidate.sourceAt,
            origin: 'auto',
          })
          target.evidenceList = list.slice(-12)
          target.supportCount = Math.min(50, (Number(target.supportCount) || 1) + 1)
          target.strength = Math.min(1, (Number(target.strength) || 0.4) + 0.12 + (candidate.confidence === 'confirmed' ? 0.05 : 0))
          target.lastVerifiedAt = at
        }
        if (candidate.confidence === 'confirmed' && target.confidence === 'inferred') {
          target.confidence = 'confirmed'
          target.lastVerifiedAt = at
        }
        target.tags = [...new Set([...(target.tags || []), ...(candidate.tags || [])])].slice(0, 8)
        if (!target.evidence) target.evidence = evidenceText
        if (
          target.status === 'candidate' &&
          candidate.autoPromote &&
          (target.supportCount >= 2 || candidate.confidence === 'confirmed')
        ) {
          target.status = 'valid'
          target.tier = 'hot'
          promoted += 1
        }
        if (
          target.origin === 'auto' &&
          target.status === 'valid' &&
          target.tier === 'cold' &&
          target.supportCount >= 2 &&
          !target.pinned &&
          !target.recallOnly
        ) {
          // Hermes-like reinforcement: a one-off inferred lesson stays cold;
          // a second independent source warms it into the active pool.
          target.tier = 'hot'
          promoted += 1
        }
        target.updatedAt = at
        const computed = computeHeat(target, now, this.config.heat)
        target.heat = Number(computed.heat.toFixed(4))
        target.heatAt = at
        await this.store.put(target)
        if (target.workspaceKey) affectedWorkspaces.add(target.workspaceKey)
        merged += 1
        continue
      }
      const res = await this._remember(
        {
          title: candidate.title,
          content: candidate.content,
          kind: candidate.kind,
          scope,
          workspace: scope === 'workspace' ? cwd : '',
          tags: candidate.tags,
          evidence: evidenceText,
          confidence: conflictWith ? 'inferred' : candidate.confidence,
          status: conflictWith ? 'candidate' : candidate.autoPromote ? 'valid' : 'candidate',
          tier: conflictWith ? 'cold' : candidate.autoPromote && candidate.confidence === 'confirmed' ? 'hot' : 'cold',
          strength: conflictWith ? 0.35 : candidate.autoPromote ? (candidate.confidence === 'confirmed' ? 0.6 : 0.45) : 0.35,
          fact_key: `auto:${candidate.kind}:${workspaceKey(candidate.sourceCwd || cwdFilter || 'global') || 'global'}:${normalizeEvidenceKey(candidate.content).slice(0, 64)}`,
          ...(supersedeId ? { supersedes: supersedeId } : {}),
          ...(conflictWith ? { conflict_with: conflictWith } : {}),
        },
        {
          origin: 'auto',
          cwd,
          sessionId: candidate.sourceSessionId,
          sourceSeq: candidate.sourceSeq,
          sourceAt: candidate.sourceAt,
          excerpt: candidate.sourceText,
          skipRing: true,
        },
      )
      if (res && res.ok) {
        if (res.created) created += 1
        else merged += 1
        if (res.record?.status === 'candidate') candidatesQueued += 1
        if (conflictWith) conflictsQueued += 1
        if (supersedeId) superseded += 1
        if (res.record?.workspaceKey) affectedWorkspaces.add(res.record.workspaceKey)
      }
    }
    // Watermarks were advanced only for entries fully consumed by the
    // extractor (see onProcessed). Turns past a candidate cap remain unlearned
    // and are picked up by the next run instead of being skipped forever.
    this.store.state.learnedWatermarks = learned
    const relatedLinks = await this._linkRelated()
    const ringKeys = filterKey ? [filterKey] : [...affectedWorkspaces]
    const rings = await this.rebuildRings(ringKeys.length > 0 ? ringKeys : null)
    const learning = this.store.state.learning || (this.store.state.learning = {})
    learning.lastRunAt = at
    learning.lastRunByWorkspace = learning.lastRunByWorkspace || {}
    if (filterKey) learning.lastRunByWorkspace[filterKey] = { at, created, merged, promoted, candidates: candidatesQueued, turns: processedTurns }
    learning.totals = {
      created: (learning.totals?.created || 0) + created,
      merged: (learning.totals?.merged || 0) + merged,
      candidates: (learning.totals?.candidates || 0) + candidatesQueued,
      promoted: (learning.totals?.promoted || 0) + promoted,
    }
    await this.store.saveState()
    return ok({
      at,
      processedTurns,
      processedSessions: processedSessions.size,
      created,
      merged,
      promoted,
      candidatesQueued,
      suppressed,
      superseded,
      conflictsQueued,
      relatedLinks,
      scannedCandidates: candidates.length,
      rings: rings.map((ring) => ({
        workspaceKey: ring.workspaceKey,
        version: ring.version,
        summary: ring.summary,
        reliability: ring.reliability,
        builtAt: ring.builtAt,
      })),
      note:
        newEntries.length === 0
          ? '没有新的归档轮次需要整理；已按当前记忆重算经验年轮。'
          : `整理完成：扫描 ${processedTurns} 轮，新增 ${created} 条、融合 ${merged} 条、候选 ${candidatesQueued} 条、转正 ${promoted} 条、更正替代 ${superseded} 条、冲突待确认 ${conflictsQueued} 条、已遗忘跳过 ${suppressed} 条。自动学习条目均为可编辑/可删除的推断记忆，请像对待待复核笔记一样使用。${
              processedTurns < newEntries.length ? `本轮达到候选上限，剩余 ${newEntries.length - processedTurns} 轮将在下次整理时继续。` : ''
            }`,
    })
  }

  /**
   * Model-driven reflection: the agent submits a short task summary and
   * reusable lessons. Lessons go through the same remember pipeline (dedupe,
   * supersede, evidence, scope) and feed the growth ring.
   */
  async reflect(input = {}, context = {}) {
    return this.withMutation(() => this._reflect(input, context))
  }

  async _reflect(input = {}, context = {}) {
    const now = this.now()
    const at = isoNow(now)
    const cwd = normalizeWorkspacePath(input.workspace || context.cwd || '')
    const summary = clip(normalizeWhitespace(input.summary), 1400)
    const lessons = Array.isArray(input.lessons) ? input.lessons.slice(0, 8) : []
    if (!summary && lessons.length === 0) {
      return fail('empty_reflection', '反思至少需要 summary 或一条 lessons。')
    }
    for (let i = 0; i < lessons.length; i += 1) {
      const lesson = lessons[i]
      if (!lesson || typeof lesson !== 'object') return fail('invalid_lesson', `lessons[${i}] 必须是对象。`)
      if (!clean(lesson.title) || !clean(lesson.content)) return fail('invalid_lesson', `lessons[${i}] 需要 title 和 content。`)
      if (!clean(lesson.evidence)) return fail('missing_evidence', `lessons[${i}] 需要 evidence（原话/文件/命令/观察依据）。`)
      if (lesson.kind !== undefined && !MEMORY_KINDS.includes(clean(lesson.kind))) {
        return fail('invalid_kind', `lessons[${i}].kind 必须是 ${MEMORY_KINDS.join(' / ')}。`)
      }
    }
    const applied = []
    const affected = new Set()
    for (const lesson of lessons) {
      const kindArg = clean(lesson.kind)
      const existingLesson = clean(lesson.id) ? this.store.get(clean(lesson.id)) : undefined
      const kind = kindArg || existingLesson?.kind || 'note'
      let scope = clean(lesson.scope)
      if (!SCOPES.includes(scope)) {
        if (existingLesson) scope = existingLesson.scope
        else scope = kind === 'preference' && !lesson.workspace ? 'global' : cwd ? 'workspace' : 'global'
      }
      const lessonCwd = normalizeWorkspacePath(lesson.workspace || existingLesson?.workspace || cwd)
      if (scope === 'workspace' && !lessonCwd) {
        return fail('missing_workspace', '工作区 lesson 需要当前会话 cwd 或 lesson.workspace。')
      }
      const res = await this._remember(
        {
          id: lesson.id,
          supersedes: lesson.supersedes,
          title: lesson.title,
          content: lesson.content,
          kind: kindArg || undefined,
          scope,
          workspace: scope === 'workspace' ? lessonCwd : '',
          tags: lesson.tags,
          paths: lesson.paths,
          evidence: lesson.evidence,
          ...(lesson.confidence === undefined ? {} : { confidence: lesson.confidence }),
          ...(lesson.pinned === undefined ? {} : { pinned: lesson.pinned === true }),
          strength: 0.55,
        },
        { origin: 'reflection', cwd: lessonCwd || cwd || '', sessionId: context.sessionId, skipRing: true },
      )
      if (!res.ok) return res
      if (res.record?.workspaceKey) affected.add(res.record.workspaceKey)
      applied.push({
        id: res.id,
        created: res.created,
        deduped: res.deduped,
        title: res.record.title,
        kind: res.record.kind,
        scope: res.record.scope,
      })
    }
    const reflection = {
      id: newRecordId('rf'),
      at,
      sessionId: context.sessionId ? String(context.sessionId) : null,
      workspace: cwd || null,
      workspaceKey: cwd ? workspaceKey(cwd) : '',
      summary: summary || applied.map((item) => item.title).join('；'),
      lessonIds: applied.map((item) => item.id),
      createdCount: applied.filter((item) => item.created).length,
      mergedCount: applied.filter((item) => item.deduped).length,
    }
    this.store.state.reflections = [reflection, ...(this.store.state.reflections || [])].slice(
      0,
      this.config.autoLearn.maxReflections,
    )
    if (reflection.workspaceKey) affected.add(reflection.workspaceKey)
    const relatedLinks = await this._linkRelated()
    const rings = await this.rebuildRings(affected.size > 0 ? [...affected] : null)
    await this.store.saveState()
    return ok({
      reflectionId: reflection.id,
      summary: reflection.summary,
      lessons: applied,
      relatedLinks,
      rings: rings.map((ring) => ({
        workspaceKey: ring.workspaceKey,
        version: ring.version,
        summary: ring.summary,
        reliability: ring.reliability,
        builtAt: ring.builtAt,
      })),
      note: '反思已记录并融合同名/相似经验；新增条目默认标为推断，确认或复现后会升级为已确认。',
    })
  }

  /**
   * Drop every auto-extracted memory (manual/reflection memories stay), reset
   * learning watermarks and rings, then let the next consolidate re-learn from
   * the archive with current rules. Useful after tuning rules or cleaning noise.
   */
  async resetAutoLearn() {
    return this.withMutation(async () => {
      let removed = 0
      for (const record of [...this.store.list()]) {
        // Preserve manual/reflection cards and auto memories the user explicitly
        // confirmed in the panel/edit flow. Auto-confirmed-by-rule records are
        // re-learned from scratch with the current extraction rules.
        if (record.origin !== 'auto' || record.confirmedBy === 'user') continue
        this.store.records.delete(record.id)
        this.store.removedIds.add(record.id)
        removed += 1
      }
      if (removed > 0) await this.store.saveRecords()
      this.store.state.learnedWatermarks = {}
      this.store.state.learning = {
        lastRunAt: null,
        lastRunByWorkspace: {},
        totals: { created: 0, merged: 0, candidates: 0, promoted: 0 },
      }
      this.store.state.rings = {}
      this.store.state.ringHistory = {}
      this.store.state.resonance = {}
      // Live recall lines for active sessions may point at removed auto cards;
      // drop them so the next prompt cannot inject a deleted record.
      this.recallStates.clear()
      await this.rebuildRings(null)
      await this.store.saveState()
      return ok({
        removed,
        note: '已移除自动规则沉淀的记忆、清空学习水位与年轮；手动、你在面板确认/编辑过的自动记忆、已确认工具记忆与模型反思保留。删除/更正产生的遗忘记录同样保留，旧对话不会让它复活。',
      })
    })
  }

  // ---------------------------------------------------------------------------
  // Archive management
  // ---------------------------------------------------------------------------

  async archiveOp(input = {}, context = {}) {
    const action = clean(input.action)
    if (action === 'stats') {
      const stats = await this.store.archiveStats()
      return ok({
        stats,
        index: this.archiveIndex?.builtOnce ? this.archiveIndex.stats() : { built: false, enabled: this.config.archiveIndex.enabled },
        note: `归档位置：${this.store.archivePath}；只保存用户/助手可见正文，已脱敏，工具结果与推理不入档。`,
      })
    }
    if (action === 'backfill') {
      return this.withMutation(() => this.runBackfill(input))
    }
    if (action === 'purge') {
      return this.purgeArchive(input)
    }
    if (action === 'reindex') {
      if (this.archiveIndex) await this.archiveIndex.rebuild(this.store)
      return ok({ rebuilt: true, index: this.archiveIndex?.stats() || null })
    }
    return fail('invalid_action', 'action 必须是 stats / backfill / purge / reindex。')
  }

  async runBackfill(input = {}) {
    const query = this.getSessionQuery()
    if (!query || typeof query.listSessions !== 'function' || typeof query.readSession !== 'function') {
      return fail('archive_unavailable', 'sessionQuery 服务不可用，无法从历史会话回填。')
    }
    // One-time hygiene for archives written before synthetic-notice filtering:
    // harness notifications are not human speech and must not linger in recall.
    let removedSynthetic = 0
    const nonHumanUserKeys = new Set()
    try {
      removedSynthetic = await this.store.purgeArchiveWhere(
        (entry) => entry && entry.speaker === 'user' && isSyntheticUserText(entry.text || ''),
      )
      if (removedSynthetic > 0) this.archiveIndex?.clear()
    } catch {
      removedSynthetic = 0
    }
    const limitPerSession = Number.isFinite(input.limit_per_session) && input.limit_per_session > 0
      ? Math.floor(input.limit_per_session)
      : 0
    const maxSessions = Number.isFinite(input.max_sessions) && input.max_sessions > 0
      ? Math.floor(input.max_sessions)
      : 0
    let records
    try {
      records = await query.listSessions()
    } catch (error) {
      return fail('list_failed', `读取会话列表失败：${String(error?.message || error)}`)
    }
    let sessionsScanned = 0
    let sessionsArchived = 0
    let turnsArchived = 0
    let skippedExcluded = 0
    let skippedOrigin = 0
    let unreadableSessions = 0
    let failedWrites = 0
    for (const row of records) {
      if (maxSessions > 0 && sessionsScanned >= maxSessions) break
      const header = row?.header || row || {}
      const id = String(header.id ?? row?.id ?? '')
      if (!id) continue
      let snapshot
      try {
        snapshot = await query.readSession(id)
      } catch {
        unreadableSessions += 1
        continue
      }
      // Track user-role events whose source is not a human (subagent reports,
      // compact checkpoints, schedules, …). Older archives may contain them.
      for (const rawEvent of snapshot?.events || []) {
        if (!rawEvent || rawEvent.type !== 'user/message') continue
        const rawMessage = rawEvent.data && rawEvent.data.message ? rawEvent.data.message : null
        const rawSource = rawMessage && rawMessage.source ? rawMessage.source : rawEvent.data ? rawEvent.data.source : null
        const kind = rawSource && typeof rawSource === 'object' ? rawSource.kind : undefined
        if (typeof kind === 'string' && kind !== 'user') nonHumanUserKeys.add(`${id}#${rawEvent.seq}`)
      }
      const sessionHeader = snapshot?.session || snapshot?.header || header
      const inheritedEventCount = Number.isFinite(snapshot?.inheritedEventCount) ? Number(snapshot.inheritedEventCount) : 0
      const cwd = typeof sessionHeader.cwd === 'string' ? sessionHeader.cwd : ''
      if (isExcludedWorkspace(cwd, this.config.archive.excludeWorkspaces)) {
        skippedExcluded += 1
        continue
      }
      const origin = sessionHeader.origin || 'user'
      if (this.config.archive.excludeSessionOrigins.includes(origin)) {
        skippedOrigin += 1
        continue
      }
      sessionsScanned += 1
      const pseudoSession = { id, header: sessionHeader }
      let last = Number(this.store.state.archiveWatermarks?.[id] ?? -1)
      const startedAt = last
      let count = 0
      const cursor = { turn: null, step: null }
      for (const event of snapshot.events || []) {
        advanceCursor(cursor, event)
        // Fork-inherited events belong to the parent session already archived;
        // re-archiving them under the child id would duplicate history.
        if (Number.isFinite(Number(event?.seq)) && Number(event.seq) < inheritedEventCount) continue
        if (limitPerSession > 0 && count >= limitPerSession) break
        let entry = null
        try {
          entry = deriveTurnEntry(event, pseudoSession, cursor, { maxChars: this.config.archive.maxEntryChars })
        } catch {
          entry = null
        }
        if (!entry || entry.seq <= last) continue
        try {
          const appended = await this.store.archiveTurnOnce(entry)
          if (appended) {
            if (this.archiveIndex?.builtOnce) this.archiveIndex.addEntry(entry)
            count += 1
          }
          last = Math.max(last, Number(entry.seq))
        } catch {
          failedWrites += 1
          break
        }
      }
      if (last > startedAt) {
        this.store.state.archiveWatermarks = { ...(this.store.state.archiveWatermarks || {}), [id]: last }
      }
      if (count > 0) {
        sessionsArchived += 1
        turnsArchived += count
      }
    }
    let removedNonUser = 0
    if (nonHumanUserKeys.size > 0) {
      try {
        removedNonUser = await this.store.purgeArchiveWhere(
          (entry) => entry && entry.speaker === 'user' && nonHumanUserKeys.has(`${entry.session_id}#${entry.seq}`),
        )
        if (removedNonUser > 0) this.archiveIndex?.clear()
      } catch {
        removedNonUser = 0
      }
    }
    await this.store.saveState()
    return ok({
      sessionsScanned,
      sessionsArchived,
      turnsArchived,
      skippedExcluded,
      skippedOrigin,
      unreadableSessions,
      failedWrites,
      removedSynthetic,
      removedNonUser,
      note: '已跳过被排除的工作区与子代理会话；重复调用按每会话水位续传，不会重复追加。',
    })
  }

  async purgeArchive(input = {}) {
    const reason = clean(input.reason)
    if (!reason) return fail('missing_reason', '清理归档需要用户明确要求的依据（reason）。')
    const all = input.all === true
    const sessionId = clean(input.session_id)
    const workspace = normalizeWorkspacePath(input.workspace || '')
    const before = clean(input.before)
    if (!all && !sessionId && !workspace && !before) {
      return fail('missing_filter', 'purge 需要 all、session_id、workspace 或 before 之一。')
    }
    const key = workspace ? workspaceKey(workspace) : ''
    const removed = await this.store.purgeArchiveWhere((entry) => {
      if (all) return true
      if (sessionId && String(entry.session_id ?? '') === sessionId) return true
      if (workspace && entry.workspace_key === key) return true
      if (before && typeof entry.at === 'string' && entry.at < before) return true
      return false
    })
    // Keep archive/learned watermarks: a later backfill must not resurrect
    // explicitly purged turns; new turns have higher seq and still archive.
    if (removed > 0) this.archiveIndex?.clear()
    await this.store.saveState()
    return ok({
      removed,
      note: '只清理研发记忆自己的归档副本；水位保留，后续回填不会把已清理的旧轮次重新带回。DSH 会话日志与其它插件的数据不受影响。',
    })
  }
}
