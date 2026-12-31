/**
 * Memory-card retrieval. Development cues are often identifiers, paths, ports,
 * commands or short Chinese phrases, so field-aware lexical scoring ranks title,
 * tags and paths above body prose. It is deliberately not a vector search:
 * results are explainable and work offline. Archive/BM25 fusion lives in the
 * service; this module only ranks cards.
 */
import { clip, renderRecordLine, tokenize, tokenList } from './engine.js'
import { KIND_LABELS } from './config.js'

const FIELD_WEIGHTS = {
  title: 3.2,
  tags: 2.8,
  paths: 2.6,
  content: 1.2,
  evidence: 0.45,
}

/**
 * Small bilingual engineering lexicon. A token hit in either language counts
 * for the original cue token, so "构建命令" can find a card that says
 * "build script" without pretending to be an embedding model.
 */
const SYNONYMS = {
  构建: ['build', '编译', '打包'],
  build: ['构建', '编译', '打包'],
  测试: ['test', 'pytest', 'vitest'],
  test: ['测试', 'pytest', 'vitest'],
  pytest: ['测试', 'test'],
  vitest: ['测试', 'test'],
  启动: ['start', 'dev', '运行'],
  start: ['启动', 'run', 'dev'],
  dev: ['启动', '开发'],
  运行: ['run', 'start'],
  run: ['运行', '启动'],
  部署: ['deploy', 'release', '发布'],
  deploy: ['部署', 'release', '发布'],
  验证: ['verify', 'check', '校验', '检查'],
  verify: ['验证', '校验', '检查', 'check'],
  check: ['检查', '校验', '验证'],
  检查: ['check', 'verify', '校验'],
  校验: ['check', 'verify', '验证'],
  端口: ['port'],
  port: ['端口'],
  安装: ['install'],
  install: ['安装', '依赖'],
  依赖: ['dependency', 'dependencies', 'install'],
  dependencies: ['依赖'],
  dependency: ['依赖'],
  包管: ['package', 'pnpm', 'npm', 'yarn'],
  管理: ['manager', 'package'],
  package: ['包', '包管'],
  manager: ['管理'],
  命令: ['command', 'script', 'cmd', 'run'],
  command: ['命令', '脚本'],
  script: ['脚本', '命令', 'run'],
  脚本: ['script', '命令', 'run'],
  配置: ['config', 'configuration'],
  config: ['配置'],
  路径: ['path', 'dir', 'directory'],
  path: ['路径', '目录'],
  目录: ['路径', 'dir', 'directory'],
  文件: ['file'],
  file: ['文件'],
  决策: ['decision', 'decide', '决定'],
  decision: ['决策', '决定'],
  决定: ['决策', 'decision'],
  踩坑: ['pitfall', '坑', '问题'],
  pitfall: ['踩坑', '坑', '问题', 'bug'],
  报错: ['error', 'exception', 'bug'],
  错误: ['error', 'bug', '报错'],
  error: ['报错', '错误', 'bug'],
  bug: ['报错', '错误', '踩坑', '问题'],
  问题: ['issue', 'problem', 'bug', 'pitfall'],
  偏好: ['preference', 'prefer'],
  preference: ['偏好'],
  约定: ['convention', '规范'],
  convention: ['约定', '规范'],
  规范: ['约定', 'convention'],
  记忆: ['memory', 'mem'],
  memory: ['记忆'],
  经验: ['experience', 'lesson'],
  lesson: ['经验'],
  修复: ['fix', '解决'],
  fix: ['修复', '解决'],
  解决: ['fix', '修复'],
  原因: ['reason', 'cause', '根因'],
  根因: ['原因', 'cause'],
  cause: ['原因', '根因'],
  性能: ['performance', 'perf'],
  performance: ['性能', 'perf'],
  版本: ['version'],
  version: ['版本'],
  工作区: ['workspace'],
  workspace: ['工作区'],
  插件: ['plugin'],
  plugin: ['插件'],
  文档: ['doc', 'docs', 'readme'],
  readme: ['文档', 'docs'],
}

function tokenWeight(token) {
  if (/[a-z0-9]/.test(token)) return token.length >= 4 ? 1.3 : 1.1
  return token.length >= 2 ? 1.0 : 0.6
}

function normalizePhrase(text) {
  return String(text ?? '').toLowerCase().replace(/\s+/g, '')
}

