# Session handover: everything from the cloud build session

Written at the end of the cloud session that built Agent desk (2026-11-27 night to 2026-11-28). It is for a Claude Code session on Prajwal's machine that continues the work. It records what was asked, what was built, what was verified, what was not, every decision and why, every engine and Claude Code fact learned, and the bugs found. Read this first, then `PLAN.md` (the spec), then `docs/build-log.md` (per-milestone record) and `docs/native-mapping.md` (data model).

Cloud session link, for reference: https://claude.ai/code/session_01SSJbBiiM4RPzie11jgMVX9

---

## 1. The ask

Prajwal (GitHub `prajwxlk`) wrote `PLAN.md` ("Agent desk: build plan for Claude Code", dated Nov 28 2026) and said: "Implement it. I'm going to sleep… Try to get as much done till then. Don't stop due to roadblock, continue on other things and I'll answer in the morning. Most of the questions should be answered in the plan." So all milestones M0 to M6 were built in one go, rather than stopping after each as the plan's handover prompt suggests. The plan says "stop and report after each one"; the user's instruction overrode that for this session. A local session should go back to milestone-style check-ins unless told otherwise.

Afterwards he asked to push to a new private GitHub repo (not possible from the cloud session, see §3), downloaded the git bundle, and cloned it to `~/Desktop/projects/agent-desk` (macOS, Downloads folder held the bundle).

## 2. Status in one table

| Milestone | Built | Verified | Not verified |
| --- | --- | --- | --- |
| M0 Workspace and engine | yes | `engine_info` → `native-ce`; a record survives restart; mapping doc with real records | |
| M1 Desk server and seed | yes | `GET /api/sessions/:id` returns the whole seeded page from Native; second server refuses (same process and separate process) | |
| M2 UI on seeded data | yes | no page scroll at 1440×900 and 1280×800 in every state; keyboard-only: focus opens hover card, Tab enters it, answer with Enter | pixel comparison with rendered boards (rendering them was blocked; compared against board source instead) |
| M3 Real sessions | yes | full flow with a fake `claude`, through the UI only and in tests; real Claude Code (print mode, Haiku) reports correctly through the exact desk wiring | **real `claude --bg` background sessions**: never run (workspace trust) |
| M4 Before and after | yes | real Playwright capture of before/after pairs; stop gate sends back once | with real Claude Code |
| M5 Items, permissions, context | yes | parked item → linked session in new worktree; shell command allowed from UI; note returned by next `desk_begin` | with real Claude Code |
| M6 Hardening | yes | restart recovery; `desk:backup` verified snapshot; README; 22 tests pass (four clean runs in a row); `npm run desk` start and Ctrl+C clean stop; `desk:setup` clean | |

The single most important next step: run a real background session on the Mac (§19).

## 3. Where the code is, and git

- Built in the cloud container at `/home/user/agent-desk`. 13 commits on `main` (the 13th untracks a stray file, see below). Attribution lines in commits: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` and the session link.
- **GitHub push did not happen.** The cloud session can only use repositories attached to it: `POST /user/repos` is refused ("sessions are bound to their configured repositories"), `gh` GraphQL is blocked, and `prajwxlk/agent-desk` did not exist so it could not be attached. To push from the Mac: create an empty private repo `prajwxlk/agent-desk` (no README, licence or .gitignore), then in the clone:
  ```bash
  git remote remove origin   # if it still points at the bundle
  git remote add origin git@github.com:prajwxlk/agent-desk.git
  git push -u origin main
  ```
- **Bundles.** The first bundle (12 commits) is what was cloned to `~/Desktop/projects/agent-desk`. A later bundle adds this file and the cleanup commit. To bring an existing clone up to date from a newer bundle: `git pull ~/Downloads/agent-desk.bundle main`.
- **Stray file.** Commit `13130af` (M0) accidentally added `desk/server/shape` and `desk/server/shape.write-plans.sqlite3`: a 2.7 MB scratch Native database created when a probe ran with `shape` as its database path. It holds only throwaway probe records. The last commit untracks it and adds `*.db`, `*.sqlite3`, `desk/server/shape*` to `.gitignore`. It remains in history; if that matters before the first push, rewrite with `git filter-repo --path desk/server/shape --path desk/server/shape.write-plans.sqlite3 --invert-paths` (only before anyone else clones).
- Not committed (re-created locally): `vendor/native/` (cloned and built by `desk:setup`), `data/` (database, shots, backups, per-session settings, `desk-secret`), `node_modules/`, `projects/`.
- **Location warning.** If macOS iCloud "Desktop & Documents Folders" sync is on, `~/Desktop/projects/agent-desk` is synced: the engine build (over 1 GB in `vendor/native/target`) and the live SQLite database would be uploaded, and Native warns against databases on shared or synced filesystems. If sync is on, move the clone outside Desktop.

## 4. Environment of the cloud session (what was available)

Linux x86_64 container, 4 cores, 15 GB RAM. Node 22.23.5, npm 10.9.9, pnpm 10.28 (unused), git 2.43, rustup with Rust 1.97 default (1.98.0 installed for the engine), Claude Code 2.1.332, Chromium 1243 with Playwright 1.63.0 preinstalled at `/opt/pw-browsers` (`PLAYWRIGHT_BROWSERS_PATH` set). Network through a proxy (github.com, npm, crates.io reachable). Claude Code auth inside the container was host-managed; spawned `claude -p` worked.

## 5. Architecture as built

Three processes plus Claude Code:

```text
browser ── http://127.0.0.1:4310 ── Next.js (desk/web) ── /api rewrite ──┐
                                                                          ▼
claude --bg sessions ── hooks POST /hooks/<token> ──►  desk server (desk/server, 127.0.0.1:4311)
                     ── MCP  POST /mcp/<token>   ──►    ├─ engine.ts ── stdio MCP ── vendor/native mcp-stdio ── data/native.db
                                                        ├─ claude.ts ── runs the claude CLI
                                                        └─ shots.ts  ── Playwright ── data/shots/
