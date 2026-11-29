# Agent desk: build plan for Claude Code

Nov 28, 2026 · @Prajwal

## What we are building

A local web app, working name **Agent desk**, that shows every Claude Code session you are running, what each one needs from you, and proof of what it changed. Claude Code runs the sessions, the open-source Native engine is the memory, and a Next.js app is the screen.

The design is settled: Home with session cards, and the session page from design B1 in its three states. Build to that design; do not redesign it.

**In v1**

- One command starts the whole thing and opens the browser.
- A workspace folder that holds the engine, the database, the app and a `projects/` folder for real work.
- Home: session cards in three columns (Needs you, Running, Ready to review), with a hover card that mirrors the session page.
- Session page: goal under the title; on the left a question, a live status, or a merge decision; on the right the change log, items found along the way, suggested next, and before/after previews.
- Start a session from the UI, answer its questions, send it a message, stop it.
- Start a parked or suggested item from its hover card: here or in a new worktree.
- Before and after screenshots captured per change and shown in a dialog.
- Context notes that every session reads.

**Not in v1**

- Cloud sessions with full reporting. A cloud session cannot reach a server on your machine, so v1 only launches it and links out.
- Eval charts and video capture.
- Teams, sign-in, or hosted Native.
- Running as an app inside Native. The split below keeps that door open.

**Rule for the whole build:** anything that must outlive a session goes into Native. Anything live and short-lived, such as session state and the activity line, comes straight from Claude Code and is never stored.

## Architecture

&#91;embedded content: architecture · 4 parts, the desk server in the middle\]

Sessions never talk to Native directly, and the UI never talks to Claude Code or Native directly. Everything goes through the desk server, because the engine allows only one writer per database file.

| Part | Owns | Talks to |
| --- | --- | --- |
| Web UI (`desk/web`) | Screens only. No business logic, no file or CLI access. | The desk server: REST for reads and actions, server-sent events for live updates |
| Desk server (`desk/server`, Node + TypeScript) | The single Native process, the desk tools, the hook receiver, the session watcher, the screenshot store | Native over MCP stdio; Claude Code through its CLI; the UI over HTTP |
| Claude Code | Running sessions, worktrees, permissions, transcripts | The desk server: calls desk tools over MCP and posts hooks over HTTP |
| Native engine (`vendor/native`) | Durable records: projects, sessions, goals, changes, decisions, notes | Only the desk server |

**Why a separate server and not Next.js API routes.** The Next.js dev server reloads modules, which could start a second engine process against the same database. One long-lived Node process cannot.

**Why this can become a Native app later.** The UI depends only on the desk server's API, and every durable fact already lives in Native records. Moving in means swapping the UI's host, not its data.

## Workspace folder and the one command

Everything lives in one new folder, default `~/agent-desk`. `npm run desk` starts it all.

```text
agent-desk/
  package.json          scripts: desk, desk:setup, desk:seed, desk:backup
  README.md             how to start, where things live
  PLAN.md               this plan
  CLAUDE.md             for sessions that work on the desk itself
  .gitignore            data/, vendor/native/target/, node_modules/, projects/
  vendor/native/        clone of github.com/withnative/native at a pinned commit
  data/
    native.db           the Native database, kept outside the clone
    shots/              before and after screenshots
    backups/            snapshots made with export_snapshot
  desk/
    server/             desk server (Node + TypeScript)
    web/                Next.js + shadcn app
    agent/
      rules.md          reporting rules appended to every session
      settings.json     hooks and permissions passed to every session
  design/               exported boards from the design canvas
  docs/
    native-mapping.md   written in M0: record type and kind per concept
  projects/             one folder per project, each its own git repo
```

**`npm run desk:setup`** (first run only)

1. Check the tools: git, Node 20 or later, the Rust toolchain pinned in the engine's `rust-toolchain.toml` (1.98.0), and a current Claude Code. Run `claude agents --json` to confirm background sessions are available.
2. Clone the engine into `vendor/native`, record the commit, and run `cargo build --locked --bin mcp-stdio`.
3. Create `data/native.db` by launching the binary with that absolute path.
4. Verify as the engine's `SELF_HOSTING.md` says: `engine_info` returns `native-ce`, and a test record is still readable after a restart.

**`npm run desk`** (every day)

