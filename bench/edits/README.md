# Parallel edits: three sessions change one file at once

Part of the "why run parallel Claude Code sessions through the desk and Native?" benchmarks. This one asks what happens when three real sessions change the same file at the same moment, in the same folder:

- **native**: through a desk. Native file claims refuse a second session's edit until the holder is done, and the desk tells the waiting session when the file is free.
- **plain**: three `claude -p "<task>" --permission-mode auto --output-format json` started the usual way.

**In short, before the deadlock fix:** neither arm got all three features into the files in any run. With Native, nothing was overwritten, but the three sessions deadlocked over the two files in all 3 runs and were stopped at the 15-minute limit with the work half done and uncommitted. Without Native, every run finished in under a minute, and the last writer won. Claude Code's "modified since read" check never fired, because the plain sessions wrote the files from the shell, not with the Edit tool. Two of three features were lost from the final file each time, and commits carried the wrong task's code. The desk arm cost about twice as much (Claude Code's estimate).

**After the deadlock fix** (below): the three native runs were run again on the fixed desk (`5d130dd`). All 3 finished in about 90 s with all three features in both files, every session finished with `desk_finish`, and no wait cycle formed. A first try of the fix (`684e46a`) also finished every run but needed two cycle breaks, caused by a mistake corrected in `5d130dd`. The plain runs were not rerun: the desk plays no part in them.

## After the deadlock fix

### Final fix (`5d130dd`)

Runs 1, 3 and 5 (native) again, 9 real sessions, 2026-11-29, same Claude Code (2.1.332), model (`claude-opus-5-5`), tasks, harness and 15-minute limit. `results.json` holds these runs beside the unchanged plain runs; the first try is kept in `raw/fix-first-try/` and `results-fix-first-try.json`, the runs before the fix in `raw/before-fix/` and `results-before-fix.json`.

| | native, before the fix | native, first try (`684e46a`) | **native, final fix (`5d130dd`)** | plain (`claude -p`) |
| --- | --- | --- | --- | --- |
| Features working in the final `pricing.js` (of 3) | 1.33 [1–2] | 3.00 [3–3] | **3.00 [3–3]** | 1.00 [1–1] |
| README sections (of 3) | 1.33 [1–2] | 3.00 [3–3] | **3.00 [3–3]** | 1.00 [1–1] |
| Sessions whose own feature is in the final file | 4 of 9 | 9 of 9 | **9 of 9** | 3 of 9 |
| Runs where every session finished | 0 of 3 (all deadlocked) | 3 of 3 | **3 of 3** | 3 of 3 |
| Wall time per run | 900 s (the limit) | 95 s [81–105] | **90 s [89–91]** | 48 s [37–59] |
| Edits refused by Native (in all) | 34 | 12 | **10** | n/a |
| Handovers, one waiter each (in all) | 3 (every waiter at once) | 12 | **8** | n/a |
| Wait cycles broken | none (not detected) | 2 | **0** | n/a |
| Files given back when a task was reported done, per run | none | 6.3 [5–7] | **7.0 [6–8]** | n/a |
| Questions asked with `desk_ask` | 12 | 1 | **1** | n/a |
| API calls per session | 21.2 [11–39] | 18.0 [14–24] | **18.7 [12–24]** | 5.2 [4–8] |
| Output tokens per session | 7,369 | 6,993 | **7,001** | 2,649 |
| Cache-read tokens per session | 1.23M | 0.99M | **1.03M** | 0.20M |
| Estimated cost per run (API-equivalent, not billed) | $2.45 | $2.19 | **$2.19 [$2.09–$2.25]** | $1.22 |
| Commits (in all) / carrying another task's code | 0 / 0 | 1 / 0 | **4 / 1** | 9 / 4 |
| Sessions that wrote a task file from the shell | 0 of 9 | 1 of 9 | **1 of 9** | 9 of 9 |

**What the final fix shows.** No cycle formed: each session reported a task done as it finished it, its files went straight to the session that had waited longest, and that session went on. Every run kept all three features, against one of three without Native, in about twice the plain arm's time and about 1.8 times its estimated cost. One commit (run 3, euro) also carried the yearly feature, because the sessions share one folder and euro committed `pricing.js` after yearly's edit was in it; the claims keep the files consistent but do nothing for git. One session (run 1, student) again wrote its change with the shell in its own temporary worktree, so shell writes are still never claimed.

### First try (`684e46a`)

The desk was at `684e46a` on branch `worktree-agent-a66e7b8bafe7be2da`, which changes three things in `desk/server/src/claims.ts`:

- **Files go back per task.** A claim notes the session's task in progress. When the session reports that task `done` or `dropped` with `desk_task`, the files claimed under it go back at once, not when the whole session finishes. (At `684e46a` a later edit of a held file moved the claim to the task in progress then; see below.)
- **One file goes to one waiter.** A file given back is claimed straight away for the session that has waited longest for it, which is told "<path> is free now and is yours". The others keep waiting. Before, every waiter was told "free now" at once.
- **Wait cycles are broken.** After every refusal and handover the desk follows the chain of waits. If it comes back to where it started, the file the longest-waiting session wants is handed to it, and the previous holder is told "<path> was handed to "<session>" so the two of you don't wait on each other".

The refusal reason and the desk's rules now also say: finish the task you are on and report it with `desk_task`, because a task reported done gives back its files.

Mean, with the range in brackets. The "before" column is the native arm of the results below, kept in `raw/before-fix/` and `results-before-fix.json`. The plain column is unchanged (runs 2, 4 and 6). `results.json` now holds the new native runs beside the old plain ones.

| | native, before the fix | native, after the fix | plain (`claude -p`) |
| --- | --- | --- | --- |
| Features working in the final `pricing.js` (of 3) | 1.33 [1–2] | **3.00 [3–3]** | 1.00 [1–1] |
| README sections in the final `README.md` (of 3) | 1.33 [1–2] | **3.00 [3–3]** | 1.00 [1–1] |
| Runs with all three features | 0 of 3 | **3 of 3** | 0 of 3 |
| File parses, `monthlyPrice` still works in USD | 3 of 3 | 3 of 3 | 3 of 3 |
| Sessions whose own feature is in the final file | 4 of 9 | **9 of 9** | 3 of 9 |
| Runs where every session finished | 0 of 3 (all deadlocked) | **3 of 3** | 3 of 3 |
| Wall time per run | 900 s (the limit) | **95 s [81–105]** | 48 s [37–59] |
| Session duration (to its last busy moment) | 806 s [61–900] | 80 s [59–105] | 33 s [20–59] |
| Edits refused by Native, per run | 11.3 [8–13] (34 in all) | 4.0 [3–5] (12 in all) | n/a |
| Handovers ("free now"), per run | 1.0 [0–3] (3 in all, every waiter at once) | 4.0 [3–5] (12 in all, one waiter each) | n/a |
| Wait cycles broken | none (not detected) | 2 (runs 3 and 5) | n/a |
| Files given back when a task was reported done or dropped, per run | none (only at the end) | 6.3 [5–7] | n/a |
| API calls ("turns") per session | 21.2 [11–39] | 18.0 [14–24] | 5.2 [4–8] |
| API calls per run | 63.7 [58–75] | 54.0 [49–58] | 15.7 [13–18] |
| Output tokens per session | 7,369 [4,430–13,258] | 6,993 [5,123–9,644] | 2,649 [1,631–5,002] |
| Uncached input tokens per session | 46 [24–86] | 38 [30–52] | 10 [8–16] |
| Cache-creation tokens per session | 52,881 [40,891–68,717] | 49,018 [46,175–54,621] | 38,941 [36,099–44,383] |
| Cache-read tokens per session | 1,229,609 [561,043–2,500,569] | 990,407 [742,648–1,341,326] | 204,928 [141,662–352,036] |
| Estimated cost per session (API-equivalent, not billed) | $0.82 [$0.53–$1.31] | $0.73 [$0.63–$0.87] | $0.41 [$0.36–$0.53] |
| Estimated cost per run | $2.45 [$2.25–$2.73] | $2.19 [$2.08–$2.26] | $1.22 [$1.13–$1.26] |
| Questions asked with `desk_ask` | 12 | 1 | n/a |
| Stop-gate blocks ("stopped without reporting") | 8 of 9 sessions | 1 of 9 | n/a |
| `desk_recall` calls per session | 2.1 [1–3] | 1.2 [0–2] | n/a |
| "Modified since read" errors (retries) | 2 (2) | 1 (1) | 0 (0) |
| Sessions that wrote `pricing.js` or `README.md` from the shell | 0 of 9 | 1 of 9 (in its own temporary worktree, see below) | 9 of 9 |
| Commits | 0 | 0.33 [0–1] (one, carrying only its own feature) | 3.0 [2–4] |
| Uncommitted leftovers | `pricing.js`, `README.md` in every run | `pricing.js`, `README.md` in every run | none |

Per run, after the fix:

| Run | Working in `pricing.js` | Sections in `README.md` | Wall | Refused | Handovers | Cycles broken | Commits | Cost (est.) | What happened |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | yearly, student, euro | yearly, student, euro | 105 s | 4 | 4 | 0 | 1 (0 wrong) | $2.23 | Euro edited `pricing.js` first. Yearly, refused it at 31 s, wrote its README section first and got `pricing.js` at 41 s, when euro reported its pricing task done. Student, refused both files, got `pricing.js` at 60 s and `README.md` at 66 s as the others reported those tasks done. No cycle formed |
| 3 | yearly, student, euro | yearly, student, euro | 99 s | 5 | 5 | 1 | 0 | $2.26 | Yearly got `pricing.js` at 40 s; student had waited for it since 39 s. Yearly reported its pricing task done at 60 s, but the claim had moved to its README task (see below), so the file stayed put. At 65 s yearly wanted `README.md`, which student held: a cycle. The desk handed `pricing.js` to student. Student finished, and both files went back to yearly at 78 s |
| 5 | yearly, student, euro | yearly, student, euro | 81 s | 3 | 3 | 1 | 0 | $2.08 | Student got `pricing.js` from yearly at 39 s and reported its pricing task done at 51 s, but, as in run 3, the claim had moved to its README task. Euro had waited for `pricing.js` since 46 s; at 55 s student wanted `README.md`, which euro held: a cycle. `pricing.js` went to euro |

**What changed in behaviour.** Sessions no longer sat idle. The refused session did its other task, reported tasks done as it went, and was handed the file. Only one question was asked, against 12 before (all 12 were about the deadlock), and it was about git, not files. Every session ended with `desk_finish`. No session tried to negotiate with another or poll the files from the shell. The run is now about twice as long as the plain arm (95 s against 48 s) and costs about 1.8 times as much, but it is the only arm that kept all three features, in every run.

**What still went wrong, or looked odd.**

- **Both wait cycles came from a mistake in the fix, fixed since (`5d130dd`, not rerun).** At `684e46a`, editing a file a session already held moved its claim to whatever task was in progress at that edit. In runs 3 and 5 a session was handed `pricing.js` while its README task was under way, edited it there and then (without starting its pricing task again), and reported its pricing task done. The claim had moved to the README task, so the file was not given back. The session then wanted `README.md`, held by the session waiting for `pricing.js`, and the desk had to break a cycle. A plain handover would have done. Run 3's student shows the same thing: its pricing and README edits moved to its "Open PR" task, so reporting those two tasks done gave nothing back, and dropping "Open PR" a second later did. `5d130dd` keeps each claim with the task it was made for (for a handed-over file, the task the session was on when it was refused), and the end-to-end tests now cover this case. These 9 sessions ran before that change; it has not been tried with real sessions.
- **Nothing is committed.** In every run the three features sit uncommitted in the shared folder. Each session said it left its change uncommitted because the folder also holds the other sessions' edits and the repository has no remote (the owner's `CLAUDE.md` asks for a PR). In run 3, student asked how to deliver its change; the recommended answer was "Leave uncommitted on main". The claims keep the files consistent; they do nothing for git. Sessions in their own worktrees would avoid this.
- **One session wrote the task files from the shell.** In run 1, student wanted to commit only its own change. It made a temporary worktree (`git worktree add -b student-discount` in a `mktemp` folder), wrote its change into that copy of `pricing.js` and `README.md` with `cat >>`, and committed there. The shared folder was only ever written with Edit, and that commit has only the student feature. But it shows the claims cover the Edit tools only: a shell write, even to the same file in another worktree, is never claimed.
- **No work was lost to a cycle break.** In both, the session that lost `pricing.js` had finished its edits to it. Edits are made in place, so the next holder's Edit starts from them.
- **The previous holder is queued for the file again even when it no longer needs it.** After a cycle break it waits for that file like any refused session. In run 3 yearly got `pricing.js` back at 78 s, though its pricing work was done, and held it until it reported its README task done at 95 s. Nobody else was waiting, so it cost nothing here.
- **A handover can reach a session that has given up on the file.** In run 1, yearly tried one more, unplanned edit to `pricing.js` at 70 s (hardening plan lookups, an item from `FOLLOWUPS.md`), was refused, and decided to leave it. The desk handed it the file at 72 s; the message arrived with its `desk_finish` reply at 75 s, and finishing gave the file back.
- **One "modified since read"** (run 3, student, 34 s): Claude Code checks this before the desk's hook, while euro was editing `pricing.js`. The retry was refused by Native, and student edited the file later.
- **Sessions also claimed `FOLLOWUPS.md`** (runs 1 and 3), because the owner's `CLAUDE.md` asks every session to note follow-ups there. It was given back with the task, as designed.

**Harness changes for this rerun** (`run.mjs`): the "free now" pattern also matches the new wording, transcripts count "was handed to" messages (`handedAwaySeen`), the desk log adds `cycle-broken` and `handed-away` events and marks releases made when a task was reported done (`perTask`), and the native summary has per-run `refusals`, `handovers`, `cyclesBroken`, `releasesPerTask` and `everySessionFinished`. `results.json`'s `meta` (date, desk commit) now describes the rerun; the plain runs are from the original run at `edb99b3`, where the desk plays no part.

## Results (before the deadlock fix)

6 runs, 18 real sessions (9 per arm), 2026-11-29, Claude Code 2.1.332, `claude-opus-5-5` in every session. Mean, with the range in brackets. The native runs here are now in `raw/before-fix/` and `results-before-fix.json`; `results.json` holds the rerun.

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
- `raw/runN.json`: everything measured for one run, including the final files, the claims log, the questions and answers, and per-session transcript counts. Runs 1, 3 and 5 are the rerun after the deadlock fix.
- `raw/before-fix/run{1,3,5}.json`: the native runs from before the fix.
- `results.json`: `meta`, a `summary` per arm (mean, min, max) and the raw runs.
- `results-before-fix.json`: `results.json` as it was before the rerun.
