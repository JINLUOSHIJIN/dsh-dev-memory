import test from 'node:test'
import assert from 'node:assert/strict'
import { advanceCursor, deriveTurnEntry, redactSecrets, stripInjectedBlocks } from '../src/archive.js'
import { extractExperience, parseCommandLine, splitStatements } from '../src/learn.js'

const session = { id: 'session-archive-test', header: { cwd: 'C:\\work\\alpha', origin: 'user' } }

test('stripInjectedBlocks removes system reminders but keeps the real user text', () => {
  const raw = '<system-reminder>\nCurrent working directory: "C:\\\\work"\n【研发记忆快照】...\n</system-reminder>\n\n请修复登录页的端口配置问题。'
  assert.equal(stripInjectedBlocks(raw), '请修复登录页的端口配置问题。')
  assert.equal(stripInjectedBlocks('<system-reminder>only context</system-reminder>'), '')
  assert.equal(stripInjectedBlocks('<system-reminder>unclosed context'), '')
})

test('redactSecrets masks common credential forms but leaves ordinary text', () => {
  const r1 = redactSecrets('DEEPSEEK_API_KEY=sk-abcdef1234567890abcdef')
  assert.equal(r1.redacted, true)
  assert.ok(!r1.text.includes('sk-abcdef'))
  const r2 = redactSecrets('Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.abcdefghijkl')
  assert.equal(r2.redacted, true)
  assert.ok(!r2.text.includes('eyJhbGci'))
  const r3 = redactSecrets('端口是 8787，命令是 pnpm test。')
  assert.equal(r3.redacted, false)
  assert.equal(r3.text, '端口是 8787，命令是 pnpm test。')
})

test('deriveTurnEntry skips injected-only messages, keeps real text and redacts', () => {
  const userEvent = {
    type: 'user/message',
    seq: 3,
    time: Date.parse('2026-12-30T01:02:03.000Z'),
    data: { message: { content: [{ type: 'text', text: '<system-reminder>\n【研发记忆快照】...\n</system-reminder>\n帮我记住 API key: sk-secretsecret1234567890' }] } },
  }
  const entry = deriveTurnEntry(userEvent, session, { turn: 1, step: 1 })
  assert.ok(entry)
  assert.equal(entry.speaker, 'user')
  assert.equal(entry.seq, 3)
  assert.equal(entry.workspace_key, 'c:\\work\\alpha')
  assert.equal(entry.redacted, true)
  assert.ok(!entry.text.includes('sk-secret'))
  assert.ok(!entry.text.includes('研发记忆快照'))
  assert.match(entry.text, /帮我记住/)

  const injectedOnly = {
    type: 'user/message',
    seq: 4,
    time: Date.now(),
    data: { message: { content: [{ type: 'text', text: '<system-reminder>Time sampled while preparing turn 2</system-reminder>' }] } },
  }
  assert.equal(deriveTurnEntry(injectedOnly, session, { turn: 2, step: 1 }), null)
})

test('deriveTurnEntry archives assistant visible text only and drops reasoning/tool calls', () => {
  const assistant = {
    type: 'assistant/message',
    seq: 5,
    time: Date.parse('2026-12-30T01:02:04.000Z'),
    data: {
      message: {
        content: [
          { type: 'reasoning', text: 'private chain of thought' },
          { type: 'tool-call', name: 'pwsh', arguments: {} },
          { type: 'text', text: '修复完成，测试通过。' },
        ],
      },
    },
  }
  const entry = deriveTurnEntry(assistant, session, { turn: 1, step: 2 })
  assert.ok(entry)
  assert.equal(entry.speaker, 'assistant')
  assert.equal(entry.text, '修复完成，测试通过。')
  assert.ok(!entry.text.includes('private chain'))
})

