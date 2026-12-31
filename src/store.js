/**
 * Plugin-owned durable storage under $DSH_HOME/dev-memory.
 *
 * Files are plain JSON/JSONL so the user can inspect, back up or delete them
 * without this plugin. Writes are serialized per target path and renamed into
 * place with retries for transient Windows EPERM/EBUSY locks.
 */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const DATA_DIR_NAME = 'dev-memory'

export function resolveDataDir(config) {
  const configured = config && typeof config.dataDir === 'string' ? config.dataDir.trim() : ''
  if (configured) return path.resolve(configured)
  const envHome = typeof process.env.DSH_HOME === 'string' ? process.env.DSH_HOME.trim() : ''
  const home = envHome || path.join(os.homedir(), '.dsh')
  return path.join(home, DATA_DIR_NAME)
}

export function emptyState() {
  return {
    version: 1,
    entity: {
      // A lightweight optional continuity note (not a user profile or persona).
      current_focus: '',
      updated_at: null,
    },
    counters: { interactions: 0 },
    archiveWatermarks: {},
    learnedWatermarks: {},
    learning: {
      lastRunAt: null,
      lastRunByWorkspace: {},
      totals: { created: 0, merged: 0, candidates: 0, promoted: 0 },
    },
    rings: {},
    ringHistory: {},
    reflections: [],
    resonance: {},
    lastLifecycleAt: 0,
    pinOverflow: { global: [], project: [] },
    updatedAt: null,
  }
}

async function readJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'))
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error instanceof SyntaxError)) return null
    throw error
  }
}

let tmpSequence = 0
const writeChains = new Map()

function runExclusive(file, task) {
  const previous = writeChains.get(file) ?? Promise.resolve()
  const run = previous.then(task, task)
  writeChains.set(
    file,
    run.then(
      () => undefined,
      () => undefined,
    ),
  )
  return run
}

async function writeAtomic(file, text) {
  return runExclusive(file, async () => {
    tmpSequence = (tmpSequence + 1) % 1000000000
    const tmp = `${file}.${process.pid}.${tmpSequence}.tmp`
    await fs.writeFile(tmp, text, 'utf8')
    let lastError = null
    for (let attempt = 0; attempt < 7; attempt += 1) {
      try {
        await fs.rename(tmp, file)
        return
      } catch (error) {
        lastError = error
        const code = error && error.code
        if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES' && code !== 'ENOENT') break
        await new Promise((resolve) => setTimeout(resolve, 12 * (attempt + 1)))
      }
    }
    await fs.rm(tmp, { force: true }).catch(() => {})
    throw lastError
  })
}

export class MemoryStore {
  constructor(dir) {
    this.dir = dir
    this.records = new Map()
    this.removedIds = new Set()
    this.state = emptyState()
    this.recordsPath = path.join(dir, 'records.json')
    this.statePath = path.join(dir, 'state.json')
    this.archivePath = path.join(dir, 'archive.jsonl')
    this.loaded = false
    this.archiveChain = Promise.resolve()
    this.archiveIds = null
  }

  async load() {
    await fs.mkdir(this.dir, { recursive: true })
    const doc = await readJson(this.recordsPath)
    if (doc && Array.isArray(doc.records)) {
      for (const record of doc.records) {
        if (record && typeof record.id === 'string' && record.id) this.records.set(record.id, record)
      }
    }
    const state = await readJson(this.statePath)
    if (state && typeof state === 'object') {
      const base = emptyState()
      this.state = {
        ...base,
        ...state,
        entity: { ...base.entity, ...(state.entity && typeof state.entity === 'object' ? state.entity : {}) },
        counters: { ...base.counters, ...(state.counters && typeof state.counters === 'object' ? state.counters : {}) },
        archiveWatermarks:
          state.archiveWatermarks && typeof state.archiveWatermarks === 'object' ? state.archiveWatermarks : {},
        learnedWatermarks:
          state.learnedWatermarks && typeof state.learnedWatermarks === 'object' ? state.learnedWatermarks : {},
        learning:
          state.learning && typeof state.learning === 'object'
            ? {
                ...base.learning,
                ...state.learning,
                lastRunByWorkspace:
                  state.learning.lastRunByWorkspace && typeof state.learning.lastRunByWorkspace === 'object'
                    ? state.learning.lastRunByWorkspace
                    : {},
                totals: { ...base.learning.totals, ...(state.learning.totals || {}) },
              }
            : base.learning,
        rings: state.rings && typeof state.rings === 'object' ? state.rings : {},
        ringHistory: state.ringHistory && typeof state.ringHistory === 'object' ? state.ringHistory : {},
        reflections: Array.isArray(state.reflections) ? state.reflections : [],
        resonance: state.resonance && typeof state.resonance === 'object' ? state.resonance : {},
        pinOverflow: {
          global: Array.isArray(state.pinOverflow?.global) ? state.pinOverflow.global : [],
          project: Array.isArray(state.pinOverflow?.project) ? state.pinOverflow.project : [],
        },
      }
    }
    this.loaded = true
    return this
  }

  list() {
    return [...this.records.values()]
  }

  get(id) {
    return this.records.get(id)
  }

  has(id) {
    return this.records.has(id)
  }

  size() {
    return this.records.size
  }

