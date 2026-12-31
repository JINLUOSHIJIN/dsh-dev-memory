/**
 * Dev Memory host plugin.
 *
 * Owns:
 *  - durable memory cards + transcript archive under $DSH_HOME/dev-memory;
 *  - per-turn layered snapshot (system prompt context) and policy section;
 *  - devmem_* agent tools;
 *  - same-origin Web routes for the 研发记忆 panel;
 *  - self-learning: archive -> extraction/fusion -> growth rings, plus model
 *    reflections and manual evolve.
 *
 * It is independent from other memory plugins: different data directory,
 * different prompt section, different tool names. Both can be enabled together.
 */
import { resolveConfig } from './src/config.js'
import { MemoryStore, resolveDataDir } from './src/store.js'
import { ArchiveIndex } from './src/archive-index.js'
import { WorkspaceDirectory } from './src/projects.js'
import { MemoryService } from './src/service.js'
import { registerMemoryRoutes } from './src/routes.js'
import { registerMemoryTools } from './src/tools.js'
import { advanceCursor, deriveTurnEntry } from './src/archive.js'
import { isExcludedWorkspace, normalizeWorkspacePath, workspaceKey } from './src/engine.js'
import {
  CONTEXT_ORDER,
  POLICY_SECTION_NAME,
  SECTION_ORDER,
  SNAPSHOT_CONTEXT_NAME,
  policyText,
} from './src/prompt.js'

