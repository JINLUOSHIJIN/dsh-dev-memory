# 研发记忆 · Dev Memory

面向 **DeepSeek Harness（DSH）** 的工作区感知、自学习研发记忆插件。它不会把聊天记录整段塞进上下文，而是把开发对话沉淀为可审计的记忆卡片，在新会话中按层注入精简快照，并按需召回历史卡片与对话片段。

- **独立 DSH bundle**：Host 工具 + HTTP 路由 + Web 面板；无第三方运行时依赖，无构建步骤。
- **离线设计**：不调用后台模型、不使用向量服务、不发起网络请求。
- **用户可控**：每条记忆都可以在面板中查看、编辑、置顶、遗忘或设为仅召回。

## 功能特性

- **跨会话、跨工作区**：`global` 偏好全局生效；`workspace` 记忆按会话工作目录隔离；支持 `scope=all` 跨工作区召回。
- **分层注入**：四层独立 token 预算——全局置顶、项目置顶与成长年轮、活跃记忆与工作区画像、实时召回，总计约 1600 tokens。
- **离线自动学习**：从真实对话轮次中提取显式偏好、项目约定、决策、因果踩坑与可运行命令；不确定的条目先进入冷状态，第二次独立证据后转暖。
- **模型反思**：Agent 可在任务后调用 `devmem_reflect` 记录摘要与最多 8 条有依据的经验教训，进入成长年轮与记忆卡片。
- **溯源、纠错与遗忘**：每张卡片记录证据与 `sourceRefs`；显式纠错按标识符锚点覆盖旧卡片，冲突进入待确认；删除或取代会写入遗忘墓碑，防止旧对话重新学习。
- **Dreaming 深度整理**：离线合并近似的自动/反思卡片、重建关联链接与年轮主题；人工确认或置顶卡片不会被自动合并。
- **对话归档检索**：仅归档真实人类对话中的可见文本，过滤注入上下文、工具输出与合成通知，并在截断前脱敏凭据；支持中英文同义词与 BM25 检索。
- **Web 面板**：记忆库、待确认、搜索归档、经验年轮（含 Dreaming）与注入预览五个标签页，支持中英文界面。
- **6 个 Agent 工具**：`devmem_remember`、`devmem_recall`、`devmem_forget`、`devmem_reflect`、`devmem_evolve`、`devmem_status`。

## 安装

要求：DSH `^0.3.0-rc.1 || ^0.4.0-rc.1 || ^0.4.1-alpha.1`，Node.js >= 24；无原生模块，无构建步骤。

```powershell
# GitHub Release 预构建包
dsh plugin --profile web add https://github.com/JINLUOSHIJIN/dsh-dev-memory/releases/download/v1.3.0/dsh-dev-memory-1.3.0.tgz

# GitHub 源
dsh plugin --profile web add github:JINLUOSHIJIN/dsh-dev-memory

# 源码仓库目录
dsh plugin --profile web add ./dsh-dev-memory
```

**DSHM 平板**：插件运行在已连接的 DSH Host 上。可在平板的 **插件 → 添加插件** 中粘贴上述 tarball 地址或 GitHub 地址；或在 Host 终端执行 `dsh plugin --profile web add <地址>`。

**DSH Discover 自定义索引**：在 **插件 → 实验性 → 自定义插件索引** 启用后，于 **发现 → 添加索引源** 填入：

```text
https://raw.githubusercontent.com/JINLUOSHIJIN/dsh-dev-memory/main/index.json
```

重启 DSH（或按提示重新加载）后，插件以 `dev-memory` 注册。入口：**设置 → 研发记忆**、侧栏 **研发记忆**，或深链 `http://127.0.0.1:<port>/#dev-memory`。

卸载或禁用插件不会删除 `$DSH_HOME/dev-memory/` 中的数据。

## 使用

1. 正常与 DSH 对话，插件会在后台把高信号内容沉淀为记忆卡片与归档。
2. 在侧栏面板中查看：
   - **记忆库 / Library**：按关键词、scope、工作区、类型筛选，查看证据、来源对话、置信度与关联。
   - **待确认 / Candidates**：确认、编辑或删除自动学习与冲突候选。
   - **搜索归档 / Search**：同时检索记忆卡片与对话归档。
   - **经验年轮 / Rings**：查看整理统计、年轮版本与反思；执行「立即整理」「深度整理（Dreaming）」「重新学习」。
   - **注入预览 / Preview**：查看指定工作区的精确快照与各层 token 用量。