test('cursor carries turn/step onto archived entries', () => {
  const cursor = { turn: null, step: null }
  advanceCursor(cursor, { type: 'turn/start', data: { turn: 7 } })
  advanceCursor(cursor, { type: 'step/start', data: { turn: 7, step: 2 } })
  const entry = deriveTurnEntry(
    { type: 'assistant/message', seq: 9, time: Date.now(), data: { message: { content: [{ type: 'text', text: '完成。' }] } } },
    session,
    cursor,
  )
  assert.equal(entry.turn, 7)
  assert.equal(entry.step, 2)
})

test('extractExperience is conservative: preferences, decisions, pitfalls, runbooks, not questions', () => {
  const entries = [
    { kind: 'turn', session_id: 's1', seq: 1, at: '2026-12-29T08:00:00.000Z', speaker: 'user', text: '以后记住：回答要简短，不要写长段落。', cwd: 'C:\\work\\alpha', workspace_key: 'c:\\work\\alpha' },
    { kind: 'turn', session_id: 's1', seq: 2, at: '2026-12-29T08:01:00.000Z', speaker: 'user', text: '我们决定端口改用 18787，避免和 Floral 冲突。', cwd: 'C:\\work\\alpha', workspace_key: 'c:\\work\\alpha' },
    { kind: 'turn', session_id: 's1', seq: 3, at: '2026-12-29T08:02:00.000Z', speaker: 'assistant', text: '根因是旧的 8787 端口被占用；修复方法是在启动前先检查端口并改用 18787。', cwd: 'C:\\work\\alpha', workspace_key: 'c:\\work\\alpha' },
    { kind: 'turn', session_id: 's1', seq: 4, at: '2026-12-29T08:03:00.000Z', speaker: 'assistant', text: '验证命令：\n```bash\npnpm build && pnpm test\n```', cwd: 'C:\\work\\alpha', workspace_key: 'c:\\work\\alpha' },
    { kind: 'turn', session_id: 's1', seq: 5, at: '2026-12-29T08:04:00.000Z', speaker: 'user', text: '这个项目为什么用 pnpm 呀？', cwd: 'C:\\work\\alpha', workspace_key: 'c:\\work\\alpha' },
    { kind: 'turn', session_id: 's1', seq: 6, at: '2026-12-29T08:05:00.000Z', speaker: 'user', text: '今天天气不错，午饭吃什么？', cwd: 'C:\\work\\alpha', workspace_key: 'c:\\work\\alpha' },
  ]
  const candidates = extractExperience(entries)
  assert.ok(candidates.length >= 4)
  assert.ok(candidates.some((c) => c.kind === 'preference' && c.scope === 'global' && c.confidence === 'confirmed'))
  assert.ok(candidates.some((c) => c.kind === 'decision' && c.scope === 'workspace'))
  assert.ok(candidates.some((c) => c.kind === 'pitfall'))
  assert.ok(candidates.some((c) => c.kind === 'runbook' && /pnpm build/.test(c.content)))
  assert.ok(candidates.every((c) => !/[？?]$/.test(c.content)))
  assert.ok(candidates.every((c) => !/天气/.test(c.content)))
})

test('splitStatements keeps fenced command blocks separate', () => {
  const { statements, codeBlocks } = splitStatements('先说明一下当前的构建流程。\n```bash\npnpm build && pnpm test\n```\n最后再确认结果。')
  assert.ok(statements.some((s) => s.includes('说明一下当前的构建流程')))
  assert.ok(codeBlocks.some((s) => s.includes('pnpm build')))
})

test('parseCommandLine accepts runnable commands and rejects prose/status lines', () => {
  assert.equal(parseCommandLine('pnpm build && pnpm test'), 'pnpm build && pnpm test')
  assert.equal(parseCommandLine('$ npm run reset   # 重新生成一天'), 'npm run reset')
  assert.equal(parseCommandLine('node scripts/start.mjs: seed → snapshot → vote'), 'node scripts/start.mjs')
  assert.equal(parseCommandLine('python -m pytest apps/api/tests -q → 52 passed'), 'python -m pytest apps/api/tests -q')
  assert.equal(parseCommandLine('npx tsc --noEmit clean.'), '')
  assert.equal(parseCommandLine('go ahead and restart with node scripts/start.mjs'), '')
  assert.equal(parseCommandLine('PowerShell 里执行：'), '')
  assert.equal(parseCommandLine('DSH 0.3.0-rc.4 环境开发，测试与最终验收均在本会话完成'), '')
  assert.equal(parseCommandLine('npm run typecheck → 0 errors'), 'npm run typecheck')
})

