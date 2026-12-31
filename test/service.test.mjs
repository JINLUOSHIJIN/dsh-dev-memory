import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { resolveConfig } from '../src/config.js'
import { MemoryStore } from '../src/store.js'
import { ArchiveIndex } from '../src/archive-index.js'
import { WorkspaceDirectory } from '../src/projects.js'
import { MemoryService } from '../src/service.js'
import { workspaceKey } from '../src/engine.js'

const NOW = Date.parse('2026-12-30T06:00:00.000Z')

async function makeEnv(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'devmem-test-'))
  const dataDir = path.join(root, 'data')
  const alpha = path.join(root, 'alpha')
  const beta = path.join(root, 'beta')
  await fs.mkdir(path.join(alpha, 'src'), { recursive: true })
  await fs.mkdir(beta, { recursive: true })
  await fs.writeFile(
    path.join(alpha, 'package.json'),
    JSON.stringify({ name: 'alpha-app', version: '1.2.3', scripts: { build: 'vite build', test: 'vitest run' }, devDependencies: { vite: '^8.0.0', react: '^19.0.0' } }, null, 2),
  )
  await fs.writeFile(path.join(alpha, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n')
  await fs.writeFile(path.join(beta, 'package.json'), JSON.stringify({ name: 'beta-lib', version: '0.1.0', scripts: { build: 'tsc' } }))
  const config = resolveConfig({
    dataDir,
    autoLearn: { enabled: true, debounceMs: 500 },
    archive: { excludeWorkspaces: [] },
  })
  const store = new MemoryStore(dataDir)
  const archiveIndex = new ArchiveIndex(config.archiveIndex)
  const workspaceDirectory = new WorkspaceDirectory({ config, getRegistry: () => undefined })
  const nowRef = { value: NOW }
  const service = new MemoryService({
    config,
    store,
    archiveIndex,
    workspaceDirectory,
    now: () => nowRef.value,
  })
  await service.init()
  await Promise.all([service.ensureWorkspace(alpha), service.ensureWorkspace(beta)])
  t.after(async () => {
    await fs.rm(root, { recursive: true, force: true }).catch(() => undefined)
  })
  return { root, dataDir, alpha, beta, config, store, archiveIndex, workspaceDirectory, service, nowRef }
}

test('remember validates evidence and deduplicates/updates within scope', async (t) => {
  const { service, alpha } = await makeEnv(t)
  const missing = await service.remember({ title: '无来源', content: '不能保存' }, { cwd: alpha })
  assert.equal(missing.ok, false)
  assert.equal(missing.error.code, 'missing_evidence')

  const first = await service.remember(
    { title: '包管理统一 pnpm', content: '这个项目用 pnpm 安装依赖和执行脚本。', kind: 'convention', tags: ['pnpm'], evidence: '用户说：这个项目统一用 pnpm' },
    { cwd: alpha, origin: 'tool' },
  )
  assert.equal(first.ok, true)
  assert.equal(first.created, true)
  assert.equal(first.record.scope, 'workspace')
  assert.equal(first.record.workspaceKey, workspaceKey(alpha))

  const second = await service.remember(
    { title: '包管理统一 pnpm', content: '这个项目用 pnpm 安装依赖和执行脚本。', kind: 'convention', evidence: '再次确认' },
    { cwd: alpha },
  )
  assert.equal(second.ok, true)
  assert.equal(second.created, false)
  assert.equal(second.deduped, true)
  assert.equal(second.id, first.id)
  assert.equal(service.store.size(), 1)
  assert.equal(service.store.get(first.id).supportCount, 1)
  assert.equal(service.store.get(first.id).evidenceList.length, 2)

  const global = await service.remember(
    { title: '回答要简短', content: '回答技术问题时保持简洁。', kind: 'preference', scope: 'global', pinned: true, confidence: 'confirmed', evidence: '用户原话：回答技术问题时保持简洁' },
    { cwd: alpha },
  )
  assert.equal(global.record.scope, 'global')
  assert.equal(global.record.pinned, true)
  assert.equal(global.record.tier, 'pinned')
})

test('snapshot is workspace-scoped, layered and included in status', async (t) => {
  const { service, alpha, beta } = await makeEnv(t)
  await service.remember({ title: '全局偏好：中文回答', content: '始终用简短中文回答。', kind: 'preference', scope: 'global', pinned: true, confidence: 'confirmed', evidence: '用户要求' }, { cwd: alpha })
  await service.remember({ title: 'Alpha 固定约定', content: 'Alpha 使用 pnpm。', kind: 'convention', pinned: true, evidence: 'alpha/package.json + pnpm-lock.yaml' }, { cwd: alpha })
  await service.remember({ title: 'Alpha 端口', content: 'Alpha 使用 5173；Beta 使用 5174。', kind: 'fact', tags: ['端口'], evidence: 'vite 配置' }, { cwd: alpha })
  await service.remember({ title: 'Beta 专属决策', content: 'Beta 采用极简依赖。', kind: 'decision', evidence: 'beta package.json' }, { cwd: beta })

  const alphaSnap = service.snapshotFor(alpha, null)
  assert.match(alphaSnap.text, /全局偏好：中文回答/)
  assert.match(alphaSnap.text, /Alpha 固定约定/)
  assert.match(alphaSnap.text, /Alpha 端口/)
  assert.match(alphaSnap.text, /alpha-app@1\.2\.3/)
  assert.match(alphaSnap.text, /包管理 pnpm/)
  assert.ok(!alphaSnap.text.includes('Beta 专属决策'))
  assert.ok(alphaSnap.tokens.active <= service.config.budgets.active)
  assert.ok(alphaSnap.tokens.projectPinned <= service.config.budgets.workspacePinned)
  assert.ok(alphaSnap.tokens.globalPinned <= service.config.budgets.globalPinned)

  const betaSnap = service.snapshotFor(beta, null)
  assert.match(betaSnap.text, /Beta 专属决策/)
  assert.ok(!betaSnap.text.includes('Alpha 固定约定'))

  const status = await service.getStatus({ top: 5 }, { cwd: alpha })
  assert.equal(status.ok, true)
  assert.equal(status.counts.valid, 4)
  assert.ok(status.snapshot.globalPinned.length >= 1)
  assert.ok(status.snapshot.projectPinned.length >= 1)
})

test('recall matches cards, records recent recall into snapshot, and forget invalidates it', async (t) => {
  const { service, alpha } = await makeEnv(t)
  const port = await service.remember(
    { title: 'AgentCommunityDay 与 Floral 的端口冲突', content: '两者默认都占 8787；同时启动时改用环境变量。', kind: 'pitfall', tags: ['端口', '8787', 'AgentCommunityDay'], evidence: 'README 与启动脚本' },
    { cwd: alpha },
  )
  await service.remember({ title: 'pnpm 脚本', content: 'pnpm build 与 pnpm test。', kind: 'runbook', tags: ['pnpm'], evidence: 'package.json' }, { cwd: alpha })

  const hit = await service.recall({ cue: 'AgentCommunityDay 8787 端口冲突' }, { cwd: alpha, sessionId: 'session-test' })
  assert.equal(hit.ok, true)
  assert.equal(hit.status, 'matched')
  assert.equal(hit.items[0].source, 'card')
  assert.equal(hit.items[0].id, port.id)

  const live = service.liveRecall('session-test', NOW)
  assert.ok(live)
  assert.ok(live.items.some((item) => item.recordId === port.id))
  const snap = service.snapshotFor(alpha, 'session-test')
  assert.match(snap.text, /本线索召回（状态 matched/)
  assert.match(snap.text, /AgentCommunityDay 与 Floral 的端口冲突/)
  const used = service.store.get(port.id)
  assert.equal(used.useCount, 1)

  const cold = await service.forget({ id: port.id, mode: 'recall_only' })
  assert.equal(cold.ok, true)
  assert.equal(service.store.get(port.id).tier, 'cold')
  assert.equal(service.liveRecall('session-test', NOW), null)
  assert.ok(!service.snapshotFor(alpha, null).text.includes('AgentCommunityDay 与 Floral 的端口冲突'))

  const again = await service.recall({ cue: 'AgentCommunityDay 8787' }, { cwd: alpha, sessionId: 'session-test-2' })
  assert.equal(again.status, 'matched', 'recall-only cards stay reachable by cue')
  assert.equal(again.items[0].id, port.id)
  // The recalled item is included again through the recent-recall context, not as an active card.
  assert.ok(service.snapshotFor(alpha, 'session-test-2').text.includes('AgentCommunityDay'))
  assert.ok(!service.snapshotFor(alpha, null).text.includes('AgentCommunityDay'))
  assert.ok(!service.store.get(port.id).pinned)

  const del = await service.forget({ id: port.id, mode: 'delete' })
  assert.equal(del.ok, true)
  assert.equal(service.store.get(port.id), undefined)
  const missing = await service.recall({ cue: 'AgentCommunityDay 8787' }, { cwd: alpha, sessionId: 'session-test-3' })
  assert.notEqual(missing.status, 'matched')
})

test('forget supersede/allow_normal/unpin behave consistently', async (t) => {
  const { service, alpha } = await makeEnv(t)
  const oldRec = await service.remember({ title: '端口旧值', content: '服务端口是 8000。', kind: 'fact', pinned: true, evidence: '旧配置' }, { cwd: alpha })
  const newRec = await service.remember({ title: '端口新值', content: '服务端口是 8080。', kind: 'fact', evidence: '新配置', supersedes: oldRec.id }, { cwd: alpha })
  assert.equal(service.store.get(oldRec.id).status, 'superseded')
  assert.equal(service.store.get(newRec.id).supersedes, oldRec.id)
  assert.ok(!service.snapshotFor(alpha).text.includes('端口旧值'))

  const ro = await service.forget({ id: newRec.id, mode: 'recall_only' })
  assert.equal(ro.ok, true)
  assert.equal(service.store.get(newRec.id).recallOnly, true)
  const allowWithoutReason = await service.forget({ id: newRec.id, mode: 'allow_normal' })
  assert.equal(allowWithoutReason.ok, false)
  const allow = await service.forget({ id: newRec.id, mode: 'allow_normal', reason: '用户说可以主动提醒' })
  assert.equal(allow.ok, true)
  assert.equal(service.store.get(newRec.id).tier, 'hot')

  const pin = await service.forget({ id: newRec.id, mode: 'pin' })
  assert.equal(pin.ok, true)
  assert.equal(service.store.get(newRec.id).pinned, true)
  const unpin = await service.forget({ id: newRec.id, mode: 'unpin' })
  assert.equal(unpin.ok, true)
  assert.equal(service.store.get(newRec.id).pinned, false)
})

test('consolidate extracts experience, builds a growth ring, and fuses repeated evidence', async (t) => {
  const { service, store, alpha, nowRef } = await makeEnv(t)
  const key = workspaceKey(alpha)
  const turn = (seq, speaker, text, extra = {}) => ({
    kind: 'turn',
    session_id: 'sess-learn-1',
    seq,
    at: '2026-12-29T08:00:00.000Z',
    speaker,
    text,
    cwd: alpha,
    workspace_key: key,
    redacted: false,
    ...extra,
  })
  await store.archiveTurn(turn(1, 'user', '以后记住：回答技术问题时用简短中文概述。'))
  await store.archiveTurn(turn(2, 'user', '这个项目统一用 pnpm，不要用 npm。'))
  await store.archiveTurn(turn(3, 'user', '我们决定端口改用 18787，避免和另一个本地服务冲突。'))
  await store.archiveTurn(turn(4, 'assistant', '根因是旧的 8787 端口被占用；修复方法是在启动前先检查端口并改用 18787。'))
  await store.archiveTurn(turn(5, 'assistant', '```bash\npnpm build && pnpm test\n```'))
  await store.archiveTurn(turn(6, 'user', '这个项目为什么用 pnpm 呀？'))

  const report = await service.consolidate({ force: true }, { cwd: alpha })
  assert.equal(report.ok, true)
  assert.ok(report.processedTurns >= 5)
  assert.ok(report.created >= 2, `expected auto-created memories, got ${JSON.stringify(report)}`)
  const valid = (await service.list({ status: 'valid', scope: 'all' })).items
  const kinds = new Set(valid.map((item) => item.kind))
  assert.ok(kinds.has('preference'), `kinds: ${[...kinds]}`)
  assert.ok(kinds.has('decision'), `kinds: ${[...kinds]}`)
  assert.ok(kinds.has('pitfall'), `kinds: ${[...kinds]}`)
  assert.ok(kinds.has('runbook'), `kinds: ${[...kinds]}`)
  const prefGlobal = valid.find((item) => item.kind === 'preference' && /回答/.test(item.content))
  const prefProject = valid.find((item) => (item.kind === 'preference' || item.kind === 'convention') && /pnpm/.test(item.content))
  assert.ok(prefGlobal && prefProject)
  assert.equal(prefGlobal.scope, 'global', 'a general preference defaults to global')
  assert.equal(prefGlobal.confidence, 'confirmed')
  assert.equal(prefProject.scope, 'workspace', 'a project-scoped preference stays in the workspace')
  assert.equal(prefGlobal.origin, 'auto')
  assert.ok(valid.every((item) => item.evidence && item.evidence.length > 0))

  const state = await service.getState()
  const ring = state.rings[key]
  assert.ok(ring, 'growth ring built for alpha')
  assert.equal(ring.version, 1)
  assert.ok(ring.summary.length > 0)
  assert.ok(state.learning.totals.created >= 2)
  assert.ok(state.recentReflections.length === 0)

  const snap = service.snapshotFor(alpha)
  assert.match(snap.text, /经验年轮 v1/)
  assert.match(snap.text, /统一用 pnpm/)

  // Re-running without new turns must not add duplicates or bump the ring.
  const before = store.size()
  await store.saveState()
  const again = await service.consolidate({ force: true }, { cwd: alpha })
  assert.equal(again.created, 0)
  assert.equal(again.merged, 0)
  assert.equal(store.size(), before)
  assert.equal((await service.getState()).rings[key].version, 1)

  // A repeated statement in another session fuses into the existing card and
  // increases its evidence/support count instead of creating a duplicate.
  await store.archiveTurn({
    ...turn(1, 'user', '以后都记住，这个项目统一用 pnpm，不要用 npm。'),
    session_id: 'sess-learn-2',
    at: '2026-12-30T03:00:00.000Z',
  })
  const fused = await service.consolidate({ force: true }, { cwd: alpha })
  assert.ok(fused.merged >= 1, `expected fusion, got ${JSON.stringify(fused)}`)
  const prefAfter = (await service.list({ status: 'valid', scope: 'all' })).items.filter((item) => (item.kind === 'preference' || item.kind === 'convention') && /pnpm/.test(item.content))
  assert.equal(prefAfter.length, 1)
  assert.ok(prefAfter[0].supportCount >= 2)
  assert.ok(prefAfter[0].evidenceList.length >= 2)
})

test('reflection adds grounded lessons, updates ring summary, and rejects evidence-less lessons', async (t) => {
  const { service, alpha } = await makeEnv(t)
  const bad = await service.reflect({ summary: '尝试反思', lessons: [{ title: '没有来源', content: '凭空断言', kind: 'fact' }] }, { cwd: alpha, sessionId: 's-reflection' })
  assert.equal(bad.ok, false)
  assert.equal(bad.error.code, 'missing_evidence')

  const result = await service.reflect(
    {
      summary: '完成了记忆插件核心实现，并验证了跨工作区隔离。',
      lessons: [
        { title: '记忆注入必须按工作区隔离', content: '工作区记忆只在对应 cwd 注入；跨项目偏好用 global。', kind: 'decision', tags: ['dsh', 'memory'], evidence: '实现与测试 test/engine.test.mjs', confidence: 'confirmed' },
        { title: '每个固定项预算独立', content: '全局偏好、项目要点、活跃、召回各自限额，不互相借用。', kind: 'convention', evidence: 'snapshot 测试断言' },
      ],
    },
    { cwd: alpha, sessionId: 's-reflection' },
  )
  assert.equal(result.ok, true)
  assert.equal(result.lessons.length, 2)
  assert.ok(result.rings.length >= 1)
  const state = await service.getState()
  assert.equal(state.recentReflections.length, 1)
  assert.match(state.recentReflections[0].summary, /完成了记忆插件核心实现/)
  const ring = state.rings[workspaceKey(alpha)]
  assert.ok(ring.summary.includes('近期总结'))
  assert.match(ring.summary, /记忆插件/)
  const snap = service.snapshotFor(alpha)
  assert.match(snap.text, /近期总结/)
})

test('cross-workspace search and auto vs all recall scopes are distinct', async (t) => {
  const { service, alpha, beta } = await makeEnv(t)
  await service.remember({ title: 'AlphaUniqueToken 流水线', content: 'AlphaUniqueToken 走本地构建。', kind: 'runbook', evidence: 'alpha' }, { cwd: alpha })
  await service.remember({ title: 'BetaUniqueToken 流水线', content: 'BetaUniqueToken 走云端发布。', kind: 'runbook', evidence: 'beta' }, { cwd: beta })
  const auto = await service.recall({ cue: 'BetaUniqueToken 流水线' }, { cwd: alpha, sessionId: 's-cross' })
  assert.notEqual(auto.status, 'matched')
  assert.ok(!auto.items.some((item) => item.id && item.title && item.title.includes('BetaUniqueToken')))
  const all = await service.recall({ cue: 'BetaUniqueToken 流水线', scope: 'all' }, { cwd: alpha, sessionId: 's-cross-all' })
  assert.equal(all.status, 'matched')
  assert.ok(all.items.some((item) => item.title && item.title.includes('BetaUniqueToken')))
  const uiSearch = await service.search({ q: 'BetaUniqueToken', scope: 'all' })
  assert.equal(uiSearch.status, 'matched')
})

test('update by id preserves omitted fields; reflect update never unpins', async (t) => {
  const { service, alpha, store } = await makeEnv(t)
  const original = await service.remember(
    { title: '全局回答偏好', content: '原内容', kind: 'preference', scope: 'global', pinned: true, confidence: 'confirmed', tags: ['回答'], paths: ['docs/style.md'], evidence: '用户原话' },
    { cwd: alpha },
  )
  const updated = await service.remember({ id: original.id, content: '更新后的内容', evidence: '新的用户原话' }, { cwd: alpha })
  assert.equal(updated.ok, true)
  assert.equal(updated.record.title, '全局回答偏好')
  assert.equal(updated.record.content, '更新后的内容')
  assert.equal(updated.record.scope, 'global')
  assert.equal(updated.record.pinned, true)
  assert.equal(updated.record.kind, 'preference')
  assert.equal(updated.record.confidence, 'confirmed')
  assert.deepEqual(updated.record.tags, ['回答'])
  assert.deepEqual(updated.record.paths, ['docs/style.md'])
  assert.equal(updated.record.evidence, '新的用户原话')
  assert.equal(store.get(original.id).pinned, true)

  const reflected = await service.reflect(
    { summary: '只改内容', lessons: [{ id: original.id, title: '全局回答偏好', content: '反思更新后的内容', evidence: '反思依据', kind: 'preference' }] },
    { cwd: alpha, sessionId: 's-reflect-update' },
  )
  assert.equal(reflected.ok, true)
  const after = store.get(original.id)
  assert.equal(after.pinned, true, 'reflection without pinned must not unpin')
  assert.equal(after.scope, 'global')
  assert.equal(after.confidence, 'confirmed')
  assert.equal(after.content, '反思更新后的内容')
})

test('long matching cards are compacted into the recall budget instead of dropped', async (t) => {
  const { service, alpha } = await makeEnv(t)
  const longContent = '这是一段很长的项目说明。'.repeat(170) + '结尾唯一标记LONGTAIL'
  const rec = await service.remember(
    { title: '超长卡片唯一标题', content: longContent, kind: 'fact', tags: ['longunique'], evidence: '长文测试' },
    { cwd: alpha },
  )
  assert.equal(rec.ok, true)
  const hit = await service.recall({ cue: 'longunique 超长卡片', limit: 1 }, { cwd: alpha, sessionId: 's-long' })
  assert.equal(hit.status, 'matched')
  assert.equal(hit.items[0].id, rec.id)
  assert.ok(hit.tokens.used <= service.config.budgets.recall)
  assert.ok(hit.items[0].line.length < 1200, 'line was compacted')
  assert.match(hit.items[0].line, /超长卡片唯一标题/)
  const snap = service.snapshotFor(alpha, 's-long')
  assert.match(snap.text, /超长卡片唯一标题/)
})

test('scope=workspace without cwd is rejected; UI search may still scan all workspaces', async (t) => {
  const { service, alpha } = await makeEnv(t)
  await service.remember({ title: 'Alpha 工作区事实', content: 'Alpha 的端口是 5173。', kind: 'fact', evidence: 'vite 配置' }, { cwd: alpha })
  const denied = await service.recall({ cue: 'Alpha 端口', scope: 'workspace' }, { cwd: '', sessionId: 's-no-cwd' })
  assert.equal(denied.ok, false)
  assert.equal(denied.error.code, 'missing_workspace')
  const ui = await service.search({ q: 'Alpha 端口', scope: 'workspace' })
  assert.equal(ui.ok, true)
  assert.equal(ui.status, 'matched')
})

test('delete and edit invalidate live recall and rebuild/remove growth rings', async (t) => {
  const { service, alpha, store } = await makeEnv(t)
  const key = workspaceKey(alpha)
  const rec = await service.remember(
    { title: 'Alpha 发布检查清单', content: '发布前先跑 pnpm test 和 typecheck。', kind: 'runbook', tags: ['releasecheck'], pinned: true, evidence: '发布脚本' },
    { cwd: alpha },
  )
  assert.ok((await service.getState()).rings[key], 'pinned project card creates a ring')

  const hit = await service.recall({ cue: 'releasecheck 发布检查', limit: 1 }, { cwd: alpha, sessionId: 's-ring' })
  assert.equal(hit.status, 'matched')
  assert.ok(service.liveRecall('s-ring', NOW))

  const edited = await service.remember({ id: rec.id, content: '发布前先跑 pnpm test、typecheck 和构建。', evidence: '更新后的发布脚本' }, { cwd: alpha })
  assert.equal(edited.ok, true)
  assert.equal(service.liveRecall('s-ring', NOW), null, 'old recalled line is invalidated on edit')
  assert.ok(!service.snapshotFor(alpha, 's-ring').text.includes('发布前先跑 pnpm test 和 typecheck'))
  assert.ok(service.snapshotFor(alpha, null).text.includes('发布前先跑 pnpm test、typecheck 和构建'))

  const hit2 = await service.recall({ cue: 'releasecheck 发布检查', limit: 1 }, { cwd: alpha, sessionId: 's-ring-2' })
  assert.equal(hit2.status, 'matched')
  assert.ok(service.liveRecall('s-ring-2', NOW))
  await service.forget({ id: rec.id, mode: 'delete' })
  assert.equal(service.liveRecall('s-ring-2', NOW), null, 'deleted card is dropped from live recall')
  assert.equal((await service.getState()).rings[key] || null, null, 'stale ring is removed when no sources remain')
  assert.ok(!service.snapshotFor(alpha, null).text.includes('Alpha 发布检查清单'))
  assert.equal(store.get(rec.id), undefined)
})

test('auto-learn candidate cap leaves the tail for the next run instead of skipping it', async (t) => {
  const { service, store, alpha } = await makeEnv(t)
  service.config.autoLearn.maxCandidatesPerRun = 1
  const key = workspaceKey(alpha)
  await store.archiveTurn({ kind: 'turn', session_id: 's-cap', seq: 1, at: '2026-12-29T08:00:00.000Z', speaker: 'user', text: '以后记住：回答要简短，不要写长段落。', cwd: alpha, workspace_key: key, redacted: false })
  await store.archiveTurn({ kind: 'turn', session_id: 's-cap', seq: 2, at: '2026-12-29T08:01:00.000Z', speaker: 'user', text: '我们决定采用 pnpm 作为统一的包管理器。', cwd: alpha, workspace_key: key, redacted: false })
  const first = await service.consolidate({ force: true }, { cwd: alpha })
  assert.equal(first.created, 1)
  assert.equal(first.processedTurns, 1)
  assert.match(first.note, /候选上限/)
  const second = await service.consolidate({ force: true }, { cwd: alpha })
  assert.equal(second.created, 1)
  assert.equal(second.processedTurns, 1)
  const third = await service.consolidate({ force: true }, { cwd: alpha })
  assert.equal(third.created, 0)
  assert.equal(third.processedTurns, 0)
  assert.equal(store.state.learnedWatermarks['s-cap'], 2)
})

test('backfill skips fork-inherited prefix and side sessions, and is idempotent', async (t) => {
  const { service, store, alpha } = await makeEnv(t)
  const key = workspaceKey(alpha)
  const msg = (kind, text) => ({ role: 'user', source: { kind }, content: [{ type: 'text', text }] })
  const assistant = (text) => ({ role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text }] })
  const events = [
    { type: 'user/message', seq: 0, time: NOW - 5000, data: { message: msg('user', '以后记住：这条是继承的父会话规则，不应重复归档。') } },
    { type: 'assistant/message', seq: 1, time: NOW - 4000, data: { message: assistant('继承的助手回复。') } },
    { type: 'user/message', seq: 2, time: NOW - 3000, data: { message: msg('user', '我们决定 Alpha 新规则使用 pnpm。') } },
    { type: 'assistant/message', seq: 3, time: NOW - 2000, data: { message: assistant('根因是 npm 锁文件冲突；修复方法是统一 pnpm。') } },
    { type: 'user/message', seq: 4, time: NOW - 1000, data: { message: { source: { kind: 'agent-message' }, content: [{ type: 'text', text: 'Agent helper sent a message: 子代理回报，不是用户原话。' }] } } },
  ]
  await store.archiveTurn({ kind: 'turn', session_id: 'sess-legacy-synthetic', seq: 1, at: '2026-12-29T07:59:00.000Z', speaker: 'user', text: '[SCHEDULE REMINDER BATCH] This is a scheduled message from the user reminders_json: [].', cwd: alpha, workspace_key: key, redacted: false })
  await store.archiveTurn({ kind: 'turn', session_id: 'sess-fork', seq: 4, at: '2026-12-29T07:58:00.000Z', speaker: 'user', text: 'Agent helper sent a message: 子代理回报，不是用户原话。', cwd: alpha, workspace_key: key, redacted: false })
  service.getSessionQuery = () => ({
    async listSessions() {
      return [{ id: 'sess-fork' }, { id: 'sess-side' }]
    },
    async readSession(id) {
      if (id === 'sess-fork') return { session: { id: 'sess-fork', cwd: alpha, origin: 'user', isSeeded: true }, inheritedEventCount: 2, events }
      return { session: { id: 'sess-side', cwd: alpha, origin: 'side', isSeeded: true }, inheritedEventCount: 2, events }
    },
  })
  const first = await service.archiveOp({ action: 'backfill' })
  assert.equal(first.ok, true)
  assert.equal(first.turnsArchived, 2)
  assert.equal(first.skippedOrigin, 1)
  assert.equal(first.removedSynthetic, 1)
  assert.equal(first.removedNonUser, 1)
  const lines = (await store.readArchiveLines()).filter((entry) => entry.session_id === 'sess-fork')
  assert.deepEqual(lines.map((entry) => entry.seq), [2, 3])
  assert.equal((await store.readArchiveLines()).filter((entry) => entry.session_id === 'sess-legacy-synthetic').length, 0)
  assert.ok(!lines.some((entry) => entry.text.includes('继承的父会话')))
  const second = await service.archiveOp({ action: 'backfill' })
  assert.equal(second.ok, true)
  assert.equal(second.turnsArchived, 0)
  assert.equal((await store.readArchiveLines()).filter((entry) => entry.session_id === 'sess-fork').length, 2)
})