### Agent 工具

| 工具 | 用途 |
| --- | --- |
| `devmem_remember` | 创建或更新记忆；新记录必须提供 `evidence`，支持 `scope`、`pinned`、`recall_only`、`supersedes` 等。 |
| `devmem_recall` | 检索卡片与归档；`scope=auto/all/global/workspace`，返回 `matched` / `ambiguous` / `not_found`。 |
| `devmem_forget` | `delete`、`supersede`、`recall_only`、`allow_normal`、`pin`、`unpin`。 |
| `devmem_reflect` | 记录任务摘要与最多 8 条有依据的经验教训。 |
| `devmem_evolve` | `run` 增量整理、`status`、`dream` 深度整理、`backfill` 历史回填、`relearn` 重新学习。 |
| `devmem_status` | 工作区画像、计数、token 预算、年轮、归档统计与抑制数量。 |

## 数据与隐私

所有数据仅保存在 `$DSH_HOME/dev-memory/`：

| 文件 | 内容 |
| --- | --- |
| `records.json` | 记忆卡片（内容、类型、scope、证据、来源引用、置信度、状态、置顶、关联等）。 |
| `state.json` | 归档与学习水位、成长年轮、反思、抑制记录（墓碑）与学习统计。 |
| `archive.jsonl` | 脱敏后的真实对话轮次摘录。 |

- 不写入项目目录，不读取其他插件的记忆存储；无网络请求、无遥测。
- `devmem_reflect` 是当前 Agent 的显式工具调用，不是后台模型任务。
- Web 路由使用 DSH 已认证的 Web 服务器，写操作要求同源并限制请求体大小。
- 凭据脱敏在截断前执行，但属于启发式规则，请勿在对话中粘贴密钥。

## 配置

可在 `cordis.patch.yml`（或 profile patch）的 `config:` 下覆盖默认值，常用项：

```yaml
config:
  enabled: true
  archive:
    excludeWorkspaces: []          # 完全忽略的工作区绝对路径
    excludeSessionOrigins: [subagent, side]
  autoLearn:
    enabled: true
    debounceMs: 3500
    maxCandidatesPerRun: 40
  budgets:
    globalPinned: 160
    workspacePinned: 320
    active: 640
    recall: 480
```

被排除的工作区不会进入归档、提示策略、快照注入与所有工具。完整字段与默认值见 [docs/DESIGN.md](./docs/DESIGN.md)。

## 兼容性

| 项目 | 说明 |
| --- | --- |
| DSH | `^0.3.0-rc.1 \|\| ^0.4.0-rc.1 \|\| ^0.4.1-alpha.1` |
| Node.js | `>= 24`（DSH 0.4 需要 Node `^24.22.3`） |
| 运行时基线 | DSH `0.3.0-rc.4` 与 `0.4.0-rc.1` |

更宽范围是兼容声明，不代表每个中间版本均已逐版运行验证。

## 已知限制

- 检索基于词法（中文二元组 + 英文 token + 同义词表），不理解语义，也不使用向量。
- 自动学习是保守的规则抽取，抽象洞察依赖显式的 `devmem_reflect` 调用。
- 纠错自动覆盖需要显式纠错提示词与标识符锚点；泛化的中文纠错仅作为候选。
- 单 Host 进程模型：不支持多个 DSH Host 同时写同一 `$DSH_HOME`；`archive.jsonl` 不会自动压缩。
- 脱敏为启发式规则，不能替代密钥管理。

## 开发与测试

```powershell
npm test          # node --test test/*.test.mjs
npm run check     # 语法检查 + 测试
```

## 文档

- [设计文档](./docs/DESIGN.md)
- [前沿记忆机制说明](./docs/FRONTIER-MEMORY.md)
- [许可证](./LICENSE)（MIT）

## 致谢

设计探索参考：ChatGPT Dreaming、Mem0、A-MEM、Letta/MemGPT、Zep/Graphiti、LangMem、MemoryOS。本项目为独立实现，不读取或修改其他插件的记忆存储。
