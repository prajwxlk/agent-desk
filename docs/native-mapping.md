# How the desk stores things in Native

Written in M0 against the engine at `c4edccfba9c9` (schema 94), on the `executor` tool surface.
Every row below was created with `records_write.create_record`, read back with `sql_read.query_sql`,
and read again after an engine restart. The example rows are copied from that run
(`desk/server/src/cli/m0-sample.ts`, scratch database).

Only `desk/server/src/native/repo.ts` knows these type and kind names.

## Summary

| On the page | Type / kind | Governed? | Home (placement) | Links |
| --- | --- | --- | --- | --- |
| Desk root | `Collection` / `folder` | yes | `native:root` | |
| Context (notes for everything) | `Collection` / `folder` | yes | desk root | |
| Project | `Collection` / `folder` | yes | desk root | |
| Session | `WorkItem` / `epic` | yes | its project | |
| Goal | `Outcome` / `milestone` | yes | its project | goal `relates_to` session |
| Change (asked, found or suggested) | `WorkItem` / `task` | yes | its project | change `part_of` session |
| Parked or suggested item | `WorkItem` / `task`, lifecycle `open` | yes | its project | item `part_of` session; a session started from it `derived_from` the item |
| Open question | `Annotation` / `comment`, lifecycle `open` | yes | Unfiled (comments follow their bearer) | question `part_of` session |
| Your answer | `Resolution` / `decision` | yes | its project | decision `relates_to` question, session and the change it unblocks |
| Message to a working session | `Annotation` / `comment`, lifecycle `open` until delivered | yes | Unfiled | message `part_of` session |
| Before and after | `Document` / `before-after` | **no** (honest new kind) | its project | pair `part_of` change |
| Context note | `Document` / `note` | yes | Context folder, its project, or its project plus a link to one session | note `relates_to` session for session scope |
| File a session edits (claimed while it edits) | `Document` / `note`, `desk.role = file` | yes | its project | none; the claim is Native's own claim tuple |
| Activity line, live session state, a refused edit (clash) | not stored | | | |

All desk-owned facets are namespaced `desk.*`. Every desk record carries `desk.role`, so the desk's own records can be told apart from anything else a person keeps in the same database.

## Where the engine disagreed with the plan

1. **Session is `WorkItem/epic`, not a new kind `agent-session`.** A kind the engine does not govern is stored but *quarantined*, and a quarantined kind cannot carry a lifecycle: `create_record` refuses with "lifecycle is not governed for WorkItem:agent-session". `epic` is governed and its definition fits honestly: "A work item whose achievement is entailed by completion of its constituent child work." A desk session is done when its planned tasks are. `desk.role = session` marks it as a desk session.
2. **Goal is `Outcome/milestone`, not `Outcome/goal`.** `goal` is not governed. The governed Outcome kinds are `impact`, `milestone` and `target`. `milestone` is "An outcome intended to become true once and remain durably true thereafter", which is what a session goal is.
3. **Open question is `Annotation/comment`.** Neither `Message/question` nor `Annotation/question` is governed. A `Message` also needs a Conversation, a fixed audience and an `expectation` facet. A comment is governed, attaches to exactly one bearer through one `part_of` link, starts `open`, and is resolved with `lifecycle: "resolved"` plus a `summary`. That makes "unanswered" a plain query: comments on the session with `desk.role = question` and `lifecycle = 'open'`.
4. **There is no "parked" lifecycle value.** The governed work-status values are `open` (available, not started), `in_progress`, `blocked`, `completed` and `closed` (ended without completion). Parked and suggested items are `open`; `desk.origin` says which. A dropped item is `closed`.
5. **Facet values cannot be booleans.** Only strings, numbers, objects (which need a declared shape) or `{value, vocab_ref}`. Flags are stored as the strings `"true"` and `"false"`; lists (files touched) as JSON text.
6. **Deleting needs a plan.** `records_delete.delete_record` is plan-required on this engine. The desk never deletes: it archives (`records_lifecycle.archive_record`) or closes.

## Lifecycle values the desk uses

| Record | Not started | In progress | Waiting | Done | Given up |
| --- | --- | --- | --- | --- | --- |
| Session (`epic`) | | `in_progress` | `blocked` while a question is open | `completed` after `desk_finish` | `closed` when you close it from the desk |
| Change (`task`) | `open` | `in_progress` | `blocked` while it waits on your answer | `completed` | `closed` |
| Parked or suggested item | `open` | `in_progress` once started | | `completed` | `closed` |
| Question (`comment`) | | | `open` | `resolved`, `summary` = your answer | |