test('UI search applies workspace filter to both cards and archive; global excludes archive', async (t) => {
  const { service, store, alpha, beta } = await makeEnv(t)
  await service.remember({ title: 'Alpha SearchToken 卡', content: 'Alpha SearchToken 内容', kind: 'fact', evidence: 'alpha' }, { cwd: alpha })
  await service.remember({ title: 'Beta SearchToken 卡', content: 'Beta SearchToken 内容', kind: 'fact', evidence: 'beta' }, { cwd: beta })
  await service.remember({ title: '全局 SearchToken 卡', content: '全局 SearchToken 内容', kind: 'fact', scope: 'global', evidence: 'global' }, { cwd: alpha })
  await store.archiveTurn({ kind: 'turn', session_id: 's-arch-a', seq: 1, at: '2026-12-29T08:00:00.000Z', speaker: 'user', text: 'Alpha SearchToken archive alpha note.', cwd: alpha, workspace_key: workspaceKey(alpha), redacted: false })
  await store.archiveTurn({ kind: 'turn', session_id: 's-arch-b', seq: 1, at: '2026-12-29T08:01:00.000Z', speaker: 'user', text: 'Beta SearchToken archive beta note.', cwd: beta, workspace_key: workspaceKey(beta), redacted: false })

  const all = await service.search({ q: 'SearchToken', scope: 'all', limit: 8 })
  assert.equal(all.status, 'matched')
  assert.ok(all.items.some((item) => item.source === 'card' && /Beta/.test(item.title)))
  assert.ok(all.items.some((item) => item.source === 'archive' && item.sessionId === 's-arch-b'))

  const alphaOnly = await service.search({ q: 'SearchToken', scope: 'all', workspace: alpha, limit: 8 })
  assert.equal(alphaOnly.status, 'matched')
  assert.ok(alphaOnly.items.some((item) => item.source === 'card' && /Alpha SearchToken/.test(item.title)))
  assert.ok(alphaOnly.items.some((item) => item.source === 'archive' && item.sessionId === 's-arch-a'))
  assert.ok(!alphaOnly.items.some((item) => /Beta/.test(item.title || '') || item.sessionId === 's-arch-b'))

  const global = await service.search({ q: 'SearchToken', scope: 'global', limit: 8 })
  assert.equal(global.status, 'matched')
  assert.ok(global.items.every((item) => item.source === 'card'))
  assert.ok(global.items.some((item) => /全局 SearchToken/.test(item.title)))
  assert.ok(!global.items.some((item) => item.source === 'archive'))

  const workspaceAll = await service.search({ q: 'SearchToken', scope: 'workspace', limit: 8 })
  assert.equal(workspaceAll.status, 'matched')
  assert.ok(workspaceAll.items.some((item) => item.source === 'card' && /Beta SearchToken/.test(item.title)))
  assert.ok(workspaceAll.items.some((item) => item.source === 'archive' && item.sessionId === 's-arch-b'))
  assert.ok(!workspaceAll.items.some((item) => /全局 SearchToken/.test(item.title)))
})

