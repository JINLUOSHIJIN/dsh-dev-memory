# 研发记忆 · Dev Memory

> **1.3.0 compatibility update (2027-01-01)**: `engines.dsh` is now `^0.3.0-rc.1 || ^0.4.0-rc.1 || ^0.4.1-alpha.1` — DSH 0.3.0-rc.1 through stable 0.3.x, and DSH 0.4.0-rc.1 through 0.4.1-alpha.1 plus later stable 0.4.x. The 1.2.0 baseline was runtime-verified on DSH 0.3.0-rc.4 and 0.4.0-rc.1. The broader range extends the declaration and keeps the existing test suite green; it does not imply every intermediate release was individually runtime-tested.

Workspace-aware, self-learning development memory for **DeepSeek Harness (DSH)**.

Dev Memory does not dump chat history into the context window. It turns development conversations into typed, auditable memory cards, injects a small layered snapshot into each new session, and recalls older cards or transcript excerpts on demand.

- **Independent DSH bundle** — Host tools + HTTP routes + Client panel; no runtime dependencies, no build step.
- **Offline by design** — no background model calls, no embedding service, no network requests.
- **User-controlled** — every memory can be inspected, edited, pinned, forgotten or set to recall-only in the panel.
- **v1.1 frontier-memory features** — Dreaming consolidation, provenance (`sourceRefs`), correction-aware updates, forget tombstones, associative links and ring themes. See [`docs/FRONTIER-MEMORY.md`](docs/FRONTIER-MEMORY.md).

---

## Features

| Area | What it does |
|---|---|
| **Cross-session, cross-workspace** | `global` preferences apply everywhere; `workspace` memories are isolated by the conversation's working directory. `scope=all` recalls across all workspaces. |
| **Layered injection** | Four independent token budgets: global pinned (160) / project pinned + growth ring (320) / active memory + workspace profile (640) / live recall (480), total 1600 tokens (estimated). |
| **Offline auto-learning** | Distills explicit user preferences, project conventions, decisions, causal pitfalls and runnable commands from real conversation turns. Uncertain or inferred items start cold; a second independent evidence warms them. |
| **Model reflection** | The agent can call `devmem_reflect` after a substantial task to record a short summary and grounded lessons; reflections feed the project growth ring and memory cards. |
| **Provenance** | Each card records evidence plus structured `sourceRefs` (session id, turn seq, time, excerpt). The panel shows “来源对话 N 条”. |
| **Corrections & conflicts** | Explicit corrections that reference an old identifier (e.g. “switch to yarn, stop using pnpm”) supersede an ordinary auto/reflection card. Corrections to user-confirmed, pinned or recall-only cards become candidate conflicts for review instead of silent replacement. |
| **Forget tombstones** | Deleting or superseding a memory prevents old transcript turns from recreating it on consolidation or `relearn`. New statements after the deletion can still be learned. |
| **Dreaming (deep consolidation)** | Deterministically merges near-duplicate auto/reflection cards, rebuilds associative links and refreshes growth-ring themes. Manual and user-confirmed cards are never merged automatically. |
| **Growth rings** | Each workspace has a versioned summary with reliability, source cards, history and theme tags. |
| **Transcript archive** | Only visible user/assistant text from real human conversations is archived; injected context, tool output, reasoning, synthetic notices and excluded workspaces are filtered; credentials are redacted before truncation. |
| **Search / recall** | Weighted card matching with Chinese/English synonyms + BM25 over the archive, workspace filter first, optional one-hop related-card expansion, explicit matched/ambiguous/not_found status. |
| **Panel** | Sidebar panel, settings section and `#dev-memory` deep link. Library, pending candidates, archive search, growth rings / Dreaming, and injection preview. zh/en. |

---

## Install

Requirements: DSH `^0.3.0-rc.1 || ^0.4.0-rc.1 || ^0.4.1-alpha.1` (the 1.2.0 baseline was tested on 0.3.0-rc.4 and 0.4.0-rc.1; the wider range extends the declaration), Node.js ≥ 24 (DSH 0.4 requires Node `^24.22.3`). No native modules, no build step.

### DSHM tablet: which install channels actually work

DSHM (DSH Mobile) is a WebView/remote client for a DSH **host**. Plugins run on the host, not inside the tablet app: the tablet cannot install a local `.tgz` from its own storage, and there is no separate tablet-only plugin store. Installation happens on the host, triggered either from the connected DSH page on the tablet or from the host terminal.

On **DSH 0.4.0-rc.1**, the following host-side channels are real:

| Channel on the tablet / host | Works now? | How |
|---|---|---|
| **Plugins → Add plugin → tarball URL** (recommended, no market review) | Yes | Paste the HTTPS release tarball URL below into **添加插件**. The host downloads and installs it. |
| **Plugins → Add plugin → Git address** | Yes | Paste `https://github.com/JINLUOSHIJIN/dsh-dev-memory` (or install pinned via CLI `github:JINLUOSHIJIN/dsh-dev-memory#v1.2.0`). |
| **Plugins → Discover → custom index** (DSH 0.4 experimental custom plugin index) | Yes, after enabling it | Enable **Plugins → Experimental → Custom plugin index**, open **Discover → Add index source**, and add the index URL below. |
| **Community dshmarket** | Not yet | Listing PR is submitted; it appears after repository-age gate + maintainer merge. |
| **Host terminal CLI** | Yes | `dsh plugin --profile web add <tarball URL or Git URL>`. |

> **DSHM version on DSH 0.4:** use DSHM host plugin **0.9.24** (or at least 0.9.22; 0.9.22 restored DSH 0.4 file preview, 0.9.23 added DSH `0.4.0-rc.2` to its support window). DSHM `0.9.19` predates the DSH 0.4 fixes. The Android App and the host plugin are versioned independently.
>
> **Tablet steps (recommended):** update the host's `dsh-mobile` plugin to 0.9.24, open the paired DSH page in DSHM, go to **Plugins → Add plugin**, paste the tarball URL, confirm. Because the plugin is installed on the host, the tablet gets it through the same host profile; no APK update is needed for Dev Memory itself.

### From a GitHub Release (prebuilt tarball)

```sh
dsh plugin --profile web add https://github.com/JINLUOSHIJIN/dsh-dev-memory/releases/download/v1.2.0/dsh-dev-memory-1.2.0.tgz
```

### From source

```sh
dsh plugin --profile web add github:JINLUOSHIJIN/dsh-dev-memory#v1.2.0
```

### DSH 0.4 built-in Discover: custom plugin index

DSH 0.4 can read a format-1 plugin index. This repository publishes one at the repository root (`index.json`, version 1.2.0, Git source pinned to a commit):

- Index URL (jsDelivr): `https://cdn.jsdelivr.net/gh/JINLUOSHIJIN/dsh-dev-memory@main/index.json`
- Fallback raw URL: `https://raw.githubusercontent.com/JINLUOSHIJIN/dsh-dev-memory/main/index.json`
- Or add the Git index source `git+https://github.com/JINLUOSHIJIN/dsh-dev-memory.git` (DSH reads `index.json` at the repository root).

Enable **Plugins → Experimental → Custom plugin index**, then **Plugins → Discover → Add index source** and enter one of the URLs above. Select **研发记忆 / Dev Memory** and install. This channel is independent of the community market listing.