## Done-when checks

Stored in the goal's body as a Markdown task list, under the one-sentence goal. One record, readable anywhere, and the desk rewrites it with one `body_set` when a check is met:

```text
Make the three plans comparable at a glance, so a visitor can pick one without scrolling.

- [x] Plans sit side by side and share the same rows
- [x] The recommended plan is marked
- [ ] The toggle works and remembers the choice
- [ ] The page reads well at phone width
```

Child records were the alternative. They would make each check linkable, but nothing links to a single check, and four extra records per session buy nothing the page shows.

## Fields per record

### Desk root and Context folder

`Collection/folder` named "Agent desk", home `native:root`, `desk.role = desk-root`. Inside it, a folder "Context" with `desk.role = context-root` holds notes that apply to everything.

### Project

`Collection/folder`, home = desk root.

| Field | Holds |
| --- | --- |
| `name` | Project name |
| `desk.role` | `project` |
| `desk.path` | Absolute path on disk |
| `desk.source` | `created`, `cloned` or `linked` |

```json
{"id":"6356c886-306b-4918-b649-e575ea628e88","type":"Collection","kind":"folder","name":"RankHive","lifecycle":null,"home_id":"f880d6a2-5919-46f3-8074-062d6645a36a","facets":"desk.path=/Users/me/agent-desk/projects/rankhive | desk.role=project"}
```

### Session

`WorkItem/epic`, home = its project.

| Field | Holds |
| --- | --- |
| `name` | Title |
| `lifecycle` | See the table above |
| `desk.role` | `session` |
| `desk.claude_session_id` | Claude Code's session id (a UUID the desk chooses and passes with `--session-id`) |
| `desk.short_id` | The short id `claude --bg` prints, used by `claude stop`, `logs`, `attach` |
| `desk.cwd` | Working folder the session was started in |
| `desk.place` | `here`, `worktree` or `cloud` |
| `desk.task` | The task text it was started with |
| `desk.permission_mode` | `claude --permission-mode` picked in New session; unset means `permissionMode` in `desk.config.json` |
| `desk.run_key` | The Native run this session claims files under (see "File" below) |
| `desk.finished_at`, `desk.summary`, `desk.pr_url`, `desk.tests` | Set by `desk_finish` |
| `desk.cloud_url` | Cloud sessions only |

```json
{"id":"89eaf131-326b-479d-9449-1d4a2583a14f","type":"WorkItem","kind":"epic","name":"Rebuild the pricing page","lifecycle":"in_progress","home_id":"6356c886-306b-4918-b649-e575ea628e88","facets":"desk.claude_session_id=1f0e2c9a-6d0b-4c11-9f39-2a77c1d4e8b5 | desk.cwd=/Users/me/agent-desk/projects/rankhive | desk.place=worktree | desk.role=session | desk.short_id=7c5dcf5d"}
```

### Goal

`Outcome/milestone`, home = its project, body = sentence plus checklist, link `relates_to` → session, `desk.role = goal`.

```json
{"id":"462104fe-f2f7-46ca-b971-a4008900cf3b","type":"Outcome","kind":"milestone","name":"Make the three plans comparable at a glance","lifecycle":null,"home_id":"6356c886-306b-4918-b649-e575ea628e88","facets":"desk.role=goal"}
```

### Change, found item, suggestion

`WorkItem/task`, home = its project, link `part_of` → session. One list, filtered by `desk.origin`.

| Field | Holds |
| --- | --- |
| `name` | Title |
| `summary` | Goal (found and suggested items, for the hover card) |
| `body` | Description |
| `lifecycle` | `open`, `in_progress`, `blocked`, `completed`, `closed` |
| `desk.origin` | `asked`, `found` or `suggested` |
| `desk.position` | Order in the plan (number) |
| `desk.files` | Files touched, JSON list |
| `desk.note` | Short note shown on the row |
| `desk.doing`, `desk.approach` | Plain-words headline and approach for the Working state |
| `desk.visible` | `"false"` when the change has nothing to capture |
| `desk.fixed`, `desk.found`, `desk.did` | Found items: whether it was fixed, what was found, what was done |
| `desk.started_session` | Id of a session started from this item |