export function apply(ctx, rawConfig) {
  const config = resolveConfig(rawConfig)
  const logger = ctx.logger ?? console
  if (!config.enabled) {
    logger.info?.('[dev-memory] disabled by config')
    return
  }
  const dataDir = resolveDataDir(config)
  const store = new MemoryStore(dataDir)
  const archiveIndex = new ArchiveIndex(config.archiveIndex)
  const workspaceDirectory = new WorkspaceDirectory({
    config,
    getRegistry: () => {
      try {
        return ctx.get('workspaceRegistry')
      } catch {
        return undefined
      }
    },
  })
  const service = new MemoryService({
    config,
    store,
    archiveIndex,
    workspaceDirectory,
    getSessionQuery: () => {
      try {
        return ctx.get('sessionQuery')
      } catch {
        return undefined
      }
    },
  })

  let loaded = false
  let ready
  try {
    ready = service
      .init()
      .then(async () => {
        loaded = true
        logger.info?.(`[dev-memory] ready: ${store.size()} memories, data at ${dataDir}`)
        if (config.archive.backfillOnStart) {
          try {
            const backfill = await service.archiveOp({ action: 'backfill' })
            if (backfill.ok) {
              await service.consolidate({ force: true }, { cwd: '', sessionId: null })
              logger.info?.(`[dev-memory] startup backfill: ${backfill.turnsArchived} turns`)
            }
          } catch (error) {
            logger.warn?.(`[dev-memory] startup backfill failed: ${String(error?.message || error)}`)
          }
        }
      })
      .catch((error) => {
        loaded = true
        logger.warn?.(`[dev-memory] failed to load store, starting with in-memory state: ${String(error?.message || error)}`)
      })
  } catch (error) {
    loaded = true
    ready = Promise.resolve()
    logger.warn?.(`[dev-memory] init failed: ${String(error?.message || error)}`)
  }

  const sessionCwd = (session) => {
    if (!session) return ''
    try {
      const workingDirectory = ctx.get('workingDirectory')
      if (workingDirectory && typeof workingDirectory.get === 'function') {
        const cwd = workingDirectory.get(session)
        if (typeof cwd === 'string' && cwd) return cwd
      }
    } catch {
      // fall back to the immutable session header
    }
    return session.header && typeof session.header.cwd === 'string' ? session.header.cwd : ''
  }

  // ---------- prompt injection ----------
  ctx.inject(['systemPrompt'], (promptCtx) => {
    promptCtx.effect(
      () =>
        promptCtx.systemPrompt.section({
          name: POLICY_SECTION_NAME,
          order: SECTION_ORDER,
          interpolate: false,
          text: (assembly) => {
            if (!config.enabled) return ''
            const cwd = sessionCwd(assembly && assembly.session ? assembly.session : null)
            if (cwd && isExcludedWorkspace(cwd, config.archive.excludeWorkspaces)) return ''
            return policyText()
          },
        }),
      'dev-memory: policy',
    )
    promptCtx.effect(
      () =>
        promptCtx.systemPrompt.context({
          name: SNAPSHOT_CONTEXT_NAME,
          order: CONTEXT_ORDER,
          interpolate: false,
          text: (assembly) => {
            if (!config.enabled || !loaded) return ''
            const session = assembly && assembly.session ? assembly.session : null
            const cwd = sessionCwd(session)
            const sessionId = session && session.id !== undefined ? String(session.id) : null
            if (cwd && isExcludedWorkspace(cwd, config.archive.excludeWorkspaces)) return ''
            if (cwd) void workspaceDirectory.ensure(cwd).catch(() => undefined)
            try {
              return service.snapshotFor(cwd, sessionId).text
            } catch (error) {
              logger.warn?.(`[dev-memory] snapshot render failed: ${String(error?.message || error)}`)
              return ''
            }
          },
        }),
      'dev-memory: snapshot',
    )
  })

  // ---------- tools ----------
  ctx.inject(['tools'], (toolCtx) => {
    registerMemoryTools(toolCtx, service)
  })

  // ---------- web routes for the panel ----------
  registerMemoryRoutes(ctx, service)

  // ---------- automatic transcript ingest + self-learning ----------
  const cursors = new Map()
  let ingestQueue = Promise.resolve()
  let autoLearnTimer = null
  let disposed = false

  const scheduleAutoLearn = () => {
    if (!config.autoLearn.enabled || disposed) return
    if (autoLearnTimer !== null) clearTimeout(autoLearnTimer)
    autoLearnTimer = setTimeout(() => {
      autoLearnTimer = null
      void (async () => {
        await ready
        if (disposed) return
        try {
          const report = await service.consolidate({ force: false }, { cwd: '', sessionId: null })
          if (report && report.ok && (report.created > 0 || report.merged > 0 || report.candidatesQueued > 0)) {
            logger.info?.(
              `[dev-memory] auto-learn: +${report.created} new, ${report.merged} fused, ${report.candidatesQueued} candidates, ${report.processedTurns} turns`,
            )
          }
        } catch (error) {
          logger.warn?.(`[dev-memory] auto-learn failed: ${String(error?.message || error)}`)
        }
      })()
    }, config.autoLearn.debounceMs)
    if (autoLearnTimer && typeof autoLearnTimer.unref === 'function') autoLearnTimer.unref()
  }

  const ingestTurn = (entry, cwd) => {
    ingestQueue = ingestQueue
      .then(async () => {
        await ready
        if (disposed) return null
        const last = Number(store.state.archiveWatermarks?.[entry.session_id] ?? -1)
        if (Number(entry.seq) <= last) return null
        const appended = await store.archiveTurnOnce(entry)
        if (archiveIndex.builtOnce && appended) archiveIndex.addEntry(entry)
        if (Number(entry.seq) > last) {
          store.state.archiveWatermarks = {
            ...(store.state.archiveWatermarks || {}),
            [entry.session_id]: Number(entry.seq),
          }
          await store.saveState()
          return entry
        }
        return null
      })
      .catch((error) => {
        logger.warn?.(`[dev-memory] archive append failed: ${String(error?.message || error)}`)
        return null
      })
    return ingestQueue
  }

  ctx.effect(() => {
    const off = ctx.on('session/event', (session, event) => {
      if (disposed || !config.archive.enabled) return
      try {
        if (!session || session.id === undefined || !event || typeof event !== 'object') return
        const id = String(session.id)
        const header = session.header || {}
        if (config.archive.excludeSessionOrigins.includes(header.origin || 'user')) return
        const cwd = normalizeWorkspacePath(sessionCwd(session) || header.cwd || '')
        if (isExcludedWorkspace(cwd, config.archive.excludeWorkspaces)) return
        const cursor = cursors.get(id) ?? { turn: null, step: null }
        cursors.set(id, cursor)
        advanceCursor(cursor, event)
        const entry = deriveTurnEntry(event, session, cursor, { maxChars: config.archive.maxEntryChars })
        if (!entry) return
        entry.session_id = id
        entry.cwd = entry.cwd || cwd || null
        entry.workspace_key = entry.workspace_key || (cwd ? workspaceKey(cwd) : null)
        void ingestTurn(entry, cwd).then((stored) => {
          if (stored) scheduleAutoLearn()
        })
      } catch (error) {
        logger.warn?.(`[dev-memory] session event handling failed: ${String(error?.message || error)}`)
      }
    })
    return () => {
      try {
        off?.()
      } catch {
        // ignore
      }
    }
  }, 'dev-memory: archive ingest')

  ctx.effect(() => () => {
    disposed = true
    if (autoLearnTimer !== null) {
      clearTimeout(autoLearnTimer)
      autoLearnTimer = null
    }
    // Let in-flight mutations and queued archive appends finish; new queued
    // writes are rejected so a hot-reloaded old instance cannot overwrite the
    // new instance's files after teardown.
    return (async () => {
      try {
        await ready
      } catch {
        // ready handles its own failure
      }
      try {
        await service.dispose()
      } catch {
        // best-effort teardown
      }
      try {
        await ingestQueue
      } catch {
        // ingestQueue already logs its own failures
      }
    })()
  }, 'dev-memory: shutdown')

  logger.info?.(`[dev-memory] mounted; data dir ${dataDir}`)
}