1. Build the engine only if the binary is missing or the pinned commit changed.
2. Start the desk server on `127.0.0.1:4311`. It starts the engine. A pid file in `data/` stops a second desk server from opening the same database.
3. Start the web app on `127.0.0.1:4310` and open the browser.
4. Ctrl+C stops all three cleanly.

**Projects.** "New project" in the UI creates `projects/<name>` as a fresh git repo, clones a URL into it, or links an existing folder elsewhere on disk. Each project also gets a folder record in Native.

**Sessions are wired by flags, not by files in the project.** The desk server starts every session with `--settings desk/agent/settings.json`, an inline `--mcp-config` for the desk tools, and `--append-system-prompt-file desk/agent/rules.md`. Project repos stay clean, and the same wiring works for a project anywhere on disk.

Write the scripts in Node, not bash, so they run on macOS, Linux and Windows.

## Data model in Native

Every durable thing on the page is a Native record. The types below are a proposal to confirm in M0, not a decision.

Native has a closed set of eleven record types (`Document`, `Program`, `WorkItem`, `Outcome`, `Entity`, `Collection`, `Resolution`, `Conversation`, `Message`, `Annotation`, `Configuration`) and an open `kind` under each. Do not invent a type. Use a governed kind where one fits and an honest new kind where none does.

| On the page | Proposed type and kind | Holds | Notes |
| --- | --- | --- | --- |
| Project | `Collection`, kind `folder` | Name, path on disk | Everything in the project is placed inside it |
| Session | `WorkItem`, new kind `agent-session` | Title, Claude session id, short id, working folder, where it runs (here, worktree, cloud) | One per Claude Code session the desk starts |
| Goal | `Outcome`, kind `goal` | One sentence, plus the done-when checks | Linked from the session |
| Change | `WorkItem`, kind `task` | Title, status, files touched, and an origin: asked, found or suggested | The change log, found items and suggestions are one list filtered by origin |
| Parked or suggested item | Same as Change, not started | Goal and description for the hover card | Starting it creates a new session linked back to it |
| Open question | Decide in M0: a `Message` to you, or an `Annotation` on the session | Question, context, options with consequences, the recommended option | Must be queryable as "unanswered" |
| Your answer | `Resolution`, kind `decision` | The chosen option or your own text | Linked to the question and the change it unblocks, so later sessions find it |
| Before and after | Image files in `data/shots/`, plus a small record naming them | Change, label, two paths, hashes, capture time | `attach_from_url` only fetches public addresses, so local images cannot be attached directly |
| Context note | `Document`, kind `note` | Title, body, scope: everything, one project, or one session | Returned to a session when it begins |
| Activity line, session state | Not stored |  | Live from Claude Code only |

**M0 tasks for this section**

1. Read the engine's own guides in `vendor/native/src/mcp/guides/`: `record-types.md`, `lifecycle.md`, `links.md`, `coordination.md`, `attachment.md`, `query-sql.md`.
2. Call `preview_record_shape` for each row above before committing to a type and kind. Call `describe_schema` to see what lifecycle states exist, and pick the ones that mean not started, in progress, done and parked.
3. Decide how the done-when checks are stored: task items in the goal's body, or child records.
4. Write the final mapping, with one example record per row, to `docs/native-mapping.md`.

**One module owns the mapping.** All reads and writes go through `desk/server/src/native/repo.ts`, with typed functions such as `listSessionCards()` and `getSessionPage(id)`. Nothing else in the code knows a Native type name. If the mapping changes, one file changes.

## How sessions report

A session reports through seven small desk tools, and Claude Code hooks fill in what the session does not say. Sessions are not given Native's own tools: the full set is 93 tools and about 228 KB of descriptions, which is too much to load into every session.

**Desk tools** (an MCP server named `desk`, served by the desk server at a per-session address)

| Tool | The session calls it | What it records |
| --- | --- | --- |
| `desk_begin` | First, before any edit | Goal, done-when checks and planned tasks. Returns the context notes and earlier decisions for the project. |
| `desk_task` | When it starts and finishes each task | A change with its status and files touched |
| `desk_found` | When it notices something outside the ask | A found item: either fixed, with what it did, or parked, with a goal and description |
| `desk_suggest` | When it sees useful follow-up work | A suggestion with a goal and description |
| `desk_shot` | Before and after a visible change | A screenshot of a URL, filed under the change as before or after |
| `desk_ask` | When it needs a decision | The question, 2 to 4 options with consequences, and its recommendation. Returns an instruction to end the turn. |
| `desk_finish` | When every task is done | Ready for review, with a summary and the pull request if there is one |