```json
{"id":"d7016df4-2703-4efc-aeb1-433ee8179bbb","type":"WorkItem","kind":"task","name":"Plan cards side by side","lifecycle":"completed","home_id":"6356c886-306b-4918-b649-e575ea628e88","facets":"desk.files=[\"src/pricing/PlanCard.tsx\",\"src/pricing/plans.ts\",\"src/pricing/Pricing.tsx\"] | desk.origin=asked | desk.position=1 | desk.visible=true"}
{"id":"cfa2eceb-a9a4-49c8-9cf1-b780a488e943","type":"WorkItem","kind":"task","name":"Old plan names in the FAQ","lifecycle":"open","home_id":"6356c886-306b-4918-b649-e575ea628e88","facets":"desk.fixed=false | desk.origin=found"}
```

### Open question

`Annotation/comment`, one `part_of` link → session, `lifecycle = open`. The body is the readable question; `desk.question` holds the exact structure the page renders.

| Field | Holds |
| --- | --- |
| `name` | The question |
| `body` | Question, context, numbered options with consequences, the recommended one marked |
| `desk.role` | `question` |
| `desk.question` | JSON: `{question, context, options: [{title, consequence, recommended}]}` |
| `desk.change_id` | The change it blocks, if any |
| `lifecycle`, `summary` | `open`; on answer `resolved` with the answer as `summary` |

```json
{"id":"071eb484-9353-4ce1-9a6d-f42c0754b0b7","type":"Annotation","kind":"comment","name":"Show annual prices by default?","lifecycle":"resolved","home_id":"native:unfiled","facets":"desk.question={\"question\":\"Show annual prices by default?\",\"options\":[{\"title\":\"Default to annual\",\"consequence\":\"Shows the lower number first.\",\"recommended\":true}]} | desk.role=question"}
```

### Your answer

`Resolution/decision`, home = its project, `desk.role = answer`, body "Asked: … / Answer: …", links `relates_to` → question, session and the change it unblocks. `desk_begin` returns a project's decisions to every later session.

```json
{"id":"f0051d70-0a3c-440b-aa56-7b1c6ffbb435","type":"Resolution","kind":"decision","name":"Show annual prices by default","lifecycle":null,"home_id":"6356c886-306b-4918-b649-e575ea628e88","facets":"desk.role=answer"}
```

### Message to a working session

`Annotation/comment` on the session, `desk.role = message`, `lifecycle = open` until it is delivered in a desk tool response (or with `--resume`), then `resolved` with summary `delivered`. Stored, so a message survives a desk restart.

### Before and after

`Document/before-after`, home = its project, link `part_of` → change. The images live in `data/shots/`; `attach_from_url` only fetches public addresses, so local images cannot be attached. `Document/attachment` would need the bytes in Native's blob store.

| Field | Holds |
| --- | --- |
| `name` | Label ("Plan cards") |
| `desk.url` | Page captured |
| `desk.before_path`, `desk.before_sha256`, `desk.before_at` | Before image, relative to the workspace |
| `desk.after_path`, `desk.after_sha256`, `desk.after_at` | After image |
| `desk.reviewed` | `looks-right` or `change-asked` |

```json
{"id":"e0b3bc18-9c00-469b-9951-f0f5060eec7f","type":"Document","kind":"before-after","name":"Plan cards","lifecycle":null,"home_id":"6356c886-306b-4918-b649-e575ea628e88","facets":"desk.after_at=2026-11-28T09:31:00Z | desk.after_path=data/shots/9ab1.png | desk.after_sha256=9ab1e4… | desk.before_at=2026-11-28T09:12:00Z | desk.before_path=data/shots/2f6c.png | desk.before_sha256=2f6c0d… | desk.url=http://localhost:3000/pricing"}
```

### Context note

`Document/note`, `desk.role = context`, `desk.scope` = `all`, `project` or `session`. Home: the Context folder (all), the project folder (project), or the project folder plus a `relates_to` link to the session (session).

```json
{"id":"db92406e-88e0-4a96-889a-5337c94fd1b8","type":"Document","kind":"note","name":"Pricing notes","lifecycle":null,"home_id":"6356c886-306b-4918-b649-e575ea628e88","facets":"desk.role=context | desk.scope=project"}
```

### File (claimed while a session edits it)

`Document/note`, home = its project, `desk.role = file`. One record per file of the project's repository, created the first time a session edits it. Sessions hold it with Native's own claim protocol (`start_work`), so a second session's edit is refused by Native. Added 2026-11-29; the row below is from a throwaway desk run with the fake `claude`.

