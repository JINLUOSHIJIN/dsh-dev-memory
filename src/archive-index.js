/**
 * In-memory BM25 index over the turn archive (no extra on-disk index: the
 * archive's full text is privacy-sensitive, so only the original JSONL is kept).
 *
 * Scoring is lexical and deliberately independent of recency, so an old decision
 * can be found only because the cue matches it. Scope filtering happens before
 * BM25 normalization: searching one workspace must not be skewed by unrelated
 * conversations in another workspace.
 */
import { stat } from 'node:fs/promises'
import { tokenList } from './engine.js'

function excerptOf(text, cueTokens, width) {
  if (!text) return ''
  const lower = text.toLowerCase()
  let best = -1
  for (const token of cueTokens) {
    const at = lower.indexOf(token)
    if (at >= 0 && (best < 0 || at < best)) best = at
  }
  if (best < 0) {
    return text.length > width * 2 ? `${text.slice(0, width * 2)}…` : text
  }
  const start = Math.max(0, best - width)
  const end = Math.min(text.length, best + width)
  return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`
}

export class ArchiveIndex {
  constructor(config) {
    this.config = config
    this.entries = []
    this.postings = new Map()
    this.byId = new Map()
    this.totalTokens = 0
    this.degraded = null
    this.builtOnce = false
    this.builtAt = 0
    this.lastCheckAt = 0
    this.lastFileBytes = -1
    this.rebuilding = null
  }

  get size() {
    return this.entries.length
  }

  clear() {
    this.entries = []
    this.postings = new Map()
    this.byId = new Map()
    this.totalTokens = 0
    this.degraded = null
    this.builtOnce = false
    this.builtAt = 0
    this.lastCheckAt = 0
    this.lastFileBytes = -1
  }

  /** Add one archived turn. Returns whether it entered the index. */
  addEntry(entry) {
    if (!this.config.enabled) return false
    if (!entry || entry.kind !== 'turn') return false
    const text = typeof entry.text === 'string' ? entry.text.trim() : ''
    if (!text) return false
    const id = `${entry.session_id ?? '?'}#${entry.seq ?? '?'}`
    if (this.byId.has(id)) return false
    if (this.entries.length >= this.config.maxEntries) {
      if (this.degraded === null) this.degraded = 'max_entries'
      return false
    }
    const tokens = tokenList(text).slice(0, this.config.maxEntryTokens)
    if (tokens.length === 0) return false
    const tf = new Map()
    for (const token of tokens) tf.set(token, (tf.get(token) ?? 0) + 1)
    const idx = this.entries.length
    this.entries.push({
      idx,
      id,
      session_id: entry.session_id ?? null,
      seq: entry.seq ?? null,
      at: entry.at ?? null,
      turn: entry.turn ?? null,
      speaker: entry.speaker ?? 'unknown',
      text,
      len: tokens.length,
      tf,
      workspace_key: entry.workspace_key ?? null,
      cwd: entry.cwd ?? null,
    })
    this.byId.set(id, idx)
    for (const token of tf.keys()) {
      let list = this.postings.get(token)
      if (!list) {
        list = []
        this.postings.set(token, list)
      }
      list.push(idx)
    }
    this.totalTokens += tokens.length
    return true
  }

  async rebuild(store) {
    this.clear()
    let lines = []
    try {
      lines = await store.readArchiveLines()
    } catch {
      // Do not poison the cache: a failed read leaves the index unbuilt so the
      // next recall retries instead of serving an empty index indefinitely.
      this.degraded = 'read_failed'
      return 0
    }
    for (const entry of lines) this.addEntry(entry)
    this.builtOnce = true
    this.builtAt = Date.now()
    this.lastCheckAt = this.builtAt
    try {
      this.lastFileBytes = (await stat(store.archivePath)).size
    } catch {
      this.lastFileBytes = -1
    }
    return this.entries.length
  }

  async ensureFresh(store, force = false) {
    if (!this.config.enabled) return { rebuilt: false, skipped: 'disabled' }
    if (!this.builtOnce || force) {
      return this.runRebuild(store)
    }
    const now = Date.now()
    if (now - this.lastCheckAt < this.config.recheckMs) return { rebuilt: false }
    this.lastCheckAt = now
    let bytes = -1
    try {
      bytes = (await stat(store.archivePath)).size
    } catch {
      bytes = -1
    }
    if (bytes !== this.lastFileBytes) {
      return this.runRebuild(store)
    }
    return { rebuilt: false }
  }

  /** Coalesce concurrent rebuild requests so a recall burst builds the index once. */
  async runRebuild(store) {
    if (!this.rebuilding) {
      this.rebuilding = this.rebuild(store).finally(() => {
        this.rebuilding = null
      })
    }
    await this.rebuilding
    return { rebuilt: true, entries: this.entries.length, degraded: this.degraded }
  }

  /**
   * Search archived turns.
   * @param cue - user clue text.
   * @param options - { limit, scope: 'all'|'workspace', workspaceKey }.
   */
  search(cue, options = {}) {
    const started = Date.now()
    const limit = Math.max(1, Math.min(8, Number(options.limit) || 3))
    const scope = options.scope === 'workspace' || options.scope === 'global' ? options.scope : 'all'
    const workspaceKey = options.workspaceKey || ''
    const result = {
      enabled: this.config.enabled,
      items: [],
      candidates: [],
      bestScore: 0,
      bestCoverage: 0,
      hasLatinCue: false,
      accepted: false,
      rareHit: false,
      scored: 0,
      degraded: this.degraded,
      ms: 0,
    }
    if (!this.config.enabled) {
      result.degraded = 'disabled'
      return result
    }
    const cueTokens = [...new Set(tokenList(cue))]
    const allowed = this.entries.filter((entry) => {
      if (scope === 'all') return true
      if (scope === 'global') return false // archive turns always belong to a workspace
      return workspaceKey ? entry.workspace_key === workspaceKey : false
    })
    const total = allowed.length
    result.scored = total
    result.hasLatinCue = cueTokens.some((token) => /[a-z0-9]/.test(token))
    if (total === 0 || cueTokens.length === 0) {
      result.ms = Date.now() - started
      return result
    }
    const allowedIdx = new Set(allowed.map((entry) => entry.idx))
    let allowedTokens = 0
    for (const entry of allowed) allowedTokens += entry.len
    const avgdl = allowedTokens / total
    const scores = new Map()
    const covers = new Map()
    let maxIdfSum = 0
    let rareHit = false

    for (const token of cueTokens) {
      const list = this.postings.get(token)
      if (!list || list.length === 0) continue
      const inScope = list.filter((idx) => allowedIdx.has(idx))
      if (inScope.length === 0) continue
      const dfRatio = inScope.length / total
      // In a tiny scoped corpus (e.g. one project with two turns) every token
      // appears in half the entries; the generic stop-word cut would erase all
      // signal. Only apply it once there is a meaningful corpus to compare to.
      if (total >= 12 && dfRatio > this.config.maxDfRatio) continue
      const idf = Math.log(1 + (total - inScope.length + 0.5) / (inScope.length + 0.5))
      maxIdfSum += idf
      if (dfRatio <= this.config.rareDfRatio) rareHit = true
      for (const idx of inScope) {
        const entry = this.entries[idx]
        const tf = entry.tf.get(token) ?? 0
        if (tf === 0) continue
        const norm = 1 - this.config.b + (this.config.b * entry.len) / avgdl
        const partial = idf * ((tf * (this.config.k1 + 1)) / (tf + this.config.k1 * norm))
        scores.set(idx, (scores.get(idx) ?? 0) + partial)
        covers.set(idx, (covers.get(idx) ?? 0) + idf)
      }
    }

    const ranked = []
    for (const [idx, raw] of scores) {
      const entry = this.entries[idx]
      let score = maxIdfSum > 0 ? raw / maxIdfSum : 0
      const coverage = maxIdfSum > 0 ? (covers.get(idx) ?? 0) / maxIdfSum : 0
      if (entry.speaker === 'user') score *= this.config.userWeight
      ranked.push({ entry, score: Math.min(1, score), coverage: Math.min(1, coverage) })
    }
    ranked.sort((a, b) => b.score - a.score || (a.entry.id < b.entry.id ? -1 : 1))

    const build = (row, width) => ({
      id: row.entry.id,
      session_id: row.entry.session_id,
      seq: row.entry.seq,
      at: row.entry.at,
      speaker: row.entry.speaker,
      cwd: row.entry.cwd,
      score: Number(row.score.toFixed(4)),
      coverage: Number(row.coverage.toFixed(4)),
      excerpt: excerptOf(row.entry.text, cueTokens, width),
    })

    result.bestScore = ranked.length > 0 ? Number(ranked[0].score.toFixed(4)) : 0
    result.bestCoverage = ranked.length > 0 ? Number(ranked[0].coverage.toFixed(4)) : 0
    result.rareHit = rareHit
    const strongCjk = !result.hasLatinCue && result.bestScore >= 0.55 && result.bestCoverage >= 0.6
    result.accepted =
      result.bestScore >= this.config.minScore &&
      result.bestCoverage >= this.config.minCoverage &&
      (rareHit || result.hasLatinCue || strongCjk)
    result.candidates = ranked.slice(0, this.config.maxCandidates).map((row) => build(row, Math.floor(this.config.excerptChars / 2)))
    result.items = result.accepted
      ? ranked
          .filter((row) => row.score >= this.config.minScore)
          .slice(0, limit)
          .map((row) => build(row, this.config.excerptChars))
      : []
    result.ms = Date.now() - started
    return result
  }

  stats() {
    let postings = 0
    for (const list of this.postings.values()) postings += list.length
    return {
      enabled: this.config.enabled,
      entries: this.entries.length,
      distinctTokens: this.postings.size,
      postings,
      avgTokensPerEntry: this.entries.length > 0 ? Number((this.totalTokens / this.entries.length).toFixed(1)) : 0,
      builtAt: this.builtAt > 0 ? new Date(this.builtAt).toISOString() : null,
      degraded: this.degraded,
      minScore: this.config.minScore,
      minCoverage: this.config.minCoverage,
      maxEntries: this.config.maxEntries,
    }
  }
}
