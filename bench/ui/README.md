# UI benchmark: five sessions in the desk vs Claude Code's terminal

The question: why manage several Claude Code sessions in the desk's UI instead of in Claude Code itself? This part counts, for six everyday flows with five sessions in different states, how many steps, screens and how much time each takes.

- **Desk: measured.** Playwright drove the real desk UI (real server, real Native engine, production web build) at 1280×800, from Home, with real mouse and keyboard events. The sessions were the repo's fake `claude`, so no real Claude Code session ran.
- **Claude Code: counted, not measured.** Counted from the installed CLI's `--help` (2.1.283, saved in `cli/`) and the official docs (fetched 2026-11-29). No real session was started, so nothing on this side was timed except one `claude agents --json` call.

## Method

**Five sessions** (`run.mjs` sets them up, then checks all five are in place before each round):

| Session | State | Runtime, fake scenario |
| --- | --- | --- |
| Write the README intro | Needs you: asks "Formal or friendly tone for the README?" | session host, `ask` |
| Speed up the build | Needs you: wants to run `npm run build` | session host, `permission` |
| Restyle the header | Running: edits `index.html` and keeps working, so it holds the file in Native | background, `edit:index.html` |
| Fix the footer links | Running: its edit of `index.html` was refused; it works on something else and waits | background, `edit:index.html` |
| Restyle the pricing page | Ready to review: changed `index.html`, before and after pictures of a local page | background, `shots:<url>` |

The background runtime is used where only the background fake acts the scenario out (pictures, file claims). Both runtimes use the same cards and pages.

**Desk side.** Each flow starts on Home. The script counts every hover, click and key press, and every screen a person looks at (a page, a dialog, a hover preview). The clock runs from the first action (or the page load for flows 1 and 2) until the UI confirms the result (the toast, or the information on screen); screenshots and reading results out are left off the clock. Five rounds, each with fresh sessions. Step and screen counts were the same in every round.

**Claude Code side.** For each flow, the keys and commands a person would use with five `claude --bg` sessions, two ways: in **agent view** (`claude agents`, the full-screen session list, a research preview) and with **plain commands** (`claude agents --json`, `claude logs`, `claude attach`). Agent view counts are the best case: the docs do not say which row is selected when it opens, so getting to a row can take 0 to 4 more ↓ presses. Command counts assume typing an 8-character session id.

**Modelled human time.** Machine time is not human time, so both sides also get a Keystroke-Level Model estimate (Card, Moran and Newell: K 0.28 s per key, P 1.1 s to point, B 0.1 s per button press or release, M 1.35 s to decide before each target). Desk: the counted actions plus the measured UI time. Claude Code: the counted keys only; its own response times (opening agent view, peek, attach) are not measured and not included. **This is a model, not a measurement.** Reading time is left out on both sides.

## Results

Steps = hovers + clicks + key presses. Screens = distinct views a person looks at.

| # | Flow | Desk (measured) | Claude Code, agent view (counted) | Claude Code, plain commands (counted) |
| --- | --- | --- | --- | --- |
| 1 | See which sessions need you and why | **0 steps, 1 screen.** Home; each card says why: "Question: Formal or friendly tone for the README?", "Permission: wants to run a shell command: npm run build" | **0 keys, 1 screen** once open (opening it: `claude agents`, 14 keys). Rows show a model-written summary; a blocked row shows its question | 3 commands, 63 keys: `claude agents --json` (state and `waitingFor`, no question text), then `claude logs <id>` for each |
| 2 | See what each running session is doing now | **0 steps, 1 screen.** "Now: changing index.html"; the waiting one also shows "Waiting for index.html · Restyle the header is editing it" | **0 keys, 1 screen.** Row text refreshes at most every 15 s from recent output | 2 commands, 42 keys (`claude logs <id>` each) |
| 2b | Detail for one running session | 1 hover, 2 screens (hover preview) | 1 key (Space, peek), 2 screens | 1 command, 21 keys |
| 3 | Answer a session's question | **1 hover + 1 click, 2 screens.** Answered from Home's hover preview | **3 keys, 2 screens:** Space, the choice's number, Enter (peek reply, no attach) | 1 command + 2 keys (25 keys): `claude attach <id>`, Enter, Ctrl+Z |
| 4 | Answer a permission request | **2 clicks, 2 screens:** the card, then Allow. All of Claude Code's choices are on the page: Allow, "Yes, and don't ask again for npm run build", Edit command, Deny with a note | **3 keys, 2 screens:** → to attach (a peek reply cannot answer a permission prompt), Enter on Yes, ← back | 1 command + 2 keys (25 keys) |
| 5 | Review a finished session's change | **4 clicks + 1 key, 4 screens:** summary and changes, before and after pictures, the files changed. No line-by-line diff: the desk sends you to Claude Code for that | **10 keys, 4 screens:** Space (final report), → attach, `/diff` (files with line counts and diffs), Esc, ←. **No before and after pictures** | 2 commands, 31 keys (`claude attach <id>`, `/diff`) |
| 6 | Hand a file from one session to another | **2 clicks, 2 screens:** the waiting session's card, then Let it edit. Native moved the claim; the session was told and edited the file | **Not available.** No file claims or hand-over | **Not available** |