test('extractExperience ignores generic assistant reports, plans, and inline command mentions', () => {
  const entries = [
    { kind: 'turn', session_id: 's1', seq: 1, at: '2026-12-29T08:00:00.000Z', speaker: 'assistant', text: '这些是正在使用或需要你决定是否保留的数据。我会按上次清单做“白名单式”清理，先再次核对路径、占用进程和文件状态。', cwd: 'C:\\work\\alpha', workspace_key: 'c:\\work\\alpha' },
    { kind: 'turn', session_id: 's1', seq: 2, at: '2026-12-29T08:01:00.000Z', speaker: 'assistant', text: '当前三端口均已释放，可在 PowerShell 里执行 npm run start 重启 Hub。', cwd: 'C:\\work\\alpha', workspace_key: 'c:\\work\\alpha' },
    { kind: 'turn', session_id: 's1', seq: 3, at: '2026-12-29T08:02:00.000Z', speaker: 'assistant', text: '没有改动权限或使用绕过手段。项目于当前版本的 DSH 进行开发，版本是 0.3.0-rc.4，端口 8787。', cwd: 'C:\\work\\alpha', workspace_key: 'c:\\work\\alpha' },
    { kind: 'turn', session_id: 's1', seq: 4, at: '2026-12-29T08:03:00.000Z', speaker: 'assistant', text: '运行方式：\n```bash\nnpm run reset   # 重置演示数据\n```', cwd: 'C:\\work\\alpha', workspace_key: 'c:\\work\\alpha' },
  ]
  const candidates = extractExperience(entries)
  assert.equal(candidates.length, 1, JSON.stringify(candidates, null, 2))
  assert.equal(candidates[0].kind, 'runbook')
  assert.equal(candidates[0].content, 'npm run reset')
  assert.ok(!candidates.some((c) => c.kind === 'fact'))
  assert.ok(!candidates.some((c) => /PowerShell|白名单|绕过|0\.3\.0/.test(c.content)))
})

test('synthetic user-role messages are not treated as human speech', () => {
  const mk = (source) => ({
    type: 'user/message', seq: 11, time: Date.now(),
    data: { message: { source, content: [{ type: 'text', text: '以后记住：这是一条系统生成的目标提示，不是用户偏好。' }] } },
  })
  assert.equal(deriveTurnEntry(mk({ kind: 'goal' }), session, { turn: 1, step: 1 }), null)
  assert.equal(deriveTurnEntry(mk({ kind: 'skill-invocation' }), session, { turn: 1, step: 1 }), null)
  const human = deriveTurnEntry(mk({ kind: 'user' }), session, { turn: 1, step: 1 })
  assert.ok(human)
  assert.match(human.text, /以后记住/)
})

test('redaction happens before truncation so a secret cut by maxChars is still masked', () => {
  const filler = '这是一段很长的普通说明文字，用来把密钥推到截断边界附近。'.repeat(6)
  const text = filler + ' API_KEY=sk-' + 'x'.repeat(60) + ' 之后的普通尾注'
  const entry = deriveTurnEntry(
    { type: 'user/message', seq: 12, time: Date.now(), data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text }] } } },
    session,
    { turn: 1, step: 1 },
    { maxChars: 140 },
  )
  assert.ok(entry)
  assert.equal(entry.redacted, true)
  assert.ok(entry.text.length <= 140)
  assert.ok(!entry.text.includes('sk-'))
  assert.ok(!entry.text.includes('xxxxxxxx'))
})

