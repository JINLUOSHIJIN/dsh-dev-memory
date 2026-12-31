import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveConfig } from '../src/config.js'
import {
  buildSnapshot,
  computeHeat,
  estimateTokens,
  renderSnapshotText,
  runLifecycle,
  tokenList,
  workspaceKey,
} from '../src/engine.js'
import { recallCards, scoreCard } from '../src/recall.js'
import { ArchiveIndex } from '../src/archive-index.js'

const NOW = Date.parse('2026-12-30T06:00:00.000Z')

function card(overrides = {}) {
  return {
    id: overrides.id || `dm-${Math.random().toString(36).slice(2, 8)}`,
    title: '测试卡片',
    content: '测试内容',
    kind: 'note',
    scope: 'workspace',
    workspace: 'C:\\work\\alpha',
    workspaceKey: 'C:\\work\\alpha',
    tags: [],
    paths: [],
    evidence: 'test evidence',
    confidence: 'confirmed',
    origin: 'tool',
    pinned: false,
    recallOnly: false,
    tier: 'hot',
    status: 'valid',
    createdAt: new Date(NOW - 86400000).toISOString(),
    updatedAt: new Date(NOW - 86400000).toISOString(),
    lastUsedAt: null,
    useCount: 0,
    strength: 0.6,
    ...overrides,
  }
}

test('token estimate and lexical tokens are stable for mixed Chinese/code text', () => {
  assert.equal(estimateTokens('端口冲突'), 4)
  assert.equal(estimateTokens('pnpm run build'), 4)
  const tokens = tokenList('pnpm run build 端口冲突 devmem_remember')
  assert.ok(tokens.includes('pnpm'))
  assert.ok(tokens.includes('build'))
  assert.ok(tokens.includes('端口'))
  assert.ok(tokens.includes('devmem'))
  assert.ok(tokens.includes('remember'))
})

test('workspace keys are normalized case-insensitively', () => {
  assert.equal(workspaceKey('C:/Work/Alpha/'), workspaceKey('c:\\work\\alpha'))
})

test('buildSnapshot keeps global/project scopes separate and budgets independent', () => {
  const config = resolveConfig({})
  const alphaKey = workspaceKey('C:\\work\\alpha')
  const betaKey = workspaceKey('C:\\work\\beta')
  const records = [
    card({ id: 'g-pin', scope: 'global', workspace: null, workspaceKey: null, title: '全局偏好', content: '回答简短', pinned: true, tier: 'pinned' }),
    card({ id: 'a-pin', title: '项目固定要点', content: '统一使用 pnpm', workspaceKey: alphaKey, workspace: 'C:\\work\\alpha', pinned: true, tier: 'pinned' }),
    card({ id: 'a-hot', title: 'Alpha 决策', content: '端口 3000', workspaceKey: alphaKey, workspace: 'C:\\work\\alpha' }),
    card({ id: 'b-hot', title: 'Beta 决策', content: '端口 4000', workspaceKey: betaKey, workspace: 'C:\\work\\beta' }),
    card({ id: 'g-hot', scope: 'global', workspace: null, workspaceKey: null, title: '全局活跃', content: '使用中文汇报' }),
    card({ id: 'b-cold', title: 'Beta 冷记忆', content: '很久以前', workspaceKey: betaKey, workspace: 'C:\\work\\beta', tier: 'cold' }),
  ]
  const alpha = { key: alphaKey, path: 'C:\\work\\alpha', title: 'alpha', detected: { packageName: 'alpha', scripts: ['build', 'test'] }, mixedHint: '' }
  const snap = buildSnapshot({ records, workspace: alpha, config, now: NOW })
  assert.deepEqual(snap.globalPinned.map((i) => i.id), ['g-pin'])
  assert.deepEqual(snap.projectPinned.map((i) => i.id), ['a-pin'])
  const activeIds = snap.active.map((i) => i.id)
  assert.ok(activeIds.includes('a-hot'))
  assert.ok(activeIds.includes('g-hot'))
  assert.ok(!activeIds.includes('b-hot'))
  assert.ok(!activeIds.includes('b-cold'))
  assert.ok(snap.tokens.active <= config.budgets.active)
  assert.ok(snap.tokens.globalPinned <= config.budgets.globalPinned)
  assert.ok(snap.tokens.projectPinned <= config.budgets.workspacePinned)
  const text = renderSnapshotText(snap, null, NOW, config)
  assert.match(text, /全局偏好/)
  assert.match(text, /项目要点与经验年轮/)
  assert.match(text, /工作区档案/)
  assert.match(text, /本轮无召回/)
  assert.ok(!text.includes('Beta 决策'))
  assert.ok(!text.includes('Beta 冷记忆'))
})