| Field | Holds |
| --- | --- |
| `name`, `desk.path` | Path from the top folder of the repository, with forward slashes. The same file in two worktrees of one repository is one record |
| `body` | One sentence saying what the record is for |
| claim (engine-owned) | Account, run key and time of the current holder; never a facet |

```json
{"id":"54a1d742-ea0f-48ac-b60a-786b885938b0","type":"Document","kind":"note","name":"index.html","lifecycle":null,"home_id":"c9395477-c098-4516-949b-bfb8024ed4f7","facets":"desk.path=index.html | desk.role=file"}
```

**Why `Document/note`.** No governed kind names a repository file: `artifact` is a saved presentation with a runtime adapter, `attachment` holds bytes in the blob store, `sheet` and `slides` are content forms. A note is "an ordinary authored prose or capture document", which is what this record is: a short note standing for one file. It needs no lifecycle, and claims leave lifecycle alone anyway. `WorkItem/task` was the other candidate (claims are usually on work), but a task records a commitment that completes, and a file never does. Claiming a `Document/note` was checked on a scratch database before building on it.

**Who holds it: the session's run.** Each desk session gets its own Native run the first time it edits a file: `coordination_write.set_intent` with `run_key: "new:<agent key of the desk's bootstrap run>"` mints it (returned in `run_context.run_key`, for example `ocelot-granary-36tkbr`) and records the session's intent. The key is kept in `desk.run_key` on the session record. Every claim call for that session carries that run key.

| Step | Native call (executor surface) |
| --- | --- |
| Claim before an edit | `coordination_write` `start_work.claim` `{record_id}` under the session's run. Already held by that run: `changed: false`. Held by another run: refused, `already claimed by run <key> (holder_tier=another_run_of_this_agent)` |
| Release when its task or the session is done | `coordination_write` `start_work.release` `{record_id}` under the holder's run |
| Hand a released file to the session that waited longest | `start_work.claim` `{record_id}` under that session's run, in the same step as the release (one lock per file in the desk) |
| Let it edit, and breaking a wait cycle (same-account takeover) | `start_work.release` `{record_id, expected_holder_run_key: <holder's run>}` under the waiting session's run, then `start_work.claim` under the same run. A stale expectation is refused |
| Who holds it | `coordination_read` `start_work.preview` `{record_id}` (`held_by_run_key`), or for every file at once `records_read` `query_record` with `include_coordination: true` (`work_state.target.run_key`, 50 a page) |

The claim tuple is not in the logical `records` relation, and `agent_activity_claims` returns no rows for the desk's stdio caller. Each claim and release appends one `record.updated` event under the acting run, so the history of a file reads with SQL:

```sql
SELECT p.value AS path, e.created_at, e.run_key, s.name AS session
  FROM content_events e
  JOIN facet_values p ON p.record_id = e.record_id AND p.key = 'desk.path'
  LEFT JOIN facet_values rk ON rk.key = 'desk.run_key' AND rk.value = e.run_key
  LEFT JOIN records s ON s.id = rk.record_id
 WHERE e.type = 'record.updated'
 ORDER BY e.local_seq
```

Claims never expire, so the desk gives files back itself (changed 2026-11-29, after `bench/edits` deadlocked in every desk run):

- **Per task.** When a claim is made, the desk notes the session's task in progress (its `in_progress` asked task, the most recently updated if there are several). A file handed to a session (below) is held for the task it was on when it was refused the file. Editing a file it already holds under another task does not move the claim: real sessions often edit a handed-over file while another task is in progress, then report the file's own task done. A claim with no task takes the task in progress at the session's next edit of that file. When the session reports a task `done` or `dropped` with `desk_task`, the desk releases the files claimed under that task, and any claim with no task noted. Claims under other tasks stay held. The task is kept in the desk's memory only, not in Native: after a desk restart every existing claim counts as "no task".
- **When the session is done.** Every file it holds, on `desk_finish`, Stop, Close, a merge, SessionEnd, when Claude Code reports the session stopped or failed, and at start for sessions that are finished, closed, stopped, merged or ended.
- **One waiter at a time.** A released file goes straight to the live session that has waited longest for it (the oldest refusal): the desk claims it under that session's run, clears its clash and sends "<path> is free now and is yours: you can edit it." It holds the file for the task it was on when it was refused. Every other waiter keeps waiting, now for the new holder. A waiter that is done, stopped or ended is skipped. Before this, every waiter was told "free now" at once, and two waiters of two files could each grab one and deadlock again.
- **Wait cycles.** After each refused edit, and after each handover, the desk follows the waits: who holds the file, which file that holder waits for, who holds that, and so on (`findWaitCycle` in `claims.ts`). If the chain comes back, it is a cycle. The desk takes the wait whose waiter has waited longest, hands that file from its holder to its waiter with the same-account takeover, and tells the previous holder "<path> was handed to "<session>" so the two of you don't wait on each other. You'll be told when it is free again." The previous holder now waits for that file. If the refused session is the one handed the file, its edit goes ahead.