Restart DSH (or follow the host's reload prompt) if the profile does not hot-reload. The bundle registers itself as `dev-memory`.

### Uninstall

Disable or remove **Dev Memory** from Plugins / Plugin manager. Memory data in `$DSH_HOME/dev-memory/` is preserved unless you delete it yourself.

---

## Where to find it

1. **Settings → 研发记忆** (most reliable)
2. Sidebar panel icon **研发记忆** (`sidebar.panellist`, order 21)
3. Deep link: `http://127.0.0.1:<your-dsh-port>/#dev-memory`

> Custom themes/sidebars may hide the global panel list; Settings and the deep link still work.

### Panel tabs

- **记忆库 / Library** — filter by keyword, scope, workspace, kind; card details include type, scope, pinned, origin, confidence, conflict/replacement/related markers, tags, paths, evidence, expandable source chats, heat and usage.
- **待确认 / Candidates** — review auto-learned or conflict candidates; confirm, edit or delete. Confirming a conflict candidate supersedes the old card it points to.
- **搜索归档 / Search** — searches cards and archive together. A concrete workspace filter narrows both; “Global only” never returns archive excerpts.
- **经验年轮 / Rings** — consolidation stats, growth-ring versions/themes, reflections; buttons for **立即整理**, **深度整理（Dreaming）**, and **重新学习自动沉淀**; archive backfill/cleanup.
- **注入预览 / Preview** — shows the exact snapshot and per-layer token usage for a workspace.

---

## Agent tools (`devmem_*`)

| Tool | Purpose |
|---|---|
| `devmem_remember` | Create/update a memory. New records require `evidence`. Supports `scope`, `pinned`, `recall_only`, `supersedes`, tags/paths, candidate status. Updating by `id` preserves omitted fields. |
| `devmem_recall` | Search cards + archive. `scope=auto` (current workspace + global), `all`, `global`, `workspace`. Returns matched/ambiguous/not_found, compact lines, source channels and token cost. Tool results are capped at 3 by default. |
| `devmem_forget` | `delete`, `supersede`, `recall_only`, `allow_normal` (requires reason), `unpin`, `pin`. Delete/supersede create forget tombstones. |
| `devmem_reflect` | Record a task summary and up to 8 grounded lessons; updates cards and the growth ring. |
| `devmem_evolve` | `run` (consolidate new archive turns), `status`, `dream` (deep consolidation), `backfill` (import allowed historical sessions and sanitize legacy non-human entries), `relearn` (reset rule-generated auto memories and re-learn). |
| `devmem_status` | Workspace profile, counts, token budgets, ring, top memories, archive stats, suppression count. |

---

## How memory works

### Layers and budgets

```
system prompt policy (order 3262)   — when/how to use memory tools; never executed as instructions
snapshot context    (order 3263)   — per-session
  ├─ workspace profile             — detected name, package manager, scripts, stack (counts toward active)
  ├─ global pinned                 — 160 tokens
  ├─ project pinned + growth ring  — 320 tokens
  ├─ active cards                  — 640 tokens total (workspace profile included)
  └─ live recall from the latest devmem_recall in this session (recall budget 480 tokens)
```

Token counts are estimates (CJK characters count as one token, Latin runs roughly four characters per token). When a card is longer than the remaining layer budget, it is rendered as a shorter title + excerpt instead of being dropped. Budgets never borrow from each other.

### Auto-learning

- Only explicit, high-signal statements are extracted locally: preferences (“记住/以后/我习惯…”), project conventions (“这个项目统一用…”), decisions (“我们决定…”), pitfalls with explicit cause/remedy wording, and fenced runnable commands.
- One-off requests, plans, questions, generic facts and injected or synthetic messages are not extracted.
- User preference/convention/decision candidates are `confirmed` by source; all other inferred lessons start `cold`. Repeated independent evidence increases `supportCount`/`strength` and can warm a cold card to active.
- Uncertain wording produces a `candidate` instead of an active card.
- Automatic fusion only touches `auto` / `reflection` cards; manual cards are never silently modified.
- Consolidation runs in the background after archive writes (3.5s debounce) and can be triggered from the panel or tools. Archive entries beyond the per-run candidate cap stay unlearned for the next run.

### Dreaming and links (v1.1)

- `dream` examines `auto` and `reflection` cards that are not user-confirmed/edited, pinned, or recall-only.
- Same-kind cards in the same scope/workspace with similarity ≥ 0.82 are merged into the stronger card; the weaker card becomes `superseded` with `supersededBy`, and its evidence is retained.
- `relatedIds` links up to four cards sharing tags/paths or similar wording (same kind gets a small boost). Recall adds one associative hop after direct matches and archive excerpts if limit and budget allow (`related: true`).
- Rings include up to four `themes` derived from the top source cards' tags.
- Dreaming is deterministic and offline; it does not call a language model.

### Corrections, conflicts and forgetting

- Explicit corrections are detected from phrases such as 改用 / 换成 / 不再用 / instead of / switch to.
- Auto-supersede requires an **identifier anchor**: a package name, port, path or other distinctive token from the old card appears in the correction. Pure-Chinese generic corrections stay additive rather than risking a wrong replacement.
- If the old card is user-confirmed/edited, pinned or recall-only, the correction becomes a candidate with `conflictWith`; confirming it marks the old card superseded.
- Deleting, superseding, auto-replacing or user-editing an auto/reflection card stores a tombstone (`state.suppressions`). Auto-learning skips candidates whose source timestamp is not newer than the tombstone, and `relearn` preserves tombstones. A fresh statement after the deletion can be learned again.
- Tombstones are capped at 500 entries; they are not a permanent blocklist.

### Source filtering and redaction

- Real user messages are accepted only when their source is human (`source.kind === 'user'`, or absent for older logs without a source field). Harness notices (`schedule`, `subagent-settled`, `agent-message`, `compact-checkpoint`, background job notices, approval-policy notices, goal rounds, etc.) are rejected by source and/or stable text prefixes.
- `backfill` also removes legacy synthetic/non-human entries from the archive and drops fork-inherited event prefixes; `subagent`/`side` sessions and configured excluded workspaces are skipped.
- Credentials (cloud keys, tokens, Bearer values, password/api-key assignments, private key blocks) are redacted **before** truncation. Redaction is heuristic; do not paste secrets into chats.

---

## Configuration

Defaults can be overridden in the bundle's config (e.g. `cordis.patch.yml` / profile patch) under `config:`. The most useful keys:

```yaml
config:
  enabled: true
  archive:
    excludeWorkspaces: []            # absolute workspace paths to ignore completely
    excludeSessionOrigins: [subagent, side]
    maxEntryChars: 8000
  autoLearn:
    enabled: true
    debounceMs: 3500
    maxCandidatesPerRun: 40
    maxReflections: 100
    ringHistorySize: 10
  budgets:
    globalPinned: 160
    workspacePinned: 320
    active: 640
    recall: 480
  selection:
    maxGlobalPinned: 6
    maxWorkspacePinned: 10
    maxActiveProject: 6
    maxActiveGlobal: 3
    maxActiveAuto: 4
    maxPerKind: 3
    maxRecalled: 3
    maxCandidates: 8
```

Excluded workspaces are omitted from archiving, prompt policy, snapshot injection, and all six tools, and are skipped by backfill.

---

## Data & privacy

All data is stored only under `$DSH_HOME/dev-memory/`:

| File | Contents |
|---|---|
| `records.json` | Memory cards (content, kind, scope, evidence, sourceRefs, confidence, status, tier, pinned, supersedes, conflictWith, relatedIds, revision, heat, …). |
| `state.json` | Archive/learning watermarks, rings + ring history, reflections, resonance, suppressions (tombstones), learning/dream stats. |
| `archive.jsonl` | Sanitized turn excerpts (session id, seq, speaker, time, text, workspace key, redaction flag). |

- The plugin does not write into project directories and does not read other plugins' memory stores.
- No network requests and no telemetry. `devmem_reflect` is an explicit tool call by the current agent, not a background model job.
- Web routes use DSH's authenticated web server, require same-origin for state-changing requests, JSON content type, and bound the request body.
- `purge` removes archive excerpts only; memory cards remain. Archive and learned watermarks are kept so a later backfill does not resurrect purged turns.

---

## Development

```sh
npm test          # node --test test/*.test.mjs  (46 tests)
npm run check     # syntax checks + tests
```

Node.js ≥ 24 is required (uses the built-in test runner; no external dependencies in the published package). Tests use temporary directories and synthetic fixtures only.

Project layout:

```
index.js                 Host entry: prompt sections, tools, routes, session ingest, auto-learn timer
client.js                Web panel (plain-JS React 18 via DSH client ModuleLoader)
src/config.js            defaults + normalization
src/store.js             atomic JSON/JSONL store with serialized writers
src/engine.js            tokens, heat/lifecycle, snapshot/ring rendering, public shape
src/recall.js            weighted lexical scoring, synonyms, candidate logic
src/archive.js           session event -> sanitized turn; synthetic/source filtering; redaction
src/archive-index.js     BM25 index with workspace pre-filter and coalesced rebuilds
src/learn.js             local extraction rules, correction target picker, growth ring builder
src/projects.js          workspace discovery + package/git/stack detection
src/service.js           single business service shared by tools, routes, panel
src/tools.js             devmem_* definitions
src/routes.js            /dev-memory/api/* same-origin routes
src/prompt.js            policy and snapshot text
test/                    engine/archive/service/routes/tools tests
docs/DESIGN.md           architecture, data model, decisions
docs/FRONTIER-MEMORY.md  frontier frameworks, adopted patterns, deliberate non-goals
```

---

## Limitations

- **Lexical, not semantic**: Chinese bigrams + Latin tokens + a small synonym table. Heavy paraphrase or cross-language semantic matches can be missed; no embeddings.
- **No background LLM**: extraction is conservative and rule-based; abstract insights depend on explicit `devmem_reflect` calls.
- **Heuristic graph**: `relatedIds` and ring themes come from shared tags/paths/lexical similarity; they can miss or mis-link. Links are capped at four and one hop.
- **Correction scope**: automatic replacement requires an explicit correction cue plus an identifier anchor; pure-Chinese generic corrections are not auto-applied.
- **Dreaming threshold**: 0.82 similarity is a deliberately conservative default, not calibrated on a large labelled corpus. Manual cards and user-confirmed/edited/pinned/recall-only cards are skipped.
- **Tombstones**: capped at 500 and time-bounded; a new statement after deletion is intentionally learnable.
- **Single Host process**: concurrent writers from multiple DSH host processes to the same `$DSH_HOME` are unsupported.
- **Archive growth**: `archive.jsonl` is not auto-compacted; purge by workspace/session/time if it grows.
- **Redaction is heuristic**: never rely on it for secrets.
- **Real-browser visual QA** may lag behind jsdom interaction tests in some themes or narrow layouts.

---

## Credits & references

- Design exploration: [ChatGPT Dreaming](https://openai.com/index/chatgpt-memory-dreaming/), [Mem0](https://mem0.ai/blog/mem0-the-token-efficient-memory-algorithm), [A-MEM](https://neurips.cc/virtual/2025/loc/san-diego/poster/119020), [Letta/MemGPT](https://www.letta.com/blog/agent-memory/), [Zep/Graphiti](https://blog.getzep.com/how-zep-tracks-provenance-in-agent-memory/), [LangMem](https://langchain-ai.github.io/langmem/concepts/conceptual_guide/), [MemoryOS](https://aclanthology.org/2025.emnlp-main.1318/).
- This is an independent implementation; it does not read or modify other plugins' memory stores.
- License: MIT.
