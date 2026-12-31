/**
 * Configuration defaults and validation for Dev Memory.
 *
 * All values can be overridden in the bundle row's `config` in cordis.patch.yml.
 * The plugin deliberately keeps no dependency on DSH internals at module load,
 * so the pure engine and storage can be tested with plain `node --test`.
 */

export const MEMORY_KINDS = Object.freeze([
  'preference',
  'convention',
  'decision',
  'runbook',
  'pitfall',
  'fact',
  'task',
  'note',
])

export const KIND_LABELS = Object.freeze({
  preference: '偏好',
  convention: '约定',
  decision: '决策',
  runbook: '手册',
  pitfall: '踩坑',
  fact: '事实',
  task: '任务',
  note: '笔记',
})

export const SCOPES = Object.freeze(['global', 'workspace'])
export const CONFIDENCE = Object.freeze(['confirmed', 'inferred'])

export const DEFAULT_CONFIG = Object.freeze({
  enabled: true,
  dataDir: '',
  budgets: {
    globalPinned: 160,
    workspacePinned: 320,
    active: 640,
    recall: 480,
  },
  selection: {
    maxGlobalPinned: 6,
    maxWorkspacePinned: 10,
    maxActiveProject: 6,
    maxActiveGlobal: 3,
    maxActiveAuto: 4,
    maxRecalled: 3,
    maxPerKind: 3,
    maxHotPool: 150,
    maxCandidates: 8,
    maxCardCandidates: 12,
  },
  heat: {
    recencyHalfLifeDays: 14,
    usageSaturation: 6,
    weights: { recency: 0.5, usage: 0.3, confidence: 0.2 },
  },
  lifecycle: {
    coldAfterDays: 30,
    coldHeatBelow: 0.28,
  },
  recall: {
    permitMs: 30 * 60 * 1000,
    minCardScore: 0.34,
    ambiguousGap: 0.06,
  },
  archive: {
    enabled: true,
    backfillOnStart: false,
    excludeWorkspaces: [],
    excludeSessionOrigins: ['subagent', 'side'],
    maxEntryChars: 8000,
  },
  autoLearn: {
    enabled: true,
    debounceMs: 3500,
    maxCandidatesPerRun: 40,
    maxReflections: 100,
    ringHistorySize: 10,
  },
  archiveIndex: {
    enabled: true,
    maxEntries: 60000,
    maxEntryTokens: 900,
    maxDfRatio: 0.4,
    rareDfRatio: 0.06,
    minScore: 0.3,
    minCoverage: 0.3,
    userWeight: 1.12,
    excerptChars: 120,
    maxCandidates: 8,
    recheckMs: 60000,
    k1: 1.4,
    b: 0.7,
  },
})

function objectOf(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

function numberOr(value, fallback, min = 0, max = Number.MAX_SAFE_INTEGER) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.max(min, Math.min(max, value))
}

function stringList(value) {
  if (!Array.isArray(value)) return []
  const out = []
  for (const item of value) {
    if (typeof item === 'string' && item.trim() && !out.includes(item.trim())) out.push(item.trim())
  }
  return out
}

/**
 * Merge a user config over defaults. Arrays replace; nested objects merge.
 * Numeric values are clamped to safe ranges so a bad patch cannot silence memory.
 */
