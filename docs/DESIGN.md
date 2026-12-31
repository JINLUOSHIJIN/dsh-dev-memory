# Dev Memory — Design

## 1. Goals

Dev Memory is a local, workspace-aware long-term memory plugin for DeepSeek Harness (DSH). It targets software-engineering work: user preferences, project conventions, agreed decisions, causal pitfalls, runbooks and task summaries.

Design constraints:

- **Useful in a new session**: inject a small, layered snapshot every turn instead of relying on the model to search by itself.
- **Recoverable**: keep a searchable archive of real user/assistant turns plus provenance on memory cards.
- **Offline & auditable**: no background model calls, embeddings, vector database or telemetry. Every stored card is inspectable and reversible.
- **User-controlled**: edit, pin, forget, set recall-only, confirm candidates; deletions must stick across re-learning.
- **Coexist with other memory plugins**: own data directory, own prompt sections, own tool prefix; never read or rewrite another plugin's store.

## 2. Architecture

```
DSH Host (index.js)
 ├─ systemPrompt.section  order 3262  policy text (when/how to use devmem_*)
 ├─ systemPrompt.context  order 3263  per-session snapshot (sync)
 ├─ tools                devmem_remember / recall / forget / reflect / evolve / status
 ├─ webServer routes     /dev-memory/api/{state,list,search,snapshot,remember,forget,confirm,evolve,reflect,archive}
 ├─ session/event        archive real user/assistant turns (debounced auto-consolidate)
 └─ MemoryService        single business implementation (tools + routes + client)
       ├─ MemoryStore    atomic records.json / state.json / archive.jsonl
       ├─ ArchiveIndex   BM25 over archive (rebuild coalescing, workspace pre-filter)
       ├─ archive.js     event extraction, synthetic/source filtering, redaction, cursor
       ├─ learn.js       local extraction rules, correction target picker, growth ring
       ├─ recall.js      weighted lexical scoring + synonyms + candidate decision
       └─ engine.js      token estimation, heat/lifecycle, layered snapshot, public shape

DSH Client (client.js)
 └─ plain-JS React panel registered through DSH ModuleLoader
    sidebar.panellist + main + settings.section + #dev-memory deep link
```

The client is a single classic script using the host's React and CSS tokens; there is no bundler and no runtime dependency.

## 3. Data model

### 3.1 Memory card (`records.json`)

Key fields:

- identity: `id` (`dm-<base36>-<hex>`), `title`, `titleKey`, `content`, `kind` (`preference|convention|decision|runbook|pitfall|fact|task|note`), `scope` (`global|workspace`), `workspace`, `workspaceKey`, `tags`, `paths`
- evidence: `evidence` (primary), `evidenceList[]` (up to 12, deduplicated by normalized text), `sourceRefs[]` (`sessionId`, `seq`, `cwd`, `at`, `recordedAt`, `origin`, `excerpt`), `sourceSessionId`, `sourceCwd`
- trust: `confidence` (`confirmed|inferred`), `confirmedBy` (`user` when the user confirms/edits an auto card), `origin` (`tool|ui|auto|reflection`), `strength` (0–1), `supportCount`, `lastVerifiedAt`
- state: `status` (`valid|candidate|superseded`), `tier` (`pinned|hot|cold`), `pinned`/`pinnedAt`, `recallOnly`, `supersedes`/`supersededBy`/`supersededAt`, `conflictWith`, `relatedIds[]`
- lifecycle: `createdAt`, `updatedAt`, `revision`, `lastUsedAt`, `useCount`, `heat`, `heatAt`

`records.json` is versioned wrapper data; unknown fields are preserved. Updates by `id` keep omitted fields unchanged.

### 3.2 State (`state.json`)

`archiveWatermarks` (per-session max archived seq), `learnedWatermarks` (max consumed seq), `learning` (run stats + `dream` stats), `rings`, `ringHistory`, `reflections` (up to 100), `resonance` (co-recall pairs), `suppressions` (forget/correction tombstones, max 500), `lastLifecycleAt`.

### 3.3 Archive (`archive.jsonl`)

One JSON line per turn: `kind`, `session_id`, `seq`, `speaker` (`user|assistant`), `at`, `text`, `cwd`, `workspace_key`, `redacted`, `interrupted`, `turn`, `step`.

Only real user messages (`source.kind === 'user'` or absent in older logs) and assistant visible text are candidates. Tool output, reasoning and injected system blocks are excluded.

## 4. Algorithms

### 4.1 Extraction (`learn.js`)

Deterministic rules, not a model:

- **preference** (user only): explicit memory cues (“记住/记一下/以后…”), “我希望你…”, habits/preferences, future corrections (“以后…改用…”).
- **convention** (user only): project/this-repo statements with 统一/一律/规范/约定/必须使用.
- **decision** (user only): explicit decisions (“我们决定…”, “方案定为…”, “就按…”).
- **pitfall** (user/assistant): explicit cause/remedy framing (根因/问题出在/修复方法/workaround…), excluding pointers and links.
- **runbook** (user/assistant): fenced executable command lines validated by `parseCommandLine`, not prose mentions.

Each statement is cleaned, deduplicated by merge key and limited per turn. Uncertain wording marks a candidate. Explicit correction cues are recorded as `correction: true`.

### 4.2 Dedupe, fusion and promotion

- `mergeKey(text)` strips filler/negations-aware particles and punctuation; same key fuses.
- Similarity is token Jaccard over Chinese bigrams + Latin tokens.
- Auto-fusion (same scope, workspace, merge key or similarity ≥ 0.58) only targets `origin=auto|reflection` cards: append evidence, `supportCount++`, `strength += 0.12`, and promote cold → hot when support ≥ 2.
- Manual cards are never auto-modified.
- Candidates are promoted by a second evidence or user confirmation.

### 4.3 Layered snapshot (`engine.js`)

Budgets: global pinned 160, project pinned + ring 320, active + workspace profile 640, live recall 480. Each is independent; unused budget does not move between layers.

Selection: pinned first; active balances workspace vs global, project before global, auto/reflection capped (4), per-kind cap (3), and manual/reflection priority. Oversized cards fall back to compact title + excerpt. The growth ring is injected as one line inside the project budget with version and reliability.

### 4.4 Recall

Card scoring combines title/tag/path/content matches, phrase coverage and a Chinese/English synonym table. Latin cues that miss are penalised and cannot become strong matches by themselves. Archive BM25 is filtered by workspace before scoring; small corpora skip document-frequency stop-word cuts. Results merge direct cards, archive excerpts and one-hop `relatedIds` expansion within `limit` and the 480-token recall budget.

Tool results are capped (default 3, max 3); the panel search is an exploration surface (default 6, max 8). `scope=workspace` without a cwd is rejected for tools; the panel may search all workspaces when no workspace filter is chosen. `scope=global` never returns archive excerpts.

### 4.5 Growth rings

Per workspace, `buildGrowthRing` selects valid, non-recall-only project cards that are confirmed, pinned or non-cold, ranks by pinned → heat + strength, and takes the top five. Summary = latest reflection excerpt + “经验要点” + optional “主题” from tag counts. Reliability is a weighted confidence/strength average. Version increments only when summary or source ids change; previous versions are kept in `ringHistory`.

### 4.6 Lifecycle and heat

Heat grows with access (`useCount`, `lastUsedAt`) and strength and decays with inactivity; expired hot cards cool to cold. Pinned cards stay pinned. Recall-only cards stay cold and are only retrievable by cue. Execution is throttled unless a mutation forces a pass.

### 4.7 Reflection, resonance

`devmem_reflect` takes a task summary and up to eight lessons with evidence; lessons go through the same remember pipeline. The reflection summary enters `state.reflections` and the ring.

When a recall returns at least two cards, pairwise resonance accumulates; later snapshots may preload up to two hot partners of already selected cards when budget permits. Resonance is an association hint, not fact verification.

### 4.8 Dreaming and associative links (v1.1)

- `dream` merges near-duplicate auto/reflection cards: same kind, same scope/workspace, similarity ≥ 0.82. The stronger card (pinned/strength/heat/support) absorbs evidence, tags, paths, support count and strength. The donor becomes `superseded` with `supersededBy` and a tombstone; history is not deleted. User-confirmed/edited, pinned and recall-only cards are never merged.
- `_linkRelated` computes up to four `relatedIds` per valid card from shared tags (×2), shared paths (×3), text similarity (×1.6) and same-kind boost (+0.15), threshold 0.6.
- Every consolidate/reflect refreshes links; `dream` additionally merges duplicates. Rings include `themes`.

### 4.9 Corrections and tombstones (v1.1)

`pickCorrectionTarget` looks for auto/reflection preference/convention/decision cards in the same scope/workspace whose distinctive identifiers (Latin identifiers, ports, paths) occur in the new correction text; similarity breaks ties. Manual/user-confirmed/pinned/recall-only old cards cannot be silently replaced.

Tombstones (`state.suppressions`) are keyed by normalized title+content, workspace key and timestamp. `delete`, `supersede`, automatic replacement, Dreaming merge and user editing of auto/reflection wording add tombstones. During consolidation, a candidate is skipped when its content matches and its source time is not newer than the tombstone. `relearn` preserves tombstones; a fresh later statement can be learned again.

### 4.10 Source filtering & redaction