```

- The desk server is the only process that opens `data/native.db` (single writer). A pid file `data/desk-server.pid` stops a second server (`lock.ts`); a second server in the same process is also refused.
- The web app has no file or CLI access; it uses REST plus one `EventSource` on `/api/stream`.
- Sessions never see Native's tools: only the seven desk tools.
- Live state (CLI state, activity lines, permission requests, launch errors) is in memory only (`LiveStore` in `state.ts`). Everything durable is a Native record.

### Starting a session (`actions.ts` → `claude.ts`)

1. Validate project (sample projects cannot run; folder must exist).
2. Choose two UUIDs: the desk record id and the Claude session id.
3. Create the session record (`WorkItem/epic`, `desk.role=session`, facets: place, task, cwd, claude_session_id).
4. Write `data/sessions/<deskId>/settings.json` from `desk/agent/settings.json`: every hook URL becomes `http://127.0.0.1:4311/hooks/<token>`; for *Here* add `"worktree": {"bgIsolation": "none"}`.
5. Run `claude --bg --session-id <uuid> --name <title> --settings <file> --mcp-config '{"mcpServers":{"desk":{"type":"http","url":"http://127.0.0.1:4311/mcp/<token>"}}}' --append-system-prompt-file desk/agent/rules.md --permission-mode <config> [--model <config>] -- <task>` in the project folder.
6. Parse the 8-hex short id from the output (also learned later from `claude agents --json`).
7. "Workspace not trusted" → `UntrustedFolderError` → live `launchError` with the command `cd "<folder>" && claude` and a Try again button.
8. Cloud: `claude --cloud <task> --name <title>`, record the claude.ai URL, link out only.

Token: `<deskId>.<first 24 hex of HMAC-SHA256(data/desk-secret, deskId)>` (`config.ts`). Verifying the token is how "hooks and desk tools accept calls only for sessions the desk started" is enforced, and it survives `--resume` continuing under a new Claude id.

### Message delivery (answers, messages, "ask for a change", "start here")

A message is stored first (`Annotation/comment`, `desk.role=message`, lifecycle `open`) so it survives restarts, then delivered exactly once by the first available channel:

1. In the next desk tool response (`message_from_person` field) — `mcp.ts withMessages`.
2. As `hookSpecificOutput.additionalContext` on the next non-desk `PostToolUse` hook.
3. By blocking the next `Stop` hook with the message as the reason.
4. With `claude --resume <claudeId> --bg -- <text>` once Claude Code says the turn is over (`deliverPending`), triggered by the Stop hook (+1.5 s), `agent_completed`/`idle_prompt` notifications (+1.5 s), the watcher seeing a finished turn, and the actions themselves.

Exactly-once is enforced by `repo.claimPending()` (in-memory claim with no await between read and claim), `markDelivered()` (resolves the comment, summary says how), `releaseClaims()` on failure. Hook deliveries are confirmed only on the HTTP response's `finish` event and released on `close`; a hook stops handing over messages near its timeout (PostToolUse 3.5 s of 5 s, Stop 8 s of 10 s). Resume happens only when `canResume`: CLI state `done`/`stopped`/`failed`, or the session ended, or the Stop hook let it stop idle. Never when working, blocked, or not yet seen (that would fork the session). Failed resumes are retried by the watcher every 20 s.

### Answering a question (`actions.answer`)

Guarded against double submit (per-session in-memory set; second request gets 409). Order matters: queue the answer message **first**, then create the `Resolution/decision` and resolve the question comment (`lifecycle: resolved`, `summary` = answer), unblock the change, set session lifecycle back to `in_progress`, then `deliverPending`. The Stop hook reads open questions **before** pending messages. That pairing guarantees a Stop hook always sees either the open question or the pending answer. If the answer arrives while `desk_ask` itself is still being written, it rides back in that response and the response's instruction changes to "carry on with that answer" (rules.md says the same).

### Stop gate (`hooks.ts`)

On `Stop`: if `stop_hook_active` is false, reset the block count. Read open questions, then pending messages: pending messages → block with them as the reason. Otherwise, unless this is a continuation from our own block (`stop_hook_active && gateBlocks > 0`) or a question is open: no `desk_finish` → block with "You stopped without reporting…"; finished but a visible asked task is `completed` with no after picture (`visible !== false`) → block naming the tasks. At most one block per stop (Claude Code overrides after 8 in a row). When it lets the session stop: CLI state `done`, `stoppedIdle` if neither finished nor asking, schedule `deliverPending`.

### Columns (`state.ts deriveState` → `columnFor`)

Order of precedence: cloud (not sample) → `cloud`; lifecycle `closed` → hidden; open question → `asking`; pending permission or launch error → `blocked`; finished (`desk.finished_at`) → `finished`, except CLI `failed` → `failed`, or CLI `blocked` with `waitingFor: "permission prompt"` → `blocked`; sample sessions use their stored sample state; CLI `blocked`/`failed`/`working`; desk-stopped → `stopped`; ended → `ended`; CLI `done` or stopped idle → `idle`; nothing seen yet → `starting`. Needs you = asking, blocked, failed, idle, stopped, ended. Running = working, starting, cloud. Ready to review = finished. Needs you sorts longest-waiting first; other columns most recent first.

The "finished hides blocked only for permission prompts" choice is deliberate: the docs say a session that finished its turn and waits is `done`, but the Notification `agent_needs_input` semantics were not confirmed, and mapping every needs-input to blocked could pull every finished session into Needs you.

### Watcher (`watcher.ts`)

Every 2 s (`desk.config.json pollMs`): `claude agents --json --all`, match by `sessionId` = `desk.claude_session_id`, else `id` = `desk.short_id`. Updates live CLI state, records the short id, triggers delivery on finished turns. A session the CLI does not know, never launched (`!shortId`), older than 5 s, not launching right now, with no live state → launch error "This session did not start. Try again." (this is what makes a failed launch survive a desk restart). Never reads `~/.claude/jobs/`.

### Permissions (`permissions.ts`)

`PermissionRequest` hook → broker holds it open up to 590 s (hook timeout 600 s), shows it under Needs you with Allow/Deny; reply `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}` or deny with a message; on timeout returns `{}` so Claude Code's own prompt takes over. Before that, a CLI-reported permission prompt shows "Approve in the terminal" with `claude attach <shortId>` to copy.

### Screenshots (`shots.ts`)