test('resetAutoLearn clears live recall and keeps user-confirmed auto records', async (t) => {
  const { service, store, alpha } = await makeEnv(t)
  const key = workspaceKey(alpha)
  await store.archiveTurn({ kind: 'turn', session_id: 's-reset', seq: 1, at: '2026-12-29T08:10:00.000Z', speaker: 'user', text: '以后记住：提交信息用短句 ZXQONE。', cwd: alpha, workspace_key: key, redacted: false })
  await store.archiveTurn({ kind: 'turn', session_id: 's-reset', seq: 2, at: '2026-12-29T08:11:00.000Z', speaker: 'user', text: '以后记住：发布前先备份 ZXQTWO。', cwd: alpha, workspace_key: key, redacted: false })
  const run = await service.consolidate({ force: true }, { cwd: alpha })
  assert.equal(run.created, 2)
  const auto = store.list().filter((record) => record.origin === 'auto')
  assert.equal(auto.length, 2)
  const hit = await service.recall({ cue: 'ZXQONE ZXQTWO', limit: 2 }, { cwd: alpha, sessionId: 's-reset-live' })
  assert.equal(hit.status, 'matched')
  assert.equal(hit.items.length, 2)
  assert.ok(service.liveRecall('s-reset-live', NOW))

  const confirmed = auto.find((record) => /ZXQONE/.test(record.content))
  const unconfirmed = auto.find((record) => /ZXQTWO/.test(record.content))
  await service.forget({ id: confirmed.id, mode: 'confirm' })
  const reset = await service.resetAutoLearn()
  assert.equal(reset.ok, true)
  assert.equal(reset.removed, 1)
  assert.ok(store.get(confirmed.id), 'user-confirmed auto record survives reset')
  assert.equal(store.get(unconfirmed.id), undefined, 'rule-only auto record is removed')
  assert.equal(service.liveRecall('s-reset-live', NOW), null, 'live recall lines are cleared on reset')
  assert.ok(!service.snapshotFor(alpha, 's-reset-live').text.includes('ZXQTWO'))
})