test('auto-learning keeps explicit project conventions but ignores one-off feature requests', () => {
  const entries = [
    { kind: 'turn', session_id: 's-noise', seq: 1, at: '2026-12-29T08:00:00.000Z', speaker: 'user', text: '我希望该插件的功能更全面、人机交互既容易上手又具备专业性。', cwd: 'C:\\work\\alpha', workspace_key: 'c:\\work\\alpha' },
    { kind: 'turn', session_id: 's-noise', seq: 2, at: '2026-12-29T08:01:00.000Z', speaker: 'user', text: '移除按钮上的 role="listitem"（列表容器不要再覆盖交互角色），再做键盘/读屏适配。', cwd: 'C:\\work\\alpha', workspace_key: 'c:\\work\\alpha' },
    { kind: 'turn', session_id: 's-noise', seq: 3, at: '2026-12-29T08:02:00.000Z', speaker: 'user', text: 'R5. 写入策略**：用户明确"记住"才持久化；', cwd: 'C:\\work\\alpha', workspace_key: 'c:\\work\\alpha' },
    { kind: 'turn', session_id: 's-noise', seq: 4, at: '2026-12-29T08:03:00.000Z', speaker: 'user', text: '这个项目统一用 pnpm，不要用 npm。', cwd: 'C:\\work\\alpha', workspace_key: 'c:\\work\\alpha' },
  ]
  const candidates = extractExperience(entries)
  assert.equal(candidates.length, 1, JSON.stringify(candidates, null, 2))
  assert.equal(candidates[0].kind, 'convention')
  assert.equal(candidates[0].scope, 'workspace')
  assert.match(candidates[0].content, /统一用 pnpm/)
})

test('harness notices with user-role text never enter the archive', () => {
  const notices = [
    '[SCHEDULE REMINDER BATCH] This is a scheduled message from the user reminders_json: [...]',
    'background job pwsh-abc123 (pwsh: echo hi) finished [status: completed]',
    'Background subagent host-reviewer finished and will do no further work unless you send it more.',
    '[GOAL ROUND] Continue working toward the objective.',
    'The user changed the approval policy from "ask the user for approval" to "never ask the user for approval".',
  ]
  for (const text of notices) {
    const event = { type: 'user/message', seq: 20, time: Date.now(), data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text }] } } }
    assert.equal(deriveTurnEntry(event, session, { turn: 1, step: 1 }), null, text.slice(0, 40))
    const noSource = { type: 'user/message', seq: 21, time: Date.now(), data: { message: { content: [{ type: 'text', text }] } } }
    assert.equal(deriveTurnEntry(noSource, session, { turn: 1, step: 1 }), null, 'no-source ' + text.slice(0, 40))
  }
  const human = { type: 'user/message', seq: 22, time: Date.now(), data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text: 'background job 这个概念在我的脚本里是什么意思？' }] } } }
  assert.ok(deriveTurnEntry(human, session, { turn: 1, step: 1 }), 'normal prose that merely mentions the phrase is kept')
})

test('ignored meta turns still advance the learning watermark', () => {
  const entries = [
    { kind: 'turn', session_id: 's-meta', seq: 1, at: '2026-12-29T08:00:00.000Z', speaker: 'user', text: '【研发记忆快照】这是注入内容，不是用户原话。', cwd: 'C:\\work\\alpha', workspace_key: 'c:\\work\\alpha' },
    { kind: 'turn', session_id: 's-meta', seq: 2, at: '2026-12-29T08:01:00.000Z', speaker: 'user', text: '以后记住：回答先给结论 ZMETAONE。', cwd: 'C:\\work\\alpha', workspace_key: 'c:\\work\\alpha' },
  ]
  const processed = []
  const candidates = extractExperience(entries, { maxCandidates: 4, onProcessed: (entry) => processed.push(entry.seq) })
  assert.deepEqual(processed, [1, 2], 'meta entry is consumed, not left behind forever')
  assert.equal(candidates.length, 1)
  assert.match(candidates[0].content, /ZMETAONE/)
})
