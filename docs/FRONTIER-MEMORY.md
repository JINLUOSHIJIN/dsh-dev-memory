# 前沿记忆框架研究与借鉴（v1.1）

> 目标：把 ChatGPT 记忆产品与 2025–2026 年公开的 agent memory 架构中**适合本机、离线、可审计**的模式吸收进「研发记忆」，而不是堆叠流行名词或引入后台 LLM 调用。
>
> 检索时间：2026-12-30。外部资料只作为设计参考，运行时插件不联网。

## 1. 参考对象与关键做法

| 来源 | 核心做法 | 对本插件的启发 |
|---|---|---|
| **ChatGPT / OpenAI**：Saved memories、Reference chat history、Memory sources、Dreaming（[Dreaming 文章](https://openai.com/index/chatgpt-memory-dreaming/)、[Release notes](https://help.openai.com/en/articles/6825453-chatgpt-release-notes)） | 已保存记忆与对话上下文并存；2026-05 的 Memory sources 从过去对话、已保存记忆及（可用时）文件/连接应用取上下文；2026-06 的 Dreaming 用**后台流程**跨多次对话综合记忆状态，针对记忆过时、准确性与规模问题。 | 记忆源要可追溯（来源对话/片段）；定期做**离线深度整理**，合并重复、纠正过时；用户可查看/编辑/删除，删除应生效。 |
| **Mem0**：ADD / UPDATE / DELETE / NOOP 与 token-efficient ADD-only + entity linking（[Mem0 blog](https://mem0.ai/blog/mem0-the-token-efficient-memory-algorithm)） | 提取后与旧记忆对账，支持更新/删除；新版本强调单遍提取、独立事实记录与实体链接以降低延迟与上下文破坏。 | 显式更正应**替换旧值**而不是无限追加；写入前查重；实体/标识符是重要关联锚点。 |
| **A-MEM**（NeurIPS 2025，[论文页](https://neurips.cc/virtual/2025/loc/san-diego/poster/119020)） | Zettelkasten 式动态索引：每条记忆含结构化属性、关键词、标签；新增记忆时与历史建立链接；新记忆可**演化**旧记忆的上下文属性。 | 记忆卡之间维护 `relatedIds` 关联；召回可沿关联扩一跳；深层整理更新既有记忆而非只追加。 |
| **Letta / MemGPT**（[Letta: Agent Memory](https://www.letta.com/blog/agent-memory/)） | 三层：可编辑 memory blocks（核心上下文）、recall memory（完整历史）、archival memory（显式外部知识，按需检索）。 | 已有「固定/活跃/冷存/归档」三层；继续强化**按需召回**与**来源可回溯**，而不是把所有历史塞进上下文。 |
| **Zep / Graphiti**（[Provenance 文章](https://blog.getzep.com/how-zep-tracks-provenance-in-agent-memory/)） | 事实追踪 provenance：每个 episode 可提取/确认/使事实失效；`valid_at` / `invalid_at` 双时间；被否定的旧事实保留完整历史而非硬删。 | 更正用 `superseded` 保留旧版与 `supersedes/supersededBy` 关系；来源引用 `sourceRefs`；删除用墓碑防复活但不销毁审计链。 |
| **LangMem**（[概念指南](https://langchain-ai.github.io/langmem/concepts/conceptual_guide/)） | 语义记忆（事实/偏好/画像）、程序性记忆（怎么做）、情节记忆（经历与情境）；支持 hot-path 与 background 两种形成方式。 | 自动提取偏好/约定/决策（语义）、runbook/踩坑（程序）、任务/反思（情节）；前台工具写 + 后台整理双通道。 |
| **MemoryOS / MemOS**（[EMNLP 2025](https://aclanthology.org/2025.emnlp-main.1318/)、[MemOS](https://ar5iv.labs.arxiv.org/html/2505.22101)） | 分层存储与动态更新（短/中/长期）；记忆生命周期、版本与访问治理；记忆是受调度资源。 | 继续使用独立预算、热度/冷热迁移、年轮版本与历史；新增「已遗忘」治理与质量指标。 |

## 2. 本插件已有的对应设计

| 前沿概念 | 已有实现 |
|---|---|
| 分层预算 / 核心 vs 归档 | 全局固定 160 / 项目固定 320 / 活跃 640 / 召回 480，四层独立 |
| 历史对话按需检索 | 每轮归档（真实 user/assistant）+ BM25 索引 + `devmem_recall` |
| 记忆抽取与去重 | 高精度本地规则；`mergeKey` / Jaccard / `fact_key` 融合；候选转正；冷→热 |
| 后台整理 / 自进化 | 事件归档 3.5s 防抖 → `consolidate`；模型 `devmem_reflect`；年轮版本化；共振预载 |
| 用户控制 | 面板查看/编辑/确认/删除/固定/问到再说；`confirmedBy=user` 保护用户确认项；`relearn` 边界 |

## 3. v1.1 实际借鉴并落地的五项升级

1. **Dreaming 深度整理（`devmem_evolve action="dream"` + 面板按钮）**
   - 只处理 `origin=auto|reflection`、非用户确认/编辑、非固定、非问到再说的卡片。
   - 近似重复（同 kind、同作用域/工作区、`similarity >= 0.82`）合并到更强的一条：证据合并、support/strength 提升；旧条写 `supersededBy` 而非硬删。
   - 重建关联边与年轮主题；不调用额外 LLM、不联网。普通 `run` 也会顺带更新关联与主题，Dreaming 额外做重复合并。

2. **关联记忆图（A-MEM 式 links）**
   - 每条有效记忆计算 `relatedIds`（共享标签、路径或文本相似；同 kind 加权），最多 4 条；双向无须强求对称。
   - 召回在直接命中与归档摘录之后，若 `limit`/预算仍有余量，沿一跳关联补充 `related: true` 卡片（工具默认 limit=3 时不会挤掉直接命中；面板搜索最多 8 条更能体现扩展）。
   - 年轮输出 `themes`（来自 Top 来源卡的标签），写入摘要并展示在面板。

3. **来源对话（ChatGPT Reference chat history / Zep provenance）**
   - 统一 `sourceRefs[]`：`sessionId`、`seq`、`cwd`、`at`、`origin`、`excerpt`；自动学习会写入具体轮次与原文片段；同一轮次去重。
   - 面板卡片可展开「来源对话 N 条」查看；工具 `publicRecord` 返回 `sourceRefs` 与 `evidenceList`。
   - 配合 `evidenceList`、`supersedes/supersededBy`、`revision` 形成可追溯链。

4. **更正即更新 + 冲突待确认（Mem0 UPDATE / Zep invalidation）**
   - 自动提取识别明确更正线索（改用/改成/换成/改为/不再用/更正/instead of/switch to…），并要求更正文本中出现旧记录中的**标识符锚点**（包名/端口/路径等，如「不再用 pnpm」），避免纯中文泛化误伤。
   - 旧卡是普通自动/反思记忆 → 新卡自动 `supersedes` 旧卡；旧卡 `superseded` 仍保留历史。
   - 旧卡是用户确认/编辑、固定或问到再说 → 不静默替换；新内容进入「待确认」并标 `conflictWith`；用户确认时才替代旧卡。
   - 纯中文且无标识符锚点的更正保持增量，不冒险自动替换。

5. **删除/更正的遗忘墓碑（真实“忘记”，对齐 ChatGPT 删除语义）**
   - `forget(delete|supersede)`、自动更正替代、用户编辑自动/反思卡片的旧措辞 → 写入 `state.suppressions`（按作用域/工作区 + 内容键 + 时间）。
   - 自动学习遇到内容命中且来源时间不晚于墓碑的候选 → 跳过（`suppressed` 计数）；`relearn` 保留墓碑，因此旧对话**不会复活**已删除/被更正的记忆。
   - 删除/更正之后出现的新对话（时间晚于墓碑）仍可重新学习——不是永久黑名单。
   - 用户确认/编辑过的自动卡片继续由 `confirmedBy=user` 保护。

## 4. 明确不照搬的部分（与本地约束有关）

- **不在后台调用额外 LLM**：ChatGPT Dreaming / Mem0 的抽取依赖模型；本插件坚持确定性规则 + 当前 Agent 显式 `devmem_reflect`。好处是离线、零额外成本、可解释、无隐私外发；代价是语义抽取召回不如 LLM。
- **不引入 embedding/向量库**：本机无需部署模型/索引服务；继续词法 + 标识符 + 标签/路径 + 关联图 + 归档 BM25。接口留有余地，后续可加可选语义层。
- **不建图数据库**：`relatedIds` 与年轮主题是轻量图投影；Zep/Graphiti 级别的双时间图与实体消歧超出当前规模（几十–几百条卡、约 0.2–0.5MB 归档）。
- **不保存所有“可能相关”的上下文**：仍按四层预算注入，避免 ChatGPT 式“memory sources”在本地上下文里失控；来源引用只在卡片详情/工具返回中展开。

## 5. 评价指标（后续可用）

- 记忆质量：用户确认率、删除/更正后复活率（应为 0）、冲突待确认处理率、重复合并数、平均来源数。
- 上下文效率：各层 token 占用、溢出条数、召回命中率/候选率。
- 检索：直接命中 vs 归档命中 vs 关联扩展命中占比；`related` 命中是否被后续证据确认。
- 自学习：冷→热提升数、候选转正数、自动记忆被用户编辑/删除的比例（规则调优依据）。

## 6. 限制

- 关联为词法/标签/路径启发式，非语义图；可能漏连或错连。
- 更正自动替代只覆盖带标识符锚点的显式更正；纯中文更正保持追加/待确认，避免误删。
- Dreaming 合并不处理手动卡片与用户确认/编辑过的卡片；`similarity >= 0.82` 阈值未做大规模标注校准。
- 删除墓碑只阻止旧来源复活；若用户在新对话里再次明确提出，仍会重新学到（这是有意设计）。
