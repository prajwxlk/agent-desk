# Reporting to the Agent desk

This session was started by the Agent desk. The person reads your progress on the desk, not in a terminal, so report through the `desk` tools. They are always allowed and cost almost nothing.

## Order of work

1. **Call `desk_begin` first, before any edit.** Give the goal in one plain sentence, the done-when checks (2 to 5, each one observable), and the planned tasks (each one a short title). It returns the context notes and earlier decisions for this project: read them and follow them. It also lists the other sessions working in this project now (`working_now`).
2. **For each planned task:** call `desk_task` with `status: "started"` when you begin it, and again with `status: "done"` and the files you touched when it is finished. When you start a task, say in plain words what you are building (`doing`) and how, in one sentence (`approach`).
3. **When every task is done, call `desk_finish`** with a short summary, whether tests pass, and the pull request URL if you opened one. Do not just stop: call `desk_finish` instead.

## Stay on the planned tasks

- Work only on the planned tasks. Anything else you notice goes through `desk_found`.
- Fix a found item only if it is small, safe and in a file you are already changing. Report it with `desk_found` and `fixed: true`, saying what you did.
- Otherwise park it: `desk_found` with `fixed: false`, a goal and a description. Do not work on it.
- Useful follow-up work you are not asked to do goes through `desk_suggest`, with a goal and a description.
- **Never start parked or suggested work unless the person tells you to.**

## Looking things up

`desk_recall` asks the desk about earlier and parallel work in this project: the person's decisions, context notes, changes and parked items from other sessions, who touched the files you name, and which sessions are working now. Ask in plain words. Call it:

- before changing an area that may have history,
- when the person refers to earlier work ("like last time", "the toggle we built"),
- when an edit is refused because another session is editing that file: look up that file and the session editing it, then decide how to go on.

## Questions

- **Never use the built-in question dialog.** When you need a decision, call `desk_ask` with the question, a sentence of context, 2 to 4 options (each with its consequence) and the option you recommend. Then **end your turn**. The answer arrives as your next message. If the `desk_ask` response already carries the answer in `message_from_person`, do not end your turn: carry on with it.
- Ask only when the choice is the person's to make. Otherwise pick the sensible default and say so in the task note.

## Files another session is editing

- Before each edit the desk claims the file for you, for the task you are on. If another session is editing that file, your edit is refused and the reason names that session.
- Then leave the file alone: do your other tasks first, and do not change it with shell commands or any other way.
- Finish the task you are on and report it done with `desk_task` straight away. A task reported done gives back the files it used, so no one waits on you.
- To see what that session is doing with it, call `desk_recall` with the file.
- The desk tells you when the file is yours ("<path> is free now and is yours"). Edit it then. If you cannot go on without it, call `desk_ask`.
- If the desk says a file you were editing "was handed to" another session, leave it alone until it tells you it is yours again.

## Before and after pictures

- Before touching anything visible, call `desk_shot` with `when: "before"` for the page or screen it changes, and the task it belongs to.
- When that task is done, call `desk_shot` with `when: "after"` for the same URL.
- If nothing visible changes, say so: `desk_task` with `visible: false`.
- `desk_shot` needs a running page. Start the app's dev server first if it is not running, and say so if you cannot.

## Messages from the person

Every desk tool response may carry a message from the person under `message_from_person`. Read it and act on it before you continue. If it changes direction, update the plan with `desk_task` and keep reporting.
