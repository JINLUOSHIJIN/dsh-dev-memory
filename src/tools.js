/**
 * Model-facing tools. Each definition is a thin adapter over MemoryService;
 * the same operations are also reachable from the Web panel.
 */
import { MEMORY_KINDS, SCOPES } from './config.js'

const OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
    status: { type: 'string' },
    id: { type: 'string' },
    summary: { type: 'string' },
    items: { type: 'array', items: { type: 'object' } },
    candidates: { type: 'array', items: { type: 'object' } },
    counts: { type: 'object' },
    hint: { type: 'string' },
    error: { type: 'object' },
  },
}

const TEXT_OUTPUT = {
  schema: OUTPUT_SCHEMA,
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
}

function toolContext(exec) {
  const session = exec && exec.agent && exec.agent.session ? exec.agent.session : null
  return {
    cwd: session && session.header && typeof session.header.cwd === 'string' ? session.header.cwd : '',
    sessionId: session && session.id !== undefined ? String(session.id) : null,
    origin: 'tool',
  }
}

/** Tools are registered profile-wide; refuse them inside excluded workspaces. */
function excludedWorkspace(service, exec) {
  const context = toolContext(exec)
  if (!service.isExcludedCwd(context.cwd)) return null
  return {
    ok: false,
    error: {
      code: 'excluded_workspace',
      message: '当前工作区已从研发记忆中排除（见 archive.excludeWorkspaces），不能读写研发记忆；请在开发工作区或面板中操作。',
    },
  }
}