/** Score one card against a cue. Exported for focused tests. */
export function scoreCard(record, cue) {
  const cueTokens = [...new Set(tokenList(cue))]
  if (cueTokens.length === 0) return { score: 0, coverage: 0, matchedFields: [], strong: false }
  const fields = {
    title: tokenize(`${record.title || ''} ${KIND_LABELS[record.kind] || record.kind || ''}`),
    tags: tokenize(Array.isArray(record.tags) ? record.tags.join(' ') : ''),
    paths: tokenize(Array.isArray(record.paths) ? record.paths.join(' ') : ''),
    content: tokenize(record.content || ''),
    evidence: tokenize(record.evidence || ''),
  }
  const maxField = FIELD_WEIGHTS.title
  let weighted = 0
  let maxTotal = 0
  let matchedTokens = 0
  let latinHits = 0
  const latinCueTokens = cueTokens.filter((token) => /[a-z0-9]/.test(token))
  const matchedFields = new Set()
  for (const token of cueTokens) {
    const weight = tokenWeight(token)
    maxTotal += weight * maxField
    let best = 0
    let bestField = ''
    const alternatives = [token, ...(SYNONYMS[token] || [])]
    for (const alternative of alternatives) {
      for (const [name, tokens] of Object.entries(fields)) {
        if (tokens.has(alternative) && FIELD_WEIGHTS[name] > best) {
          best = FIELD_WEIGHTS[name]
          bestField = name
        }
      }
    }
    if (best > 0) {
      matchedTokens += 1
      matchedFields.add(bestField)
      weighted += weight * best
      if (/[a-z0-9]/.test(token)) latinHits += 1
    }
  }
  let score = maxTotal > 0 ? weighted / maxTotal : 0
  const coverage = cueTokens.length > 0 ? matchedTokens / cueTokens.length : 0
  // A missed Latin identifier ("BetaUniqueToken") must not be erased by matching
  // generic Chinese words ("流水线"). This keeps cross-workspace queries honest.
  const latinPenalty =
    latinCueTokens.length > 0
      ? latinHits === 0
        ? 0.35
        : 0.75 + 0.25 * (latinHits / latinCueTokens.length)
      : 1
  const cueNorm = normalizePhrase(cue)
  const titleNorm = normalizePhrase(record.title || '')
  const titleHit = titleNorm.length >= 2 && (cueNorm === titleNorm || (titleNorm.length >= 4 && cueNorm.includes(titleNorm)))
  let phraseBonus = 0
  if (titleHit) phraseBonus += 0.3
  if (Array.isArray(record.tags)) {
    for (const tag of record.tags) {
      const tagNorm = normalizePhrase(tag)
      if (tagNorm.length >= 2 && cueNorm.includes(tagNorm)) {
        phraseBonus += 0.18
        break
      }
    }
  }
  score = Math.min(1, score * latinPenalty + phraseBonus)
  const structuralHit = matchedFields.has('title') || matchedFields.has('tags') || matchedFields.has('paths')
  const strong =
    titleHit || (score >= 0.5 && (structuralHit || matchedTokens >= 2) && (latinCueTokens.length === 0 || latinHits > 0))
  return {
    score: Number(score.toFixed(4)),
    coverage: Number(coverage.toFixed(4)),
    matchedFields: [...matchedFields],
    matchedTokens,
    strong,
    titleHit,
  }
}

/**
 * Rank scoped cards for a cue.
 * @param records - all memory records.
 * @param cue - user clue.
 * @param config - resolved config.
 * @param options - { scope: 'auto'|'all'|'global'|'workspace', workspaceKey, limit }.
 */
export function recallCards(records, cue, config, options = {}) {
  const scope = options.scope || 'auto'
  const workspaceKey = options.workspaceKey || ''
  const limit = Math.max(1, Math.min(config.selection.maxRecalled, Number(options.limit) || config.selection.maxRecalled))
  const allowed = records.filter((record) => {
    if (!record || record.status !== 'valid') return false
    if (scope === 'all') return true
    if (scope === 'global') return record.scope === 'global'
    if (scope === 'workspace') {
      return record.scope === 'workspace' && (!workspaceKey || record.workspaceKey === workspaceKey)
    }
    // auto: global plus the current workspace only
    if (record.scope === 'global') return true
    return Boolean(workspaceKey) && record.scope === 'workspace' && record.workspaceKey === workspaceKey
  })

  const ranked = []
  for (const record of allowed) {
    const scored = scoreCard(record, cue)
    if (scored.score <= 0.04) continue
    ranked.push({ record, ...scored })
  }
  // Stronger and more complete hits first; then updated/last-used recency as a
  // small tiebreaker only (never enough to overpower a lexical match).
  ranked.sort((a, b) => {
    if (a.strong !== b.strong) return a.strong ? -1 : 1
    if (b.score !== a.score) return b.score - a.score
    const at = Date.parse(b.record.updatedAt || b.record.createdAt || 0) || 0
    const bt = Date.parse(a.record.updatedAt || a.record.createdAt || 0) || 0
    return at - bt || (a.record.id < b.record.id ? -1 : 1)
  })

  const minScore = config.recall.minCardScore
  const eligible = ranked.filter((row) => row.score >= minScore)
  const top = ranked[0] || null
  const second = ranked[1] || null
  const ambiguousTop =
    top !== null &&
    second !== null &&
    !top.strong &&
    top.score - second.score < config.recall.ambiguousGap
  const confirmed = eligible.length > 0 && !ambiguousTop && (eligible[0].strong || eligible[0].score >= 0.55)

  const lineOf = (row) => renderRecordLine(row.record)
  const items = confirmed
    ? eligible.slice(0, limit).map((row) => ({
        record: row.record,
        id: row.record.id,
        line: lineOf(row),
        score: row.score,
        strong: row.strong,
      }))
    : []

  const toCandidate = (row, index) => ({
    source: 'card',
    id: row.record.id,
    title: row.record.title,
    kind: row.record.kind,
    kindLabel: KIND_LABELS[row.record.kind] || row.record.kind,
    scope: row.record.scope,
    workspace: row.record.workspace || null,
    score: row.score,
    strong: row.strong,
    matchedFields: row.matchedFields,
    excerpt: clip(row.record.content, 180),
    why: `匹配字段：${row.matchedFields.join('、') || '无'}；加权得分 ${row.score.toFixed(2)}`,
    rank: index + 1,
  })

  return {
    status: items.length > 0 ? 'matched' : ranked.length > 0 ? 'ambiguous' : 'not_found',
    confirmed,
    items,
    candidates: ranked.slice(0, config.selection.maxCardCandidates).map(toCandidate),
    topScore: top ? top.score : 0,
    scored: allowed.length,
  }
}