  /**
   * Merge external writes (backup restore / migration) without reviving ids
   * explicitly deleted through this instance.
   */
  async saveRecords() {
    let disk = []
    try {
      const raw = await readJson(this.recordsPath)
      if (raw && Array.isArray(raw.records)) disk = raw.records
    } catch {
      disk = []
    }
    const have = new Set(this.records.keys())
    for (const record of disk) {
      if (record && typeof record.id === 'string' && record.id && !have.has(record.id) && !this.removedIds.has(record.id)) {
        this.records.set(record.id, record)
      }
    }
    const doc = { version: 1, updatedAt: new Date().toISOString(), records: this.list() }
    await writeAtomic(this.recordsPath, JSON.stringify(doc, null, 2))
  }

  async saveState() {
    this.state.updatedAt = new Date().toISOString()
    await writeAtomic(this.statePath, JSON.stringify(this.state, null, 2))
  }

  async put(record) {
    this.removedIds.delete(record.id)
    this.records.set(record.id, record)
    await this.saveRecords()
    return record
  }

  async remove(id) {
    if (!this.records.delete(id)) return false
    this.removedIds.add(id)
    await this.saveRecords()
    return true
  }

  /** Serialize archive appends so concurrent turns never interleave partial lines. */
  enqueueArchive(task) {
    const run = this.archiveChain.then(task, task)
    this.archiveChain = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  async archiveTurn(entry) {
    return this.enqueueArchive(async () => {
      await fs.appendFile(this.archivePath, `${JSON.stringify(entry)}\n`, 'utf8')
    })
  }

  /**
   * Append a turn only if its `session_id#seq` identity is not already in the
   * archive. Both live ingest and backfill go through this serialized path, so
   * a crash between append and watermark save (or a concurrent backfill) can
   * never create duplicate archive lines.
   */
  async archiveTurnOnce(entry) {
    return this.enqueueArchive(async () => {
      if (!this.archiveIds) {
        const existing = await this.readArchiveLines()
        this.archiveIds = new Set(existing.map((item) => `${item.session_id ?? '?'}#${item.seq ?? '?'}`))
      }
      const id = `${entry.session_id ?? '?'}#${entry.seq ?? '?'}`
      if (this.archiveIds.has(id)) return false
      await fs.appendFile(this.archivePath, `${JSON.stringify(entry)}\n`, 'utf8')
      this.archiveIds.add(id)
      return true
    })
  }

  async readArchiveLines() {
    let text = ''
    try {
      text = await fs.readFile(this.archivePath, 'utf8')
    } catch (error) {
      if (error && error.code === 'ENOENT') return []
      throw error
    }
    const entries = []
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      try {
        entries.push(JSON.parse(line))
      } catch {
        // A damaged archive line is skipped instead of breaking recall.
      }
    }
    return entries
  }

  async purgeArchiveWhere(predicate) {
    return this.enqueueArchive(async () => {
      let text = ''
      try {
        text = await fs.readFile(this.archivePath, 'utf8')
      } catch (error) {
        if (error && error.code === 'ENOENT') return 0
        throw error
      }
      const kept = []
      let removed = 0
      for (const line of text.split('\n')) {
        if (!line.trim()) continue
        let entry = null
        try {
          entry = JSON.parse(line)
        } catch {
          kept.push(line)
          continue
        }
        let drop = false
        try {
          drop = predicate(entry) === true
        } catch {
          drop = false
        }
        if (drop) removed += 1
        else kept.push(line)
      }
      if (removed > 0) await writeAtomic(this.archivePath, kept.length ? `${kept.join('\n')}\n` : '')
      if (removed > 0) this.archiveIds = null
      return removed
    })
  }

  async archiveStats() {
    const entries = await this.readArchiveLines()
    let bytes = 0
    try {
      bytes = (await fs.stat(this.archivePath)).size
    } catch (error) {
      if (!error || error.code !== 'ENOENT') throw error
    }
    const bySession = {}
    const byWorkspace = {}
    const bySpeaker = { user: 0, assistant: 0, other: 0 }
    let turns = 0
    let redacted = 0
    let first = null
    let last = null
    for (const entry of entries) {
      if (entry.kind !== 'turn') continue
      turns += 1
      const sid = entry.session_id ?? '(unknown)'
      bySession[sid] = (bySession[sid] ?? 0) + 1
      const wk = entry.workspace_key ?? '(unknown)'
      byWorkspace[wk] = (byWorkspace[wk] ?? 0) + 1
      if (entry.speaker === 'user') bySpeaker.user += 1
      else if (entry.speaker === 'assistant') bySpeaker.assistant += 1
      else bySpeaker.other += 1
      if (entry.redacted) redacted += 1
      if (typeof entry.at === 'string') {
        if (first === null || entry.at < first) first = entry.at
        if (last === null || entry.at > last) last = entry.at
      }
    }
    return {
      entries: entries.length,
      turns,
      bytes,
      first,
      last,
      redacted,
      bySpeaker,
      sessions: Object.keys(bySession).length,
      workspaces: Object.keys(byWorkspace).filter((key) => key !== '(unknown)').length,
      bySession,
      byWorkspace,
      watermarks: Object.keys(this.state.archiveWatermarks ?? {}).length,
    }
  }

  async stats() {
    const archive = await this.archiveStats().catch(() => ({ turns: 0, bytes: 0 }))
    return { records: this.records.size, archiveTurns: archive.turns, archiveBytes: archive.bytes }
  }
}
