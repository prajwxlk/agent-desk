# Build log

One section per milestone: what was built, the check that proves it, and anything that needs a decision.

## M0 Workspace and engine

**Environment checked.** Linux x86_64 cloud container, Node 22.23, git 2.43, Rust 1.98.0 (installed by rustup from the engine's `rust-toolchain.toml`; 1.97 was the default), Claude Code 2.1.332. `claude agents --json` works.

**What the public Native snapshot can and cannot run.** It runs the local SQLite node and its MCP server over stdio (`mcp-stdio`), with the full tool registry: records, links, facets, vocabularies, SQL reads, search, attachments, export. It does not include the hosted HTTP gateway, accounts and auth, hosted backup, or the browser Workbench. Only a local process can talk to it, which is exactly what the desk server is.

**Engine built.**

| | |
| --- | --- |
| Commit | `c4edccfba9c93deebf417b20e0db4a409cb1a828` (main, 2026-11-18), pinned in `desk/engine.json` |
| Build | `cargo build --locked --bin mcp-stdio`, 9 min 21 s on 4 cores, debug profile |
| Binary | `vendor/native/target/debug/mcp-stdio` (about 1 GB, debug build) |
| Database | `data/native.db`, plus the engine's `native.db.write-plans.sqlite3` sidecar |

**Checks.** `npm run desk:setup` runs `desk/server/src/cli/verify-engine.ts`:

```text
  ok engine_info: native-ce 0.0.0 (schema 94, surface executor)
  ok created test record eb92ca5 (Agent desk setup check)
  ok test record still readable after a restart: /home/user/agent-desk/data/native.db
```

The SELF_HOSTING two-request probe also returns `structuredContent.engine = "native-ce"`.

**Tool surface: `executor`.** The engine has three surfaces, not two:

| Surface | What it is | Tools | Description bytes |
| --- | --- | --- | --- |
| `lean` | The actual default. A few executors advertised directly, everything else through `call_executor`. Built for model clients that pay for tool descriptions. | 10 | 22,873 |
| `executor` | The full executor catalogue: every executor addressed directly with `{operation, arguments, run_key}`. Same dispatch, plans and authorization as lean. | 29 | 70,010 |
| `legacy` | The old 88-tool direct registry. The source calls it a "hidden emergency rollback". | 88 | 232,753 |

The desk server uses `executor`: it is the stable contract (`legacy` is a rollback path the engine may drop), a program does not pay for descriptions so `lean`'s indirection buys nothing, and each call names its executor and operation explicitly. The surface is set in `desk/engine.json`.

**Data model.** `docs/native-mapping.md`, with a real example record per concept, read back after a restart.

**Where the engine's docs or behaviour contradict PLAN.md**

1. The default surface is `lean`, not `executor`, and `legacy` is described as a hidden emergency rollback, not an equal alternative.
2. `WorkItem/agent-session` cannot hold a lifecycle (a kind the engine does not govern is quarantined). Sessions are `WorkItem/epic`, whose governed definition fits.
3. `Outcome/goal` is not governed; `Outcome/milestone` is, and fits.
4. Neither `Message/question` nor `Annotation/question` is governed. Questions are `Annotation/comment` roots, which have exactly the open/resolved lifecycle the desk needs.
5. There is no "parked" lifecycle value. Governed values: `open`, `in_progress`, `blocked`, `completed`, `closed`.
6. Facets cannot hold booleans; `delete_record` needs a prepared plan, so the desk archives instead.
7. `.gitignore`: the plan ignores `vendor/native/target/`; I ignore all of `vendor/native/`, because `desk:setup` re-clones it at the pinned commit and committing a 107 MB nested repo would make it an embedded repository.

## Claude Code facts the desk relies on

From the official docs (hooks, agent view, CLI, permissions, MCP), fetched 2026-11-27, and from running Claude Code 2.1.332 here.

- `claude agents --json` (add `--all` for finished ones): `id` and `state` for background sessions; `state` is one of `working`, `blocked`, `done`, `failed`, `stopped`. `status` (`busy`, `waiting`, `idle`) while the process lives, and `waitingFor` (`permission prompt`, `input needed`, …) when waiting. Seen here for this session: `pid, cwd, kind, startedAt, sessionId, name, status`.
- HTTP hooks: `{"type":"http","url":…,"timeout":…}`; the body carries `session_id`, `cwd`, `hook_event_name`, `transcript_path`, `permission_mode`, and per event `tool_name`/`tool_input`/`tool_response` (PostToolUse), `notification_type`/`message` (Notification: includes `permission_prompt`, `idle_prompt`, `agent_needs_input`, `agent_completed`), `stop_hook_active`/`last_assistant_message` (Stop), `reason` (SessionEnd).
- Stop block: `{"decision":"block","reason":"…"}`. After 8 blocks in a row Claude Code overrides the next one.
- PermissionRequest reply: `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}` or `"deny"` with a `message`. HTTP hooks default to a 600 s timeout.
- **`PostToolUse` (and Stop, UserPromptSubmit, SessionStart) can return `hookSpecificOutput.additionalContext`.** That is a documented way to hand a message to a working session at its next tool call. The plan listed this as unconfirmed; it is confirmed.
- Permission rules: `mcp__desk__*` (or `mcp__desk`) allows every desk tool; the question dialog tool is `AskUserQuestion`.
- MCP over HTTP: `{"mcpServers":{"desk":{"type":"http","url":…}}}`. Network MCP servers have a 5-minute *idle* window (`CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT`), so `desk_ask` still must not wait for the answer.
- `--resume <id> --bg` either continues the session under the same id or starts a copy and prints a `note:` line. The desk resumes only when the CLI reports the session not working.
- **Workspace trust.** `claude --bg` in a folder Claude Code has not trusted exits with "Workspace not trusted. Run `claude` in <folder> once and accept the trust prompt". Trust is stored per folder (`projects[path].hasTrustDialogAccepted` in `~/.claude.json`); here, a new folder under a trusted one was not trusted, but that parent's trust was session-only, so whether a trusted parent covers its subfolders on your machine is untested. The desk detects this and shows you the one-time command; it does not edit Claude Code's own config.

## M1 Desk server and seed data

**Built.** `desk/server`: `engine.ts` (the single engine process, a one-at-a-time call queue, restart with backoff, one `run_key` per process), `native/repo.ts` (the whole mapping; reads the desk graph with three keyset-paged `query_sql` calls and keeps it in memory, since the desk is the only writer), `state.ts` (live Claude Code state, never stored, combined with Native into cards and pages), `api.ts` (REST + `/api/stream`), `lock.ts` (pid file), `seed.ts`, and `npm run desk:seed`. The same commit also has the M3–M5 modules (`claude.ts`, `mcp.ts`, `hooks.ts`, `watcher.ts`, `shots.ts`, `permissions.ts`, `actions.ts`); their checks are recorded under those milestones.

**Seed.** `npm run desk:seed` writes the six sessions from the Home board into Native. "Rebuild the pricing page" carries all of design B1: goal with four checks, four planned changes, one found-and-fixed item, one parked item, two suggestions, the open question with three options, two before/after pairs, four context notes. `--pricing working|finished` writes it in the other two states; `--reset` archives the old samples. If the desk server is running, the seed goes through it, so there is still one writer.

**Checks.**

- `GET /api/sessions/:id` for the seeded session returns the card, goal and checks, question and options, changes, found, suggested, before/after pairs, notes and the next-needs-you list, all read back from Native.
- A second desk server refuses: `Another desk server (pid 15078) already owns this database. Stop it first; the engine allows only one writer per database file.`
- `POST /api/sessions/:id/answer` writes a `Resolution/decision`, resolves the question comment and moves the card; `/api/stream` sends `sessions` and `session` events.
- A POST carrying `Origin: https://evil.example` is refused; the server binds to 127.0.0.1.

**Found on the way.** Native counts archived records as live members of their folder, so a folder that ever held records can never be archived (deleting needs a prepared plan). The seed's `--reset` archives sample records but keeps the sample project folders and reuses them.

## M2 UI on seeded data

**Built.** `desk/web`: Next.js 16.4 (App Router, Turbopack), shadcn/ui style `new-york` with base colour `neutral`, lucide icons, Geist (from the `geist` package, so no network is needed at build time), TanStack Query, one `EventSource` on `/api/stream`. Light theme only; the tokens in PLAN.md are the CSS variables in `app/globals.css`. Two routes: `/` (Home) and `/s/[id]` (session page).

- Home: 232 px sidebar (Sessions, Context, project filter with counts, + for a new project), header with the Ctrl K command button and the one filled button, three columns with state-coloured count badges, cards with place and age, title, one state line, 4 px progress bar and meta line.
- Card hover card (744 px, from the "card expanded" board but with the plan's content): question with options and a custom answer on the left (answering works there), goal, now, changes, before/after thumbnails, suggestions and notes on the right.
- Session page B1: 56 px rail, breadcrumb, 22 px title, goal line with "N of M checks met" and "Reads N notes", next-needs-you, Stop (only while working), Open in Claude Code (copies the `claude attach` command). Left column in all three states from the boards, plus the states the plan's column rules need: permission request (Allow / Deny), approve in the terminal, folder not trusted (copy the command, Try again), failed, stopped, cloud.
- Right column: Changes with status dots, Found along the way, Suggested next (hover card with Start here, Start in new worktree, Start in cloud; a fixed item shows what was found and done with "See this change"), Before and after card with the dashed frame for a missing after, and the dialog with a tab per change.
- Dialogs and sheets: New session, New project (start fresh, clone, link a folder), Command menu, Context sheet, Goal, Changes, Before and after. Toasts with Sonner.

**One deliberate deviation.** shadcn's HoverCard content cannot be reached with the keyboard (Radix renders it outside the tab order). `components/hover-panel.tsx` builds the same thing on Radix Popover: it opens on hover, focus and click, Tab moves into it, Shift+Tab back out, Escape closes it. That is what makes the check below pass.

**Checks.**

- No page scroll at 1440 by 900 or at 1280 by 800, on Home and the session page in every state (`desk/server/scripts/screens.mjs` measures it).
- Keyboard only (`desk/server/scripts/keyboard-check.mjs`): Tab to the "Rebuild the pricing page" card opens its hover card, Tab moves into it, Enter opens the session, Tab to "Default to annual", Enter answers; the card moves to Running.
- Screens are in `design/screens/` for comparing with the boards. Board sources are in `design/source/`.

**For you to check.** I compared the screens with the board sources, not with rendered board images: rendering the boards needs the design canvas's runtime, and running that downloaded script was blocked here. Please export the boards as images into `design/` as the plan says, and compare them with `design/screens/`.

## M3 Real sessions

**Built.** `claude.ts` (the only module that runs the CLI: `--bg`, `--resume <id> --bg`, `stop`, `logs`, `agents --json --all`, `--cloud`), `mcp.ts` (the seven desk tools over streamable HTTP, stateless, one address per session), `hooks.ts`, `watcher.ts` (polls `claude agents --json --all` every 2 s), `actions.ts`, `desk/agent/rules.md`, `desk/agent/settings.json`.

How a session is wired. The desk chooses the Claude session id up front and passes `--session-id`, so hooks and the record agree from the first event. Each session gets a token derived from a local secret (`data/desk-secret`); its hook URLs are `/hooks/<token>` and its MCP address `/mcp/<token>`. That is how "hooks and desk tools accept calls only for sessions the desk server started" is enforced, and it keeps working if `--resume` continues the session under a new id. The desk writes `data/sessions/<id>/settings.json` from `desk/agent/settings.json` with that address filled in (and `worktree.bgIsolation: "none"` for *Here*), and launches with `--settings <that file> --mcp-config <inline JSON> --append-system-prompt-file desk/agent/rules.md --permission-mode <desk.config.json>`.

Messages to a working session are kept in Native until delivered, then delivered at the first chance: in the next desk tool response, as `additionalContext` on the next `PostToolUse` hook (now confirmed in the docs), by blocking the next Stop with the message as the reason, or with `claude --resume <id> --bg` once the CLI says the session is not working.

**Checks.**

| Check | Result |
| --- | --- |
| Start a session from the UI; Running with a live activity line; a question under Needs you; continues after the answer; Ready to review; no terminal | **Passes with the fake `claude`**, through the UI only (`desk/server/scripts/ui-demo.mjs`; screenshots `design/screens/m3-*.png`) and in `npm test`. |
| The same with real Claude Code in the background | **Not run.** `claude --bg` here exits with "Workspace not trusted", and granting trust (editing `~/.claude.json`) was refused as a safety measure. Needs your machine. |
| Real Claude Code reports through the desk wiring | **Passes.** `real-claude-smoke.ts`: Haiku in print mode with exactly the desk's `--settings`, `--mcp-config` and `--append-system-prompt-file`. It called `desk_begin`, 4 × `desk_task`, `desk_finish` with no permission prompt; `PostToolUse` arrived for Bash, Read, Edit, Write and the desk tools; Stop and SessionEnd arrived; the card ended in Ready to review with goal, checks met, two changes with files and a summary. 15 s, $0.015. |

**The three behaviours PLAN.md marked unconfirmed.**

1. `--settings`, `--mcp-config`, `--append-system-prompt-file` with `--bg`: the docs say agent view passes every configuration flag through to dispatched sessions, and the CLI reference lists `--mcp-config` among flags that carry over. The flags themselves work (smoke test). **Untested with `--bg`.** If they do not apply, the fallback is to write the hooks into the project's `.claude/settings.local.json`.
2. `--resume <id> --bg` on a session that is still working: the docs say it continues under the same id or starts a copy and prints a `note:` line. The desk never resumes a working session (it queues instead), and follows a copy's new id from the `note:` line or the next `SessionStart` hook. **Untested.**
3. A hook handing a message to a working session: **confirmed in the docs** (`additionalContext` on `PostToolUse`), and used.

## M4 Before and after

**Built.** `desk_shot` captures with Playwright (1280 by 800, or 390 wide for phone layouts) into `data/shots/<sha256>.png`, recorded as a `Document/before-after` pair under its change. The stop gate blocks once when a visible task is done without an after picture, or when the session stops without `desk_finish` or a question. A task reported with `visible: false` is exempt.

**Checks (in `npm test`).** A session that changes a page ends with a captured pair whose before and after differ; the image is served as PNG. A session that marks a visible task done with no after picture is sent back exactly once, takes the picture, and finishes. A session that stops without reporting is sent back exactly once.

## M5 Start from items, permissions, context

**Built.** *Start here* queues the item for the same session as its next task; *Start in new worktree* starts a new session linked to the item (`derived_from`); *Start in cloud* launches a cloud session. Permission requests: the `PermissionRequest` hook waits (up to 590 s) for Allow or Deny under Needs you, then falls back to Claude Code's own prompt. Context notes: for everyone, one project, or one session; `desk_begin` returns them with the project's earlier decisions.

**Checks (in `npm test`).** A parked item starts a linked session in a new worktree and cannot be started twice. A shell command is allowed from the desk and the session carries on. A note added on the desk (everyone and project) is returned by the next `desk_begin`.

## M6 Hardening

**Built.** Recovery after a restart (state comes back from Native and `claude agents --json`; a session that never started is marked so, with Try again), `npm run desk:backup` (verified `export_snapshot` plus screenshots), the README, unit tests and end-to-end tests against the fake `claude`.

**Checks.** `npm test`: 20 tests pass (19 passed three runs in a row before the last one was added). Killing the desk server mid-session and restarting shows the same sessions in the same columns. `npm run desk:backup` wrote and verified a 7 MB snapshot. `npm run desk` starts everything and Ctrl+C stops all three and removes the lock. `npm run desk:setup` runs clean.

**Bugs the tests caught.** The desk graph cache could keep a load that began before a write, so the stop gate read a stale question list and sent a session back right after it asked something. Answering resolved the question before queueing the answer for the session, which left a window where the stop gate saw neither. Both fixed.

## Decisions I made for you (change them in `desk/desk.config.json` or tell me)

| PLAN.md question | What I did |
| --- | --- |
| Folder location and product name | `agent-desk/`, "Agent desk", unchanged. Nothing in the code depends on either. |
| npm or pnpm | npm (workspaces), since the plan's commands are `npm run desk*`. |
| First real project | None chosen. Tests and demos used throwaway folders. |
| Permission mode | `acceptEdits`: edits run, shell commands ask and show under Needs you. |
| Does "Merge the pull request" merge? | No, by default it opens the PR page (`merge: "open"`); `merge: "gh"` runs `gh pr merge`. |
| Done-when checks | A Markdown task list in the goal's body. |
| Open question as Message or Annotation | `Annotation/comment` (see the mapping doc). |

## Independent review and fixes

After M6 a separate reviewer read the server cold and reported ten issues; all were real and are fixed, and the tests now cover the races:

1. **A message could be delivered twice** (parallel PostToolUse hooks, or a hook and a resume at once). Messages are now claimed in memory with no await between read and claim, and a hook's claim is confirmed only when its response is actually sent. Test: three hooks at once, one gets the message.
2. **An engine error in a background delivery could crash the server.** `deliverPending` never throws, and unhandled rejections are logged instead of exiting.
3. **A message could resume a session that was still alive**, forking it. The desk resumes only when Claude Code says the turn is over (`done`, `stopped`, `failed`, or the session ended). The watcher retries delivery when it first sees a finished turn (also after a desk restart) and retries failed resumes every 20 s.
4. **A failed engine start could leave a second writer running.** The client is adopted only after `bootstrap` succeeds, a failed start is closed, and one restart loop runs at a time.
5. **Calls could wait forever while the engine was down.** They now fail after 20 s.
6. **A slow hook could mark a message delivered after Claude Code had given up on it.** Hooks stop handing over messages near their timeout, and release them if the connection closed.
7. **A finished session hid a later failure or permission prompt**, and a message that restarted a finished session left it under Ready to review. Both fixed.
8. **Double submits** of an answer, a start-item or a retry are refused with 409. Test: two answers at once record one decision.
9. **The stop gate could block more than once per stop.** It now counts per stop, not per tool call.
10. **An unreadable screenshot file could crash the server.** Stream errors end the response.

Two more races turned up while fixing these, both from answering at the exact moment a session ends its turn. The Stop hook now reads questions before messages (the opposite order to the answer's writes). And when the answer arrives while `desk_ask` is still being written, the answer comes back in that response, and the response now says "carry on" instead of "end your turn". `rules.md` says the same.

`npm test`: 22 tests, four clean runs in a row. The real Claude Code smoke test still passes ($0.006).

## 2026-11-29 Recall: sessions ask Native about earlier and parallel work

**Why.** `desk_begin` hands a session one fixed dump (context notes and every decision in the project), and after that it cannot ask anything. Now it can, whenever it needs to, and the matching is done by Native's full-text search rather than by the desk.

**Built.** A `desk_recall` tool (plain-words `query`, optional `files`, `scope` project or all). It returns up to 8 `matches` (decisions, context notes, changes, parked, found and suggested items, session goals; each with kind, title, session, a 240-character excerpt, when and status), `working_now` (other sessions of the project still at work: title, goal, current task, its `doing` line, files so far; room for `holding`, which the file-claims work will fill in), and, for each file named, which sessions and tasks touched it and when. `desk_begin` returns `working_now` too. `rules.md` has a "Looking things up" section; the activity line says "Looked up earlier work". Native calls are in the `--- recall ---` block of `repo.ts`; shaping is in `src/recall.ts`. How it uses Native: `docs/native-mapping.md`, "Recall".

**Found while probing the engine.** `records_read.search` ANDs every word, so a question in plain words matches nothing until the small words are dropped; the desk searches all the words, then each word on its own when that finds too little. Native indexes names and bodies only: a task's note, `doing`, `approach` and files (facets) and an item's goal (`summary`) are not searchable. The FTS tables are not reachable through `query_sql`. A search takes 2 to 3 ms.

**Checks (in `npm test`).** Unit tests for the shaping (search words, excerpts, ranking, each kind of match, working now, file history, the activity label). End to end: an earlier session's question is answered on the desk; a later session (`[scenario:recall:README tone]` in the fake `claude`) gets that decision back first from `desk_recall`, with the answer and its context; a session still working in the same project shows in `working_now` from both `desk_recall` and `desk_begin`, the closed session does not; README.md's history names the earlier task. The reply stays under 3 KB. `npm test`: 39 tests pass.

## 2026-11-29 File claims through Native

**Why.** Two sessions editing one file at once is the worst part of running many of them. Native has a claim protocol (`start_work`) that a plain database does not: one conditional write, a second claimant refused rather than queued, and a same-account takeover. The desk now uses it for files.

**Built.**

- Each file a session edits gets one record in its project folder (`Document/note`, `desk.role = file`, `desk.path` = path from the top of the repository), so the same file in two worktrees is one claim. Files outside the project's repository are never claimed. See `docs/native-mapping.md`, "File".
- Each session gets its own Native run, minted the first time it edits (`coordination_write.set_intent` under `run_key: "new:<desk agent key>"`, intent "Agent desk session … claims each file before it edits it"), kept as `desk.run_key` on the session record. `engine.ts` can now send a run key per call.
- PreToolUse for Edit, Write, MultiEdit and NotebookEdit claims the file under the session's run (`coordination_write.start_work.claim`). If another run holds it, Native refuses; the hook denies the edit with a plain reason (who is editing it, on which task, do other tasks first, no shell workarounds, you will be told, `desk_ask` if stuck). A slow or failing engine fails open after 2.5 s.
- Release (`start_work.release` under the holder's run) on `desk_finish`, the desk's Stop and Close, a merge, the SessionEnd hook, the watcher seeing the session stopped or failed, and at desk start for sessions that are finished, closed, stopped, merged or ended. Then every session that was refused the file is sent "<path> is free now. You can edit it." through the usual message delivery.
- Clash state is live only (`LiveStore`). Home shows one quiet line on the waiting card; the session page lists the files it holds and, for a clash, **Let it edit**: release with `expected_holder_run_key` = the holder's run, then claim under the waiting session's run.
- Fake `claude` scenario `edit:<path>`; e2e tests for refusal, release and "free now", Let it edit, and release at restart; unit tests for path keys.

**Verified on a scratch database first.** Two runs of one account: the second claim is refused (`already claimed by run <key> (holder_tier=another_run_of_this_agent)`); the holder claiming again returns `changed: false`; a non-holder release without `expected_holder_run_key` is refused; with it, the takeover works; a stale expectation is refused ("claim holder changed"). The stdio caller is not trusted-local, so these rules hold for the desk.

**Engine facts learned.**

- Claims are not visible in the logical `records` relation, and `agent_activity_claims` / `agent_activity` return no rows for the stdio caller (it is not admitted as an activity reader). Who holds what is read with `records_read.query_record` and `include_coordination: true` (each record's `work_state.target.run_key`, 50 a page) or `coordination_read.start_work.preview`.
- Every claim and release appends one `record.updated` event under the acting run, so the history is plain SQL over `content_events` (query in the mapping doc).
- `set_intent` with `new:<agent_key>` mints a fresh run of that agent and returns it in `run_context.run_key`; `run_intents` lists the sessions' intents.

**Checks.** `npm test`: 41 tests pass (17 unit, 24 end to end). `npm run typecheck` passes. The two-session clash and Let it edit were also checked in the browser against a throwaway desk with the fake `claude`.

**Not verified.** With real Claude Code: that a PreToolUse `deny` reaches a `--bg` session the same way, and how a real model behaves after a refusal and after "free now".

## 2026-11-29 Recall and claims together

Recall's `working_now` now fills `holding` from Native's claims, and `desk_recall` returns `being_edited` for asked-about files another session holds. The fake `edit:` scenario calls `desk_recall` after a refused edit, as `rules.md` says, and also hears "free now" when it rides back on a desk tool response instead of a hook. End to end: the refused session's lookup names the holding session and lists the file under its `holding`. `npm test` and `npm run typecheck` pass.

## 2026-11-29 Claims no longer deadlock

**Why.** `bench/edits` (branch `benchmarks`) started three real sessions in one folder, each changing both `pricing.js` and `README.md`. All 3 desk runs deadlocked. A claim was only given back when its session finished. A session refused one file followed "do your other tasks first" and claimed the other file, so two sessions each held the file the other needed. Nothing noticed, and claims never expire. In one run a finished session gave back both files at once, both waiters were told "free now", each took one file, and they deadlocked again.

**Built** (`claims.ts`; Native calls unchanged, see `docs/native-mapping.md`, "File"):

- **Release per task.** Each claim notes the session's task in progress when it is made (kept in the desk's memory, not in Native). `desk_task` with `done` or `dropped` gives back the files claimed under that task and any claim with no task. After a desk restart, existing claims count as "no task". Finishing, Stop, Close, a merge and SessionEnd still give back everything.
- **One file, one waiter.** A file given back goes straight to the live session that has waited longest for it, claimed under its run: "<path> is free now and is yours: you can edit it." The other waiters keep waiting, now for the new holder. Sessions that are done, stopped or ended are skipped. This replaces telling every waiter at once.
- **Wait cycles are broken.** After each refused edit, and after each handover, the desk follows the waits (who holds the file, what that holder waits for, and so on; `findWaitCycle`). If they come back, it hands the file of the longest wait in the circle from its holder to its waiter (the same-account takeover Let it edit uses). It tells the previous holder the file "was handed to" that session and that it will be told when it is free again, and records that it now waits for it.
- **Words.** The refusal reason and `rules.md` now say: finish the task you are on and report it done with `desk_task`, because a task reported done gives back the files it used.

**Checks.** New fake `claude` scenarios `tasks:<a>,<b>` (one task per file; a refused task is put aside while the others go on) and `one-task:<a>,<b>` (one task edits both files in that order). End to end: two `tasks:pricing.js,README.md` sessions both finish with all four edits made; two `one-task` sessions in opposite orders both finish, and the desk breaks their cycle. Run against the old `claims.ts`, the first deadlocks (timed out after 90 s) and the second never breaks the cycle. Unit tests for `findWaitCycle` and `longestWait`. The existing claims tests now expect the file handed to the waiter. `npm test`: 66 tests pass (30 unit, 36 end to end). `npm run typecheck` passes.

**Benchmark rerun** (native runs 1, 3 and 5 of `bench/edits`, 9 real sessions, desk at `684e46a`): all 3 runs finished in 81 to 105 s with all three features in both files, against 3 deadlocks at the 15-minute limit before. Details in `bench/edits/README.md` on the benchmarks branch.

**Fix after the rerun.** In that commit, editing a file the session already held moved its claim to the task in progress at that edit. The rerun showed why that is wrong: in runs 3 and 5 a session was handed `pricing.js`, edited it while its README task was under way, and reported its pricing task done, but the file stayed held under the README task. Both wait cycles in the rerun came from that, where a plain handover would have done. Now a claim keeps the task it was made for (for a handed-over file, the task the session was on when it was refused); a claim with no task takes one at the next edit. The fake `tasks:` scenario now makes a handed-over change on the spot, as those sessions did, and the end-to-end test checks the file goes back when its own task is reported done (it fails on `684e46a`). Not rerun with real sessions.