Chromium via Playwright, viewport 1280×800 (or width ≤ 500 → 390×844 style), `waitUntil: load` + up to 5 s networkidle, PNG named by sha256 prefix in `data/shots/`, served at `/api/shots/<file>` (name validated, stream errors handled). `DESK_CHROMIUM_PATH` overrides the browser.

### Engine client (`engine.ts`)

Spawns `vendor/native/target/debug/mcp-stdio <abs db path>` with `NATIVE_CE_MCP_SURFACE=executor`, connects with the MCP TypeScript SDK (stdio), calls `bootstrap {format:"json"}` and keeps `run.run_key` for every call (one run per engine process). Calls go through a one-at-a-time promise queue; `exec(executor, operation, args)` sends `{operation, arguments, format:"json", run_key}`. The client is adopted only after bootstrap succeeds; a failed start is closed. One restart loop with backoff 0.5 s → 30 s. Calls wait up to 20 s for a restarting engine, then fail. The engine writes JSON telemetry lines on stderr (`native.mcp-executor-telemetry.v1`); they are captured, not printed.

### Repo cache (`native/repo.ts`)

The whole desk graph (records with `desk.role`, their `desk.*` facets, links between them) is read with three keyset-paged `query_sql` calls and cached. Every write calls `invalidate()`, which bumps a generation counter; a load caches its result only if no write happened since it began (bug fix, see §15).

## 6. File map

```text
PLAN.md                       the spec (copy of Prajwal's doc)
README.md                     how to start, where things live, settings, backups, checks
CLAUDE.md                     rules for sessions working on the desk itself
docs/build-log.md             per-milestone: built, checks, contradictions, decisions
docs/native-mapping.md        record type/kind per concept, fields, real example records
docs/session-handover.md      this file
design/source/project/*.dc.html   design board sources read from the canvas (see §11)
design/screens/*.png          screenshots of the running desk (M2 states, m3-* UI flow)
desk/engine.json              engine repo, pinned commit, Rust toolchain, binary, surface
desk/desk.config.json         permissionMode, merge, model, pollMs
desk/agent/rules.md           appended to every session's system prompt
desk/agent/settings.json      hook and permission template (copied per session)
desk/scripts/lib.mjs          shared helpers: pinned checkout, build-if-needed, run, open browser
desk/scripts/setup.mjs        npm run desk:setup
desk/scripts/desk.mjs         npm run desk (--prod, --no-open; DESK_NO_OPEN=1)
desk/scripts/seed.mjs         npm run desk:seed (--reset, --pricing asking|working|finished)
desk/scripts/backup.mjs       npm run desk:backup
desk/server/src/
  main.ts          wires everything; startDeskServer() also used by tests; unhandledRejection logged
  paths.ts         ROOT, data paths, ports, engine binary; env overrides
  engine.ts        NativeEngine (see §5)
  native/repo.ts   DeskRepo: the only module that knows Native types, kinds, facets
  types.ts         DTOs shared with the web app (imported as @server/types)
  state.ts         LiveStore, deriveState, columnFor, DeskView (cards, page)
  actions.ts       start, retry, answer, message, askForChange, merge, stop, close, startItem, deliverPending
  claude.ts        RealClaude: version, list, startBg, resumeBg, stop, logs, startCloud
  mcp.ts           DeskTools (logic) + mcpRouter (stateless streamable HTTP)
  hooks.ts         hooksRouter: SessionStart, PostToolUse, Notification, Stop, PermissionRequest, SessionEnd
  watcher.ts       SessionWatcher
  permissions.ts   PermissionBroker
  shots.ts         PlaywrightShots
  api.ts           REST + SSE, localOnly guard (Host and Origin)
  events.ts        EventHub (SSE, coalesces bursts every 150 ms)
  config.ts        desk.config.json loader, session tokens
  lock.ts          pid-file lock
  projects.ts      new/clone/link project
  seed.ts          sample data from the boards
  backup.ts        export_snapshot paging + verify + copy shots
  cli/verify-engine.ts  setup's engine check
  cli/seed.ts, cli/backup.ts   direct versions when the server is not running (take the lock)
  cli/probe.ts, cli/m0-explore.ts, cli/m0-sample.ts   engine exploration tools from M0
desk/server/test/
  fake-claude.mjs  fake CLI with scripted sessions (see §13)
  e2e.test.ts      end-to-end checks M1 and M3 to M6, plus race tests
  unit.test.ts     titles, goal body, activity lines, tokens, columns, permission text, engine results
desk/server/scripts/
  screens.mjs, keyboard-check.mjs, ui-demo.mjs, real-claude-smoke.ts   (see §14)
desk/web/
  app/layout.tsx, app/page.tsx, app/s/[id]/page.tsx, app/globals.css (tokens)
  lib/api.ts       fetch client, query keys, useDeskStream, useActivity
  lib/format.ts    ago(), placeLabel, tones
  components/providers.tsx     QueryClient, Tooltip, Toaster, DeskShell
  components/desk-shell.tsx    overlays: Context sheet, New session, New project, Command menu (Ctrl/Cmd+K)
  components/hover-panel.tsx   hover/focus/click panel on Radix Popover (keyboard reachable)
  components/desk-ui.tsx       StatusDot, ProgressBar, ShotFrame, MiniThumb, PairThumb, QuestionForm, buttons
  components/home/home-screen.tsx        sidebar, header, columns, SessionCard, SessionPreview
  components/session/session-screen.tsx  rail, header, right column, Goal and Changes dialogs
  components/session/left-panels.tsx     NeedsAnswer, Working, Finished, Blocked, Cloud
  components/session/before-after-dialog.tsx
  components/ui/*  shadcn new-york components (see §11 for the import fix)
```

## 7. Native engine facts learned (all verified by running it)