Time. Desk UI time is the median of 5 runs (min to max). Modelled times are the KLM estimate above, in seconds.

| # | Desk UI time | Desk modelled | Agent view modelled | Plain commands modelled |
| --- | --- | --- | --- | --- |
| 1 | 43 ms (32–59), a reload of Home | ≈0 s | 0 s once open (5.3 s to open it) | 21.7 s |
| 2 | 29 ms (27–45) | ≈0 s | 0 s | 14.5 s |
| 2b | 327 ms (325–332), includes the 250 ms hover delay | 2.8 s | 1.6 s | 7.2 s |
| 3 | 629 ms (568–1143) | 5.7 s | 3.5 s | 11.1 s |
| 4 | 109 ms (90–148) | 5.4 s | 4.9 s | 11.1 s |
| 5 | 664 ms (639–686) | 12.9 s | 9.6 s | 14.1 s |
| 6 | 166 ms (161–175) | 5.5 s | not available | not available |

The one measured Claude Code call: `claude agents --json` took a median 124 ms over 7 runs (2.1.283, on this machine).

## What the numbers say

- **For seeing and answering, the desk and agent view are close.** Both put every session on one screen with the reason it needs you, and both answer a question without opening the session. The desk does it with the mouse (2 actions); agent view with the keyboard (3 keys). Under the keystroke model, agent view's keyboard path is as fast or faster (3.5 s vs 5.7 s for a question, 4.9 s vs 5.4 s for a permission), because pointing costs more than a key press. Agent view's own response times are not in its figures.
- **Without agent view, the terminal costs 2 to 3 times as much:** every flow is a command with a session id, and `claude agents --json` does not say what a session is asking.
- **The differences are in what each shows, not in step counts:**
  - Permission prompts: the desk answers them on the session's page with every choice Claude Code offers; agent view has to attach to the session's terminal.
  - Review: the desk shows before and after pictures and the files changed, but no line diff. Claude Code shows the line diff (`/diff`) and the session's final report, but has no pictures.
  - Two sessions on one file: only the desk shows the clash ("Waiting for index.html · Restyle the header is editing it") and hands the file over in two clicks. Claude Code avoids the clash another way: each background session writes to its own git worktree, so the conflict waits until you merge. With `worktree.bgIsolation: "none"` both edit the same file with no warning.

## Limits

- **Fake sessions.** The desk side ran the repo's fake `claude` (`desk/server/test/fake-claude.mjs`; for host sessions, `fake-claude-sdk.mjs` through the real Agent SDK). Session content (goals, task names, activity lines) is the fake's script. The UI, server, engine and claims are real. Real sessions may change timing (more cards, longer text); they should not change the step counts.
- **Local machine time.** UI times are on localhost with a warm browser; they show the UI adds well under a second, not how long a person takes.
- **Claude Code side not run.** Nothing was verified against live `--bg` sessions. Specifically not verified:
  - what agent view's row says for a permission prompt (the docs show only a question's row text);
  - whether `claude logs` shows the pending question or permission dialog;
  - which option is focused when a permission dialog opens (counts assume Yes);
  - which row agent view selects when it opens (counts are the best case);
  - the `/diff` panel on the installed 2.1.283: the docs say it needs 2.1.287 or later. Some other features the docs describe (attach and logs by name, commands as peek replies) are also newer than 2.1.283.
- **Desk keyboard path not measured.** The desk flows were driven with the mouse, as its design intends. It has a keyboard path (Ctrl K to find a session, Tab, Enter) that was not counted.
- **The desk shows only the sessions it started**; agent view lists every background session on the machine.
- **Claude desktop app** left out: not verified.
- **Seen while measuring:** at 1280×800, the hover preview of a Needs you card runs past the right edge of the window and cuts off its Open session button (`shots/03-answer-question.png`).

## Files

- `run.mjs`: the desk measurements. `node bench/ui/run.mjs [--rounds 5] [--skip-build] [--dev] [--no-cli] [--keep]`. Needs the engine built (`DESK_ENGINE_BIN` or `vendor/native` in the main checkout). Starts its own desk on ports 4361 (server) and 4360 (web) with data in `../agent-desk-bench/ui/` next to the main checkout (or `BENCH_UI_DIR`), and refuses to run inside a live desk's `data/`. About 75 seconds for 5 rounds, web build included.
- `cli-flows.mjs`: the Claude Code side, step by step, with sources and what was not verified.
- `results.json`: per flow, desk steps, screens, actions, times of every run, evidence read off the screen, and the Claude Code counts with commands.
- `shots/`: each flow's key screen at 1280×800.
- `cli/`: the `--help` output of `claude`, `claude agents`, `claude attach` and `claude logs` (2.1.283).

The run used for these numbers: desk at commit `edb99b3`, Native engine `c4edccfba9c9`, 5 rounds.