Reject user-role events whose `source.kind` is present and not `user` (schedule, subagent-settled, agent-message, compact-checkpoint, skill-invocation, goal…). Reject known harness notice prefixes without a source marker (schedule notices/changes, background job notices, subagent reports, approval-policy notices, goal rounds). `backfill` purges legacy synthetic and non-human entries from the archive; it also skips fork-inherited prefixes (`inheritedEventCount`) and `subagent`/`side` sessions.

Redaction rules (private-key blocks, cloud keys, GitHub/Slack/AWS/Google tokens, Bearer values, password/api-key assignments) run **before** max-length truncation.

### 4.11 Storage, concurrency and lifecycle

All mutations go through `MemoryService.withMutation` (a serial promise chain). `dispose()` rejects queued work from a stale instance and waits for in-flight work; index teardown awaits ready + dispose + ingest queue.

`MemoryStore` writes atomically per path with temp file + rename retries. Archive appends are serialized; `archiveTurnOnce` lazily loads existing `session_id#seq` ids and makes live ingest and backfill idempotent. `purgeArchiveWhere` keeps watermarks. `saveRecords` merges external on-disk records and tracks removed ids.

Archive index rebuilds are coalesced (`runRebuild`); a failed read does not mark the index built, so the next recall retries. Ingest is serialized via `ingestQueue`; auto-learn is debounced 3.5 s and runs in the mutation chain. Learning watermarks advance only for fully consumed turns after extraction; META/skipped turns still advance so they cannot starve later turns.

## 5. Tools / routes / plugin surface

- Six tools, all JSON-schema validated and guarded: a session whose cwd is in `archive.excludeWorkspaces` receives no policy/snapshot and all tools return `excluded_workspace`.
- HTTP routes are registered through DSH's `webServer.register` (default authenticated), require same-origin for POST, JSON content type, and enforce a body limit. No anonymous access.
- Client panel registers `sidebar.panellist`, `main`, `settings.section`; deep link `#dev-memory` calls `layout.selectPanel`.
- Auto-learn timer and archive queues are cleaned up on plugin teardown.

## 6. Decisions & trade-offs

1. **Independent bundle rather than a module inside another plugin** — installable in any profile, no dependency on other plugins' lifecycle or data.
2. **Separate store, own prompt/tool namespace** — can coexist with other memory systems; does not read or modify their data.
3. **JSON/JSONL instead of a storage service** — zero dependencies, easy to inspect/backup/delete; single-host concurrency is handled by serialized writers and atomic renames.
4. **Deterministic extraction + explicit reflection** — offline, free, explainable, privacy-preserving. Recall is lower than LLM extraction; explicit tools fill the gap.
5. **Conservative auto-learning** — inferred items stay cold; user preferences/conventions/decisions are the only source-confirmed items; candidates and conflicts require review.
6. **Associative graph rather than graph database** — a lightweight projection (`relatedIds`, themes) is proportional to the size of a personal memory store.
7. **Tombstones + supersede lineage rather than hard deletes** — forgetting affects future retrieval but keeps an auditable correction chain.
8. **Deterministic Dreaming rather than background LLM synthesis** — see `docs/FRONTIER-MEMORY.md` §4 for the trade-off.

## 7. Verification

`npm test` runs 46 Node tests (engine 9, archive 14, service 18, routes 3, tools 2) using temporary directories and synthetic fixtures only. Coverage includes layered budgets, ring injection, BM25 scope, lexical scoring, redaction/source filtering, auto-extraction precision, fusion/promotion, candidate confirmation, reflection, correction/tombstone behavior, conflict candidates, Dreaming merge, related links and one-hop recall, ring themes, HTTP route auth/method/JSON checks, and excluded-workspace tool guards.

The panel was additionally exercised with jsdom against real routes (render, filters, edit/confirm, search, rings, Dreaming button, provenance/conflict chips, preview, embedded settings, deep link). Real-browser visual QA remains a manual step for specific themes/viewports.

## 8. DSH version compatibility

- `engines.dsh`: `^0.3.0-rc.4 || ^0.4.0-rc.1`; Node.js `>=24`.
- Tested on `0.3.0-rc.4` (full test suite + panel smoke) and `0.4.0-rc.1` (isolated install, web boot, client module preload, `/dev-memory/api/*` routes incl. remember/evolve/dream/backfill, and shutdown).
- The surfaces used remain available in 0.4.0-rc.1: `systemPrompt.section/context`, `tools.register` with raw JSON Schema, `webServer.register` routes, `session/event` `(session, event)`, `ctx.get('sessionQuery')`, client `window.__ModuleLoader__.load` module format, `sidebar.panellist` / `settings.section` slots, `ctx.locale`, `ctx.slots`, `ctx.layout.selectPanel`, and the `--dsw-alias-*` theme tokens.
- No runtime API migration was required; the compatibility work was the manifest range plus isolated 0.4 verification. Historical upgrade guides from 0.3.0-rc.4 through 0.4.0-alpha.3 were reviewed for affected surfaces.