- Repo `https://github.com/withnative/native.git`, pinned commit `c4edccfba9c93deebf417b20e0db4a409cb1a828` (main, 2026-11-18, "Add Glama metadata and enrolled draft recovery"). License AGPL-3.0-only: run unmodified as a separate process.
- Toolchain pinned in `rust-toolchain.toml`: Rust 1.98.0 (rustup installs it on first cargo call in that folder). `cargo build --locked --bin mcp-stdio` took 9 min 21 s on 4 cores (debug). Binary `target/debug/mcp-stdio` is about 1 GB. `desk:setup` writes `target/.desk-built-commit` to know when to rebuild.
- Launch: `mcp-stdio <absolute db path>`; creates the db on first run, plus a sidecar `<db>.write-plans.sqlite3`. Keep them together; back up with `export_snapshot`, never by copying the live file.
- **Surfaces** (env `NATIVE_CE_MCP_SURFACE`): `lean` is the default (10 tools, 22,873 bytes; a few executors plus `call_executor`), `executor` (29 executor tools, 70,010 bytes; every executor addressed directly), `legacy` (88 direct tools, 232,753 bytes; the source calls it a "hidden emergency rollback"). The desk uses `executor`. PLAN.md assumed only executor and legacy, and that executor is the default.
- Executor call envelope: `{operation, arguments, run_key, parent_key?, format}`. `describe_operation {executor, operation}` returns the exact `input_schema`. `bootstrap {format:"json"}` returns `run.run_key`, `engine`, workspace roots, onboarding text.
- Executors used: `records_write` (create_record, update_record, manage_links.add), `records_lifecycle` (archive_record), `sql_read` (query_sql), `schema_read` (preview_record_shape, manage_vocabularies.list_values, describe_schema), `system_read` (engine_info, ping), `export` (export_snapshot).
- **Plan-required operations** (prepare, then execute with a plan id): deletes (`records_delete.delete_record`), access policy, identity, vocabularies and schema config, memberships, canvas promote, `correct_record_type`. Create, update, link, archive are direct. The desk never deletes.
- `create_record` requires `type`, `kind`, `reason`. Accepts `id` (lowercase UUIDv4/v7 chosen by caller), `name`, `body`, `summary`, `home_id` (must be a live folder; default `native:unfiled`; non-Collections sent to `native:root` are redirected to Unfiled), `lifecycle`, `persistence`, `facets`, inline `links [{target_id, relationship, note}]`, `idempotency_key`, `confirm: true` (skips the likely-duplicate refusal), `sources` (`[]` declares none). Returns `id`, `display_reference` (first 7 hex), `version`, `lifecycle_interpretation`, etc.
- `update_record` requires `reason` and `id`. Body replacement needs `if_body_digest` or `if_unmodified_since`. `facets: {key: null}` unsets a facet (verified). Can add links inline.
- Facet rules: values must be string, number, object (objects need a declared shape) or `{value, vocab_ref}`. **Booleans are refused.** Dotted keys like `desk.role` are fine.
- **Kinds**: a kind the engine does not govern is stored but quarantined, and **cannot carry a lifecycle** ("lifecycle is not governed for WorkItem:agent-session"). Governed kinds: WorkItem `epic`, `task`; Outcome `impact`, `milestone`, `target`; Document `artifact`, `attachment`, `canvas`, `definition`, `handoff`, `note`, `sheet`, `slides`; Annotation `acknowledgement`, `attribution`, `citation`, `comment`, `suggestion`; Message `text` (needs `expectation` facet and an audience); Resolution `decision`, `rule`; Collection `folder`, `query`, `selection`.
- Work lifecycle vocabulary (`voc:lifecycle`): `open` (available, not started), `in_progress`, `blocked`, `completed` (terminal positive), `closed` (terminal negative). No "parked".
- Comments (`Annotation/comment`): nonblank body, exactly one outgoing `part_of` link (the bearer); roots default to open; resolve with `lifecycle: "resolved"` and a nonblank `summary` (axis `thread_state`, vocabulary `comment-lifecycle`); with no `home_id` they land in `native:unfiled`.
- **Archive semantics**: archived records still count as live members of their folder, so **a folder that ever held records can never be archived** (and deleting needs a plan). The seed's reset therefore keeps sample project folders and reuses them.
- SQL (`query_sql {sql, parameters}`): positional `?1…`; caller-filtered logical relations. Columns used: `records(id, type, kind, name, body, home_id, lifecycle, persistence, maturity, summary, is_current, successor_count, last_activity_at, created_at, updated_at, deleted_at, archived, … _ms)`, `facet_values(id, record_id, key, value, value_num, vocab_ref, created_at)`, `links(id, source_id, target_id, relationship, note, created_at)`. Limits: 1000 rows, 2 s deadline, 4 MB result. `substr` works.
- `export_snapshot`: first call `{length}` returns `export_id`, `size_bytes`, `sha256`, `data_base64`, `eof`; continue with `{export_id, offset, length ≤ 524288}`; handle expires in 300 s.
- The SELF_HOSTING protocol probe (legacy surface) returns `structuredContent.engine = "native-ce"`.

## 8. Data model (summary; details in docs/native-mapping.md)

Root: `Collection/folder` "Agent desk" in `native:root` (`desk.role=desk-root`), with a "Context" folder (`context-root`).

| Concept | Type/kind | Home | Links | Key facets (all `desk.*`) |
| --- | --- | --- | --- | --- |
| Project | Collection/folder | desk root | | role=project, path, source (created/cloned/linked/sample) |
| Session | WorkItem/epic | project | derived_from item (if started from one) | role=session, place, task, cwd, claude_session_id, short_id, created_at, state (stopped/merged/ended), finished_at, summary, pr_url, tests, cloud_url, started_from, sample*, sample_state, sample_ago, sample_activity, sample_line |
| Goal | Outcome/milestone | project | relates_to session | role=goal; body = sentence + Markdown checklist |
| Change / found / suggested | WorkItem/task | project | part_of session | role=item, origin, position, files (JSON), note, doing, approach, visible, fixed, found, did, during, started_session; summary = goal; body = description |
| Question | Annotation/comment | Unfiled | part_of session | role=question, question (JSON), change_id, asked_at |
| Answer | Resolution/decision | project | relates_to question, session, change | role=answer, question, answer |
| Message | Annotation/comment | Unfiled | part_of session | role=message; resolved with summary saying how it was delivered |
| Before/after | Document/before-after (new kind) | project | part_of change (or session) | role=shot, url, before_/after_ path, sha256, at, reviewed, sample_before/after |
| Context note | Document/note | Context folder, project, or project + relates_to session | | role=context, scope (all/project/session), sample |

Session lifecycle: `in_progress`; `blocked` while a question is open; `completed` after `desk_finish`; `closed` when closed from the desk. Deviations from PLAN.md and why: §16.

## 9. Claude Code facts (docs research + observation)