export function resolveConfig(raw) {
  const source = objectOf(raw)
  const budgetsRaw = objectOf(source.budgets)
  const selectionRaw = objectOf(source.selection)
  const heatRaw = objectOf(source.heat)
  const lifecycleRaw = objectOf(source.lifecycle)
  const recallRaw = objectOf(source.recall)
  const archiveRaw = objectOf(source.archive)
  const autoLearnRaw = objectOf(source.autoLearn)
  const indexRaw = objectOf(source.archiveIndex)
  const weightsRaw = objectOf(heatRaw.weights)
  const d = DEFAULT_CONFIG
  return {
    enabled: source.enabled !== false,
    dataDir: typeof source.dataDir === 'string' ? source.dataDir.trim() : '',
    budgets: {
      globalPinned: numberOr(budgetsRaw.globalPinned, d.budgets.globalPinned, 0, 2000),
      workspacePinned: numberOr(budgetsRaw.workspacePinned, d.budgets.workspacePinned, 0, 4000),
      active: numberOr(budgetsRaw.active, d.budgets.active, 0, 6000),
      recall: numberOr(budgetsRaw.recall, d.budgets.recall, 0, 3000),
    },
    selection: {
      maxGlobalPinned: numberOr(selectionRaw.maxGlobalPinned, d.selection.maxGlobalPinned, 0, 30),
      maxWorkspacePinned: numberOr(selectionRaw.maxWorkspacePinned, d.selection.maxWorkspacePinned, 0, 40),
      maxActiveProject: numberOr(selectionRaw.maxActiveProject, d.selection.maxActiveProject, 0, 20),
      maxActiveGlobal: numberOr(selectionRaw.maxActiveGlobal, d.selection.maxActiveGlobal, 0, 20),
      maxActiveAuto: numberOr(selectionRaw.maxActiveAuto, d.selection.maxActiveAuto, 0, 30),
      maxRecalled: numberOr(selectionRaw.maxRecalled, d.selection.maxRecalled, 1, 8),
      maxPerKind: numberOr(selectionRaw.maxPerKind, d.selection.maxPerKind, 1, 20),
      maxHotPool: numberOr(selectionRaw.maxHotPool, d.selection.maxHotPool, 10, 2000),
      maxCandidates: numberOr(selectionRaw.maxCandidates, d.selection.maxCandidates, 1, 40),
      maxCardCandidates: numberOr(selectionRaw.maxCardCandidates, d.selection.maxCardCandidates, 1, 40),
    },
    heat: {
      recencyHalfLifeDays: numberOr(heatRaw.recencyHalfLifeDays, d.heat.recencyHalfLifeDays, 0.25, 365),
      usageSaturation: numberOr(heatRaw.usageSaturation, d.heat.usageSaturation, 1, 100),
      weights: {
        recency: numberOr(weightsRaw.recency, d.heat.weights.recency, 0, 1),
        usage: numberOr(weightsRaw.usage, d.heat.weights.usage, 0, 1),
        confidence: numberOr(weightsRaw.confidence, d.heat.weights.confidence, 0, 1),
      },
    },
    lifecycle: {
      coldAfterDays: numberOr(lifecycleRaw.coldAfterDays, d.lifecycle.coldAfterDays, 1, 3650),
      coldHeatBelow: numberOr(lifecycleRaw.coldHeatBelow, d.lifecycle.coldHeatBelow, 0, 1),
    },
    recall: {
      permitMs: numberOr(recallRaw.permitMs, d.recall.permitMs, 1000, 24 * 60 * 60 * 1000),
      minCardScore: numberOr(recallRaw.minCardScore, d.recall.minCardScore, 0, 1),
      ambiguousGap: numberOr(recallRaw.ambiguousGap, d.recall.ambiguousGap, 0, 1),
    },
    archive: {
      enabled: archiveRaw.enabled !== false,
      backfillOnStart: archiveRaw.backfillOnStart === true,
      excludeWorkspaces: stringList(archiveRaw.excludeWorkspaces),
      excludeSessionOrigins: archiveRaw.excludeSessionOrigins === undefined
        ? [...d.archive.excludeSessionOrigins]
        : stringList(archiveRaw.excludeSessionOrigins),
      maxEntryChars: numberOr(archiveRaw.maxEntryChars, d.archive.maxEntryChars, 200, 40000),
    },
    autoLearn: {
      enabled: autoLearnRaw.enabled !== false,
      debounceMs: numberOr(autoLearnRaw.debounceMs, d.autoLearn.debounceMs, 500, 60000),
      maxCandidatesPerRun: numberOr(autoLearnRaw.maxCandidatesPerRun, d.autoLearn.maxCandidatesPerRun, 1, 120),
      maxReflections: numberOr(autoLearnRaw.maxReflections, d.autoLearn.maxReflections, 10, 500),
      ringHistorySize: numberOr(autoLearnRaw.ringHistorySize, d.autoLearn.ringHistorySize, 0, 50),
    },
    archiveIndex: {
      enabled: indexRaw.enabled !== false,
      maxEntries: numberOr(indexRaw.maxEntries, d.archiveIndex.maxEntries, 10, 500000),
      maxEntryTokens: numberOr(indexRaw.maxEntryTokens, d.archiveIndex.maxEntryTokens, 20, 10000),
      maxDfRatio: numberOr(indexRaw.maxDfRatio, d.archiveIndex.maxDfRatio, 0.01, 1),
      rareDfRatio: numberOr(indexRaw.rareDfRatio, d.archiveIndex.rareDfRatio, 0.001, 1),
      minScore: numberOr(indexRaw.minScore, d.archiveIndex.minScore, 0, 1),
      minCoverage: numberOr(indexRaw.minCoverage, d.archiveIndex.minCoverage, 0, 1),
      userWeight: numberOr(indexRaw.userWeight, d.archiveIndex.userWeight, 0.1, 3),
      excerptChars: numberOr(indexRaw.excerptChars, d.archiveIndex.excerptChars, 30, 600),
      maxCandidates: numberOr(indexRaw.maxCandidates, d.archiveIndex.maxCandidates, 1, 50),
      recheckMs: numberOr(indexRaw.recheckMs, d.archiveIndex.recheckMs, 500, 600000),
      k1: numberOr(indexRaw.k1, d.archiveIndex.k1, 0, 5),
      b: numberOr(indexRaw.b, d.archiveIndex.b, 0, 1),
    },
  }
}

export function exportConfig(config) {
  return {
    enabled: config.enabled,
    budgets: { ...config.budgets },
    selection: { ...config.selection },
    heat: { ...config.heat, weights: { ...config.heat.weights } },
    lifecycle: { ...config.lifecycle },
    recall: { ...config.recall },
    archive: {
      enabled: config.archive.enabled,
      backfillOnStart: config.archive.backfillOnStart,
      excludeWorkspaces: [...config.archive.excludeWorkspaces],
      excludeSessionOrigins: [...config.archive.excludeSessionOrigins],
      maxEntryChars: config.archive.maxEntryChars,
    },
    autoLearn: { ...config.autoLearn },
    archiveIndex: { ...config.archiveIndex },
  }
}
