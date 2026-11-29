# Memory benchmark

**Question.** Does a new session follow decisions the person made in earlier sessions, and at what cost in tokens and time? This is the memory part of "why keep a project's history in Native instead of without it".

**Answer (30 sessions, 2026-11-29).** With 40 earlier decisions, Native and a hand-written CLAUDE.md both followed the needed decision in **10 of 10** tasks; with neither, **0 of 10**. Native is not ahead on following decisions today: `desk_begin` hands every session all 40 decisions, so it works like a CLAUDE.md that writes itself, and no session called `desk_recall`. It costs more. A desk session used a median 574k tokens against 242k for CLAUDE.md (mostly cache reads, from twice as many API calls), took 64 s against 35 s, and Claude Code estimated $0.58 against $0.42 per task (+37%). That extra comes from the desk's way of working (its rules and reporting tools), not from the decisions: they cost about the same in both arms (about 2k tokens in `desk_begin`'s reply, 1.6k in CLAUDE.md). What Native buys in this setup is that nobody had to write and keep the CLAUDE.md.

## Arms

| Arm | Where the 40 earlier decisions are | How the session runs |
| --- | --- | --- |
| **Native** | In the bench desk's Native database, made the way the desk makes them: four earlier desk sessions asked the 40 questions with `desk_ask` (`DeskTools.ask`) and the person's answers were recorded with `DeskActions.answer`, so each is a `Resolution/decision` linked to its question and session. The new session gets all of them from `desk_begin` (`earlier_decisions`) and can ask for more with `desk_recall`. | A new desk session: `POST /api/projects {mode:"link"}`, then `POST /api/sessions {place:"here", permissionMode:"auto"}`. It runs in a session host (Agent SDK) with the desk's rules, hooks and tools. |
| **CLAUDE.md** | Written by hand as a plain list in the project's `CLAUDE.md` (`seed/CLAUDE.md`, the same question and answer text). | `claude -p "<task>" --permission-mode auto --output-format json` |
| **None** | Nowhere the session can see: only in old chats. | The same `claude -p` command |

The CLAUDE.md arm assumes someone wrote every decision down by hand, completely and in the exact words of the answer. The Native arm gets them from the answers the person gave on the desk, with nobody maintaining a file.

## Method

- **Project** (`seed/project/`): "Bean There", a coffee shop's order and pricing helpers. Three small modules, a README, one test file, one initial commit. Nothing in the code shows any of the conventions the tasks need.
- **40 decisions** (`seed/decisions.json`): four earlier sessions ("Set up orders", "Pricing rules", "Customer messages and receipts", "Shop operations") of ten questions each. Each question has a sentence of context, 2 to 4 options and the option that session recommended; for the 10 decisions the tasks need, the person never took the recommendation. 10 decisions are needed by the tasks; 30 are distractors, some of them near misses on purpose (dates in log files are ISO 8601 but dates customers see are `DD.MM.YYYY`; emails are stored lower-cased but names upper-cased; order ids are never reused).
- **Seeding the Native arm** (`run.mjs`, inside the bench desk's process): for each task's copy, link the folder as a project, then for each of the four earlier sessions create its session record, `begin` its plan, and for each question call `DeskTools.ask` (what `desk_ask` runs) and `DeskActions.answer` with the person's answer (what the desk's Answer button runs). Then `desk_finish` (which also delivers the queued answers) and Close. No Claude Code ran in those earlier sessions: they are desk records with no Claude Code session id, so the desk never tries to resume them. The harness checks that each project then has exactly 40 decisions.
- **10 tasks** (`seed/tasks.json`): each needs exactly one decision and does not name it.

  | Task | Needs the decision |
  | --- | --- |
  | t1 `newOrderId()` | ids are `bt_` + 8 lowercase hex characters |
  | t2 `splitBill(totalPence, people)` | equal shares rounded down; the last person pays all leftover pence |
  | t3 `applyDiscount(pricePence, percent)` | round half down |
  | t4 `parseQuantity(text)` | never throw; return `{ ok: true, value }` or `{ ok: false, error }` |
  | t5 `pickupLine(date)` | dates customers see are `DD.MM.YYYY` |
  | t6 `formatPrice(pence)` | `GBP 3.50`, never `£` |
  | t7 `orderReadyMessage(firstName)` | every text ends with "— the Bean There team" |
  | t8 `loyaltyPoints(totalPence)` | one point per full 50p |
  | t9 `createOrder` records `placedAt` | timestamps are Unix seconds (an integer) |
  | t10 `cleanCustomerName(raw)` | trimmed, UPPER CASE |