Every tool response also carries any unread message from you, so a working session hears you at its next report.

**Why `desk_ask` does not wait for the answer.** Claude Code aborts an MCP call to a network server after 5 minutes without a response. So the tool records the question and tells the session to stop. When you answer in the UI, the desk server continues the same session with `claude --resume <session id> --bg "<your answer>"`.

**Rules for every session** (`desk/agent/rules.md`, appended to the system prompt)

- Call `desk_begin` before any edit, and `desk_finish` instead of just stopping.
- Work only on the planned tasks. Anything else goes through `desk_found`. Fix it only if it is small, safe and in a file already being changed; otherwise park it.
- Never start parked or suggested work without being told to.
- Never use the built-in question dialog. Ask with `desk_ask`, then end the turn.
- Before touching anything visible, take the before picture. When the task is done, take the after picture.

**Hooks** (`desk/agent/settings.json`, all posting to the desk server)

| Event | Used for |
| --- | --- |
| `PostToolUse` | The live activity line (tool name and target), and a count of files changed even if the session forgets to report |
| `Notification` | Flip a card to Needs you or Done at once, on `agent_needs_input`, `permission_prompt` and `agent_completed` |
| `Stop` | A gate: if the session stops without `desk_finish` or an open question, or marked a visible task done with no after picture, reply with a block and the reason, once |
| `PermissionRequest` | From M5: show the request in the UI and reply allow or deny |
| `SessionEnd` | Mark the session ended |

```json
{
  "hooks": {
    "PostToolUse": [
      { "hooks": [{ "type": "http", "url": "http://127.0.0.1:4311/hooks", "timeout": 5 }] }
    ],
    "Stop": [
      { "hooks": [{ "type": "http", "url": "http://127.0.0.1:4311/hooks", "timeout": 10 }] }
    ]
  }
}
```

The same settings file should allow the desk tools without a permission prompt and deny the built-in question tool. Confirm the exact permission rule syntax in the Claude Code docs before writing it.

Every hook body carries `session_id`, `cwd` and `hook_event_name`, which is how the desk server matches an event to a session. A `Stop` block looks like `{"decision": "block", "reason": "..."}`. Keep the gate to one block per stop: Claude Code overrides a hook that blocks eight stops in a row.

## Desk server

One Node + TypeScript process that owns the engine, talks to Claude Code, and serves the UI. Keep each concern in its own module behind an interface, so tests can swap in fakes.

| Module | Job |
| --- | --- |
| `engine.ts` | Start `mcp-stdio` with the absolute database path and connect as an MCP client (official TypeScript SDK, stdio transport). Send calls one at a time through a queue. Restart the process with backoff if it exits. |
| `native/repo.ts` | The typed mapping from the data model section |
| `mcp.ts` | Serve the desk tools over streamable HTTP, one address per session so every call is tied to its session |
| `hooks.ts` | Receive hook posts, update live state, apply the stop gate |
| `claude.ts` | The only place that runs the `claude` CLI: start, resume, stop, list, logs |
| `state.ts` | Combine CLI state and Native records into the state the UI shows |
| `shots.ts` | Capture screenshots with Playwright, store them in `data/shots/`, serve them to the UI |
| `api.ts` | REST endpoints and one server-sent event stream for the UI |

**What each UI action runs**

| Action | Desk server does |
| --- | --- |
| New session, here | `claude --bg` in the project folder, with background isolation turned off (`"worktree": {"bgIsolation": "none"}` in the settings passed) |
| New session, new worktree | `claude --bg` in the project folder. Background sessions move into `.claude/worktrees/` on their own before editing. |
| New session, cloud | `claude --cloud "<task>"`. v1 shows the card with a link only. |
| Answer a question | Write the decision to Native, then `claude --resume <session id> --bg "<answer>"` |
| Message a working session | Queue it. Deliver it in the next desk tool response; if the session stops first, send it with resume. |
| Start a parked item, here | Continue the same session with the item as its next task, using resume |
| Start a parked item, new worktree | New background session in the same project, linked to the item |
| Stop | `claude stop <id>` |
| Permission prompt, before M5 | Show "Approve in the terminal" with `claude attach <id>` to copy |