test('explicit correction supersedes the old auto convention and forget tombstones survive relearn', async (t) => {
  const { service, store, alpha } = await makeEnv(t)
  const key = workspaceKey(alpha)
  await store.archiveTurn({ kind: 'turn', session_id: 's-correct', seq: 1, at: '2026-12-29T08:20:00.000Z', speaker: 'user', text: '这个项目统一用 pnpm，不要用 npm。', cwd: alpha, workspace_key: key, redacted: false })
  const first = await service.consolidate({ force: true }, { cwd: alpha })
  assert.equal(first.created, 1)
  const old = store.list().find((record) => record.origin === 'auto')
  assert.equal(old.kind, 'convention')
  assert.equal(old.status, 'valid')
  assert.ok(old.sourceRefs.some((ref) => ref.seq === 1 && ref.sessionId === 's-correct' && ref.excerpt), 'auto record keeps source turn provenance')

  await store.archiveTurn({ kind: 'turn', session_id: 's-correct', seq: 2, at: '2026-12-29T08:21:00.000Z', speaker: 'user', text: '我们决定这个项目改用 yarn，不再用 pnpm。', cwd: alpha, workspace_key: key, redacted: false })
  const second = await service.consolidate({ force: true }, { cwd: alpha })
  assert.equal(second.superseded, 1)
  const afterOld = store.get(old.id)
  assert.equal(afterOld.status, 'superseded')
  const updated = store.list().find((record) => record.status === 'valid' && record.origin === 'auto')
  assert.equal(updated.supersedes, old.id)
  assert.match(updated.content, /yarn/)
  assert.equal(store.state.suppressions.length, 1)

  // Relearn from the old archive must not resurrect the corrected value.
  const reset = await service.resetAutoLearn()
  assert.equal(reset.ok, true)
  await service.consolidate({ force: true }, { cwd: alpha })
  const active = store.list().filter((record) => record.origin === 'auto' && record.status === 'valid')
  assert.equal(active.length, 1)
  assert.match(active[0].content, /yarn/)
  assert.ok(!active.some((record) => /统一用 pnpm/.test(record.content)))
  assert.equal(store.state.suppressions.length, 1, 'tombstone is preserved across relearn')

  // Deleting a memory sticks too: old archive turns cannot recreate it, but a
  // genuinely new statement after the deletion can be learned again.
  await store.archiveTurn({ kind: 'turn', session_id: 's-delete', seq: 1, at: '2026-12-29T08:30:00.000Z', speaker: 'user', text: '以后记住：所有回滚操作都要先备份数据库 ZDELONE。', cwd: alpha, workspace_key: key, redacted: false })
  await service.consolidate({ force: true }, { cwd: alpha })
  const keep = store.list().find((record) => record.origin === 'auto' && /ZDELONE/.test(record.content))
  assert.ok(keep)
  await service.forget({ id: keep.id, mode: 'delete' })
  assert.equal(store.get(keep.id), undefined)
  assert.ok(store.state.suppressions.length >= 2)
  await service.resetAutoLearn()
  await service.consolidate({ force: true }, { cwd: alpha })
  assert.ok(!store.list().some((record) => record.status === 'valid' && /ZDELONE/.test(record.content)), 'deleted memory is not resurrected by relearn')

  await store.archiveTurn({ kind: 'turn', session_id: 's-delete', seq: 2, at: '2026-12-31T08:00:00.000Z', speaker: 'user', text: '以后记住：所有回滚操作都要先备份数据库 ZDELONE。', cwd: alpha, workspace_key: key, redacted: false })
  await service.consolidate({ force: true }, { cwd: alpha })
  assert.ok(store.list().some((record) => record.status === 'valid' && /ZDELONE/.test(record.content)), 'a new statement after deletion can be re-learned')
})

