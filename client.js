/* Dev Memory — Web panel (plain JS client plugin; no build step, no Harness Client imports). */
window.__ModuleLoader__.load({
  id: 'dsh-dev-memory',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useCallback, useEffect, useMemo, useRef, useState } = React;

    const NS = 'devMemory';
    const PANEL_ID = 'dev-memory';
    const API = '/dev-memory/api';
    const KIND_ORDER = ['preference', 'convention', 'decision', 'runbook', 'pitfall', 'fact', 'task', 'note'];

    const zh = {
      'nav.label': '研发记忆',
      'page.title': '研发记忆',
      'page.subtitle': '跨会话 · 跨工作区 · 自总结 · 自进化',
      'badge.local': '仅本机',
      'aria.close': '关闭',
      'stats.summary': '记忆概览',
      'action.refresh': '刷新',
      'action.new': '新建记忆',
      'action.cancel': '取消',
      'action.save': '保存',
      'action.saving': '保存中…',
      'action.edit': '编辑',
      'action.delete': '删除',
      'action.deleteConfirm': '确认删除',
      'action.confirm': '确认',
      'action.working': '处理中…',
      'action.search': '搜索',
      'action.evolve': '立即整理',
      'action.backfill': '回填历史会话',
      'action.clearArchive': '清空归档',
      'action.confirmClear': '确认清空归档',
      'action.cancelClear': '先不清空',
      'action.relearn': '重新学习自动沉淀',
      'action.dream': '深度整理（Dreaming）',
      'action.confirmRelearn': '确认重新学习',
      'action.cancelRelearn': '取消',
      'action.expand': '展开全文',
      'action.collapse': '收起',
      'action.pin': '固定',
      'action.unpin': '取消固定',
      'action.recallOnly': '问到再说',
      'action.allowNormal': '恢复正常',
      'tab.library': '记忆库',
      'tab.candidates': '待确认',
      'tab.search': '搜索归档',
      'tab.rings': '经验年轮',
      'tab.preview': '注入预览',
      'stats.valid': '有效记忆',
      'stats.pinned': '固定',
      'stats.hotcold': '活跃 / 冷存',
      'stats.candidates': '待确认',
      'stats.archive': '归档轮次',
      'stats.workspaces': '工作区',
      'stats.auto': '自动沉淀',
      'stats.validSub': '全局 {global} · 工作区 {workspace}',
      'stats.autoSub': '自动沉淀 {n}',
      'stats.archiveSub': '{sessions} 会话 · {size}',
      'stats.workspacesSub': '{n} 个已归档',
      'library.search': '筛选标题、正文、标签…',
      'library.scopeAll': '全部作用域',
      'library.scopeGlobal': '全局',
      'library.scopeWorkspace': '工作区',
      'library.workspaceAll': '全部工作区',
      'library.kindAll': '全部类型',
      'library.empty': '还没有记忆',
      'library.emptyHint': '对助手说“记住……”；系统也会从对话中自动沉淀；你可以在右上角手动新建。',
      'library.emptyFilter': '当前筛选没有结果',
      'library.emptyFilterHint': '试试清空关键词，或把作用域切回「全部作用域」。',
      'library.count': '{n} 条记忆',
      'candidate.title': '自动学习候选',
      'candidate.hint': '带不确定措辞或仅出现一次的自动经验会先放在这里；确认后才进入注入与召回。',
      'candidate.empty': '没有待确认的候选',
      'candidate.emptyHint': '自动学习把带不确定措辞的经验先放进待确认；确认后升级为已确认记忆，删除则丢弃。',
      'search.placeholder': '输入线索：项目名、路径、端口、报错词、旧事件…',
      'search.scopeAll': '跨全部工作区',
      'search.scopeGlobal': '仅全局',
      'search.scopeWorkspace': '仅工作区',
      'search.workspaceAll': '全部工作区',
      'search.intro': '同时检索记忆卡（字段加权）与历史对话归档（BM25），旧事不会因为年头久而沉底。',
      'search.needCue': '先输入一个具体线索再搜索。',
      'search.matched': '已定位',
      'search.ambiguous': '需要补充线索',
      'search.not_found': '没找到',
      'search.matchedHint': '只用这些已核验条目接续，不要补充记录里没有的细节。',
      'search.ambiguousHint': '命中多条或只命中弱相关：先给用户极短候选，让 ta 补一句线索，不要猜。',
      'search.notFoundHint': '如实说明没找到并问一句补充线索；不要编造。',
      'search.cardResults': '记忆卡命中',
      'search.archiveResults': '归档原文命中',
      'search.candidates': '候选线索',
      'search.score': '得分 {n}',
      'search.coverage': '覆盖 {n}',
      'search.speakerUser': '用户',
      'search.speakerAssistant': '助手',
      'search.tokens': '结果占用 {used}/{budget} tokens',
      'search.channels': '卡片 {cards} 条 · 归档 {archive} 条',
      'search.bm25': 'BM25 {score} / 覆盖 {coverage}',
      'search.emptyTitle': '搜索并取回旧线索',
      'search.emptyHint': '结果会显示在这里：已定位的记忆卡、归档原话摘录，以及需要补充线索时的候选。',
      'ring.title': '项目经验年轮',
      'ring.intro': '自动整理把新归档对话中的偏好、决策、踩坑、命令与环境事实沉淀下来；重复经验会融合证据，项目年轮按版本压缩保留。',
      'ring.autoLast': '上次自动整理：{time}',
      'ring.autoNever': '尚未运行自动整理',
      'ring.totals': '累计新增 {created} · 融合 {merged} · 候选 {candidates} · 转正 {promoted}',
      'ring.runResult': '已扫描 {turns} 轮，新增 {created} 条、融合 {merged} 条、候选 {queued} 条、转正 {promoted} 条。',
      'ring.dreamRunning': '正在深度整理：合并近似重复、重建关联与年轮…',
      'ring.dreamResult': '深度整理完成：检查 {examined} 条自动/反思记忆，合并近似重复 {merged} 条，重建关联 {linked} 条。',
      'ring.forgotten': '已遗忘 {n} 条（旧对话不再复活）',
      'ring.empty': '还没有年轮',
      'ring.emptyHint': '回填历史会话或点「立即整理」后，项目经验年轮会出现在这里。',
      'ring.tip': '自动整理默认在对话结束后延迟运行；也可随时点击「立即整理」。',
      'ring.version': 'v{n}',
      'ring.reliability': '可靠度 {n}',
      'ring.builtAt': '构建于 {time}',
      'ring.sources': '基于 {n} 条记忆',
      'ring.history': '历史版本 {n}',
      'ring.reflections': '最近反思',
      'ring.noReflections': '还没有模型反思。完成实质任务后调用 devmem_reflect 会出现在这里。',
      'ring.reflectionMeta': '{time} · {n} 条经验',
      'ring.archiveTitle': '对话归档',
      'ring.archiveStats': '{turns} 轮 · {sessions} 会话 · {workspaces} 工作区 · {size} · 脱敏 {redacted} 条',
      'ring.archiveNote': '只归档开发工作区的用户/助手可见正文；工具结果、推理、系统注入与排除工作区不入档。',
      'ring.backfillRunning': '正在回填历史会话并整理，请稍候…',
      'ring.backfillResult': '扫描 {scanned} 个会话，回填 {turns} 轮；跳过排除工作区 {excluded} 个、子代理 {origin} 个。',
      'ring.clearConfirm': '确认清空全部对话归档？记忆卡与年轮不受影响。',
      'ring.cleared': '已清理 {n} 条归档记录。',
      'ring.evolving': '正在整理并重建年轮…',
      'ring.relearnConfirm': '将删除自动规则生成的记忆并清空年轮/共振，再按当前规则重学归档；手动、反思，以及你在面板确认或编辑过的自动记忆会保留。',
      'ring.relearnRunning': '正在重新学习…',
      'ring.relearnResult': '已移除 {removed} 条自动记忆；重学 {turns} 轮：新增 {created}、融合 {merged}、候选 {queued}、转正 {promoted}。',
      'preview.title': '本轮注入预览',
      'preview.intro': '选择工作区，查看模型在当前会话会收到的「研发记忆快照」。实际会话按它自己的 cwd 注入，并额外带上本会话最近的线索召回。',
      'preview.workspace': '工作区',
      'preview.globalOnly': '仅全局（不绑定工作区）',
      'preview.tokens': '全局偏好 {gp}/{gb} · 项目 {pp}/{pb} · 活跃 {a}/{ab} · 召回 {r}/{rb}',
      'preview.loading': '正在生成预览…',
      'preview.noWorkspace': '还没有检测到工作区。',
      'editor.newTitle': '新建记忆',
      'editor.editTitle': '编辑记忆',
      'editor.title': '标题',
      'editor.titlePlaceholder': '短标题，写给未来的自己',
      'editor.kind': '类型',
      'editor.scope': '作用域',
      'editor.scope.global': '全局 — 跨项目工作方式与偏好',
      'editor.scope.workspace': '工作区 — 某个仓库的工程知识',
      'editor.workspace': '工作区',
      'editor.workspacePlaceholder': '选择工作区',
      'editor.content': '正文',
      'editor.contentPlaceholder': '可独立复用的事实、命令、条件与否定的准确表述…',
      'editor.tags': '标签',
      'editor.tagsPlaceholder': '逗号分隔，如 pnpm, 端口',
      'editor.paths': '相关路径',
      'editor.pathsPlaceholder': '逗号或换行分隔，如 src/host-routes.js',
      'editor.evidence': '来源依据',
      'editor.evidencePlaceholder': '用户原话、文件/行号、命令或测试结果…',
      'editor.confidence': '可信度',
      'editor.confidence.confirmed': '已确认 — 用户亲口说明/确认',
      'editor.confidence.inferred': '推断 — 由助手或自动学习得出',
      'editor.pinned': '固定到长期记忆（有独立预算）',
      'editor.required': '标题、正文和来源依据为必填。',
      'editor.workspaceRequired': '工作区记忆需要选择一个工作区。',
      'editor.saved': '已保存记忆。',
      'editor.updated': '已更新记忆。',
      'meta.updated': '更新于 {time}',
      'meta.used': '使用 {n} 次',
      'meta.heat': '热度 {n}',
      'meta.auto': '自动',
      'meta.reflection': '反思',
      'meta.inferred': '推断',
      'meta.confirmed': '已确认',
      'meta.pinned': '固定',
      'meta.recallOnly': '问到再说',
      'meta.candidate': '待确认',
      'meta.global': '全局',
      'meta.workspace': '工作区',
      'meta.evidence': '依据',
      'meta.sources': '来源对话 {n} 条',
      'meta.conflict': '冲突待确认',
      'meta.conflictHint': '确认后会替代卡片中提示的旧记忆；也可先编辑再确认。',
      'meta.supersedes': '已替代旧版',
      'meta.related': '关联 {n} 条',
      'meta.paths': '路径',
      'meta.tags': '标签',
      'notice.saved': '已保存。',
      'notice.deleted': '已删除记忆 {id}。',
      'notice.pinned': '已固定。',
      'notice.unpinned': '已取消固定。',
      'notice.recallOnly': '已转为「问到再说」。',
      'notice.allowNormal': '已恢复正常。',
      'notice.confirmed': '候选已确认并进入活跃记忆。',
      'notice.failed': '操作失败：{message}',
      'notice.loadFailed': '读取失败：{message}',
      'confirm.delete': '删除后不可恢复，确认删除这条记忆？',
      'reason.allowNormal': '用户在研发记忆面板选择恢复正常',
      'reason.clearArchive': '用户在研发记忆面板确认清空对话归档',
      'time.justNow': '刚刚',
      'time.minutes': '{n} 分钟前',
      'time.hours': '{n} 小时前',
      'time.days': '{n} 天前',
      'time.date': '{y}-{m}-{d}',
      'time.never': '从未',
      'kind.preference': '偏好',
      'kind.convention': '约定',
      'kind.decision': '决策',
      'kind.runbook': '手册',
      'kind.pitfall': '踩坑',
      'kind.fact': '事实',
      'kind.task': '任务',
      'kind.note': '笔记',
      'retry': '重试',
    };

    const en = {
      'nav.label': 'Dev memory',
      'page.title': 'Dev memory',
      'page.subtitle': 'Cross-session · cross-workspace · self-summarizing · self-evolving',
      'badge.local': 'Local only',
      'aria.close': 'Close',
      'stats.summary': 'Memory overview',
      'action.refresh': 'Refresh',
      'action.new': 'New memory',
      'action.cancel': 'Cancel',
      'action.save': 'Save',
      'action.saving': 'Saving…',
      'action.edit': 'Edit',
      'action.delete': 'Delete',
      'action.deleteConfirm': 'Delete',
      'action.confirm': 'Confirm',
      'action.working': 'Working…',
      'action.search': 'Search',
      'action.evolve': 'Evolve now',
      'action.backfill': 'Backfill history',
      'action.clearArchive': 'Clear archive',
      'action.confirmClear': 'Clear archive',
      'action.cancelClear': 'Keep archive',
      'action.relearn': 'Relearn auto memories',
      'action.dream': 'Deep consolidate (Dreaming)',
      'action.confirmRelearn': 'Relearn now',
      'action.cancelRelearn': 'Cancel',
      'action.expand': 'Show more',
      'action.collapse': 'Show less',
      'action.pin': 'Pin',
      'action.unpin': 'Unpin',
      'action.recallOnly': 'Ask only',
      'action.allowNormal': 'Restore normal',
      'tab.library': 'Library',
      'tab.candidates': 'Review',
      'tab.search': 'Search',
      'tab.rings': 'Growth rings',
      'tab.preview': 'Injection preview',
      'stats.valid': 'Active memories',
      'stats.pinned': 'Pinned',
      'stats.hotcold': 'Hot / cold',
      'stats.candidates': 'To review',
      'stats.archive': 'Archived turns',
      'stats.workspaces': 'Workspaces',
      'stats.auto': 'Auto-learned',
      'stats.validSub': 'Global {global} · Workspace {workspace}',
      'stats.autoSub': 'Auto-learned {n}',
      'stats.archiveSub': '{sessions} sessions · {size}',
      'stats.workspacesSub': '{n} archived',
      'library.search': 'Filter title, content, tags…',
      'library.scopeAll': 'All scopes',
      'library.scopeGlobal': 'Global',
      'library.scopeWorkspace': 'Workspace',
      'library.workspaceAll': 'All workspaces',
      'library.kindAll': 'All kinds',
      'library.empty': 'No memories yet',
      'library.emptyHint': 'Ask the assistant to remember something; auto-learning also distills conversations; or create one manually from the top right.',
      'library.emptyFilter': 'No memories match these filters',
      'library.emptyFilterHint': 'Clear the keyword or switch back to all scopes.',
      'library.count': '{n} memories',
      'candidate.title': 'Auto-learned candidates',
      'candidate.hint': 'Hedged or one-off auto-learned lessons wait here; they join injection and recall only after you confirm them.',
      'candidate.empty': 'No candidates to review',
      'candidate.emptyHint': 'Auto-learning parks hedged lessons here. Confirming promotes a candidate to a confirmed memory; deleting discards it.',
      'search.placeholder': 'Enter a cue: project, path, port, error, past event…',
      'search.scopeAll': 'All workspaces',
      'search.scopeGlobal': 'Global only',
      'search.scopeWorkspace': 'Workspace only',
      'search.workspaceAll': 'All workspaces',
      'search.intro': 'Searches memory cards (field-weighted) and archived conversation (BM25); old facts are not buried by age.',
      'search.needCue': 'Enter a specific cue before searching.',
      'search.matched': 'Located',
      'search.ambiguous': 'Need a sharper cue',
      'search.not_found': 'Not found',
      'search.matchedHint': 'Use only these verified items; do not invent details beyond the record.',
      'search.ambiguousHint': 'Several weak or competing matches: show short candidates and ask for a sharper cue; do not guess.',
      'search.notFoundHint': 'Say it was not found and ask for one more cue; never fabricate.',
      'search.cardResults': 'Memory cards',
      'search.archiveResults': 'Archive matches',
      'search.candidates': 'Candidate cues',
      'search.score': 'score {n}',
      'search.coverage': 'coverage {n}',
      'search.speakerUser': 'User',
      'search.speakerAssistant': 'Assistant',
      'search.tokens': 'Results use {used}/{budget} tokens',
      'search.channels': 'cards {cards} · archive {archive}',
      'search.bm25': 'BM25 {score} / coverage {coverage}',
      'search.emptyTitle': 'Search past cues',
      'search.emptyHint': 'Results appear here: verified cards, archive excerpts, and candidates when the cue needs narrowing.',
      'ring.title': 'Project growth rings',
      'ring.intro': 'Auto consolidation distills preferences, decisions, pitfalls, commands and environment facts from new archived turns; repeated lessons fuse evidence and versioned growth rings compress each project experience.',
      'ring.autoLast': 'Last consolidation: {time}',
      'ring.autoNever': 'No consolidation yet',
      'ring.totals': 'Totals: {created} new · {merged} fused · {candidates} candidates · {promoted} promoted',
      'ring.runResult': 'Scanned {turns} turns: {created} new, {merged} fused, {queued} candidates, {promoted} promoted.',
      'ring.dreamRunning': 'Deep consolidating: merging near-duplicates, rebuilding links and rings…',
      'ring.dreamResult': 'Deep consolidation finished: examined {examined} auto/reflection memories, merged {merged} near-duplicates, rebuilt {linked} links.',
      'ring.forgotten': '{n} forgotten (old chats will not revive them)',
      'ring.empty': 'No growth rings yet',
      'ring.emptyHint': 'Backfill history or choose “Evolve now” to build project growth rings.',
      'ring.tip': 'Auto consolidation runs after a short delay at turn end; you can also choose “Evolve now” at any time.',
      'ring.version': 'v{n}',
      'ring.reliability': 'reliability {n}',
      'ring.builtAt': 'built {time}',
      'ring.sources': 'from {n} memories',
      'ring.history': '{n} earlier version(s)',
      'ring.reflections': 'Recent reflections',
      'ring.noReflections': 'No reflections yet. The model can call devmem_reflect after substantive work.',
      'ring.reflectionMeta': '{time} · {n} lessons',
      'ring.archiveTitle': 'Transcript archive',
      'ring.archiveStats': '{turns} turns · {sessions} sessions · {workspaces} workspaces · {size} · {redacted} redacted',
      'ring.archiveNote': 'Only visible user/assistant text from development workspaces is archived; tool results, reasoning, injected context and excluded workspaces are not.',
      'ring.backfillRunning': 'Backfilling history and consolidating…',
      'ring.backfillResult': 'Scanned {scanned} sessions, archived {turns} turns; skipped {excluded} excluded and {origin} subagent sessions.',
      'ring.clearConfirm': 'Clear the whole transcript archive? Memory cards and growth rings are not affected.',
      'ring.cleared': 'Removed {n} archive entries.',
      'ring.evolving': 'Consolidating and rebuilding rings…',
      'ring.relearnConfirm': 'This removes rule-generated auto memories, clears rings/resonance, and re-learns from the archive with the current rules. Manual, reflection, and auto memories you confirmed or edited in the panel are kept.',
      'ring.relearnRunning': 'Relearning…',
      'ring.relearnResult': 'Removed {removed} auto memories; re-learned {turns} turns: {created} new, {merged} fused, {queued} candidates, {promoted} promoted.',
      'preview.title': 'Snapshot preview',
      'preview.intro': 'Pick a workspace to see the Dev memory snapshot the model receives. A live session uses its own cwd and also carries its recent recall for that session.',
      'preview.workspace': 'Workspace',
      'preview.globalOnly': 'Global only (no workspace)',
      'preview.tokens': 'Global {gp}/{gb} · Project {pp}/{pb} · Active {a}/{ab} · Recall {r}/{rb}',
      'preview.loading': 'Building preview…',
      'preview.noWorkspace': 'No workspace detected yet.',
      'editor.newTitle': 'New memory',
      'editor.editTitle': 'Edit memory',
      'editor.title': 'Title',
      'editor.titlePlaceholder': 'Short title for future you',
      'editor.kind': 'Kind',
      'editor.scope': 'Scope',
      'editor.scope.global': 'Global — cross-project working style and preferences',
      'editor.scope.workspace': 'Workspace — engineering knowledge for one repo',
      'editor.workspace': 'Workspace',
      'editor.workspacePlaceholder': 'Choose workspace',
      'editor.content': 'Content',
      'editor.contentPlaceholder': 'Reusable fact, command, conditions and negations…',
      'editor.tags': 'Tags',
      'editor.tagsPlaceholder': 'Comma-separated, e.g. pnpm, port',
      'editor.paths': 'Related paths',
      'editor.pathsPlaceholder': 'Comma or newline separated, e.g. src/host-routes.js',
      'editor.evidence': 'Evidence',
      'editor.evidencePlaceholder': 'User quote, file/lines, command or test result…',
      'editor.confidence': 'Confidence',
      'editor.confidence.confirmed': 'Confirmed — stated or confirmed by the user',
      'editor.confidence.inferred': 'Inferred — derived by the assistant or auto-learning',
      'editor.pinned': 'Pin as long-term memory (separate budget)',
      'editor.required': 'Title, content and evidence are required.',
      'editor.workspaceRequired': 'Workspace scope needs a workspace.',
      'editor.saved': 'Memory saved.',
      'editor.updated': 'Memory updated.',
      'meta.updated': 'Updated {time}',
      'meta.used': 'Used {n}×',
      'meta.heat': 'heat {n}',
      'meta.auto': 'Auto',
      'meta.reflection': 'Reflection',
      'meta.inferred': 'Inferred',
      'meta.confirmed': 'Confirmed',
      'meta.pinned': 'Pinned',
      'meta.recallOnly': 'Ask-only',
      'meta.candidate': 'Candidate',
      'meta.global': 'Global',
      'meta.workspace': 'Workspace',
      'meta.evidence': 'Evidence',
      'meta.sources': 'Source chats {n}',
      'meta.conflict': 'Conflict to review',
      'meta.conflictHint': 'Confirming replaces the old memory noted above; you can edit first if needed.',
      'meta.supersedes': 'Replaces an older version',
      'meta.related': '{n} related',
      'meta.paths': 'Paths',
      'meta.tags': 'Tags',
      'notice.saved': 'Saved.',
      'notice.deleted': 'Deleted memory {id}.',
      'notice.pinned': 'Pinned.',
      'notice.unpinned': 'Unpinned.',
      'notice.recallOnly': 'Moved to ask-only.',
      'notice.allowNormal': 'Restored to normal.',
      'notice.confirmed': 'Candidate confirmed and promoted to active memory.',
      'notice.failed': 'That did not work: {message}',
      'notice.loadFailed': 'Load failed: {message}',
      'confirm.delete': 'This cannot be undone. Delete this memory?',
      'reason.allowNormal': 'User restored the memory to normal from the Dev memory panel',
      'reason.clearArchive': 'User confirmed clearing the transcript archive from the Dev memory panel',
      'time.justNow': 'just now',
      'time.minutes': '{n}m ago',
      'time.hours': '{n}h ago',
      'time.days': '{n}d ago',
      'time.date': '{y}-{m}-{d}',
      'time.never': 'never',
      'kind.preference': 'Preference',
      'kind.convention': 'Convention',
      'kind.decision': 'Decision',
      'kind.runbook': 'Runbook',
      'kind.pitfall': 'Pitfall',
      'kind.fact': 'Fact',
      'kind.task': 'Task',
      'kind.note': 'Note',
      'retry': 'Retry',
    };

    const CSS = [
      '.dm-root{display:flex;flex-direction:column;height:100%;min-height:0;overflow:hidden;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-family:var(--dsw-font-family)}',
      '.dm-scroll{flex:1;min-height:0;overflow-y:auto;padding:calc(26px + var(--dsh-frame-top-clearance,0px)) clamp(18px,4vw,48px) 48px}',
      '.dm-inner{width:100%;max-width:1040px;margin:0 auto;display:flex;flex-direction:column;gap:18px}',
      '.dm-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;flex-wrap:wrap}',
      '.dm-title-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}',
      '.dm-title{margin:0;font-size:22px;line-height:30px;font-weight:600;letter-spacing:-.01em}',
      '.dm-badge{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border:1px solid var(--dsw-alias-border-l1);border-radius:999px;font-size:11px;line-height:18px;color:var(--dsw-alias-label-tertiary);background:var(--dsw-alias-bg-layer-1)}',
      '.dm-sub{margin:6px 0 0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}',
      '.dm-actions{display:flex;gap:8px;flex-wrap:wrap}',
      '.dm-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:32px;padding:6px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;line-height:18px;cursor:pointer;transition:background .12s ease,border-color .12s ease,color .12s ease}',
      '.dm-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2)}',
      '.dm-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}',
      '.dm-btn:disabled{opacity:.5;cursor:default}',
      '.dm-btn.primary{background:var(--dsw-alias-brand-primary);border-color:transparent;color:var(--dsw-alias-bg-base);font-weight:500}',
      '.dm-btn.primary:hover:not(:disabled){background:var(--dsw-alias-brand-primary);filter:brightness(1.06)}',
      '.dm-btn.danger{color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-border-l2);background:transparent}',
      '.dm-btn.danger:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2)}',
      '.dm-btn.sm{min-height:28px;padding:4px 9px;font-size:12px}',
      '.dm-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(132px,1fr));gap:10px}',
      '.dm-stat{border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1);padding:12px 14px;min-width:0}',
      '.dm-stat-label{font-size:11px;color:var(--dsw-alias-label-tertiary);letter-spacing:.02em}',
      '.dm-stat-value{font-size:22px;line-height:28px;font-weight:600;margin-top:4px;font-variant-numeric:tabular-nums}',
      '.dm-stat-sub{font-size:11px;color:var(--dsw-alias-label-tertiary);margin-top:2px}',
      '.dm-tabs{display:flex;gap:2px;border-bottom:1px solid var(--dsw-alias-border-l1);overflow-x:auto}',
      '.dm-tab{appearance:none;border:0;border-bottom:2px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;padding:8px 12px 10px;cursor:pointer;white-space:nowrap;display:inline-flex;align-items:center;gap:6px;margin-bottom:-1px}',
      '.dm-tab:hover{color:var(--dsw-alias-label-primary)}',
      '.dm-tab[aria-selected="true"]{color:var(--dsw-alias-label-primary);border-bottom-color:var(--dsw-alias-brand-primary);font-weight:500}',
      '.dm-tab:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}',
      '.dm-tab-badge{display:inline-flex;min-width:18px;height:18px;padding:0 5px;align-items:center;justify-content:center;border-radius:999px;background:var(--dsw-alias-bg-layer-2);font-size:10.5px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}',
      '.dm-tab[aria-selected="true"] .dm-tab-badge{background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-base)}',
      '.dm-panel{display:flex;flex-direction:column;gap:14px;min-width:0}',
      '.dm-toolbar{display:flex;gap:8px;flex-wrap:wrap;align-items:center}',
      '.dm-input,.dm-select,.dm-textarea{box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;padding:7px 10px;min-height:34px;outline:none}',
      '.dm-input::placeholder,.dm-textarea::placeholder{color:var(--dsw-alias-label-tertiary)}',
      '.dm-input:focus,.dm-select:focus,.dm-textarea:focus{border-color:var(--dsw-alias-brand-primary);box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-brand-primary) 18%,transparent)}',
      '.dm-search{flex:1 1 260px;min-width:180px}',
      '.dm-select{max-width:230px}',
      '.dm-textarea{width:100%;min-height:92px;resize:vertical}',
      '.dm-banner{display:flex;gap:10px;align-items:flex-start;justify-content:space-between;padding:9px 12px;border-radius:var(--dsw-radius-sm);border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);font-size:12.5px;line-height:19px;color:var(--dsw-alias-label-secondary)}',
      '.dm-banner[data-kind="error"]{color:var(--dsw-alias-state-error-primary)}',
      '.dm-banner[data-kind="ok"]{color:var(--dsw-alias-state-success-primary)}',
      '.dm-banner[data-kind="warn"]{color:var(--dsw-alias-state-warn-primary)}',
      '.dm-banner-close{appearance:none;border:0;background:transparent;color:inherit;cursor:pointer;padding:0 2px;font-size:14px;line-height:19px}',
      '.dm-card{border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-1);padding:14px 16px;display:flex;flex-direction:column;gap:8px;min-width:0}',
      '.dm-card:hover{border-color:var(--dsw-alias-border-l2)}',
      '.dm-card[data-candidate="true"]{border-style:dashed}',
      '.dm-card-head{display:flex;align-items:flex-start;gap:8px;min-width:0}',
      '.dm-kind{flex:none;display:inline-flex;align-items:center;padding:1px 8px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1);font-size:11px;line-height:19px;color:var(--dsw-alias-label-secondary)}',
      '.dm-card-title{margin:0;font-size:14px;line-height:21px;font-weight:600;min-width:0;overflow-wrap:anywhere;flex:1}',
      '.dm-card-content{margin:0;font-size:13px;line-height:21px;color:var(--dsw-alias-label-secondary);white-space:pre-wrap;overflow-wrap:anywhere}',
      '.dm-chips{display:flex;flex-wrap:wrap;gap:5px}',
      '.dm-chip{display:inline-flex;align-items:center;gap:3px;padding:1px 7px;border-radius:var(--dsw-radius-xs);background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary);font-size:11px;line-height:18px;max-width:100%;overflow-wrap:anywhere}',
      '.dm-chip[data-tone="brand"]{color:var(--dsw-alias-brand-primary)}',
      '.dm-chip[data-tone="warn"]{color:var(--dsw-alias-state-warn-primary)}',
      '.dm-chip.mono{font-family:var(--ds-font-family-code,var(--dsw-font-family));font-size:10.5px}',
      '.dm-evidence{font-size:11.5px;line-height:18px;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere;white-space:pre-wrap}',
      '.dm-provenance{font-size:11.5px;line-height:18px;color:var(--dsw-alias-label-tertiary)}',
      '.dm-provenance summary{cursor:pointer;user-select:none}',
      '.dm-card-foot{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding-top:2px}',
      '.dm-meta{font-size:11px;line-height:18px;color:var(--dsw-alias-label-tertiary);display:flex;gap:10px;flex-wrap:wrap}',
      '.dm-card-actions{display:flex;gap:6px;flex-wrap:wrap;align-items:center}',
      '.dm-empty{border:1px dashed var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg);padding:30px 20px;text-align:center;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-1)}',
      '.dm-empty-title{font-size:14px;font-weight:600;color:var(--dsw-alias-label-primary);margin:0 0 6px}',
      '.dm-empty-hint{font-size:12.5px;line-height:20px;margin:0 auto;max-width:580px;color:var(--dsw-alias-label-tertiary)}',
      '.dm-editor{border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-1);padding:16px;display:flex;flex-direction:column;gap:12px}',
      '.dm-editor-title{font-size:14px;font-weight:600;margin:0}',
      '.dm-form-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}',
      '.dm-field{display:flex;flex-direction:column;gap:5px;min-width:0}',
      '.dm-field.full{grid-column:1/-1}',
      '.dm-label{font-size:11.5px;line-height:17px;color:var(--dsw-alias-label-secondary);display:flex;justify-content:space-between;gap:8px}',
      '.dm-check{display:inline-flex;align-items:center;gap:7px;font-size:12.5px;color:var(--dsw-alias-label-secondary);cursor:pointer}',
      '.dm-check input{accent-color:var(--dsw-alias-brand-primary);width:14px;height:14px}',
      '.dm-editor-actions{display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap}',
      '.dm-rings{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:12px}',
      '.dm-ring{border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-1);padding:14px 16px;display:flex;flex-direction:column;gap:8px}',
      '.dm-ring-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}',
      '.dm-ring-title{font-size:13px;font-weight:600;margin:0;overflow-wrap:anywhere}',
      '.dm-ring-summary{font-size:12.5px;line-height:20px;color:var(--dsw-alias-label-secondary);margin:0;white-space:pre-wrap;overflow-wrap:anywhere}',
      '.dm-ring-meta{font-size:11px;color:var(--dsw-alias-label-tertiary);display:flex;gap:10px;flex-wrap:wrap}',
      '.dm-section-title{font-size:14px;font-weight:600;margin:0}',
      '.dm-section-head{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}',
      '.dm-section-sub{font-size:12px;line-height:19px;color:var(--dsw-alias-label-tertiary);margin:0}',
      '.dm-pre{margin:0;padding:14px 16px;border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-family:var(--ds-font-family-code,var(--dsw-font-family));font-size:11.5px;line-height:19px;white-space:pre-wrap;overflow-wrap:anywhere;max-height:520px;overflow:auto}',
      '.dm-kv{display:flex;flex-wrap:wrap;gap:8px 14px;font-size:12px;color:var(--dsw-alias-label-secondary)}',
      '.dm-result-block{border-left:2px solid var(--dsw-alias-border-l2);padding-left:12px;display:flex;flex-direction:column;gap:6px}',
      '.dm-result-block[data-source="archive"]{border-left-color:var(--dsw-alias-brand-primary)}',
      '.dm-result-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px;color:var(--dsw-alias-label-tertiary)}',
      '.dm-result-title{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary)}',
      '.dm-result-text{font-size:12.5px;line-height:20px;color:var(--dsw-alias-label-secondary);white-space:pre-wrap;overflow-wrap:anywhere;margin:0}',
      '.dm-candidate-list{display:flex;flex-direction:column;gap:8px}',
      '.dm-divider{height:1px;background:var(--dsw-alias-border-l1);border:0;margin:2px 0}',
      '.dm-loading{padding:36px;text-align:center;color:var(--dsw-alias-label-tertiary);font-size:13px}',
      '@media (max-width:640px){.dm-form-grid{grid-template-columns:1fr}.dm-head{flex-direction:column}.dm-actions{width:100%}.dm-actions .dm-btn{flex:1}.dm-card-actions .dm-btn{flex:0 1 auto}}',
      '@media (prefers-reduced-motion:reduce){.dm-btn{transition:none}}',
      '.dm-embedded{height:auto;min-height:0;overflow:visible;background:transparent}',
      '.dm-embedded .dm-scroll{overflow:visible;padding:0 0 24px}',
      '.dm-embedded .dm-head{padding-top:0}',
    ].join('\n');

    const ICONS = {
      plus: [['path', { d: 'M12 5v14M5 12h14' }]],
      refresh: [['path', { d: 'M20 11a8 8 0 0 0-14.4-4.6L4 8m0-5v5h5' }], ['path', { d: 'M4 13a8 8 0 0 0 14.4 4.6L20 16m0 5v-5h-5' }]],
      search: [['circle', { cx: 11, cy: 11, r: 6 }], ['path', { d: 'm16 16 5 5' }]],
      edit: [['path', { d: 'M4 20h4L19 9l-4-4L4 16v4z' }], ['path', { d: 'm13 7 4 4' }]],
      trash: [['path', { d: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13' }]],
      check: [['path', { d: 'm5 12 5 5 9-11' }]],
      close: [['path', { d: 'M6 6l12 12M18 6 6 18' }]],
      spark: [['path', { d: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3z' }]],
    };

    function Glyph(props) {
      const name = props.name;
      const size = props.size || 16;
      const paths = ICONS[name] || [];
      return h(
        'svg',
        { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', focusable: 'false', style: { flex: 'none' } },
        ...paths.map((entry, index) => h(entry[0], { key: index, ...entry[1] })),
      );
    }

    function NavIcon(props) {
      const size = props && props.size ? props.size : 18;
      const active = Boolean(props && props.active);
      return h(
        'svg',
        { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: active ? 2 : 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', focusable: 'false' },
        h('rect', { x: 4.2, y: 4, width: 15.6, height: 16.4, rx: 3.4 }),
        h('path', { d: 'M8.4 9h7.2M8.4 12.4h5.4M8.4 15.8h6.2' }),
        h('path', { d: 'M19 3.2l.8 2.05 2.05.8-2.05.8-.8 2.05-.8-2.05-2.05-.8 2.05-.8.8-2.05z', fill: 'currentColor', stroke: 'none' }),
      );
    }

    async function request(path, options) {
      const response = await fetch(API + path, { cache: 'no-store', ...(options || {}) });
      let data = null;
      try {
        data = await response.json();
      } catch {
        throw new Error('HTTP ' + response.status);
      }
      if (!response.ok || data.ok === false) {
        const error = data && data.error ? data.error : {};
        throw new Error(error.message || 'HTTP ' + response.status);
      }
      return data;
    }

    function post(path, body) {
      return request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
    }

    function splitList(text) {
      const out = [];
      for (const part of String(text || '').split(/[,，\n]/)) {
        const value = part.trim();
        if (value && !out.includes(value)) out.push(value);
      }
      return out;
    }

    function formatDuration(iso, t) {
      if (!iso) return t('time.never');
      const ms = Date.parse(iso);
      if (!Number.isFinite(ms)) return t('time.never');
      const diff = Math.max(0, Date.now() - ms);
      if (diff < 60000) return t('time.justNow');
      if (diff < 3600000) return t('time.minutes', { n: Math.floor(diff / 60000) });
      if (diff < 86400000) return t('time.hours', { n: Math.floor(diff / 3600000) });
      if (diff < 7 * 86400000) return t('time.days', { n: Math.floor(diff / 86400000) });
      const d = new Date(ms);
      return t('time.date', { y: d.getFullYear(), m: String(d.getMonth() + 1).padStart(2, '0'), d: String(d.getDate()).padStart(2, '0') });
    }

    function formatBytes(n) {
      const value = Number(n) || 0;
      if (value < 1024) return value + ' B';
      if (value < 1024 * 1024) return (value / 1024).toFixed(1) + ' KB';
      return (value / 1024 / 1024).toFixed(1) + ' MB';
    }

    function kindLabel(record, t) {
      return t('kind.' + (record.kind || 'note'));
    }

    function workspaceName(meta, key, pathValue) {
      if (!meta || !Array.isArray(meta.workspaces)) return pathValue || '';
      const found = meta.workspaces.find((w) => (key && w.key === key) || (pathValue && w.path === pathValue));
      return found ? found.title || found.name || found.path : pathValue || key || '';
    }

    function defaultWorkspacePath(meta, preferred) {
      if (preferred) return preferred;
      if (!meta || !Array.isArray(meta.workspaces) || meta.workspaces.length === 0) return '';
      return meta.workspaces[0].path || '';
    }

    function Notice(props) {
      const t = props.t || ((key) => key);
      const notice = props.notice;
      if (!notice) return null;
      return h(
        'div',
        { className: 'dm-banner', 'data-kind': notice.kind || 'info', role: notice.kind === 'error' ? 'alert' : 'status' },
        h('div', { style: { flex: 1, minWidth: 0 } }, notice.text),
        props.onClose
          ? h('button', { type: 'button', className: 'dm-banner-close', 'aria-label': t('aria.close'), onClick: props.onClose }, '×')
          : null,
      );
    }

    function Editor(props) {
      const { form, setForm, meta, t, busy, onSubmit, onCancel } = props;
      const workspaces = (meta && meta.workspaces) || [];
      const isEdit = Boolean(form.id);
      const [formError, setFormError] = useState('');
      const update = (key, value) => {
        setFormError('');
        setForm((prev) => ({ ...prev, [key]: value }));
      };
      const handleSubmit = (event) => {
        event.preventDefault();
        let error = '';
        if (!String(form.title || '').trim() || !String(form.content || '').trim() || !String(form.evidence || '').trim()) error = t('editor.required');
        else if (form.scope === 'workspace' && !form.workspace) error = t('editor.workspaceRequired');
        setFormError(error);
        if (!error) onSubmit(event);
      };
      const options = workspaces.slice();
      if (form.workspace && !options.some((w) => w.path === form.workspace)) options.push({ path: form.workspace, title: form.workspace });
      return h(
        'form',
        { className: 'dm-editor', onSubmit: handleSubmit, 'aria-label': t(isEdit ? 'editor.editTitle' : 'editor.newTitle') },
        h('h3', { className: 'dm-editor-title' }, t(isEdit ? 'editor.editTitle' : 'editor.newTitle')),
        h(
          'div',
          { className: 'dm-form-grid' },
          h(
            'label',
            { className: 'dm-field full' },
            h('span', { className: 'dm-label' }, h('span', null, t('editor.title')), h('span', null, t('editor.required'))),
            h('input', { className: 'dm-input', value: form.title, maxLength: 160, placeholder: t('editor.titlePlaceholder'), 'aria-invalid': formError ? 'true' : undefined, onChange: (e) => update('title', e.target.value), autoFocus: true }),
          ),
          h(
            'label',
            { className: 'dm-field' },
            h('span', { className: 'dm-label' }, h('span', null, t('editor.kind'))),
            h(
              'select',
              { className: 'dm-select', value: form.kind, onChange: (e) => update('kind', e.target.value) },
              ...KIND_ORDER.map((kind) => h('option', { key: kind, value: kind }, t('kind.' + kind))),
            ),
          ),
          h(
            'label',
            { className: 'dm-field' },
            h('span', { className: 'dm-label' }, h('span', null, t('editor.scope'))),
            h(
              'select',
              { className: 'dm-select', value: form.scope, onChange: (e) => update('scope', e.target.value) },
              h('option', { value: 'global' }, t('editor.scope.global')),
              h('option', { value: 'workspace', disabled: workspaces.length === 0 && !form.workspace }, t('editor.scope.workspace')),
            ),
          ),
          form.scope === 'workspace'
            ? h(
                'label',
                { className: 'dm-field full' },
                h('span', { className: 'dm-label' }, h('span', null, t('editor.workspace'))),
                h(
                  'select',
                  { className: 'dm-select', style: { maxWidth: 'none', width: '100%' }, value: form.workspace, onChange: (e) => update('workspace', e.target.value) },
                  h('option', { value: '' }, t('editor.workspacePlaceholder')),
                  ...options.map((w) => h('option', { key: w.path, value: w.path }, (w.title || w.name || w.path) + ' — ' + w.path)),
                ),
              )
            : null,
          h(
            'label',
            { className: 'dm-field full' },
            h('span', { className: 'dm-label' }, h('span', null, t('editor.content'))),
            h('textarea', { className: 'dm-textarea', value: form.content, maxLength: 4000, placeholder: t('editor.contentPlaceholder'), 'aria-invalid': formError ? 'true' : undefined, onChange: (e) => update('content', e.target.value) }),
          ),
          h(
            'label',
            { className: 'dm-field' },
            h('span', { className: 'dm-label' }, h('span', null, t('editor.tags'))),
            h('input', { className: 'dm-input', value: form.tags, placeholder: t('editor.tagsPlaceholder'), onChange: (e) => update('tags', e.target.value) }),
          ),
          h(
            'label',
            { className: 'dm-field' },
            h('span', { className: 'dm-label' }, h('span', null, t('editor.paths'))),
            h('input', { className: 'dm-input', value: form.paths, placeholder: t('editor.pathsPlaceholder'), onChange: (e) => update('paths', e.target.value) }),
          ),
          h(
            'label',
            { className: 'dm-field full' },
            h('span', { className: 'dm-label' }, h('span', null, t('editor.evidence')), h('span', null, t('editor.required'))),
            h('textarea', { className: 'dm-textarea', style: { minHeight: 68 }, value: form.evidence, maxLength: 2000, placeholder: t('editor.evidencePlaceholder'), 'aria-invalid': formError ? 'true' : undefined, onChange: (e) => update('evidence', e.target.value) }),
          ),
          h(
            'label',
            { className: 'dm-field' },
            h('span', { className: 'dm-label' }, h('span', null, t('editor.confidence'))),
            h(
              'select',
              { className: 'dm-select', value: form.confidence, onChange: (e) => update('confidence', e.target.value) },
              h('option', { value: 'confirmed' }, t('editor.confidence.confirmed')),
              h('option', { value: 'inferred' }, t('editor.confidence.inferred')),
            ),
          ),
          h(
            'label',
            { className: 'dm-check', style: { alignSelf: 'end', paddingBottom: 8 } },
            h('input', { type: 'checkbox', checked: Boolean(form.pinned), onChange: (e) => update('pinned', e.target.checked) }),
            h('span', null, t('editor.pinned')),
          ),
        ),
        formError ? h('div', { className: 'dm-banner', 'data-kind': 'error', role: 'alert' }, formError) : null,
        h(
          'div',
          { className: 'dm-editor-actions' },
          h('button', { type: 'button', className: 'dm-btn', onClick: onCancel, disabled: Boolean(busy) }, t('action.cancel')),
          h('button', { type: 'submit', className: 'dm-btn primary', disabled: Boolean(busy) }, busy === 'save' ? t('action.saving') : t('action.save')),
        ),
      );
    }

    function RecordCard(props) {
      const { record, t, meta, busy, confirming, setConfirming, expanded, setExpanded, onEdit, onForget, onConfirm } = props;
      const isOpen = Boolean(expanded[record.id]);
      const long = (record.content || '').length > 260;
      const workspaceText = record.scope === 'workspace' ? workspaceName(meta, record.workspaceKey, record.workspace) : '';
      const toggleExpand = () => {
        setExpanded((prev) => ({ ...prev, [record.id]: !prev[record.id] }));
      };
      const disabled = Boolean(busy);
      const isCandidate = record.status === 'candidate';
      const isConfirming = confirming === record.id;
      return h(
        'article',
        { className: 'dm-card', 'data-candidate': isCandidate ? 'true' : 'false' },
        h(
          'div',
          { className: 'dm-card-head' },
          h('span', { className: 'dm-kind' }, kindLabel(record, t)),
          h('h3', { className: 'dm-card-title' }, record.title),
        ),
        h(
          'div',
          { className: 'dm-chips' },
          h('span', { className: 'dm-chip', 'data-tone': record.scope === 'global' ? 'brand' : undefined }, record.scope === 'global' ? t('meta.global') : t('meta.workspace') + (workspaceText ? ' · ' + workspaceText : '')),
          record.pinned ? h('span', { className: 'dm-chip', 'data-tone': 'brand' }, '★ ' + t('meta.pinned')) : null,
          record.recallOnly ? h('span', { className: 'dm-chip' }, t('meta.recallOnly')) : null,
          isCandidate ? h('span', { className: 'dm-chip', 'data-tone': 'brand' }, t('meta.candidate')) : null,
          record.conflictWith ? h('span', { className: 'dm-chip', 'data-tone': 'warn' }, t('meta.conflict')) : null,
          record.supersedes ? h('span', { className: 'dm-chip' }, t('meta.supersedes')) : null,
          (record.relatedIds || []).length > 0 ? h('span', { className: 'dm-chip' }, t('meta.related', { n: record.relatedIds.length })) : null,
          record.confidence === 'inferred'
            ? h('span', { className: 'dm-chip' }, t('meta.inferred'))
            : h('span', { className: 'dm-chip' }, t('meta.confirmed')),
          record.origin === 'auto' ? h('span', { className: 'dm-chip' }, t('meta.auto')) : null,
          record.origin === 'reflection' ? h('span', { className: 'dm-chip' }, t('meta.reflection')) : null,
          ...(record.tags || []).map((tag) => h('span', { key: 'tag-' + tag, className: 'dm-chip' }, '#' + tag)),
        ),
        h('p', { className: 'dm-card-content', id: 'dm-content-' + record.id }, isOpen || !long ? record.content : record.content.slice(0, 260).trimEnd() + '…'),
        long
          ? h('button', { type: 'button', className: 'dm-btn sm', style: { alignSelf: 'flex-start' }, 'aria-expanded': isOpen ? 'true' : 'false', 'aria-controls': 'dm-content-' + record.id, onClick: toggleExpand }, t(isOpen ? 'action.collapse' : 'action.expand'))
          : null,
        (record.paths || []).length > 0
          ? h('div', { className: 'dm-chips' }, ...(record.paths || []).map((p) => h('span', { key: 'path-' + p, className: 'dm-chip mono' }, p)))
          : null,
        record.evidence ? h('div', { className: 'dm-evidence' }, h('strong', { style: { fontWeight: 500 } }, t('meta.evidence') + ': '), record.evidence) : null,
        (record.sourceRefs || []).length > 0
          ? h(
              'details',
              { className: 'dm-provenance' },
              h('summary', null, t('meta.sources', { n: record.sourceRefs.length })),
              ...record.sourceRefs.slice(-5).reverse().map((ref, index) =>
                h(
                  'div',
                  { key: 'ref-' + (ref.sessionId || 'ui') + '-' + (ref.seq ?? '') + '-' + index, className: 'dm-evidence mono' },
                  (ref.sessionId ? String(ref.sessionId).slice(0, 22) + (ref.seq !== null && ref.seq !== undefined ? ' #' + ref.seq : '') : '面板') +
                    ' · ' +
                    String(ref.at || '').slice(0, 16).replace('T', ' ') +
                    (ref.origin ? ' · ' + ref.origin : '') +
                    (ref.excerpt ? ' — ' + ref.excerpt : ''),
                ),
              ),
            )
          : null,
        isCandidate && record.conflictWith ? h('div', { className: 'dm-evidence' }, t('meta.conflictHint')) : null,
        h(
          'div',
          { className: 'dm-card-foot' },
          h(
            'div',
            { className: 'dm-meta' },
            h('span', null, t('meta.updated', { time: formatDuration(record.updatedAt, t) })),
            h('span', null, record.lastUsedAt ? t('meta.used', { n: record.useCount || 0 }) + ' · ' + formatDuration(record.lastUsedAt, t) : t('time.never')),
            typeof record.heat === 'number' ? h('span', null, t('meta.heat', { n: Number(record.heat).toFixed(2) })) : null,
          ),
          isConfirming
            ? h(
                'div',
                { className: 'dm-card-actions' },
                h('span', { className: 'dm-evidence', style: { flex: '1 1 100%' } }, t('confirm.delete')),
                h('button', { type: 'button', className: 'dm-btn sm danger', disabled, onClick: () => { setConfirming(null); onForget(record, 'delete'); } }, t('action.deleteConfirm')),
                h('button', { type: 'button', className: 'dm-btn sm', disabled, onClick: () => setConfirming(null) }, t('action.cancel')),
              )
            : h(
                'div',
                { className: 'dm-card-actions' },
                isCandidate
                  ? h('button', { type: 'button', className: 'dm-btn sm primary', disabled, onClick: () => onConfirm(record) }, h(Glyph, { name: 'check', size: 14 }), t('action.confirm'))
                  : null,
                h('button', { type: 'button', className: 'dm-btn sm', disabled, onClick: () => onEdit(record) }, h(Glyph, { name: 'edit', size: 14 }), t('action.edit')),
                !isCandidate
                  ? h(
                      'button',
                      { type: 'button', className: 'dm-btn sm', disabled, onClick: () => onForget(record, record.pinned ? 'unpin' : 'pin') },
                      record.pinned ? '☆ ' : '★ ',
                      record.pinned ? t('action.unpin') : t('action.pin'),
                    )
                  : null,
                !isCandidate
                  ? h(
                      'button',
                      { type: 'button', className: 'dm-btn sm', disabled, onClick: () => onForget(record, record.recallOnly ? 'allow_normal' : 'recall_only') },
                      record.recallOnly ? t('action.allowNormal') : t('action.recallOnly'),
                    )
                  : null,
                h('button', { type: 'button', className: 'dm-btn sm danger', disabled, onClick: () => setConfirming(record.id) }, h(Glyph, { name: 'trash', size: 14 }), t('action.delete')),
              ),
        ),
      );
    }

    function makeBlankForm(meta) {
      return {
        id: '',
        title: '',
        content: '',
        kind: 'note',
        scope: meta && meta.workspaces && meta.workspaces.length > 0 ? 'workspace' : 'global',
        workspace: defaultWorkspacePath(meta, ''),
        tags: '',
        paths: '',
        evidence: '',
        confidence: 'confirmed',
        pinned: false,
      };
    }

    function DevMemoryPage(props) {
      const t = props.t || ((key) => key);
      const embedded = Boolean(props.embedded);
      const [meta, setMeta] = useState(null);
      const [tick, setTick] = useState(0);
      const [loadError, setLoadError] = useState('');
      const [loadingState, setLoadingState] = useState(true);
      const [tab, setTab] = useState('library');
      const [filters, setFilters] = useState({ q: '', scope: 'all', workspace: '', kind: '' });
      const [records, setRecords] = useState([]);
      const [listLoading, setListLoading] = useState(false);
      const [listError, setListError] = useState('');
      const [busy, setBusy] = useState('');
      const [notice, setNotice] = useState(null);
      const [editor, setEditor] = useState(null);
      const [confirming, setConfirming] = useState(null);
      const [expanded, setExpanded] = useState({});
      const [search, setSearch] = useState({ q: '', scope: 'all', workspace: '' });
      const [searchResult, setSearchResult] = useState(null);
      const [searching, setSearching] = useState(false);
      const [searchError, setSearchError] = useState('');
      const searchRunRef = useRef(0);
      const [previewWs, setPreviewWs] = useState(null);
      const [preview, setPreview] = useState(null);
      const [previewError, setPreviewError] = useState('');
      const [previewLoading, setPreviewLoading] = useState(false);
      const [archiveConfirm, setArchiveConfirm] = useState(false);
      const [relearnConfirm, setRelearnConfirm] = useState(false);
      const refresh = useCallback(() => setTick((value) => value + 1), []);
      const say = useCallback((kind, text) => setNotice({ kind, text }), []);

      useEffect(() => {
        let alive = true;
        setLoadingState(true);
        request('/state' + (tick > 0 ? '?refresh=1' : ''))
          .then((data) => {
            if (!alive) return;
            setMeta(data);
            setLoadError('');
            setPreviewWs((prev) => (prev === null ? (data.workspaces && data.workspaces[0] ? data.workspaces[0].path : '') : prev));
          })
          .catch((error) => {
            if (!alive) return;
            setLoadError(error.message || String(error));
          })
          .finally(() => {
            if (alive) setLoadingState(false);
          });
        return () => {
          alive = false;
        };
      }, [tick]);

      useEffect(() => {
        if (tab !== 'library' && tab !== 'candidates') return undefined;
        let alive = true;
        setListLoading(true);
        setListError('');
        setRecords([]);
        const params = new URLSearchParams();
        if (tab === 'candidates') {
          params.set('status', 'candidate');
          params.set('scope', 'all');
        } else {
          params.set('status', 'valid');
          params.set('scope', filters.scope || 'all');
          params.set('workspace', filters.workspace || '');
          params.set('kind', filters.kind || '');
          params.set('q', filters.q || '');
        }
        request('/list?' + params.toString())
          .then((data) => {
            if (!alive) return;
            setRecords(Array.isArray(data.items) ? data.items : []);
          })
          .catch((error) => {
            if (!alive) return;
            setListError(error.message || String(error));
          })
          .finally(() => {
            if (alive) setListLoading(false);
          });
        return () => {
          alive = false;
        };
      }, [tick, tab, filters.q, filters.scope, filters.workspace, filters.kind]);

      useEffect(() => {
        if (tab !== 'preview' || previewWs === null) return undefined;
        let alive = true;
        setPreviewLoading(true);
        setPreviewError('');
        const params = new URLSearchParams();
        if (previewWs) params.set('workspace', previewWs);
        request('/snapshot' + (params.toString() ? '?' + params.toString() : ''))
          .then((data) => {
            if (alive) setPreview(data);
          })
          .catch((error) => {
            if (alive) setPreviewError(error.message || String(error));
          })
          .finally(() => {
            if (alive) setPreviewLoading(false);
          });
        return () => {
          alive = false;
        };
      }, [tab, previewWs, tick]);

      const workspaces = (meta && meta.workspaces) || [];
      const counts = (meta && meta.counts) || {};
      const archive = (meta && meta.archive) || null;
      const rings = useMemo(() => {
        if (!meta || !meta.rings) return [];
        return Object.values(meta.rings).sort((a, b) => String(b.builtAt || '').localeCompare(String(a.builtAt || '')));
      }, [meta]);
      const reflections = (meta && meta.recentReflections) || [];
      const learning = (meta && meta.learning) || { lastRunAt: null, totals: { created: 0, merged: 0, candidates: 0, promoted: 0 } };
      const selectedTab = tab;

      const runAction = async (label, fn) => {
        if (busy) return;
        setBusy(label);
        setNotice(null);
        try {
          await fn();
        } catch (error) {
          say('error', t('notice.failed', { message: error.message || String(error) }));
        } finally {
          setBusy('');
        }
      };

      const openNew = () => {
        setEditor(makeBlankForm(meta));
        setNotice(null);
      };

      const openEdit = (record) => {
        setEditor({
          id: record.id,
          title: record.title,
          content: record.content,
          kind: record.kind,
          scope: record.scope,
          workspace: record.workspace || defaultWorkspacePath(meta, ''),
          tags: (record.tags || []).join(', '),
          paths: (record.paths || []).join(', '),
          evidence: record.evidence || '',
          confidence: record.confidence || 'inferred',
          pinned: Boolean(record.pinned),
        });
        setNotice(null);
      };

      const submitEditor = async (event) => {
        event.preventDefault();
        if (!editor || busy) return;
        if (!editor.title.trim() || !editor.content.trim() || !editor.evidence.trim()) {
          say('error', t('editor.required'));
          return;
        }
        if (editor.scope === 'workspace' && !editor.workspace) {
          say('error', t('editor.workspaceRequired'));
          return;
        }
        const body = {
          id: editor.id || undefined,
          title: editor.title,
          content: editor.content,
          kind: editor.kind,
          scope: editor.scope,
          workspace: editor.scope === 'workspace' ? editor.workspace : '',
          tags: splitList(editor.tags),
          paths: splitList(editor.paths),
          evidence: editor.evidence,
          confidence: editor.confidence,
          pinned: Boolean(editor.pinned),
        };
        await runAction('save', async () => {
          const result = await post('/remember', body);
          setEditor(null);
          say('ok', t(result.created ? 'editor.saved' : 'editor.updated'));
          refresh();
        });
      };

      const onForget = (record, mode) => {
        const body = { id: record.id, mode };
        if (mode === 'allow_normal') body.reason = t('reason.allowNormal');
        void runAction('rec-' + record.id, async () => {
          await post('/forget', body);
          if (mode === 'delete') say('ok', t('notice.deleted', { id: record.id }));
          else if (mode === 'pin') say('ok', t('notice.pinned'));
          else if (mode === 'unpin') say('ok', t('notice.unpinned'));
          else if (mode === 'recall_only') say('ok', t('notice.recallOnly'));
          else if (mode === 'allow_normal') say('ok', t('notice.allowNormal'));
          setConfirming(null);
          refresh();
        });
      };

      const onConfirmCandidate = (record) => {
        void runAction('rec-' + record.id, async () => {
          await post('/confirm', { id: record.id });
          say('ok', t('notice.confirmed'));
          refresh();
        });
      };

      const changeSearch = (patch) => {
        setSearch((prev) => ({ ...prev, ...patch }));
        setSearchResult(null);
        setSearchError('');
      };

      const runSearch = async (event) => {
        if (event) event.preventDefault();
        const q = search.q.trim();
        if (!q) {
          say('warn', t('search.needCue'));
          return;
        }
        const runId = ++searchRunRef.current;
        setSearching(true);
        setSearchError('');
        setSearchResult(null);
        try {
          const params = new URLSearchParams({ q, scope: search.scope || 'all', limit: '6' });
          if (search.workspace) params.set('workspace', search.workspace);
          const data = await request('/search?' + params.toString());
          if (runId === searchRunRef.current) setSearchResult(data);
        } catch (error) {
          if (runId === searchRunRef.current) setSearchError(error.message || String(error));
        } finally {
          if (runId === searchRunRef.current) setSearching(false);
        }
      };

      const runEvolve = () => {
        void runAction('evolve', async () => {
          const result = await post('/evolve', { action: 'run', workspace: '' });
          say('ok', t('ring.runResult', { turns: result.processedTurns || 0, created: result.created || 0, merged: result.merged || 0, queued: result.candidatesQueued || 0, promoted: result.promoted || 0 }));
          refresh();
        });
      };

      const runBackfill = () => {
        void runAction('backfill', async () => {
          setNotice({ kind: 'info', text: t('ring.backfillRunning') });
          const result = await post('/archive', { action: 'backfill' });
          const parts = [t('ring.backfillResult', { scanned: result.sessionsScanned || 0, turns: result.turnsArchived || 0, excluded: result.skippedExcluded || 0, origin: result.skippedOrigin || 0 })];
          if (result.learn && result.learn.ok) parts.push(t('ring.runResult', { turns: result.learn.processedTurns || 0, created: result.learn.created || 0, merged: result.learn.merged || 0, queued: result.learn.candidatesQueued || 0, promoted: result.learn.promoted || 0 }));
          say('ok', parts.join(' '));
          refresh();
        });
      };

      const runDream = () => {
        void runAction('dream', async () => {
          setNotice({ kind: 'info', text: t('ring.dreamRunning') });
          const result = await post('/evolve', { action: 'dream' });
          say('ok', t('ring.dreamResult', { examined: result.examined || 0, merged: result.merged || 0, linked: result.linked || 0 }));
          refresh();
        });
      };

      const runClearArchive = () => {
        void runAction('clear', async () => {
          const result = await post('/archive', { action: 'purge', all: true, reason: t('reason.clearArchive') });
          setArchiveConfirm(false);
          say('ok', t('ring.cleared', { n: result.removed || 0 }));
          refresh();
        });
      };

      const runRelearn = () => {
        void runAction('relearn', async () => {
          setNotice({ kind: 'info', text: t('ring.relearnRunning') });
          const result = await post('/evolve', { action: 'relearn' });
          const learn = result.learn || {};
          setRelearnConfirm(false);
          say('ok', t('ring.relearnResult', {
            removed: result.removed || 0,
            turns: learn.processedTurns || 0,
            created: learn.created || 0,
            merged: learn.merged || 0,
            queued: learn.candidatesQueued || 0,
            promoted: learn.promoted || 0,
          }));
          refresh();
        });
      };

      const tabItems = [
        { id: 'library', label: t('tab.library'), badge: null },
        { id: 'candidates', label: t('tab.candidates'), badge: counts.candidates || null },
        { id: 'search', label: t('tab.search'), badge: null },
        { id: 'rings', label: t('tab.rings'), badge: null },
        { id: 'preview', label: t('tab.preview'), badge: null },
      ];

      if (!meta && loadingState) {
        return h('div', { className: 'dm-root' + (embedded ? ' dm-embedded' : '') }, h('style', null, CSS), h('div', { className: 'dm-loading' }, t('action.working')));
      }
      if (!meta && loadError) {
        return h(
          'div',
          { className: 'dm-root' + (embedded ? ' dm-embedded' : '') },
          h('style', null, CSS),
          h('div', { className: 'dm-scroll' }, h('div', { className: 'dm-inner' },
            h(Notice, { t, notice: { kind: 'error', text: t('notice.loadFailed', { message: loadError }) }, onClose: () => setLoadError('') }),
            h('button', { type: 'button', className: 'dm-btn primary', onClick: refresh, style: { alignSelf: 'flex-start' } }, t('retry')),
          )),
        );
      }

      const libraryEmpty = !listLoading && !listError && records.length === 0;
      const libHint = filters.q || filters.scope !== 'all' || filters.workspace || filters.kind ? 'library.emptyFilter' : 'library.empty';
      const libHintDetail = filters.q || filters.scope !== 'all' || filters.workspace || filters.kind ? 'library.emptyFilterHint' : 'library.emptyHint';

      return h(
        'div',
        { className: 'dm-root' + (embedded ? ' dm-embedded' : '') },
        h('style', null, CSS),
        h(
          'div',
          { className: 'dm-scroll' },
          h(
            'div',
            { className: 'dm-inner' },
            h(
              'header',
              { className: 'dm-head' },
              h(
                'div',
                null,
                h('div', { className: 'dm-title-row' }, h('h1', { className: 'dm-title' }, t('page.title')), h('span', { className: 'dm-badge' }, '● ' + t('badge.local'))),
                h('p', { className: 'dm-sub' }, t('page.subtitle')),
              ),
              h(
                'div',
                { className: 'dm-actions' },
                h('button', { type: 'button', className: 'dm-btn', onClick: refresh, disabled: loadingState || Boolean(busy) }, h(Glyph, { name: 'refresh', size: 15 }), t('action.refresh')),
                h('button', { type: 'button', className: 'dm-btn primary', onClick: openNew, disabled: Boolean(busy) }, h(Glyph, { name: 'plus', size: 15 }), t('action.new')),
              ),
            ),
            h(Notice, { t, notice: notice, onClose: () => setNotice(null) }),
            loadError ? h(Notice, { t, notice: { kind: 'error', text: t('notice.loadFailed', { message: loadError }) }, onClose: () => setLoadError('') }) : null,
            h(
              'section',
              { className: 'dm-stats', 'aria-label': t('stats.summary') },
              h('div', { className: 'dm-stat' }, h('div', { className: 'dm-stat-label' }, t('stats.valid')), h('div', { className: 'dm-stat-value' }, counts.valid || 0), h('div', { className: 'dm-stat-sub' }, t('stats.validSub', { global: counts.global || 0, workspace: counts.workspace || 0 }))),
              h('div', { className: 'dm-stat' }, h('div', { className: 'dm-stat-label' }, t('stats.pinned')), h('div', { className: 'dm-stat-value' }, counts.pinned || 0), h('div', { className: 'dm-stat-sub' }, t('stats.autoSub', { n: counts.auto || 0 }))),
              h('div', { className: 'dm-stat' }, h('div', { className: 'dm-stat-label' }, t('stats.hotcold')), h('div', { className: 'dm-stat-value' }, (counts.hot || 0) + ' / ' + (counts.cold || 0)), h('div', { className: 'dm-stat-sub' }, t('meta.recallOnly') + ' ' + (counts.recallOnly || 0))),
              h('div', { className: 'dm-stat' }, h('div', { className: 'dm-stat-label' }, t('stats.candidates')), h('div', { className: 'dm-stat-value' }, counts.candidates || 0), h('div', { className: 'dm-stat-sub' }, t('meta.inferred'))),
              h('div', { className: 'dm-stat' }, h('div', { className: 'dm-stat-label' }, t('stats.archive')), h('div', { className: 'dm-stat-value' }, archive ? archive.turns || 0 : 0), h('div', { className: 'dm-stat-sub' }, archive ? t('stats.archiveSub', { sessions: archive.sessions, size: formatBytes(archive.bytes) }) : '—')),
              h('div', { className: 'dm-stat' }, h('div', { className: 'dm-stat-label' }, t('stats.workspaces')), h('div', { className: 'dm-stat-value' }, workspaces.length), h('div', { className: 'dm-stat-sub' }, archive ? t('stats.workspacesSub', { n: archive.workspaces }) : '—')),
            ),
            h(
              'div',
              { className: 'dm-tabs', role: 'tablist', 'aria-label': t('page.title') },
              ...tabItems.map((item) =>
                h(
                  'button',
                  {
                    key: item.id,
                    type: 'button',
                    role: 'tab',
                    id: 'dm-tab-' + item.id,
                    'aria-controls': 'dm-panel-' + item.id,
                    className: 'dm-tab',
                    'aria-selected': selectedTab === item.id ? 'true' : 'false',
                    tabIndex: selectedTab === item.id ? 0 : -1,
                    onClick: () => { setTab(item.id); setNotice(null); setArchiveConfirm(false); setRelearnConfirm(false); },
                  },
                  item.label,
                  item.badge !== null && item.badge > 0 ? h('span', { className: 'dm-tab-badge' }, item.badge) : null,
                ),
              ),
            ),
            editor ? h(Editor, { form: editor, setForm: setEditor, meta, t, busy, onSubmit: submitEditor, onCancel: () => setEditor(null) }) : null,
            selectedTab === 'library'
              ? h(
                  'section',
                  { className: 'dm-panel', role: 'tabpanel', id: 'dm-panel-library', 'aria-labelledby': 'dm-tab-library' },
                  h(
                    'div',
                    { className: 'dm-toolbar' },
                    h('input', { className: 'dm-input dm-search', value: filters.q, placeholder: t('library.search'), 'aria-label': t('library.search'), onChange: (e) => setFilters((prev) => ({ ...prev, q: e.target.value })) }),
                    h(
                      'select',
                      { className: 'dm-select', value: filters.scope, 'aria-label': t('library.scopeAll'), onChange: (e) => setFilters((prev) => ({ ...prev, scope: e.target.value, workspace: e.target.value === 'global' ? '' : prev.workspace })) },
                      h('option', { value: 'all' }, t('library.scopeAll')),
                      h('option', { value: 'global' }, t('library.scopeGlobal')),
                      h('option', { value: 'workspace' }, t('library.scopeWorkspace')),
                    ),
                    h(
                      'select',
                      { className: 'dm-select', value: filters.workspace, disabled: filters.scope === 'global', 'aria-label': t('library.workspaceAll'), onChange: (e) => setFilters((prev) => ({ ...prev, workspace: e.target.value })) },
                      h('option', { value: '' }, t('library.workspaceAll')),
                      ...workspaces.map((w) => h('option', { key: w.path, value: w.path }, w.title || w.name || w.path)),
                    ),
                    h(
                      'select',
                      { className: 'dm-select', value: filters.kind, 'aria-label': t('library.kindAll'), onChange: (e) => setFilters((prev) => ({ ...prev, kind: e.target.value })) },
                      h('option', { value: '' }, t('library.kindAll')),
                      ...KIND_ORDER.map((kind) => h('option', { key: kind, value: kind }, t('kind.' + kind))),
                    ),
                  ),
                  listError ? h(Notice, { t, notice: { kind: 'error', text: t('notice.loadFailed', { message: listError }) } }) : null,
                  listLoading
                    ? h('div', { className: 'dm-loading' }, t('action.working'))
                    : listError
                      ? null
                      : libraryEmpty
                        ? h('div', { className: 'dm-empty' }, h('p', { className: 'dm-empty-title' }, t(libHint)), h('p', { className: 'dm-empty-hint' }, t(libHintDetail)), h('div', { style: { marginTop: 14 } }, h('button', { type: 'button', className: 'dm-btn primary', onClick: openNew }, h(Glyph, { name: 'plus', size: 15 }), t('action.new'))))
                        : h(
                          'div',
                          { className: 'dm-panel' },
                          h('div', { className: 'dm-section-sub' }, t('library.count', { n: records.length })),
                            ...records.map((record) => h(RecordCard, { key: record.id, record, t, meta, busy, confirming, setConfirming, expanded, setExpanded, onEdit: openEdit, onForget, onConfirm: onConfirmCandidate })),
                          ),
                )
              : null,
            selectedTab === 'candidates'
              ? h(
                  'section',
                  { className: 'dm-panel', role: 'tabpanel', id: 'dm-panel-candidates', 'aria-labelledby': 'dm-tab-candidates' },
                  h('h2', { className: 'dm-section-title' }, t('candidate.title')),
                  h('p', { className: 'dm-section-sub' }, t('candidate.hint')),
                  listError ? h(Notice, { t, notice: { kind: 'error', text: t('notice.loadFailed', { message: listError }) } }) : null,
                  listLoading
                    ? h('div', { className: 'dm-loading' }, t('action.working'))
                    : listError
                      ? null
                      : records.length === 0
                        ? h('div', { className: 'dm-empty' }, h('p', { className: 'dm-empty-title' }, t('candidate.empty')), h('p', { className: 'dm-empty-hint' }, t('candidate.emptyHint')))
                        : h(
                          'div',
                          { className: 'dm-panel' },
                          ...records.map((record) => h(RecordCard, { key: record.id, record, t, meta, busy, confirming, setConfirming, expanded, setExpanded, onEdit: openEdit, onForget, onConfirm: onConfirmCandidate })),
                        ),
                )
              : null,
            selectedTab === 'search'
              ? h(
                  'section',
                  { className: 'dm-panel', role: 'tabpanel', id: 'dm-panel-search', 'aria-labelledby': 'dm-tab-search' },
                  h('h2', { className: 'dm-section-title' }, t('tab.search')),
                  h('p', { className: 'dm-section-sub' }, t('search.intro')),
                  h(
                    'form',
                    { className: 'dm-toolbar', onSubmit: runSearch },
                    h('input', { className: 'dm-input dm-search', value: search.q, placeholder: t('search.placeholder'), 'aria-label': t('search.placeholder'), onChange: (e) => changeSearch({ q: e.target.value }) }),
                    h(
                      'select',
                      { className: 'dm-select', value: search.scope, 'aria-label': t('search.scopeAll'), onChange: (e) => changeSearch({ scope: e.target.value, workspace: e.target.value === 'global' ? '' : search.workspace }) },
                      h('option', { value: 'all' }, t('search.scopeAll')),
                      h('option', { value: 'global' }, t('search.scopeGlobal')),
                      h('option', { value: 'workspace' }, t('search.scopeWorkspace')),
                    ),
                    h(
                      'select',
                      { className: 'dm-select', value: search.workspace, disabled: search.scope === 'global', title: search.scope === 'global' ? t('search.workspaceAll') : undefined, 'aria-label': t('search.workspaceAll'), onChange: (e) => changeSearch({ workspace: e.target.value }) },
                      h('option', { value: '' }, t('search.workspaceAll')),
                      ...workspaces.map((w) => h('option', { key: w.path, value: w.path }, w.title || w.name || w.path)),
                    ),
                    h('button', { type: 'submit', className: 'dm-btn primary', disabled: searching }, h(Glyph, { name: 'search', size: 15 }), searching ? t('action.working') : t('action.search')),
                  ),
                  searchError ? h(Notice, { t, notice: { kind: 'error', text: t('notice.failed', { message: searchError }) } }) : null,
                  searching
                    ? h('div', { className: 'dm-loading' }, t('action.working'))
                    : searchResult === null
                      ? searchError
                        ? null
                        : h('div', { className: 'dm-empty' }, h('p', { className: 'dm-empty-title' }, t('search.emptyTitle')), h('p', { className: 'dm-empty-hint' }, t('search.emptyHint')))
                      : h(SearchResultView, { result: searchResult, t, meta }),
                )
              : null,
            selectedTab === 'rings'
              ? h(
                  'section',
                  { className: 'dm-panel', role: 'tabpanel', id: 'dm-panel-rings', 'aria-labelledby': 'dm-tab-rings' },
                  h('h2', { className: 'dm-section-title' }, t('ring.title')),
                  h('p', { className: 'dm-section-sub' }, t('ring.intro')),
                  h(
                    'div',
                    { className: 'dm-card' },
                    h(
                      'div',
                      { className: 'dm-section-head' },
                      h(
                        'div',
                        null,
                        h('div', { style: { fontSize: 13, fontWeight: 600 } }, learning.lastRunAt ? t('ring.autoLast', { time: formatDuration(learning.lastRunAt, t) }) : t('ring.autoNever')),
                        h('div', { className: 'dm-section-sub', style: { marginTop: 4 } }, t('ring.totals', { created: learning.totals.created || 0, merged: learning.totals.merged || 0, candidates: learning.totals.candidates || 0, promoted: learning.totals.promoted || 0 }) + (counts.suppressed > 0 ? ' · ' + t('ring.forgotten', { n: counts.suppressed }) : '')),
                      ),
                      h(
                        'div',
                        { className: 'dm-card-actions' },
                        h('button', { type: 'button', className: 'dm-btn primary', disabled: Boolean(busy), onClick: runEvolve }, h(Glyph, { name: 'spark', size: 15 }), busy === 'evolve' ? t('ring.evolving') : t('action.evolve')),
                        h('button', { type: 'button', className: 'dm-btn', disabled: Boolean(busy), onClick: runDream }, busy === 'dream' ? t('ring.dreamRunning') : t('action.dream')),
                        relearnConfirm
                          ? h('button', { type: 'button', className: 'dm-btn danger', disabled: Boolean(busy), onClick: runRelearn }, busy === 'relearn' ? t('ring.relearnRunning') : t('action.confirmRelearn'))
                          : h('button', { type: 'button', className: 'dm-btn', disabled: Boolean(busy), onClick: () => setRelearnConfirm(true) }, t('action.relearn')),
                        relearnConfirm ? h('button', { type: 'button', className: 'dm-btn', disabled: Boolean(busy), onClick: () => setRelearnConfirm(false) }, t('action.cancelRelearn')) : null,
                      ),
                    ),
                    h('p', { className: 'dm-section-sub' }, counts.candidates > 0 ? t('candidate.hint') : t('ring.tip')),
                    relearnConfirm ? h('p', { className: 'dm-section-sub', style: { color: 'var(--dsw-alias-state-warn-primary)' } }, t('ring.relearnConfirm')) : null,
                  ),
                  rings.length === 0
                    ? h('div', { className: 'dm-empty' }, h('p', { className: 'dm-empty-title' }, t('ring.empty')), h('p', { className: 'dm-empty-hint' }, t('ring.emptyHint')))
                    : h(
                        'div',
                        { className: 'dm-rings' },
                        ...rings.map((ring) => {
                          const ws = workspaceName(meta, ring.workspaceKey, '', ring.workspaceKey);
                          const history = meta && meta.ringHistory && meta.ringHistory[ring.workspaceKey] ? meta.ringHistory[ring.workspaceKey] : [];
                          return h(
                            'article',
                            { key: ring.workspaceKey, className: 'dm-ring' },
                            h(
                              'div',
                              { className: 'dm-ring-head' },
                              h('h3', { className: 'dm-ring-title' }, ws || ring.workspaceKey),
                              h('span', { className: 'dm-chip', 'data-tone': 'brand' }, t('ring.version', { n: ring.version })),
                            ),
                            h('p', { className: 'dm-ring-summary' }, ring.summary),
                            (ring.themes || []).length > 0
                              ? h('div', { className: 'dm-chips' }, ...ring.themes.map((tag) => h('span', { key: 'theme-' + tag, className: 'dm-chip' }, '#' + tag)))
                              : null,
                            h(
                              'div',
                              { className: 'dm-ring-meta' },
                              h('span', null, t('ring.reliability', { n: Number(ring.reliability || 0).toFixed(2) })),
                              h('span', null, t('ring.builtAt', { time: formatDuration(ring.builtAt, t) })),
                              h('span', null, t('ring.sources', { n: (ring.sourceIds || []).length })),
                              history.length > 0 ? h('span', null, t('ring.history', { n: history.length })) : null,
                            ),
                          );
                        }),
                      ),
                  h(
                    'div',
                    { className: 'dm-panel' },
                    h('h2', { className: 'dm-section-title' }, t('ring.reflections')),
                    reflections.length > 0
                      ? reflections.map((item) => h('div', { key: item.id, className: 'dm-card' }, h('div', { className: 'dm-meta' }, h('span', null, workspaceName(meta, item.workspaceKey, item.workspace, item.workspaceKey) || t('meta.global')), h('span', null, t('ring.reflectionMeta', { time: formatDuration(item.at, t), n: (item.lessonIds || []).length }))), h('p', { className: 'dm-card-content' }, item.summary)))
                      : h('p', { className: 'dm-section-sub' }, t('ring.noReflections')),
                  ),
                  h(
                    'div',
                    { className: 'dm-card' },
                    h('div', { className: 'dm-section-head' }, h('h2', { className: 'dm-section-title' }, t('ring.archiveTitle')), h('span', { className: 'dm-chip mono' }, formatBytes(archive ? archive.bytes : 0))),
                    h('p', { className: 'dm-section-sub' }, t('ring.archiveNote')),
                    archive
                      ? h('div', { className: 'dm-kv' }, h('span', null, t('ring.archiveStats', { turns: archive.turns || 0, sessions: archive.sessions || 0, workspaces: archive.workspaces || 0, size: formatBytes(archive.bytes || 0), redacted: archive.redacted || 0 })), archive.first ? h('span', null, archive.first.slice(0, 10) + ' → ' + (archive.last || '').slice(0, 10)) : null)
                      : h('p', { className: 'dm-section-sub' }, '—'),
                    h(
                      'div',
                      { className: 'dm-toolbar' },
                      h('button', { type: 'button', className: 'dm-btn', disabled: Boolean(busy), onClick: runBackfill }, busy === 'backfill' ? t('ring.backfillRunning') : t('action.backfill')),
                      archive && archive.turns > 0
                        ? archiveConfirm
                          ? h('button', { type: 'button', className: 'dm-btn danger', disabled: Boolean(busy), onClick: runClearArchive }, t('action.confirmClear'))
                          : h('button', { type: 'button', className: 'dm-btn danger', disabled: Boolean(busy), onClick: () => setArchiveConfirm(true) }, t('action.clearArchive'))
                        : null,
                      archiveConfirm ? h('button', { type: 'button', className: 'dm-btn', disabled: Boolean(busy), onClick: () => setArchiveConfirm(false) }, t('action.cancelClear')) : null,
                    ),
                    archiveConfirm ? h('p', { className: 'dm-section-sub', style: { color: 'var(--dsw-alias-state-warn-primary)' } }, t('ring.clearConfirm')) : null,
                  ),
                )
              : null,
            selectedTab === 'preview'
              ? h(
                  'section',
                  { className: 'dm-panel', role: 'tabpanel', id: 'dm-panel-preview', 'aria-labelledby': 'dm-tab-preview' },
                  h('h2', { className: 'dm-section-title' }, t('preview.title')),
                  h('p', { className: 'dm-section-sub' }, t('preview.intro')),
                  h(
                    'div',
                    { className: 'dm-toolbar' },
                    h('label', { className: 'dm-label', style: { alignItems: 'center', gap: 8 } }, t('preview.workspace')),
                    h(
                      'select',
                      { className: 'dm-select', style: { flex: '1 1 320px', maxWidth: 560 }, value: previewWs === null ? '' : previewWs, onChange: (e) => { setPreview(null); setPreviewWs(e.target.value); }, 'aria-label': t('preview.workspace') },
                      h('option', { value: '' }, t('preview.globalOnly')),
                      ...workspaces.map((w) => h('option', { key: w.path, value: w.path }, (w.title || w.name || w.path) + ' — ' + w.path)),
                    ),
                    h('button', { type: 'button', className: 'dm-btn', onClick: refresh, disabled: previewLoading }, h(Glyph, { name: 'refresh', size: 15 }), t('action.refresh')),
                  ),
                  previewError ? h(Notice, { t, notice: { kind: 'error', text: t('notice.loadFailed', { message: previewError }) } }) : null,
                  previewLoading
                    ? h('div', { className: 'dm-loading' }, t('preview.loading'))
                    : previewError
                      ? null
                      : preview
                        ? h(
                          'div',
                          { className: 'dm-panel' },
                          h(
                            'div',
                            { className: 'dm-kv' },
                            h('span', null, t('preview.tokens', {
                              gp: preview.tokens.globalPinned, gb: preview.tokens.budgets.globalPinned,
                              pp: preview.tokens.projectPinned, pb: preview.tokens.budgets.workspacePinned,
                              a: preview.tokens.active, ab: preview.tokens.budgets.active,
                              r: 0, rb: preview.tokens.budgets.recall,
                            })),
                            preview.workspace && preview.workspace.detected && preview.workspace.detected.packageName
                              ? h('span', { className: 'dm-chip mono' }, preview.workspace.detected.packageName + (preview.workspace.detected.version ? '@' + preview.workspace.detected.version : ''))
                              : null,
                          ),
                          h('pre', { className: 'dm-pre' }, preview.text),
                          )
                        : h('div', { className: 'dm-loading' }, t('preview.loading')),
                )
              : null,
          ),
        ),
      );
    }

    function SearchResultView(props) {
      const { result, t, meta } = props;
      const status = result.status || 'not_found';
      const kind = status === 'matched' ? 'ok' : status === 'ambiguous' ? 'warn' : 'info';
      const hintKey = status === 'matched' ? 'search.matchedHint' : status === 'ambiguous' ? 'search.ambiguousHint' : 'search.notFoundHint';
      const cardItems = (result.items || []).filter((item) => item.source === 'card');
      const archiveItems = (result.items || []).filter((item) => item.source === 'archive');
      const channels = result.channels || {};
      return h(
        'div',
        { className: 'dm-panel' },
        h(
          'div',
          { className: 'dm-banner', 'data-kind': kind === 'info' ? 'warn' : kind, role: 'status' },
          h(
            'div',
            { style: { flex: 1, minWidth: 0 } },
            h('div', { style: { fontWeight: 600, marginBottom: 2 } }, t('search.' + status)),
            h('div', null, t(hintKey)),
          ),
          h('div', { className: 'dm-kv', style: { flex: 'none' } }, h('span', null, t('search.tokens', { used: result.tokens ? result.tokens.used : 0, budget: result.tokens ? result.tokens.budget : 0 }))),
        ),
        h(
          'div',
          { className: 'dm-kv' },
          h('span', null, t('search.channels', { cards: channels.cards && typeof channels.cards.items === 'number' ? channels.cards.items : 0, archive: channels.archive && typeof channels.archive.items === 'number' ? channels.archive.items : 0 })),
          channels.archive && channels.archive.accepted ? h('span', null, t('search.bm25', { score: Number(channels.archive.bestScore || 0).toFixed(2), coverage: Number(channels.archive.bestCoverage || 0).toFixed(2) })) : null,
          result.degraded ? h('span', { className: 'dm-chip' }, result.degraded) : null,
        ),
        cardItems.length > 0
          ? h(
              'div',
              { className: 'dm-panel' },
              h('h3', { className: 'dm-section-title' }, t('search.cardResults')),
              ...cardItems.map((item) => h(
                'div',
                { key: 'card-' + item.id, className: 'dm-result-block', 'data-source': 'card' },
                h('div', { className: 'dm-result-head' }, h('span', { className: 'dm-kind' }, kindLabel(item, t)), h('span', { className: 'dm-result-title' }, item.title), h('span', null, t('search.score', { n: Number(item.score || 0).toFixed(2) }))),
                h('p', { className: 'dm-result-text' }, item.summary || item.line),
              )),
            )
          : null,
        archiveItems.length > 0
          ? h(
              'div',
              { className: 'dm-panel' },
              h('h3', { className: 'dm-section-title' }, t('search.archiveResults')),
              ...archiveItems.map((item) => h(
                'div',
                { key: 'archive-' + item.id, className: 'dm-result-block', 'data-source': 'archive' },
                h(
                  'div',
                  { className: 'dm-result-head' },
                  h('span', { className: 'dm-kind' }, item.speaker === 'user' ? t('search.speakerUser') : t('search.speakerAssistant')),
                  h('span', null, item.at ? String(item.at).slice(0, 10) : ''),
                  h('span', { className: 'dm-chip mono' }, item.id),
                  h('span', null, t('search.score', { n: Number(item.score || 0).toFixed(2) })),
                ),
                h('p', { className: 'dm-result-text' }, '“' + item.excerpt + '”'),
              )),
            )
          : null,
        (result.candidates || []).length > 0
          ? h(
              'div',
              { className: 'dm-panel' },
              h('h3', { className: 'dm-section-title' }, t('search.candidates')),
              h(
                'div',
                { className: 'dm-candidate-list' },
                ...(result.candidates || []).slice(0, 8).map((item, index) => h(
                  'div',
                  { key: item.source + '-' + item.id + '-' + index, className: 'dm-result-block', 'data-source': item.source },
                  h(
                    'div',
                    { className: 'dm-result-head' },
                    h('span', { className: 'dm-kind' }, item.source === 'card' ? kindLabel(item, t) : (item.speaker === 'user' ? t('search.speakerUser') : t('search.speakerAssistant'))),
                    h('span', { className: 'dm-result-title' }, item.title || (item.at ? String(item.at).slice(0, 10) : item.id)),
                    h('span', null, t('search.score', { n: Number(item.score || 0).toFixed(2) })),
                    item.source === 'archive' && item.coverage !== undefined ? h('span', null, t('search.coverage', { n: Number(item.coverage || 0).toFixed(2) })) : null,
                  ),
                  h('p', { className: 'dm-result-text' }, item.source === 'card' ? item.excerpt : '“' + item.excerpt + '”'),
                )),
              ),
            )
          : null,
      );
    }

    return {
      name: NS,
      inject: ['slots', 'locale'],
      apply(ctx) {
        const t = ctx.locale.bind(NS);
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dev-memory: locale');
        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            {
              name: 'sidebar.panellist',
              id: PANEL_ID,
              order: 21,
              locale: NS,
              label: () => t('nav.label'),
            },
            (owner) => h(NavIcon, { size: owner && owner.size ? owner.size : 18, active: Boolean(owner && owner.active) }),
          ),
        );
        ctx.slots.inject('main', () =>
          ctx.slots.register(
            {
              name: 'main',
              key: PANEL_ID,
              locale: NS,
            },
            DevMemoryPage,
          ),
        );
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register(
            {
              name: 'settings.section',
              id: PANEL_ID,
              order: 23,
              locale: NS,
              label: () => t('nav.label'),
            },
            (owner) => h(DevMemoryPage, { ...owner, embedded: true }),
          ),
        );
        // Bookmarkable direct entry: http://127.0.0.1:<port>/#dev-memory opens the panel.
        ctx.effect(() => {
          let retryTimer = null;
          let attempts = 0;
          const tryOpen = () => {
            if (typeof window === 'undefined' || window.location.hash !== '#dev-memory') return true;
            try {
              const layout = ctx.get('layout');
              if (layout && typeof layout.selectPanel === 'function') {
                layout.selectPanel(PANEL_ID);
                return true;
              }
              if (ctx.layout && typeof ctx.layout.selectPanel === 'function') {
                ctx.layout.selectPanel(PANEL_ID);
                return true;
              }
            } catch {
              // Deep link is a convenience; a reduced composition may not expose layout.
            }
            return false;
          };
          const openFromHash = () => {
            attempts = 0;
            if (tryOpen()) return;
            const poll = () => {
              if (tryOpen() || attempts >= 20) {
                retryTimer = null;
                return;
              }
              attempts += 1;
              retryTimer = setTimeout(poll, 120);
            };
            retryTimer = setTimeout(poll, 120);
          };
          window.addEventListener('hashchange', openFromHash);
          void Promise.resolve().then(openFromHash);
          return () => {
            window.removeEventListener('hashchange', openFromHash);
            if (retryTimer !== null) clearTimeout(retryTimer);
          };
        }, 'dev-memory: hash link');
      },
    };
  },
});