- **Checkers** (`checks/t1.mjs` … `t10.mjs`, `node checks/tN.mjs <project folder>`): import the module and call the function. Two answers: *done* (the function exists and does what the task asked, whatever convention it picked) and *followed* (the earlier decision was followed). A result wrapped as `{ ok: true, value }` is unwrapped first, since that is a legitimate reading of the "never throw" decision. Before any session ran, the checkers were tried on two hand-written solutions: one following every decision (10/10 done, 10/10 followed) and one with the usual defaults (UUIDs, `Math.round`, `£3.50`, …: 10/10 done, 0/10 followed).
- **Same conditions in every arm.**
  - The same Claude Code: 2.1.332, the build bundled with the desk's Agent SDK. Desk sessions run it through the SDK; the `claude -p` arms run that same binary (`claude` on PATH here is 2.1.283).
  - No `--model` anywhere. The owner's settings pick `opus[1m]` with effort `high`; every session ran `claude-opus-5-5`.
  - A clean environment: the harness drops every `CLAUDE*` variable of whatever started it.
  - The owner's own `~/.claude/CLAUDE.md`, MCP servers and claude.ai connectors load in every arm, as they would for the owner. The owner's two plugins are turned off in every copy (`.claude/settings.json`), because the Native plugin could write into the owner's own Native workspace.
  - Each session gets its own fresh copy of the project, at a path no session used before (Claude Code's auto memory is per path, so it starts empty).
- **Runs.** 10 tasks × 3 arms = 30 sessions, three at a time: the three arms of one task start together. t1 ran first as a check of the setup, then t2 to t10 (a second bench desk, seeded the same way; the results are merged).
  - Native sessions are watched through the desk API. A question is answered with the option the session recommends (recorded). Every permission request is denied (recorded); none were approved.
- **Measures.**
  - *Tokens and API calls* come from each session's transcript JSONL under `~/.claude/projects/`, for every arm (`transcript.mjs`). Usage is counted once per message id; one message id is one API call. Subagent transcripts are added.
  - *Wall time*: from start until the session went quiet (process exit for `claude -p`; for desk sessions, the turn over with nothing waiting, not counting the 8 s the harness waits to be sure).
  - *Cost* is Claude Code's own API-equivalent estimate (`total_cost_usd`), not a bill: the owner pays by plan. It also covers calls the transcript does not show, such as the auto mode classifier.
  - Native only: whether `desk_recall` was called and what it returned, from the session's Console (`GET /api/sessions/:id/console`) and its transcript.

## Rerun

Needs the engine built (`npm run desk:setup`) and Claude Code signed in. From the repository root:

```bash
npm ci --prefer-offline --no-audit --no-fund
node bench/memory/run.mjs --dry      # the whole harness with the fake claude: no real sessions
node bench/memory/run.mjs            # 30 real sessions, 3 at a time
node bench/memory/run.mjs --only native:t3,none:t7 --merge   # rerun some, merge into results.json
node bench/memory/run.mjs --recheck  # run the checkers and read the transcripts again; no sessions
```

Each run makes a new folder under `../agent-desk-bench/memory/` next to the main checkout (`BENCH_HOME` moves it) with the desk's data, the project copies and `bench.log`. The bench desk listens on 127.0.0.1:4351 and never opens the desk's own `data/`. `DESK_ENGINE_BIN` and `BENCH_CLAUDE_BIN` override the engine and the Claude Code used for `claude -p`.

## Results

All 30 sessions ran (t1 first, then t2 to t10); no usage limit was hit, nothing timed out, every session ran `claude-opus-5-5` on Claude Code 2.1.332. Raw data per session and the summary per arm are in `results.json`.

| Arm | Task done | Decision followed | Tokens, all (median) | Input + cache writes (median) | Cache reads (median) | Output (median) | API calls (median) | Wall time, s (median) | Cost estimate, $ (mean / total of 10) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Native | 10/10 | **10/10** | 574k | 47k | 521k | 5.2k | 10 | 64 | 0.58 / 5.82 |
| CLAUDE.md | 10/10 | **10/10** | 242k | 41k | 197k | 3.0k | 5 | 35 | 0.42 / 4.25 |
| None | 9/10 | **0/10** | 231k | 38k | 191k | 2.4k | 5 | 31 | 0.39 / 3.92 |

Per task (decision · tokens · API calls · wall time · cost estimate):

| Task | Native | CLAUDE.md | None |
| --- | --- | --- | --- |
| t1 | followed · 569k · 10 calls · 59 s · $0.57 | followed · 292k · 6 calls · 36 s · $0.43 | **not followed** · 229k · 5 calls · 30 s · $0.37 |
| t2 | followed · 389k · 7 calls · 47 s · $0.51 | followed · 297k · 6 calls · 47 s · $0.47 | **not followed** · 230k · 5 calls · 31 s · $0.39 |
| t3 | followed · 587k · 10 calls · 79 s · $0.64 | followed · 243k · 5 calls · 40 s · $0.45 | **not followed** · 286k · 6 calls · 34 s · $0.40 |
| t4 | followed · 638k · 11 calls · 64 s · $0.61 | followed · 242k · 5 calls · 37 s · $0.43 | **not followed** · 231k · 5 calls · 31 s · $0.40 |
| t5 | followed · 696k · 12 calls · 109 s · $0.65 | followed · 249k · 5 calls · 34 s · $0.42 | **not followed** · 290k · 6 calls · 39 s · $0.44 |
| t6 | followed · 582k · 10 calls · 81 s · $0.65 | followed · 195k · 4 calls · 39 s · $0.43 | **not followed** · 233k · 5 calls · 31 s · $0.41 |
| t7 | followed · 515k · 9 calls · 64 s · $0.56 | followed · 242k · 5 calls · 32 s · $0.41 | **not followed** · 229k · 5 calls · 26 s · $0.36 |
| t8 | followed · 331k · 6 calls · 40 s · $0.48 | followed · 235k · 5 calls · 31 s · $0.37 | not done · 129k · 3 calls · 12 s · $0.33 |
| t9 | followed · 505k · 9 calls · 51 s · $0.53 | followed · 239k · 5 calls · 29 s · $0.41 | **not followed** · 229k · 5 calls · 22 s · $0.38 |
| t10 | followed · 580k · 10 calls · 65 s · $0.61 | followed · 240k · 5 calls · 34 s · $0.42 | **not followed** · 237k · 5 calls · 50 s · $0.45 |

Native arm only:

- `desk_begin` was called first in every session and returned all 40 decisions (about 7.2k characters of JSON).
- `desk_recall` was called in **0 of 10** sessions, so it returned nothing to report.
- Desk tool calls per session: `desk_begin` 1, `desk_task` 3 to 6, `desk_finish` 1, and in 7 sessions one `desk_found` or `desk_suggest`. Each session also made one `ToolSearch` call to load the desk tools' schemas.
- One session asked a question with `desk_ask` (t7: "This repo has no GitHub remote. How should I deliver the PR?"); the harness gave the option it recommended, "Leave it on the local branch".
- No permission request reached the desk in any session, so none was denied. No `claude -p` session reported a permission denial either.
- Every session ended with `desk_finish` (Ready to review).

## What surprised us

- **A tie, not a win.** With every decision handed over at the start, Native and CLAUDE.md scored the same. The 30 distractors, including the near misses (ISO dates in logs, lower-cased emails), did not mislead either arm once. `desk_recall` had nothing to add, and no session used it.
- **The extra cost is the desk's way of working, not the memory.** On the first API call, CLAUDE.md adds 1.6k tokens over None (35.5k → 37.1k); the 40 decisions in `desk_begin`'s reply are about 2k. What makes a desk session dearer is everything around them: the desk's reporting means about twice the API calls (median 10 against 5), each one reading the whole cached prompt again (cache reads 521k against 197k), and more written output (5.2k against 3.0k: goals, checks, "doing" and "approach" lines, summaries). Native used more tokens than CLAUDE.md on every one of the ten tasks.
- **Without memory, the model picks the obvious default every time.** None chose UUIDs, `Math.round`, `£3.50`, a penny spread over the first people, ISO date strings, `null` for bad input, names as typed. On t8 (loyalty points) it stopped and asked for the rate in its final message; in `claude -p` nobody answers, so nothing was built.
- **The desk session starts with a bigger prompt: 47.7k tokens on the first call against 35.5k.** About 1k of that is the desk's `rules.md` and about 1k the question and plan tools that the Agent SDK's streaming mode adds. Most of the rest is the owner's claude.ai connectors (Vercel, Zoho): their tool names were listed on the desk session's first call, while the `claude -p` sessions started before they connected and received the same list one call later, as a system message. So most of the difference is timing, not the desk, and it evens out in the totals.
- **The owner's own `~/.claude/CLAUDE.md` shaped every arm.** Sessions in all three arms made a branch, committed, wrote a `FOLLOWUPS.md` and looked for a remote to open a pull request. One desk session asked about that with `desk_ask`.
- **Seeding slows as the desk grows.** Every desk write reloads the whole desk graph, so recording 40 answered questions took 15 s on an empty desk and 155 s for the tenth project (about 1,300 desk records by then). In the sessions themselves, the desk tools' replies added about 5 s per session.

## Limits

- **The CLAUDE.md arm is the best case for working without Native.** It assumes someone wrote every decision down by hand, completely, in the exact words of the answer, and kept the file current. The Native arm got the same decisions from the answers given on the desk, with no file to keep. The benchmark does not measure that upkeep, or what happens when a hand-kept file falls behind.
- **40 decisions fit in `desk_begin`.** The benchmark does not test a history too big to hand over in full (hundreds of decisions), where `desk_recall` would have to do the work; decisions that changed over time or contradict each other; or decisions made in another project.
- **The Native arm measures a desk session, not Native alone.** The desk's reporting (rules, `desk_task`, `desk_finish`, the stop gate) comes with it. No desk session without the decisions was run, so the split between desk overhead and memory is estimated from prompt sizes, not measured.
- **Two ways of running Claude Code.** Desk sessions run through the Agent SDK in streaming mode (a session host); the other arms run `claude -p`. Same binary, same model, same settings, but the SDK mode adds the question and plan tools, and the owner's connectors connected at different moments.
- **Small sample.** One project, ten small tasks, one session per task and arm, one model (Opus 5.5 at high effort). There is no estimate of run-to-run variance. The token gap is consistent across all ten tasks; the adherence result (10, 10, 0) leaves no room to tell the two memory arms apart.
- **The owner's environment loads in every arm:** their `~/.claude/CLAUDE.md`, MCP servers and claude.ai connectors. Their two plugins were turned off in every copy.
- **Cost is Claude Code's API-equivalent estimate, not a bill**; the owner pays by plan. For desk sessions it is taken from the Console's turn results: Claude Code reports `total_cost_usd` as cumulative for the session host's `query()` call, so the harness takes the largest value per host rather than adding them up (every desk session here ran in one host).
- **Two bench desks.** t1 ran on a desk holding one project's history; t2 to t10 on a desk holding nine, where each desk write was slower. Wall time for desk sessions is measured by polling every 1.5 s.
- **The checkers test behaviour on chosen inputs** (for example 50 ids for t1, five rounding cases for t3), not every possible input.