test('corrections to user-confirmed cards become conflict candidates and confirm supersedes the old card', async (t) => {
  const { service, store, alpha } = await makeEnv(t)
  const key = workspaceKey(alpha)
  await store.archiveTurn({ kind: 'turn', session_id: 's-conflict', seq: 1, at: '2026-12-29T09:00:00.000Z', speaker: 'user', text: '这个项目统一用 pnpm，不要用 npm。', cwd: alpha, workspace_key: key, redacted: false })
  await service.consolidate({ force: true }, { cwd: alpha })
  const old = store.list().find((record) => record.origin === 'auto')
  await service.forget({ id: old.id, mode: 'confirm' })
  await store.archiveTurn({ kind: 'turn', session_id: 's-conflict', seq: 2, at: '2026-12-29T09:01:00.000Z', speaker: 'user', text: '我们决定这个项目改用 yarn，不再用 pnpm。', cwd: alpha, workspace_key: key, redacted: false })
  const run = await service.consolidate({ force: true }, { cwd: alpha })
  assert.equal(run.conflictsQueued, 1)
  assert.equal(run.superseded, 0)
  const candidate = store.list().find((record) => record.status === 'candidate' && record.conflictWith === old.id)
  assert.ok(candidate, 'user-curated old card is not silently replaced')
  assert.equal(store.get(old.id).status, 'valid')
  const confirmed = await service.forget({ id: candidate.id, mode: 'confirm' })
  assert.equal(confirmed.ok, true)
  assert.equal(confirmed.resolvedConflict, old.id)
  assert.equal(store.get(old.id).status, 'superseded')
  assert.equal(store.get(candidate.id).status, 'valid')
  assert.equal(store.get(candidate.id).supersedes, old.id)
})