export function buildMemoryTools(service) {
  const definitions = [
    {
      name: 'devmem_remember',
      description:
        '保存或更新一条可跨会话复用的研发记忆。用户明确要求记住，或对话中确认了可复用的偏好、项目约定、架构决策、踩坑/修复、运行手册、环境事实时使用。不要保存寒暄、一次性进度、未经验证的猜测或原始工具输出。新建必须提供 evidence；同标题/同 fact_key 会自动更新原条而不是重复。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          title: { type: 'string', description: '短标题，写给未来的自己看（建议 8–40 字）。' },
          content: { type: 'string', description: '可独立复用的事实/经验正文；保留关键条件、路径、命令与否定词。' },
          kind: { type: 'string', enum: [...MEMORY_KINDS], description: 'preference 偏好 / convention 约定 / decision 决策 / runbook 手册 / pitfall 踩坑 / fact 事实 / task 任务 / note 笔记。' },
          scope: { type: 'string', enum: [...SCOPES], description: 'global=跨项目工作方式/偏好；workspace=某个工作区的工程知识。省略时：当前会话有工作区则 workspace，否则 global。' },
          workspace: { type: 'string', description: '仅 scope=workspace：目标工作区根目录；省略则用当前会话工作区。' },
          tags: { type: 'array', items: { type: 'string' }, description: '最多 8 个检索标签，如 pnpm、端口、dsh。' },
          paths: { type: 'array', items: { type: 'string' }, description: '相关文件/目录路径，建议相对工作区；最多 8 个。' },
          evidence: { type: 'string', description: '来源依据：用户原话、文件路径/行号、命令或测试输出摘要。新建必填。' },
          confidence: { type: 'string', enum: ['confirmed', 'inferred'], description: 'confirmed=用户亲口说明或确认；inferred=你从对话/工具结果推断。省略默认 inferred。' },
          pinned: { type: 'boolean', description: '用户明确要求长期固定/每次都要记得时设 true；固定项有独立预算（全局 6 条 / 项目 10 条）。' },
          recall_only: { type: 'boolean', description: '用户要求「以后别主动提，问到再说」时设 true；立即冷存。' },
          supersedes: { type: 'string', description: '被更正旧记忆的 id；旧条标记 superseded 并退出注入与召回。' },
          id: { type: 'string', description: '已有记忆 id：更新该条而不是新建。' },
          fact_key: { type: 'string', description: '可选的稳定事实键（如 project.package_manager），用于去重与更新。' },
        },
        required: ['title', 'content'],
      },
      output: TEXT_OUTPUT,
      isConcurrencySafe: () => false,
      async execute(args, exec) {
        const denied = excludedWorkspace(service, exec)
        if (denied) return denied
        return service.remember(args, toolContext(exec))
      },
    },
    {
      name: 'devmem_recall',
      description:
        '按线索检索研发记忆卡与历史对话归档。仅当需要旧决策、旧报错/修复、跨项目经验，或用户给出具体项目/文件/端口/时间/事件线索时调用；不要每轮调用。返回 matched / ambiguous / not_found：只有 matched 可引用；ambiguous 只给候选让用户补充；not_found 如实说明并问一句线索。scope=auto 查当前工作区+全局；all 可跨全部工作区。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          cue: { type: 'string', description: '用户给出的线索原话/关键词，保留项目名、路径、端口、报错词等强线索。' },
          scope: { type: 'string', enum: ['auto', 'all', 'global', 'workspace'], description: 'auto=当前工作区+全局（默认）；all=全工作区；global=只全局；workspace=只工作区。' },
          limit: { type: 'integer', minimum: 1, maximum: 8, description: '最多返回几条（默认 3，也是上限不是配额）。' },
        },
        required: ['cue'],
      },
      output: TEXT_OUTPUT,
      isConcurrencySafe: () => false,
      async execute(args, exec) {
        const denied = excludedWorkspace(service, exec)
        if (denied) return denied
        return service.recall(args, toolContext(exec))
      },
    },
    {
      name: 'devmem_forget',
      description:
        '管理一条记忆的状态：delete 明确删除；supersede 更正并保留旧版本关系；recall_only 转为「问到再说」；allow_normal 解除限制（需 reason）；unpin 取消固定；pin 固定。用户要求忘记、更正、别主动提时使用。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', description: '目标记忆 id。' },
          mode: { type: 'string', enum: ['delete', 'supersede', 'recall_only', 'allow_normal', 'unpin', 'pin'], description: '要执行的动作。' },
          superseded_by: { type: 'string', description: '仅 supersede：更正后的新记忆 id（如已存在）。' },
          reason: { type: 'string', description: 'allow_normal 必填：用户明确解除限制的依据。' },
        },
        required: ['id', 'mode'],
      },
      output: TEXT_OUTPUT,
      isConcurrencySafe: () => false,
      async execute(args, exec) {
        const denied = excludedWorkspace(service, exec)
        if (denied) return denied
        return service.forget(args)
      },
    },
    {
      name: 'devmem_reflect',
      description:
        '在完成一段有实质产出的任务后，把「这次学到什么」沉淀成可复用经验：summary 写本次工作小结；lessons 写可脱离本次会话独立使用的经验、决策、偏好、踩坑或运行手册，每条必须有 evidence。已有记忆用 id 更新或用 supersedes 更正，不要重复创建。结果会融合同类经验、更新项目经验年轮，并在后续会话自动注入。只在该任务确实产生了可复用经验时调用，不要每轮机械调用。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          summary: { type: 'string', description: '本次任务的高层小结（做了什么、结果、未决事项），1–3 句。' },
          workspace: { type: 'string', description: '本次工作区根目录；省略用当前会话工作区。' },
          lessons: {
            type: 'array',
            maxItems: 8,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                title: { type: 'string', description: '短标题。' },
                content: { type: 'string', description: '可独立复用的经验正文。' },
                kind: { type: 'string', enum: [...MEMORY_KINDS], description: '经验类型。' },
                scope: { type: 'string', enum: [...SCOPES], description: 'global 或 workspace；省略时偏好类默认 global，其余默认 workspace。' },
                workspace: { type: 'string', description: 'scope=workspace 时可选目标工作区。' },
                tags: { type: 'array', items: { type: 'string' }, description: '检索标签。' },
                paths: { type: 'array', items: { type: 'string' }, description: '相关路径。' },
                evidence: { type: 'string', description: '依据：原话、文件/行号、命令或测试结果。' },
                confidence: { type: 'string', enum: ['confirmed', 'inferred'], description: '默认 inferred。' },
                pinned: { type: 'boolean', description: '是否固定；通常省略。' },
                id: { type: 'string', description: '已有记忆 id：更新而非新建。' },
                supersedes: { type: 'string', description: '被更正的旧 id。' },
              },
              required: ['title', 'content', 'evidence'],
            },
            description: '本次沉淀的经验/决策/踩坑，最多 8 条。',
          },
        },
        required: [],
      },
      output: TEXT_OUTPUT,
      isConcurrencySafe: () => false,
      async execute(args, exec) {
        const denied = excludedWorkspace(service, exec)
        if (denied) return denied
        return service.reflect(args, toolContext(exec))
      },
    },
    {
      name: 'devmem_evolve',
      description:
        '触发一次「经验整理/进化」，查看年轮与候选，或回填/重学历史会话。run：扫描新归档对话，自动提取偏好/决策/踩坑/运行手册，融合重复经验、晋升反复出现的候选、重建项目经验年轮。status：查看当前年轮、待确认候选、自动学习统计。dream：深度整理（类似 ChatGPT Dreaming）——合并近似重复的自动/反思记忆、重建关联图谱并刷新年轮。backfill：把历史开发会话归档后立即整理（只在用户要求把以前的对话也学进来时使用）。relearn：删除自动沉淀的记忆并用当前规则重新学习归档（用户要求重置自动学习时使用；保留手动/已确认/反思记忆）。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string', enum: ['run', 'status', 'dream', 'backfill', 'relearn'], description: 'run=立即整理；status=查看状态；dream=深度整理（合并近似重复+关联更新）；backfill=回填历史开发会话并整理；relearn=重置自动沉淀并用当前规则重学。' },
          workspace: { type: 'string', description: '只整理/查看指定工作区；省略为全部。' },
          force: { type: 'boolean', description: '即使配置关闭自动学习也强制执行 run/backfill。' },
        },
        required: [],
      },
      output: TEXT_OUTPUT,
      isConcurrencySafe: () => false,
      async execute(args, exec) {
        const denied = excludedWorkspace(service, exec)
        if (denied) return denied
        const action = args && ['status', 'dream', 'backfill', 'relearn'].includes(args.action) ? args.action : 'run'
        if (action === 'status') {
          const context = toolContext(exec)
          const status = await service.getStatus({ top: 5, workspace: args.workspace }, context)
          if (!status.ok) return status
          const candidates = (await service.list({ status: 'candidate', scope: 'all' })).items.slice(0, 12)
          return {
            ok: true,
            workspace: status.workspace,
            counts: status.counts,
            ring: status.ring,
            learning: status.learning,
            candidates: candidates.map((item) => ({ id: item.id, kind: item.kind, title: item.title, excerpt: item.content.slice(0, 160), updatedAt: item.updatedAt })),
            archive: status.archive,
            hint: status.counts.candidates > 0 ? '自动学习候选可在「研发记忆」面板的「待确认」里确认或删除。' : '暂无待确认候选。',
          }
        }
        const context = toolContext(exec)
        if (action === 'backfill') {
          const backfill = await service.archiveOp({ action: 'backfill' }, {})
          if (!backfill.ok) return backfill
          const learn = await service.consolidate({ force: true }, { cwd: '', sessionId: null })
          return { ...backfill, learn }
        }
        if (action === 'relearn') {
          const reset = await service.resetAutoLearn()
          if (!reset.ok) return reset
          const learn = await service.consolidate({ force: true }, { cwd: '', sessionId: null })
          return { ...reset, learn }
        }
        if (action === 'dream') {
          return service.dream({ workspace: args.workspace || '' }, { cwd: args.workspace || '', sessionId: null })
        }
        const targetCwd = args.workspace ? context.cwd : ''
        return service.consolidate(
          { workspace: args.workspace, force: args.force === true },
          { cwd: targetCwd, sessionId: targetCwd ? context.sessionId : null },
        )
      },
    },
    {
      name: 'devmem_status',
      description:
        '查看研发记忆状态：当前工作区档案、各层条目数、本轮注入预算占用、经验年轮、Top 热度、待确认候选与归档统计。准备大量写入前查重、或需要汇报记忆状态时使用。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          top: { type: 'integer', minimum: 1, maximum: 20, description: '按热度列出前几条，默认 8。' },
          workspace: { type: 'string', description: '查看指定工作区快照；省略用当前会话工作区。' },
        },
        required: [],
      },
      output: TEXT_OUTPUT,
      isConcurrencySafe: () => true,
      async execute(args, exec) {
        const denied = excludedWorkspace(service, exec)
        if (denied) return denied
        return service.getStatus(args, toolContext(exec))
      },
    },
  ]
  return definitions
}

export function registerMemoryTools(ctx, service) {
  return ctx.effect(() => {
    const names = []
    const disposers = []
    for (const definition of buildMemoryTools(service)) {
      disposers.push(ctx.tools.register(definition))
      names.push(definition.name)
    }
    return () => {
      for (const dispose of disposers.reverse()) {
        try {
          dispose()
        } catch {
          // Disposal must not mask teardown of sibling tools.
        }
      }
    }
  }, 'dev-memory: tools')
}