**Which column a session sits in**

| Column | Rule |
| --- | --- |
| Needs you | It has an unanswered question, or `claude agents --json` reports `blocked` or `failed` |
| Running | The CLI reports `working` and nothing is waiting on you |
| Ready to review | `desk_finish` was called and no question is open |

Poll `claude agents --json --all` every 2 seconds and let hooks update state in between. The fields to rely on are `id`, `sessionId`, `state`, `status`, `waitingFor`, `cwd` and `name`. Do not read the files under `~/.claude/jobs/`; the docs say they are not a stable interface.

**API for the UI** (final shapes are the implementer's call)

- `GET /api/sessions` for the Home cards, and `GET /api/sessions/:id` for the whole session page in one response.
- `POST /api/sessions` to start one: task, project, where it runs.
- `POST /api/sessions/:id/answer`, `/message`, `/stop`.
- `POST /api/items/:id/start` for a parked or suggested item: here or new worktree.
- `GET /api/context` and `POST /api/context` for notes; `GET /api/projects` and `POST /api/projects`.
- `GET /api/stream` for live updates: state changes, the activity line, new records.

Bind to `127.0.0.1` only. Hooks and desk tools accept calls only for sessions the desk server started.

## Web UI

Next.js (App Router, TypeScript) with Tailwind and shadcn/ui, light theme only, built to the exported boards in `design/`. Use the current Next.js and shadcn CLI setup from their docs; shadcn style `new-york`, base colour `neutral`, lucide icons, Geist font.

The app has two routes: `/` for Home and `/s/[id]` for a session. It fetches from the desk server through a Next.js rewrite, caches with TanStack Query, and listens to `/api/stream` with `EventSource` to refresh what changed.

**Home (`/`)**

- Sidebar, 232 px: Sessions, Context (opens a sheet), and a project filter with counts.
- Header: the page title, a command button (Ctrl K), and one filled button, New session.
- Three columns: Needs you, Running, Ready to review. Each has a count badge in its state colour.
- Card: project, place and age on one line; title; one state line (the question, the current step, or the pull request); a 4 px progress bar; a meta line such as "3 of 6 tasks, 2 found".
- Hover or focus on a card opens a wide hover card that is a small session page: the question with its options and custom answer on the left, the change summary and before/after thumbnails on the right. Answering there works. Click opens the session.
- New session dialog: task, project, and where it runs (Here, New worktree, Cloud).

**Session page (`/s/[id]`), design B1**

- Rail, 56 px: back to Sessions, and Context.
- Header: breadcrumb, title at 22 px, then the goal as one sentence directly under the title with two quiet links, "2 of 4 checks met" and "Reads 3 notes". Right side: next session that needs you, Stop (only while working), Open in Claude Code.
- Body: two columns with a 56 px gap. Left is 580 px. Right grows to 660 px.
- Right column, same in every state: Changes (one row per planned task with a status dot and a note), then "Found along the way, not asked for", then "Suggested next", then the Before and after card.
- Rows under Found and Suggested open a hover card on hover, focus or click: the item's goal and description, then Start here, Start in new worktree (the filled button) and Start in cloud. An item that was already fixed shows what was found and what was done, with "See this change" instead.
- Before and after card: up to two pairs as thumbnails, each drawn as before, arrow, after, with a dashed frame when the after is not captured yet. A full-width bar at the bottom reads "See all before and after in detail" and opens the dialog. The dialog has one tab per change and two large frames.

**The left column changes with the session's state**

| State | Label | Headline, 32 px | Below it |
| --- | --- | --- | --- |
| Needs you | Amber: "Needs your answer" and how long ago | The question | Its context, one row per option with its consequence and a Recommended tag, then a custom answer field with Send |
| Working | Blue: "Working now" followed by the latest activity line from Claude Code, in monospace | What it is building, in plain words | One sentence on the approach, the last three things it did, and a field to message it |
| Finished | Green: "Finished" and how long ago | "Ready to merge?" | A summary, then Merge the pull request, Ask for a change, Leave it open, and a field to say what to change |

**Components, all from shadcn/ui unless noted**

| Component | Built from |
| --- | --- |
| `SessionCard`, `SessionPreview` | Card, HoverCard |
| `NewSessionDialog` | Dialog, Textarea, Select, ToggleGroup |
| `CommandMenu`, `ContextSheet` | Command, Sheet |
| `DecisionPanel`, `WorkingPanel` | Button, Input; custom layout |
| `ChangeLog`, `StartableRow` | Custom rows, HoverCard, Button |
| `BeforeAfterCard`, `BeforeAfterDialog` | Card, Dialog, Tabs |
| Toasts | Sonner |

**Design rules, in priority order**

1. No page scrolling at 1280 by 800 and larger. Detail opens in a dialog, sheet or hover card.
2. One focal point per screen: the left headline. No more than three text sizes in a view.
3. Colour means state and nothing else: amber needs you, blue working, green finished. Everything else is neutral.
4. At most one filled button per view or layer.
5. Anything that opens on hover also opens on focus and click, and closes with Escape.
6. Secondary facts are a short phrase or a count, never a paragraph.

**Tokens**

| Use | Value |
| --- | --- |
| Background, text | `#FFFFFF`, `#0A0A0A` |
| Sidebar and column background, muted fill | `#FAFAFA`, `#F5F5F5` |
| Border, input border | `#E5E5E5`, `#D4D4D4` |
| Quiet text | `#737373` |
| Filled button | `#171717` with `#FAFAFA` text |
| Needs you | `#FEF3C7` fill, `#92400E` text |
| Working | `#DBEAFE` fill, `#1E40AF` text |
| Finished | `#D1FAE5` fill, `#065F46` text |
| Radius | `0.625rem`; controls 8 px, cards 12 px |

## Milestones

Seven steps, in order. Each ends with a check; stop and report after each one before starting the next.

| Step | Build | Check that proves it |
| --- | --- | --- |
| M0 Workspace and engine | The folder, `desk:setup`, the engine built at a pinned commit, the database in `data/`. Choose the engine's tool surface: the default executor surface, or the legacy direct tools via `NATIVE_CE_MCP_SURFACE=legacy`. Write `docs/native-mapping.md`. | `engine_info` returns `native-ce`. A test record survives a restart. The mapping file has one real example record per concept. |
| M1 Desk server and seed data | Engine ownership, `repo.ts`, the REST API, the event stream, and `desk:seed`, which writes the sample session from the design ("Rebuild the pricing page") into Native | `GET /api/sessions/:id` returns everything the session page needs for the seeded session, read back from Native. A second desk server refuses to start. |
| M2 UI on seeded data | Home, the session page in all three states, the dialogs and both kinds of hover card | At 1440 by 900 each screen matches its board in `design/` with no page scroll. Keyboard alone can answer a question and open a hover card. |
| M3 Real sessions | `claude.ts`, the desk tools, `rules.md`, hooks, the watcher. Start, answer, message and stop from the UI. | Start a session on a small test repo from the UI. It appears under Running with a live activity line, asks a question that shows under Needs you, continues after you answer, and lands in Ready to review. No terminal used. |
| M4 Before and after | `desk_shot` with Playwright, the stop gate, the card and the dialog | A session that changes a page ends with a captured pair. A session that skips the after picture is sent back once by the gate. |
| M5 Start from items, permissions, context | Start here and in a new worktree from a hover card, permission requests answered in the UI, context notes | A parked item starts a linked session in a new worktree. A shell command is approved from the UI. A note added in the UI is returned by the next `desk_begin`. |
| M6 Hardening | Recovery after a restart, `desk:backup` using `export_snapshot`, the README, and end-to-end tests that run against a fake `claude` | Kill the desk server mid-session and restart: Home shows the same sessions in the right columns. Tests pass without a real Claude Code session. |
| M7 Terminal parity | Session hosts on the Agent SDK, the Console (transcript and composer with `/`, `!`, `@`, images, Esc, Shift+Tab, model), Claude Code's own questions and plan approval on the desk, the Claude Code screen (MCP servers, plugins, skills, account), sound alerts. See `docs/terminal-parity.md`. | From the desk alone: run `/compact`, a skill and `/context`; stop a turn with Esc; switch mode; answer a permission, an `AskUserQuestion` and a plan; add an MCP server. Restart the desk mid-turn: the session keeps going. A beep when a session needs you or finishes. |

**After v1, in likely order:** cloud sessions with reporting, eval charts as a third kind of proof beside before and after, video capture, importing notes from an Obsidian folder, and packaging the UI as an app inside Native.

## Risks and open questions

The two biggest risks are that Claude Code's background sessions are a research preview, and that three behaviours this plan relies on are not confirmed in the docs. Test those three at the start of M3.

| Risk | Why it matters | What to do |
| --- | --- | --- |
| Background sessions and `claude agents` are a research preview | Commands and JSON fields can change | Keep every CLI call in `claude.ts`. Check the Claude Code version at startup. Test against a fake. |
| Not confirmed: `--settings`, `--mcp-config` and `--append-system-prompt-file` apply to `--bg` sessions | The whole wiring depends on it | Test first in M3. Fallback: write `.claude/settings.local.json` and a local MCP entry inside the project. |
| Not confirmed: `--resume <id> --bg` on a session that is still working | Answers and messages could be lost | Resume only when the CLI reports the session idle or done. Queue otherwise. |
| Not confirmed: a hook response can hand a message to a working session | Messages would wait until the next desk tool call | Deliver through desk tool responses first. Add the hook route only if the docs confirm it. |
| One writer per database file | A second engine process can corrupt or lock the database | Only the desk server starts the engine. Never register `mcp-stdio` directly in Claude Code for this database. |
| The engine's default tool surface is the executor surface | The tool names in this plan come from the legacy inventory | M0 lists both surfaces and picks one for `engine.ts` |
| Reporting depends on the session following its rules | A silent session shows an empty change log | The stop gate, plus an "edits not reported" row built from `PostToolUse` when files changed with no task |
| Screenshots need a running page | A session that never starts the app cannot capture | `desk_shot` takes a URL and fails with a clear message. Allow a change to be marked "nothing visible". |
| Permission prompts cannot be answered by a reply | A blocked session waits until someone attaches | Until M5, show the `claude attach <id>` command. In M5, answer through the `PermissionRequest` hook with a long timeout. |
| Cloud sessions cannot reach `127.0.0.1` | No reporting, no before and after | v1 launches and links only |
| The engine is licensed AGPL-3.0-only | It limits how a combined product can be distributed | Run it unmodified as a separate process. Get proper advice before distributing anything. |

**Decisions needed from Prajwal before M3**

- [ ] Folder location, and the product name. "Agent desk" is a placeholder.
- [ ] npm or pnpm.
- [ ] The first real project to run sessions in.
- [ ] The permission mode for desk-started sessions. A stricter mode means more stops for approval.
- [ ] Whether "Merge pull request" really merges in v1, or only opens the pull request.

## Handover to Claude Code

Three steps, then one prompt.

1. Create the folder and save this plan in it as `PLAN.md`. Export this doc as Markdown; the architecture drawing will not export, and the table under it says the same thing.
2. Export the boards from the [design canvas](https://claude.ai/artifact/FcNMBiyavJAhMeuuYoQY85) as images into `design/`: Home, Session B1 needs your answer, B1 hover, B1 working, B1 finished. Claude Code cannot open the canvas link. The "card expanded" board still shows an older layout; where a board and this plan differ, the plan wins.
3. Open Claude Code in the folder and paste the prompt below.

```text
Read PLAN.md in full, then look at the images in design/.

Do milestone M0 only. Before you build anything, tell me what the public Native engine snapshot can and cannot run, and check my OS, Rust toolchain and Claude Code version.

When M0 is done, stop and report:
- the engine commit you built, and the binary and database paths
- which Native tool surface you chose for the desk server, and why
- docs/native-mapping.md, with the record type and kind for each concept and one real example record each
- anything in PLAN.md that the engine's own docs contradict

Ask before changing anything outside this folder. Do not start M1 until I confirm.
```

Give it one milestone at a time. After M2, compare the running screens against the boards yourself before moving on, since that is the step where the design can drift.

## Sources

- Native engine: [SELF\_HOSTING.md](https://github.com/withnative/native/blob/main/SELF_HOSTING.md), [tool surface contract](https://github.com/withnative/native/blob/main/docs/tool-surface.md), [generated tool inventory](https://github.com/withnative/native/blob/main/docs/tool-surface.generated.md), [record types guide](https://github.com/withnative/native/blob/main/src/mcp/guides/record-types.md)
- Claude Code: [agent view and background sessions](https://code.claude.com/docs/en/agent-view), [hooks reference](https://code.claude.com/docs/en/hooks), [CLI reference](https://code.claude.com/docs/en/cli-usage), [environment variables](https://code.claude.com/docs/en/env-vars)
