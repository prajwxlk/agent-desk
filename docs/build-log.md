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
- **Workspace trust.** `claude --bg` in a folder Claude Code has not trusted exits with "Workspace not trusted. Run `claude` in <folder> once and accept the trust prompt". Trust is per folder and is not inherited from a parent. The desk detects this and shows you the one-time command; it does not edit Claude Code's own config.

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