Neither Native nor the desk stores the waits. A refused edit (the clash) is live state and is never stored.

## Links from the example run

```text
question     part_of     session
parked item  part_of     session
change       part_of     session
before-after part_of     change
goal         relates_to  session
decision     relates_to  question
decision     relates_to  session
```

## How reads work

The desk reads with `sql_read.query_sql` over the logical relations `records`, `facet_values` and `links`: one query for every session card, a few for a session page. Writes go through `records_write.create_record` / `update_record` and `records_lifecycle.archive_record`. Every call carries the `run_key` the engine's `bootstrap` returned, so one desk server process is one inspectable run in Native.

## Recall (`desk_recall`)

A working session can ask about earlier and parallel work at any time with `desk_recall` (plain words, optional files, scope `project` or `all`). Probed on a scratch database at `c4edccfba9c9`.

**Text matching is Native's own search: `records_read.search {query, scope, limit}`.** It is FTS5 over record names and bodies (`porter unicode61`, so "prices" matches "pricing"), ranked by a corpus-independent score (lower is better; a name hit outranks a body hit), with a snippet that marks matched words in `[brackets]`. `scope` is a record address whose subtree bounds the search. When fewer than five records match, it adds `near_misses`: `name_prefix` (a typed prefix of a name word), `name_infix` (mid-word name matches, such as camelCase identifiers) and `tree_siblings`. Each call took 2 to 3 ms on the debug build.

Why `search` and not SQL: the FTS tables (`records_fts`, `records_name_idx`) are not part of `query_sql`'s logical catalog, and `query_record` only has `name_contains`, a substring filter on names.

**What the desk does with it** (`recall` block in `repo.ts`, shaping in `src/recall.ts`):

1. Native ANDs every word (`"what did we decide about annual prices"` finds nothing; `"annual prices"` finds the decision). So the desk drops small words ("what", "did", "about", …) and keeps at most six.
2. One `search` with all the words, scoped to the project's folder and to the Context folder (scope `all`: the desk root). If that finds fewer than 8 desk records, one `search` per word.
3. Hits are merged: records that match more of the words first, full-text hits before near misses (`name_prefix` and `name_infix`, taken from one-word searches only; `tree_siblings` are not matches), then Native's score.
4. The cached desk graph keeps only desk records in scope (decisions, context notes, tasks and found or suggested items, goals and sessions; never the asking session's own plan) and shapes at most 8 of them: kind, title, session, excerpt of at most 240 characters, when, status, and files for tasks.

**What Native's index holds, and what it does not.** Names and bodies only:

| Record | Searchable text |
| --- | --- |
| Decision | name "question: answer"; body with the question, its context and the answer |
| Context note | title and body |
| Session | title; body = the task it was started with |
| Goal | the sentence and the checklist |
| Change | title only (its body is empty) |
| Found or suggested item | title and description (body) |

Not searchable: `summary` (a found or suggested item's goal) and every facet: `desk.note`, `desk.doing`, `desk.approach`, `desk.files`, `desk.found`, `desk.did`. A task is found by its title, not by what it said it was doing, though the excerpt shows `doing`, `approach` and `note`. Open questions are comments in Unfiled, outside the project's subtree; once answered they are found as decisions.

**Files and working now come from the graph, not from search.** For each path given, the tasks whose `desk.files` list it (a relative path matches an absolute or longer one that ends with it), newest first. `working_now` (also returned by `desk_begin`) lists the other sessions of the same project that are not finished, closed, merged, stopped or ended: title, goal, current task and its `doing` line, and files reported so far. Each entry also has `holding`, the files that session holds a claim on right now, read from Native's work state (`records_read.query_record` with `include_coordination`, the same read as the claims section), and the reply has `being_edited` for any asked-about file another session holds. A session whose edit was refused can see who is editing the file and on which task in one lookup.
