# Terminal parity: what the desk does for each thing the terminal does

Desk-started sessions run in a **session host** (`desk/server/src/host/`): one
detached Node process per session that drives Claude Code through the Agent SDK
(`query()` in streaming-input mode). It keeps running when the desk server
restarts, holds permission prompts and questions until the person answers, and
exits after `hostIdleMinutes` (default 60) with nothing to do; the next message
starts it again with `--resume`. Sessions started before this change, and any
started with `runtime: "bg"`, keep the `claude --bg` path.

The desk talks to a host over HTTP on 127.0.0.1 with a bearer token
(`data/sessions/<id>/host.json`): `GET /events?after=<seq>` (replayed, then live),
`POST /send`, `POST /control`, `POST /answer/:requestId`, `POST /shutdown`.

How each terminal capability is covered:

- **passthrough**: sent to Claude Code as the user's text, exactly as typed.
- **SDK**: a control request on the running session.
- **CLI**: a `claude` subcommand run by the desk server (`claude.ts`).
- **desk**: the desk's own UI.
- **terminal**: only Claude Code's full-screen terminal can do it; the desk lets go of the session and copies `claude --resume <id>`.

| In the terminal | In the desk | How |
| --- | --- | --- |
| Type a message | Console composer | SDK (`/send`); queued and delivered between turns, as before |
| Paste or drop an image | Composer (attach, paste, drop; up to 6, 5 MB each) | SDK (image blocks) |
| `@file` | `@` autocompletes from `git ls-files` | passthrough |
| `!command` | `!` in the composer runs it in the session folder; output goes with the next message | desk (as the terminal does: `<bash-input>`/`<bash-stdout>`) |
| Esc | Esc in the composer | SDK `interrupt` |
| Shift+Tab, `/permissions` | Shift+Tab, mode chip, header Mode menu | SDK `setPermissionMode` |
| `/model` | Model chip, `/model` picker, `/model <name>` | SDK `setModel` |
| `/compact [focus]`, `/clear`, `/context`, `/cost`, `/usage`, `/init`, `/review`, `/effort`, `/fast`, `/output-style`, `/config k=v`, `/reload-plugins` | `/` menu | passthrough (the menu lists `supportedCommands()`) |
| Skills, custom commands, plugin commands, MCP prompts | `/` menu, marked Skill, Plugin or MCP | passthrough |
| `AskUserQuestion` | Needs your answer (Overview and Console), one question at a time, multi-select | SDK (`canUseTool` → `updatedInput.answers`) |
| Plan approval (`ExitPlanMode`) | Needs your answer with the plan: approve, approve in Auto, approve with Accept edits, keep planning with a note | SDK (`canUseTool`; approval carries `setMode`) |
| Permission prompt, "don't ask again" | Permission card (Overview and Console) with the dialog's choices, edit command, deny with a note; held with no time limit | SDK (`canUseTool` → `updatedPermissions`, `updatedInput`) |
| `/mcp` | MCP chip: status, reconnect, enable, disable | SDK (`mcpServerStatus`, `reconnectMcpServer`, `toggleMcpServer`) |
| `claude mcp add/remove/list`, `/mcp` sign-in | Claude Code screen → MCP servers (HTTP, SSE, command; env, headers, scope; Sign in) | CLI (`mcp add-json`, `remove`, `list`, `login`) |
| `/plugin`, `claude plugin …` | Claude Code screen → Plugins (install, uninstall, enable, disable, update; marketplaces) | CLI (`plugin … --json`); running hosts get `reloadPlugins()` |
| `/skills`, `/agents` | Claude Code screen → Skills and agents | desk (reads skill, command and agent folders) |
| `/login`, `claude auth status` | Claude Code screen → Account | CLI (`auth status --json`, `auth login`) |
| `/status` | `/status` dialog | desk (from the session's init message) |
| `/rewind` (files) | `/rewind`: pick an earlier message, see what would change, rewind | SDK `rewindFiles` (file checkpointing is on) |
| `/export` | `/export` downloads Markdown | desk (from the transcript) |
| `/resume` | Command menu (Ctrl K) | desk |
| `/exit` | `/exit` ends the host; the conversation stays | SDK (host shutdown) |
| Watch the conversation | Console transcript: messages, thinking, tool calls with input and result, command output, compaction, turn cost | SDK messages (`includePartialMessages`, `--replay-user-messages`); history after the host exits from `getSessionMessages` |
| Context use, cost | Composer footer | SDK `getContextUsage`, turn results |
| Hear when it needs you or finishes | A short beep (two rising tones for "needs you", one for "done"); Sound on/off in the sidebar, remembered per browser; one tab beeps | desk (`alert` stream event, Web Audio) |
| `/theme`, `/terminal-setup`, `/vim`, `/hooks`, `/memory`, `/statusline`, `/ide`, `/doctor`, `/config` (dialog), `/keybindings`, `/logout`, … | Marked "Terminal only" in the `/` menu | terminal (`/terminal` hands the session over) |

What stays the same: the desk tools, hooks, stop gate, Native records and
columns work on top of the host exactly as for background sessions. Host
sessions do not use the `PermissionRequest` hook or deny `AskUserQuestion`:
`canUseTool` brings every prompt to the desk instead.

Settings: `runtime` (`host` or `bg`, env `DESK_RUNTIME`) and `hostIdleMinutes`
(env `DESK_HOST_IDLE_MINUTES`) in `desk/desk.config.json`. Host sessions run the
Claude Code bundled with the Agent SDK; `DESK_SESSION_CLAUDE_BIN` points them at
another binary (the tests use the fake).