test('growth ring is injected inside the project budget with its version', () => {
  const config = resolveConfig({})
  const key = workspaceKey('C:\\work\\alpha')
  const ring = { workspaceKey: key, version: 2, summary: 'Alpha：decision：端口 3000', sourceIds: ['a-hot'], reliability: 0.72, builtAt: new Date(NOW).toISOString() }
  const snap = buildSnapshot({
    records: [card({ id: 'a-hot', title: 'Alpha 决策', content: '端口 3000', workspaceKey: key })],
    workspace: { key, path: 'C:\\work\\alpha', title: 'alpha', detected: {}, mixedHint: '' },
    config,
    now: NOW,
    ring,
  })
  assert.equal(snap.ring.version, 2)
  assert.ok(snap.tokens.ring > 0)
  assert.ok(snap.tokens.projectPinned <= config.budgets.workspacePinned)
  const text = renderSnapshotText(snap, null, NOW, config)
  assert.match(text, /经验年轮 v2/)
})

test('recall ranks identifier/path/tag matches and rejects unrelated cues', () => {
  const config = resolveConfig({})
  const key = workspaceKey('C:\\work\\alpha')
  const records = [
    card({
      id: 'port',
      title: 'AgentCommunityDay 与 Floral 的默认端口冲突',
      content: '两者都默认占用 8787，同时启动前先查端口并改用环境变量。',
      kind: 'pitfall',
      tags: ['端口', 'AgentCommunityDay', 'Floral'],
      workspaceKey: key,
    }),
    card({
      id: 'pnpm',
      title: '包管理统一使用 pnpm',
      content: '安装依赖用 pnpm install；脚本用 pnpm run build/test/typecheck。',
      kind: 'convention',
      tags: ['pnpm', 'package-manager'],
      workspaceKey: key,
    }),
    card({
      id: 'design',
      title: '记忆插件采用工作区级分层注入',
      content: '全局偏好、项目要点、活跃记忆、线索召回各有独立预算。',
      kind: 'decision',
      tags: ['dsh', 'memory'],
      workspaceKey: key,
    }),
  ]
  const port = recallCards(records, '端口冲突 8787', config, { scope: 'workspace', workspaceKey: key })
  assert.equal(port.status, 'matched')
  assert.equal(port.items[0].id, 'port')
  const pnpm = recallCards(records, 'pnpm 构建命令', config, { scope: 'workspace', workspaceKey: key })
  assert.equal(pnpm.status, 'matched')
  assert.equal(pnpm.items[0].id, 'pnpm')
  const dsh = recallCards(records, 'dsh memory 决策', config, { scope: 'workspace', workspaceKey: key })
  assert.equal(dsh.status, 'matched')
  assert.equal(dsh.items[0].id, 'design')
  const unrelated = recallCards(records, '量子纠缠和中子星并合', config, { scope: 'workspace', workspaceKey: key })
  assert.equal(unrelated.status, 'not_found')
  assert.equal(unrelated.items.length, 0)
})