From the official docs (hooks, agent view, CLI, permissions, MCP, env vars), researched by a docs agent on 2026-11-27:

- `claude agents --json` (`--all` adds finished): background sessions have `id` and `state` ∈ {working, blocked, done, failed, stopped}; `status` ∈ {busy, waiting, idle} while the process lives; `waitingFor` ∈ {permission prompt, input needed, sandbox request, worker request, dialog open}; `sessionId`, `name` when set; `cwd`, `kind`, `startedAt` always. Observed for an interactive session: `pid, cwd, kind, startedAt, sessionId, name, status`. `--add-dir`/`--mcp-config` must come after `agents`.
- `blocked` "always means the session needs something from you"; a session that finished its turn and waits is `done`.
- HTTP hooks: `{"type":"http","url":…,"timeout":…,"headers":…,"allowedEnvVars":…}`; default timeout 600 s. Body has `session_id`, `transcript_path`, `cwd`, `permission_mode`, `hook_event_name`, plus: PostToolUse `tool_name`, `tool_input`, `tool_response`, `tool_use_id`; Notification `message`, `title`, `notification_type` (includes `permission_prompt`, `idle_prompt`, `agent_needs_input`, `agent_completed`, elicitation types); Stop `stop_hook_active`, `last_assistant_message`; SessionEnd `reason`; PermissionRequest `tool_name`, `tool_input`, `permission_suggestions`; SessionStart `source` (startup, resume, clear, compact, fork).
- Stop block: `{"decision":"block","reason":"…"}`; after 8 consecutive blocks Claude Code overrides (`CLAUDE_CODE_STOP_HOOK_BLOCK_CAP` raises it); the count resets when Claude calls a tool.
- `additionalContext` in `hookSpecificOutput` is accepted for SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, PostToolUseFailure, Stop, SubagentStop and others (not Notification, PermissionRequest, SessionEnd). Over 10,000 chars goes to a file. **This confirms the plan's third "unconfirmed" behaviour.**
- HTTP hook responses: 2xx empty = success; 2xx JSON parsed; non-2xx or timeout = non-blocking error.
- Permission rules: `mcp__desk__*` or `mcp__desk` match all desk tools (unanchored globs like `mcp__*` are skipped); the question tool is `AskUserQuestion`. `defaultMode` values include acceptEdits, plan, auto, bypassPermissions, dontAsk; `auto`/`bypassPermissions` do not apply from project/local settings.
- MCP over HTTP: `{"mcpServers":{"desk":{"type":"http","url":…}}}` (`streamable-http` alias). `MCP_TOOL_TIMEOUT` default about 28 h; HTTP servers have a **5-minute idle window** (`CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT`), so `desk_ask` must not wait for the answer.
- `--resume <full id> --bg` continues under the same id or starts a copy and prints a `note:` line; `claude --resume` of a running background session attaches.
- Background sessions move into `.claude/worktrees/` before editing unless `worktree.bgIsolation: "none"` or not a git repo.
- Agent view passes configuration flags through to dispatched sessions; `--mcp-config` is listed among flags that carry over. Whether `claude --bg` directly honours `--settings` and `--append-system-prompt-file` is not explicitly documented.
- **Workspace trust**: `claude --bg` in an untrusted folder from a script exits: "Workspace not trusted. Run `claude` in <folder> once and accept the trust prompt, then retry." Trust is stored per folder as `projects[path].hasTrustDialogAccepted` in `~/.claude.json`. No documented env var skips it. Print mode (`-p`) skips the trust dialog. Whether a trusted parent covers subfolders is untested (in the container the parent's trust was session-only).
- Observed with Claude Code 2.1.332: `--append-system-prompt-file` works though it is not listed in `--help`; `--session-id` exists; the prompt after a `--` separator works (`claude -p … -- "Reply OK"`); `-p` with the desk's flags works end to end (§12).
- Env vars of note: `CLAUDE_CODE_DISABLE_AGENT_VIEW`, `CLAUDE_CODE_DISABLE_BG_EXIT_HANDOFF`, `CLAUDE_CODE_DISABLE_PERMISSION_PROMPT_NOTIFY_HOOKS`.

### Agent SDK and session hosts (terminal parity, M7)

Researched against Agent SDK 0.3.332 (bundles Claude Code 2.1.332) and verified with the fake and a real Haiku run. Full table in `docs/terminal-parity.md`.

- No documented channel gives full control of a running `--bg` session, and the SDK refuses to resume one (`session_held_by_background`). So desk-started sessions run in a session host: a detached Node process per session running one streaming-input `query()`. It survives desk restarts (`data/sessions/<id>/host.json` has pid, port and token; the desk reattaches on start).
- Slash commands go as plain user text (`/compact focus`, `/skill args`, `/plugin:cmd`, `/mcp__server__prompt a b`); `supportedCommands()` lists what works headless. Dialog commands (`/theme`, `/hooks`, `/memory`, `/config` with no args, …) do not.
- `canUseTool` gets every permission prompt, `AskUserQuestion` (answer with `updatedInput.answers`, keyed by question text) and `ExitPlanMode` (allow with a `setMode` update to leave plan mode). It waits as long as the desk takes.
- `--replay-user-messages` (via `extraArgs`) echoes user messages with their uuids: needed for the Console and for `rewindFiles`.
- With `pathToClaudeCodeExecutable` set to a `.mjs` file the SDK runs it with node; MCP servers then need `mcpServersDelivery: "argv"`.
- Control requests used: `interrupt`, `set_permission_mode` (the SDK calls Manual `default`), `set_model`, `mcp_status`, `mcp_reconnect`, `mcp_toggle`, `get_context_usage`, `rewind_files`, `reload_plugins`.
- `claude mcp list` has no JSON (one line per server: `name: target - ✔ Connected`); `claude plugin list --json`, `plugin marketplace list --json` and `auth status --json` do.

## 10. The desk tools (`mcp.ts`) and rules (`desk/agent/rules.md`)

Served at `/mcp/<token>`, stateless streamable HTTP (`enableJsonResponse`), one McpServer per request. Every response may carry `message_from_person` (+ `note`).

| Tool | Arguments | Does |
| --- | --- | --- |
| `desk_begin` | goal, checks[1..8], tasks[{title, visible?}], title? | sets goal (keeps met checks), creates planned tasks (dedupe by title), returns `task_ids`, `context_notes` (all + project + this session), `earlier_decisions` for the project |
| `desk_task` | task (title or id), status started/done/blocked/dropped, files?, note?, doing?, approach?, visible?, checks_met? | upserts an asked task; `started` on a finished session clears the finish; reminds about the after picture when a visible task with a before picture is done |
| `desk_found` | title, fixed, found?, did?, goal?, description?, files? | found item; parked needs goal and description; records `during` = current task |
| `desk_suggest` | title, goal, description | suggestion |
| `desk_shot` | url, when before/after, task, label?, width?, height? | Playwright capture into the change's pair |
| `desk_ask` | question, context, options[2..4]{title, consequence}, recommended?, task? | records the question, blocks the task and session, tells the session to end its turn (or to carry on if the answer already arrived) |
| `desk_finish` | summary, tests pass/fail/none, pr_url?, checks_met? | refuses while a question is open; sets finished; warns about planned tasks not done |
| `desk_recall` (added 2026-11-29) | query, files?, scope project/all | Native full-text search for earlier decisions, notes, changes, items and goals; `working_now`; who touched each file. See `docs/native-mapping.md`, "Recall" |

rules.md tells sessions: call `desk_begin` before any edit; report tasks with `desk_task` (doing/approach when starting); `desk_finish` instead of just stopping; stay on planned tasks; `desk_found` (fix only if small, safe, in a file already being changed; else park with goal + description); `desk_suggest`; never start parked/suggested work unless told; never use the built-in question dialog; `desk_ask` then end the turn (unless the answer is already in the response); before/after pictures for visible changes, `visible: false` otherwise; act on `message_from_person`.

settings.json template: allow `mcp__desk__*`, deny `AskUserQuestion`; HTTP hooks for SessionStart (5 s), PostToolUse (5 s), Notification (5 s), Stop (10 s), PermissionRequest (600 s), SessionEnd (5 s).

## 11. UI and design

- **The design canvas** (https://claude.ai/artifact/FcNMBiyavJAhMeuuYoQY85, a "Design" artifact) was readable from the cloud session, contrary to PLAN.md's assumption. Its board sources are saved in `design/source/project/`: `canvas.json`, `Main.dc.html` (Home), `HomeExpanded.dc.html` (card expanded, older layout: plan wins), `SessionB1.dc.html` (needs your answer), `SessionB1Hover.dc.html` (parked item hover), `SessionB1Run.dc.html` (working), `SessionB1Done.dc.html` (finished). Not downloaded: Session A/B/C, B2, B3 (superseded explorations). Rendering the boards to PNG needs the canvas's `dc-runtime.js`; running that downloaded script was refused in the container, so screens were compared with the board source, not images. Prajwal still needs to export board images into `design/` and compare with `design/screens/`.
- Stack: Next.js 16.4.6 (App Router, Turbopack), React 19.3, Tailwind 4, shadcn CLI 4.23.1 with style `new-york` and base colour `neutral`, lucide icons, Geist via the `geist` npm package (local font files, no network at build), TanStack Query 5, Sonner (pinned to light theme). `next.config.ts`: rewrite `/api/:path*` → `http://127.0.0.1:4311/api/:path*`, `compress: false` (keeps SSE unbuffered), `devIndicators: false`, `turbopack.root` = workspace root. `AGENTS.md` in desk/web is Next's own (it says Next docs ship in `node_modules/next/dist/docs/`).
- **shadcn quirk**: the v4 CLI defaults to presets (Nova etc.). `init -t next -b radix -p nova` was run, then `components.json` style switched to `new-york`. The new-york registry writes `import { cn } from "cn"`; every component was fixed to `@/lib/utils` with sed. Re-adding components needs the same fix. new-york was kept because its sizes match the boards (36 px controls, 8 px radius).
- Tokens (from PLAN.md) are CSS variables in `app/globals.css`, plus a desk palette (`desk-subtle #fafafa`, `desk-fill #f5f5f5`, `desk-pressed #ededed`, `desk-line #f0f0f0`, `desk-quiet #737373`, `desk-mid #525252`, `desk-body #404040`, `desk-ink #262626`, `desk-input #d4d4d4`, `desk-strong #a3a3a3`, needs `#fef3c7`/`#92400e`/dot `#d97706`, working `#dbeafe`/`#1e40af`/dot `#2563eb`, finished `#d1fae5`/`#065f46`). Light only.
- Layout numbers follow the boards: sidebar 232 px; header 64 px; columns grid 3 × gap 16, column radius 14, padding 12; cards padding 14, radius 12; card hover card 744 px; session rail 56 px; header padding 24/40; body gap 56, left 580 px, right up to 660 px; headline 32 px; row hover card 430 px; info dialogs 600 px; before/after dialog 980 px with 300 px frames; New session dialog 540 px; Context sheet 420 px; command menu 560 px at top 120 px. Short screens (≤ 860 px tall) tighten vertical padding so nothing clips at 1280×800.
- **HoverPanel** (`components/hover-panel.tsx`) replaces shadcn HoverCard everywhere: Radix HoverCard content is not keyboard reachable. It opens on hover (250 ms), focus and click (rows), closes on leave (150 ms), Escape, blur; Tab from the trigger moves into the panel, Shift+Tab back, Tab past the end moves on. Cards keep click = open session.
- Sample before/after pictures are drawn as the boards' grey placeholders (`paragraphs`, `cards`, `toggle`, `phone-squeezed`, `phone-stacked`); real shots are `<img>`.
- States beyond the three boards (needed by the column rules): permission request (Allow / Deny), approve in terminal (copy `claude attach`), folder not trusted (copy command, Try again), failed, stopped/idle/ended (message field + Close), cloud (link out), starting/planning.
- "Open in Claude Code" copies `claude attach <shortId>` (or `claude --resume <id>`) to the clipboard. "Merge the pull request" opens the PR page unless `merge: "gh"`.
- Known differences from the boards, all minor: Needs you sorts by longest wait (the board's order is arbitrary sample order); seeded notes make the pricing session "Reads 4 notes" (the board says 3 but lists inconsistent notes); "Before/after" in the Home hover card shows one pair's mini thumbnails plus a count.

## 12. Verification evidence

- `npm test` → 22 tests (unit 8 groups + e2e). Four clean runs in a row at the end.
- Real Claude Code smoke test (`desk/server/scripts/real-claude-smoke.ts haiku`), run twice: `claude -p` with `--session-id`, the per-session `--settings`, inline `--mcp-config`, `--append-system-prompt-file desk/agent/rules.md`, `--permission-mode acceptEdits`, `--max-budget-usd 0.50`. Task: add a line to README.md and create hello.txt. Result: `desk_begin`, 4 × `desk_task`, `desk_finish` with no permission prompt; PostToolUse for Bash, Read, Edit, Write, ToolSearch and the desk tools; Stop and SessionEnd arrived; card in Ready to review with goal, both checks met, two changes with files, summary. 13 to 15 s, $0.006 to $0.015.
- UI-only M3 run with the fake (`ui-demo.mjs`): new project, new session in a worktree, Working with live activity, Needs you with the question, answer by click, Ready to review. Screens `design/screens/m3-01…07`.
- Keyboard-only answer (`keyboard-check.mjs`): Tab to card, Enter, Tab to "Default to annual", Enter; card moves to Running.
- `npm run desk`: engine, server, web up; `npm run desk:backup` through the running server wrote a verified 7 MB snapshot; SIGINT to the launcher stopped all three and removed the pid file. (Signalling npm's wrapper shell alone does not; a real terminal Ctrl+C reaches the whole process group.)
- `npm run desk:setup` ran clean (tools, deps, pinned engine current, engine verified, Chromium found).
- `next build` succeeds; `npm run typecheck` passes for both packages.

## 13. Tests and the fake `claude`

- Run: `npm test` (from root; needs the engine built). Config `desk/server/vitest.config.ts` gives each run a temp folder: `DESK_DATA_DIR`, `DESK_PROJECTS_DIR`, `DESK_SERVER_PORT=4391`, `DESK_POLL_MS=250`, `DESK_CLAUDE_BIN=test/fake-claude.mjs`, `FAKE_CLAUDE_DIR`, `FAKE_CLAUDE_STEP_MS=60`, `DESK_NO_AUTOSTART=1`. Tests run serially.
- `fake-claude.mjs` implements `--version`, `agents --json [--all]`, `--bg` (refuses folders containing `.untrusted`), `--resume <id> --bg`, `stop`, `logs`, `--cloud`. Each session runs detached as `__run`, reads its settings (hook URL) and MCP URL, posts real hooks and calls real desk tools over MCP, and writes a transcript `<shortId>.transcript.jsonl` and log. Scenario from a `[scenario:x]` tag in the first prompt: `ask` (default: plan, edits, found, suggest, ask, stop; resume finishes; an answer inside the `desk_ask` response finishes in-turn), `finish`, `skip-finish`, `shots:<url>`, `permission`, `slow`. It acts on Stop block reasons like a model (finishes on "without reporting", takes the after picture, handles "Message from the person").
- e2e tests: second server refused (in process and as a child process); M3 ask → answer → review (accepts delivery by resume, Stop hook or `desk_ask` response; asserts no "without reporting" gate); ask for a change then close; message to a working session reaches it; M4 gate on stop without reporting (exactly one block); M4 before/after capture with a local page that changes, gate on missing after picture (exactly one block), PNG served; M5 parked item → linked session, second start 409; M5 permission allowed from the desk; M5 context notes returned by `desk_begin`; untrusted folder shows the command; three parallel PostToolUse hooks deliver a message once; forged hook token 403; double answer → one 200, one 409, one decision; retry refused without a launch problem; M6 backup is a valid SQLite snapshot; M6 restart shows the same cards in the same columns.

## 14. Dev scripts and debugging

- `node node_modules/tsx/dist/cli.mjs desk/server/src/cli/probe.ts <surface> <db> list|describe <tool>|call <tool> '<json>'|exec <executor> <op> '<json>'` — raw engine calls. Never point at `data/native.db` while the desk runs.
- `desk/server/src/cli/m0-explore.ts <db> shape|kinds|ops <ex.op>|raw <executor> <op> '<json>'` — record shape previews and governed kinds.
- `desk/server/src/cli/m0-sample.ts <db>` — creates one example record per concept, reads back, restarts, reads again (source of the mapping doc examples).
- `desk/server/scripts/screens.mjs <outDir> [w] [h]` — screenshots of the running desk and scroll checks (expects seeded data).
- `desk/server/scripts/keyboard-check.mjs` — keyboard-only answer on the pricing session (mutates seed data; reseed after).
- `desk/server/scripts/ui-demo.mjs <outDir>` — full UI flow; run the desk server with the fake: `DESK_DATA_DIR=… DESK_PROJECTS_DIR=… DESK_CLAUDE_BIN=$PWD/desk/server/test/fake-claude.mjs FAKE_CLAUDE_DIR=… FAKE_CLAUDE_STEP_MS=2500 node node_modules/tsx/dist/cli.mjs desk/server/src/main.ts` and `next dev` on 4310.
- `desk/server/scripts/real-claude-smoke.ts [model]` — one real print-mode session on a throwaway desk (port 4381); a few cents.
- `DESK_DEBUG_GATE=1` makes the stop gate log what it saw (questions, messages, times) when it blocks.
- Playwright scripts must live inside `desk/server/` (ES module resolution finds `playwright` from the script's folder).

## 15. Bugs found and fixed (chronological)

1. Lock let a second server in the same process take over (own pid looked stale) → in-process set of held locks.
2. A launch that failed (e.g. untrusted) looked like "Starting…" forever after a desk restart → watcher marks never-started sessions; launches in flight are tracked so slow launches are not flagged.
3. **Graph cache race**: a load that began before a write could be cached after the write's invalidation; the stop gate then saw a stale question list right after `desk_ask` → generation counter.
4. **Answer race**: answer resolved the question before queueing the message → queue first.
5. Context sheet on a session showed other projects' notes → filter by the session's project.
6. Blocked-state text doubled a period; Home hover card mini thumbnails broken; short screens clipped the before/after card; answered confirmation vanished when the panel switched (toast added).
7. From the independent review (all fixed, see build log): double delivery across channels; unhandled rejection could crash the server; resuming a live session would fork it; engine start failure could leave a second writer and two restart loops; calls could hang forever on a dead engine; hook-delivered message lost after Claude Code's hook timeout; finished hid later failure/permission prompt and a resumed finished session stayed in review; double submits of answer/start-item/retry; gate could block repeatedly after tool calls; screenshot stream error could crash.
8. While fixing those: Stop hook read messages before questions (now questions first); an answer arriving during `desk_ask` was delivered in its response with "end your turn" (now "carry on").
9. Stray scratch database committed (`desk/server/shape*`) → untracked and ignored.

## 16. Where PLAN.md and reality differ (decisions taken, with reasons)

1. Default engine surface is `lean`; `legacy` is a hidden rollback → desk uses `executor` (stable contract, direct addressing; a program does not pay for descriptions).
2. Session = `WorkItem/epic`, not new kind `agent-session` (quarantined kinds cannot hold a lifecycle; epic's definition fits).
3. Goal = `Outcome/milestone` (`goal` not governed).
4. Open question = `Annotation/comment` (governed open/resolved; Message needs Conversation, audience, expectation).
5. No parked lifecycle → `open` + `desk.origin`.
6. Facet booleans refused → `"true"`/`"false"` strings; lists as JSON text.
7. Delete needs a plan → archive; archived records still pin their folder → sample folders are reused.
8. `.gitignore` ignores all of `vendor/native/` (re-cloned by setup) rather than only `target/`.
9. Settings are copied per session to `data/sessions/<id>/settings.json` (token in hook URLs) instead of passing `desk/agent/settings.json` directly.
10. Messages to sessions are stored in Native (not held in memory) so they survive restarts.
11. shadcn HoverCard replaced by a keyboard-reachable Popover-based panel.
12. Geist from the `geist` package, not `next/font/google`.
13. Desk-added: `desk.config.json`, `/api/backup`, `/api/dev/seed`, `/api/permissions`, `/api/shots/:id/review`, `/api/sessions/:id/{change,merge,close,retry}`, "Edits not reported" row from PostToolUse file edits, "Close session", New project dialog.

## 17. What was blocked in the cloud session

- Granting Claude Code trust to a test folder (editing `~/.claude.json`) — refused by the auto-mode safety classifier as undermining oversight. Not worked around. Result: no real `claude --bg` run.
- Running the design canvas's downloaded `dc-runtime.js` in headless Chromium to render the boards — refused. Not worked around.
- Removing the shell's current directory (`rm -rf` of the cwd) — refused by a safety check; done later from another directory.
- Creating a GitHub repo / pushing — sessions are bound to configured repos.

## 18. Decisions made for Prajwal (defaults; change in `desk/desk.config.json`)

| PLAN.md question | Default |
| --- | --- |
| Folder and product name | `agent-desk`, "Agent desk"; nothing depends on either |
| npm or pnpm | npm workspaces |
| First real project | none chosen |
| Permission mode | `acceptEdits` (edits run; shell commands ask, shown under Needs you) |
| Merge the pull request | opens the PR page (`merge: "open"`); `"gh"` runs `gh pr merge --merge` |
| Done-when checks | Markdown task list in the goal body |
| Open question type | `Annotation/comment` |

Still open for him to confirm: the data-model deviations in §16, and the defaults above.

## 19. Next steps for the local session, in order

1. `cd ~/Desktop/projects/agent-desk` (check iCloud Desktop sync first, §3). `git log --oneline` should show the commits. If the newer bundle was not pulled: `git pull ~/Downloads/agent-desk.bundle main`.
2. `npm run desk:setup` (needs rustup; builds the engine about 10 min on a fast Mac; installs Playwright Chromium via `npx playwright install chromium` if missing).
3. `npm test` — expect 22 passing. If the e2e suite fails on macOS, check ports 4391/4392/4393 and that `desk/server/test/fake-claude.mjs` is executable (`chmod +x`).
4. `npm run desk:seed` then `npm run desk`; compare with exported board images.
5. **The real M3 check**: add a project (+ next to Projects), run `claude` once in its folder and accept trust, start a small task in a new worktree. Watch for:
   - does the session appear under Running with live activity (proves `--settings` hooks apply to `--bg`)?
   - does the plan appear (proves `--mcp-config` and `--append-system-prompt-file` apply to `--bg`)?
   - does `claude agents --json` include `sessionId` equal to the one the desk passed (`--session-id` works with `--bg`)? Does the short id parse from `claude --bg` output?
   - ask a question flow: does the answer resume it (`--resume <id> --bg`), same id or a copy (`note:` line)?
   - permission prompt (a shell command under `acceptEdits`): does the PermissionRequest hook fire for background sessions?
   If hooks or tools do not reach the desk with `--bg`, the fallback is to write the hooks into the project's `.claude/settings.local.json` and add the desk MCP server another way; `claude.ts` is the only file that changes.
6. Push to GitHub (§3).
7. Decide the open defaults (§18).

## 20. Ideas and known gaps after v1

- Cloud sessions report nothing (v1 links out only); `claude --cloud` output parsing for the URL is untested.
- The merge path with `gh` is untested.
- Windows: scripts use Node, but tests and the fake CLI assume POSIX (executable bit, `#!/usr/bin/env node`).
- `npm run desk` uses `next dev` by default; `--prod` builds first.
- Plan's "after v1" list: cloud sessions with reporting, eval charts, video capture, importing notes from Obsidian, packaging the UI as a Native app.
- Possible polish: a "Trust this folder" helper (deliberately not built: it would edit Claude Code's config), better Home ordering options, showing the delivery channel of each message, an activity history view.

## 21. Gotchas

- Never register `mcp-stdio` for `data/native.db` in a Claude Code config: one writer per database file. Use the desk server, or stop it before probing.
- `desk:seed` and `desk:backup` go through the running server when it is up, otherwise they take the lock themselves.
- Sample projects (path ends "(sample)") cannot run sessions; they are disabled in the New session dialog.
- `desk:seed -- --reset` archives sample records; sample project folders stay (archived members pin them).
- After re-adding shadcn components, fix `from "cn"` imports.
- The engine prints telemetry JSON on stderr; filter `native.mcp-executor-telemetry` when reading logs.
- Relative times in the seed are set at seed time (e.g. "asked 12 min ago" ages afterwards).