test('dream merges duplicate auto cards, builds related links, expands recall and adds ring themes', async (t) => {
  const { service, store, alpha } = await makeEnv(t)
  const key = workspaceKey(alpha)
  const a = await service.remember({ title: '发布前检查 releasecheck', content: '发布前先跑测试并检查版本号。', kind: 'runbook', pinned: true, confidence: 'confirmed', tags: ['alphaops'], evidence: '发布脚本' }, { cwd: alpha })
  const b = await service.remember({ title: '回滚数据库备份', content: '回滚前先备份数据库再执行迁移。', kind: 'runbook', pinned: true, confidence: 'confirmed', tags: ['alphaops'], evidence: '回滚脚本' }, { cwd: alpha })
  assert.equal(a.ok, true)
  assert.equal(b.ok, true)
  await service.remember({ title: '发布前必须备份数据库', content: '发布前必须先备份数据库，避免回滚时丢失数据。', kind: 'pitfall', tier: 'cold', evidence: '事故复盘' }, { cwd: alpha, origin: 'auto', sessionId: 's-dream' })
  await service.remember({ title: '发布前必须先备份数据库', content: '发布前必须先备份数据库，避免回滚时丢失数据！', kind: 'pitfall', tier: 'cold', evidence: '事故复盘二' }, { cwd: alpha, origin: 'auto', sessionId: 's-dream' })

  const dream = await service.dream({}, { cwd: alpha })
  assert.equal(dream.ok, true)
  assert.ok(dream.merged >= 1, 'near-duplicate auto cards merged')
  const auto = store.list().filter((record) => record.origin === 'auto')
  assert.equal(auto.filter((record) => record.status === 'valid').length, 1)
  assert.equal(auto.filter((record) => record.status === 'superseded').length, 1)
  assert.ok(dream.linked >= 1)
  const linkedA = store.get(a.id)
  const linkedB = store.get(b.id)
  assert.ok(linkedA.relatedIds.includes(b.id), 'shared tag creates a related edge')
  assert.ok(linkedB.relatedIds.includes(a.id))
  const rings = await service.getState()
  assert.ok((rings.rings[key]?.themes || []).includes('alphaops'), 'ring surfaces theme tags')

  const hit = await service.recall({ cue: 'releasecheck', limit: 2 }, { cwd: alpha, sessionId: 's-related' })
  assert.equal(hit.status, 'matched')
  assert.ok(hit.items.some((item) => item.id === a.id))
  assert.ok(hit.items.some((item) => item.id === b.id && item.related === true), 'related card expands one associative hop')
})