test('recall scope filters workspace cards and can search globally', () => {
  const config = resolveConfig({})
  const a = workspaceKey('C:\\work\\alpha')
  const b = workspaceKey('C:\\work\\beta')
  const records = [
    card({ id: 'a', title: 'Alpha pnpm 配置', content: 'pnpm workspace', workspaceKey: a, workspace: 'C:\\work\\alpha' }),
    card({ id: 'b', title: 'Beta pnpm 配置', content: 'pnpm workspace', workspaceKey: b, workspace: 'C:\\work\\beta' }),
  ]
  const auto = recallCards(records, 'pnpm 配置', config, { scope: 'auto', workspaceKey: a })
  assert.deepEqual(auto.items.map((i) => i.id), ['a'])
  const all = recallCards(records, 'pnpm 配置', config, { scope: 'all', workspaceKey: a })
  assert.ok(all.items.length >= 1)
  assert.ok(all.candidates.some((c) => c.id === 'b'))
})

test('heat decays with inactivity and usage raises it', () => {
  const config = resolveConfig({})
  const fresh = card({ lastUsedAt: new Date(NOW - 3600000).toISOString(), useCount: 0, confidence: 'inferred', strength: 0.4 })
  const old = card({ lastUsedAt: new Date(NOW - 45 * 86400000).toISOString(), useCount: 0, confidence: 'inferred', strength: 0.4 })
  const used = card({ lastUsedAt: new Date(NOW - 3600000).toISOString(), useCount: 6, confidence: 'confirmed' })
  const hf = computeHeat(fresh, NOW, config.heat).heat
  const ho = computeHeat(old, NOW, config.heat).heat
  const hu = computeHeat(used, NOW, config.heat).heat
  assert.ok(hf > ho)
  assert.ok(hu > hf)
  const store = { list: () => [old], state: {} }
  const report = runLifecycle(store, config, NOW)
  assert.equal(old.tier, 'cold')
  assert.ok(report.changes.some((c) => c.id === old.id))
})

test('archive BM25 index finds scoped turns independent of recency', async () => {
  const config = resolveConfig({})
  const index = new ArchiveIndex(config.archiveIndex)
  const key = workspaceKey('C:\\work\\alpha')
  const entries = [
    { kind: 'turn', session_id: 's1', seq: 1, at: '2025-01-01T00:00:00.000Z', speaker: 'user', text: '我们决定端口改用 18787，因为 8787 被 Floral 占了。', workspace_key: key, cwd: 'C:\\work\\alpha' },
    { kind: 'turn', session_id: 's2', seq: 1, at: '2026-12-29T00:00:00.000Z', speaker: 'assistant', text: '今天天气不错，晚饭吃白米饭。', workspace_key: key, cwd: 'C:\\work\\alpha' },
    { kind: 'turn', session_id: 's3', seq: 1, at: '2026-12-29T00:00:00.000Z', speaker: 'user', text: 'Beta 项目端口 9999 的说明。', workspace_key: workspaceKey('C:\\work\\beta'), cwd: 'C:\\work\\beta' },
  ]
  for (const e of entries) index.addEntry(e)
  const hit = index.search('端口 18787 Floral 冲突', { limit: 3, scope: 'workspace', workspaceKey: key })
  assert.equal(hit.accepted, true)
  assert.equal(hit.items[0].session_id, 's1')
  const scoped = index.search('端口 9999', { limit: 3, scope: 'workspace', workspaceKey: key })
  assert.ok(scoped.items.every((i) => i.session_id !== 's3'))
  const all = index.search('端口 9999', { limit: 3, scope: 'all' })
  assert.equal(all.items[0].session_id, 's3')
  assert.equal(index.search('外星飞船曲率引擎', { scope: 'all' }).accepted, false)
})

test('scoreCard marks title/tag hits as strong', () => {
  const s = scoreCard(card({ title: 'GameAgentStudio 构建命令', content: '使用 pnpm build', tags: ['gameagentstudio'], paths: ['packages/gas'] }), 'GameAgentStudio build')
  assert.ok(s.strong)
  assert.ok(s.score >= 0.5)
})
