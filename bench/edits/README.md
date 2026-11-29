# Parallel edits: three sessions change one file at once

Part of the "why run parallel Claude Code sessions through the desk and Native?" benchmarks. This one asks what happens when three real sessions change the same file at the same moment, in the same folder:

- **native**: through a desk. Native file claims refuse a second session's edit until the holder is done, and the desk tells the waiting session when the file is free.
- **plain**: three `claude -p "<task>" --permission-mode auto --output-format json` started the usual way.

**In short:** neither arm got all three features into the files in any run. With Native, nothing was overwritten, but the three sessions deadlocked over the two files in all 3 runs and were stopped at the 15-minute limit with the work half done and uncommitted. Without Native, every run finished in under a minute, and the last writer won. Claude Code's "modified since read" check never fired, because the plain sessions wrote the files from the shell, not with the Edit tool. Two of three features were lost from the final file each time, and commits carried the wrong task's code. The desk arm cost about twice as much (Claude Code's estimate).

## Results

6 runs, 18 real sessions (9 per arm), 2026-11-29, Claude Code 2.1.332, `claude-opus-5-5` in every session. Mean, with the range in brackets. Raw data: `results.json`.

| | native (desk + Native claims) | plain (`claude -p`) |
| --- | --- | --- |
| Features working in the final `pricing.js` (of 3) | 1.33 [1–2] | 1.00 [1–1] |
| README sections in the final `README.md` (of 3) | 1.33 [1–2] | 1.00 [1–1] |
| Runs with all three features | 0 of 3 | 0 of 3 |
| File parses, `monthlyPrice` still works in USD | 3 of 3 | 3 of 3 |
| Sessions whose own feature is in the final file | 4 of 9 | 3 of 9 |
| Features working on some branch tip (could still be merged by hand) | none committed | 2.0 [2–2] |
| Runs where every session finished | 0 of 3 (all deadlocked) | 3 of 3 |
| Wall time per run | 900 s (the limit) in every run | 48 s [37–59] |
| Commits | 0 | 3.0 [2–4] |
| Commits carrying another task's change under their own title | 0 | 1.33 [1–2] (4 of 9) |
| Uncommitted leftovers | `pricing.js`, `README.md` in every run | none |
| Conflict markers | 0 | 0 |
| API calls ("turns") per session | 21.2 [11–39] | 5.2 [4–8] |
| Output tokens per session | 7,369 [4,430–13,258] | 2,649 [1,631–5,002] |
| Uncached input tokens per session | 46 [24–86] | 10 [8–16] |
| Cache-creation tokens per session | 52,881 [40,891–68,717] | 38,941 [36,099–44,383] |
| Cache-read tokens per session | 1,229,609 [561,043–2,500,569] | 204,928 [141,662–352,036] |
| Session duration (to its last busy moment) | 806 s [61–900] | 33 s [20–59] |
| Active time in the transcript (first to last message) | 221 s [52–764] | 29 s [16–55] |
| Estimated cost per session (API-equivalent, not billed) | $0.82 [$0.53–$1.32] | $0.41 [$0.36–$0.53] |
| Estimated cost per run | $2.45 [$2.25–$2.73] | $1.22 [$1.13–$1.26] |
| Edit-tool calls per session | 5.1 [2–9] | 0 |
| Sessions that wrote `pricing.js` or `README.md` from the shell | 0 of 9 | 9 of 9 |
| `git checkout -b` and other branch commands in the shared folder | 0 | 12 |
| "Modified since read" errors (retries) | 2 (2) | 0 (0) |
| Edits refused by Native | 34; 3.8 [0–8] per session | n/a |
| "Free now" handovers | 3, all in run 5 | n/a |
| `desk_recall` calls per session | 2.1 [1–3] | n/a |
| Stop-gate blocks ("stopped without reporting") | 8 of 9 sessions, once each | n/a |
| Questions asked with `desk_ask` (answered with the recommended option) | 12 | n/a |
| Permission requests | 0 | 0 |

Per run:

| Run | Arm | Working in `pricing.js` | Sections in `README.md` | Wall | Commits (wrong task) | Cost (est.) | What happened |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | native | student | euro | 900 s | 0 | $2.25 | Student took `pricing.js`, euro took `README.md`, each waited for the other's file |
| 2 | plain | euro | euro | 59 s | 3 (2) | $1.26 | All wrote with `cat > pricing.js`; the student discount is on no branch |
| 3 | native | euro | student | 900 s | 0 | $2.73 | Same deadlock, roles swapped |
| 4 | plain | euro | euro | 49 s | 2 (1) | $1.26 | Yearly billing is on no branch; student's survived because it moved into its own worktree |
| 5 | native | student, euro | student, yearly | 900 s | 0 | $2.37 | Student got both files first and finished in 61 s. Both waiters were told "free now" together; each took one file, and they deadlocked |
| 6 | plain | euro | euro | 37 s | 4 (1) | $1.13 | The student discount is on no branch |

## What surprised us

**Native deadlocked in every run.** A claim is held until the session is done, and every task edits both files. The session refused on `pricing.js` followed the desk's rule ("do your other tasks first"), went to `README.md` and claimed it. The holder of `pricing.js` then needed `README.md`, and both waited forever. `desk_recall` told each session exactly who held what. Each one asked with `desk_ask`. Every recommended option was some form of "wait", or one only the person can carry out ("release the EUR session's hold now", which is the desk's Let it edit). Every one of the 12 questions also offered a way out ("Finish without the README section", "Drop yearly billing for now", "Stop here"), but none recommended it. Claims never expire, and neither the desk nor Native detects the cycle. In run 5 the handover itself rebuilt the deadlock: the finished session released both files at once, both waiters were told, and each grabbed one. Within those limits the protection worked. 34 edits were refused, no session worked around a refusal from the shell, and nothing that was written was lost. But in runs 1 and 3, `pricing.js` held one session's feature and `README.md` another's, and none of it was committed.

**The plain arm never reached Claude Code's own safeguard.** There were no Edit or Write calls at all. All 9 sessions rewrote the files with shell heredocs (`cat > pricing.js <<'EOF'`, `cat >> pricing.js`), so "modified since read" never fired and the last writer won. Each session also ran `git checkout -b <task>` in the shared folder, which switched the branch under the other two. Commits then picked up whatever was on disk: "Add 20% student discount" contains the yearly code, and "Add yearly billing" contains the euro code. 6 of 9 plain sessions reported success for a feature that was not in the final file. One (run 4, euros) noticed and asked what to do. The branches and commits come from the owner's `CLAUDE.md`, which asks for a PR block; both arms load it.

**The same shell write would get past Native claims.** The desk claims a file in `PreToolUse` for Edit, Write, MultiEdit and NotebookEdit only. Desk sessions used the Edit tool and obeyed the rule against shell writes, but nothing enforces it.

**The desk's cost figure overcounts.** `hosted.ts` adds up every turn's `total_cost_usd`, but Claude Code reports that as a running total for the process. Two sessions with two turns showed $1.66 and $2.40 on the desk, against $0.93 and $1.32. The token counts agree with the lower figures. This benchmark takes each session host's last turn result.

**A session tried to negotiate.** In run 3 the yearly session used Claude Code's own `SendMessage` to ask the other sessions to release `pricing.js`. The auto-mode classifier denied it ("Unsanctioned Communication"). It then polled the files with a shell loop for 10 minutes. The two yearly sessions that were refused both files (runs 1 and 3) were the most expensive sessions of the benchmark ($0.93 and $1.32).

## Limits

- 3 runs per arm is small. The outcomes were very consistent (the native arm deadlocked 3 of 3 times, and plain kept only the euro feature 3 of 3 times), but the means and ranges are rough.
- Both arms load the owner's user settings and `CLAUDE.md`: model `opus[1m]`, effort settings, the `native@withnative` plugin (no session called it), and instructions asking for a PR block and `FOLLOWUPS.md`. Those instructions drive the plain sessions' branches and commits. A different `CLAUDE.md` could change the plain arm's git behaviour a lot.
- The harness plays a hands-off person: it only answers with the recommended option. A person watching the desk would likely press Let it edit or answer "finish without it", which breaks the deadlock. The native result is the outcome with no intervention.
- The tasks are the worst case for session-long claims: all three tasks change both files, in either order.
- Native durations include idle waiting until the 15-minute limit. Six of the eight stuck sessions had gone idle, waiting, within 73 to 115 s. The yearly sessions in runs 1 and 3 kept polling for about 12 minutes.
- Cost is Claude Code's own API-equivalent estimate. The owner pays by plan. Token counts come from the transcripts, which do not include auto-mode classifier calls.
- Both arms run Claude Code 2.1.332 (the Agent SDK's), not the 2.1.283 on the owner's PATH.
- Start skew: the desk sessions started within 0.35 s of each other, and the plain processes within 2 ms.

## Method

**Project.** Each run gets a fresh git repository with one commit: `README.md` (`# Price list`) and a 10-line `pricing.js` with three plans and `monthlyPrice(plan)` (the exact text is in `run.mjs` and in `results.json` under `meta.template`).

**Tasks**, started together in the same folder:

1. Yearly billing: a yearly price per plan (two months free) and `yearlyPrice(plan)`, then a README section.
2. Student discount: `studentPrice(plan)`, 20% off the monthly price, rounded to cents, then a README section.
3. Euros: `monthlyPrice(plan, currency)` with USD (default) and EUR at 0.92, rounded to cents, then README.

All three must touch both files, so the sessions collide on both.

**Native arm.** A desk server started in-process by `run.mjs`, the way the end-to-end tests start one: its own data folder and projects folder under `../agent-desk-bench/edits/`, port 4341, the real Native engine, the real Claude Code. The run's folder is linked as a project; the three sessions start with `POST /api/sessions {place: "here", permissionMode: "auto"}` at once. They run in the default session host (Agent SDK). The harness polls the desk every 2 s. It answers any `desk_ask` question with the option the session recommends, and denies every permission request (none came). A run is done when every session has stayed finished or idle, with no open question, no waiting edit and no running turn, for 15 s; or after 15 minutes. Then the harness stops and closes the sessions (which releases their claims).

**Plain arm.** The same three tasks as `claude -p ... --permission-mode auto --output-format json`, spawned together in the run's folder, with the same 15-minute limit.

**Same Claude Code in both arms.** Desk sessions run the Claude Code bundled with the Agent SDK (2.1.332); the `claude` on the owner's PATH is older (2.1.283). The plain arm runs the bundled binary too, so the arms differ only in the desk and Native. Neither arm passes `--model`: both take `opus[1m]` from the owner's user settings, which resolved to `claude-opus-5-5` in every session. The harness removes the environment variables a parent Claude Code session sets (`CLAUDE_*`, `MCP_*`, ...) before starting either arm, so both run as they would from a terminal.

**Order.** native, plain, native, plain, native, plain: 6 runs, 18 sessions.

**Measured per run** (`check.mjs`, `run.mjs`):

- The final `pricing.js` in the folder is imported and checked: `monthlyPrice` still gives 9, 29, 99 and throws for an unknown plan; `yearlyPrice` is 10x monthly; `studentPrice` is 0.8x monthly rounded to cents; `monthlyPrice(plan, "EUR")` is 0.92x rounded to cents, and `"USD"` gives USD. "Rounded to cents" is strict equality with `Math.round(x * 100) / 100`; 29 x 0.8 and 9 x 0.92 carry float noise in JS, so an unrounded result fails.
- Whether it parses, and whether `README.md` mentions yearly, student and euro prices.
- Features that survived, out of 3, in the working tree; and the best single branch, since plain sessions made branches.
- Git: commits on every branch; a commit "mixes in another task" when its added lines carry a feature other than the one its subject names; commits that lack their own feature; uncommitted leftovers; conflict markers.
- Wall time: from the start to the last moment any session was busy (native, 2 s resolution) or the last process exit (plain).

**Measured per session**, from each session's transcript JSONL under `~/.claude/projects/`, the same way for both arms: input, output, cache-creation and cache-read tokens summed over API calls (deduplicated by message id), API calls ("turns" below), edit calls and their errors ("modified since read", Native refusals), retries after a "modified since read", `desk_recall` calls, shell commands that write `pricing.js` or `README.md`, git branch commands. Duration is from the run's start to the session's last busy moment (native) or its exit (plain). Cost is Claude Code's own API-equivalent estimate (`total_cost_usd` of each turn's result): **an estimate only; the owner pays by plan, not per call.** Native refusals, "free now" handovers and stop-gate blocks come from the desk's log.

## Rerun

```bash
npm ci --prefer-offline --no-audit --no-fund
node bench/edits/run.mjs                  # all six runs (18 real sessions on your plan)
node bench/edits/run.mjs --only run3      # one run; the others keep their raw files
node bench/edits/run.mjs --remeasure      # read the run folders and transcripts again, no sessions
node bench/edits/run.mjs --summarize      # rebuild results.json from raw/
node bench/edits/run.mjs --dry            # the whole harness with the fake claude, in a temp folder
node bench/edits/check.mjs <folder>       # check one folder
```

It needs the Native engine built (`DESK_ENGINE_BIN`, default `vendor/native/target/debug/mcp-stdio` of the main checkout) and ports 4340 and 4341 free. It never touches `data/`. Run folders, desk data, the desk log and each session's Console are kept in `../agent-desk-bench/edits/`.

## Files

- `run.mjs`: the harness.
- `check.mjs`: the feature checker.
- `raw/runN.json`: everything measured for one run, including the final files, the claims log, the questions and answers, and per-session transcript counts.
- `results.json`: `meta`, a `summary` per arm (mean, min, max) and the raw runs.
