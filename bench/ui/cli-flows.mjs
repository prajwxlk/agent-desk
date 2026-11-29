/**
 * The Claude Code side of the UI benchmark: for each flow, the commands and keys
 * a person would use with five `claude --bg` sessions, counted from the real
 * CLI's --help (saved in bench/ui/cli/) and the official docs. Nothing here was
 * measured with sessions: the benchmark runs no real Claude Code session.
 *
 * Two ways are counted for each flow:
 *   agentView  `claude agents`, the full-screen list of background sessions (research preview)
 *   commands   plain shell commands: `claude agents --json`, `claude logs`, `claude attach`
 *
 * Row selection in agent view: the docs do not say which row is selected when it
 * opens, or the order inside a group. Counts use the best case (the row is
 * already selected, 0 arrow presses) and give the range.
 */

/** Keystroke-Level Model operator times in seconds (Card, Moran and Newell). K: average 40 wpm typist. */
export const KLM = { K: 0.28, P: 1.1, B: 0.1, H: 0.4, M: 1.35 };
export const klmSeconds = (ops) => Math.round(ops.reduce((s, o) => s + (KLM[o] ?? 0), 0) * 100) / 100;
const keys = (n) => Array(n).fill("K");
/** Typing a command and Enter, after deciding what to type. */
const typed = (text) => ["M", ...keys(text.length + 1)];
/** One decision, then one key. */
const press = () => ["M", "K"];

const DOCS = {
  agentView: "https://code.claude.com/docs/en/agent-view",
  interactive: "https://code.claude.com/docs/en/interactive-mode#review-changes-with-%2Fdiff",
  commands: "https://code.claude.com/docs/en/commands",
  permissions: "https://code.claude.com/docs/en/permissions#add-a-comment-when-you-answer-a-permission-prompt",
};

export const CLI_SOURCES = {
  installedVersion: "2.1.283 (Claude Code), the version on this machine",
  help: ["cli/help.txt (claude --help)", "cli/agents-help.txt (claude agents --help)", "cli/attach-help.txt (claude attach --help)", "cli/logs-help.txt (claude logs --help)"],
  docs: Object.values(DOCS),
  docsFetched: "2026-11-29",
  versionNote:
    "The docs describe the current release. Some features they describe are newer than 2.1.283: attach and logs by name (2.1.290), the /diff panel (2.1.287), the n: filter (2.1.287), commands sent as a peek reply to a working session (2.1.290). Counts below follow the docs.",
};

const ID = "a1b2c3d4"; // an 8-character short id, as `claude --bg` prints and `claude agents --json` lists

const FLOWS = [
  {
    id: 1,
    name: "See which sessions need you and why",
    source: "from the CLI help and docs, not measured",
    supported: "yes",
    agentView: {
      how: "With agent view open, sessions waiting on you sit in the Needs input group (yellow); the top line counts sessions by state.",
      steps: ["(agent view open) read the Needs input group"],
      commands: 0,
      screens: ["agent view"],
      shows:
        "A one-line summary per row, written by a Haiku-class model. Docs: 'a blocked row shows the question it's asking'. Space opens a peek panel with the exact question.",
      klmOps: [],
      toOpen: { steps: ["claude agents ⏎"], commands: 1, keystrokes: 14, modelledHumanTimeS: klmSeconds(typed("claude agents")) },
    },
    commands: {
      how: "`claude agents --json` lists each session's state and `waitingFor` (permission prompt, input needed, …) but not the question. `claude logs <id>` prints recent output for each waiting session.",
      steps: ["claude agents --json ⏎", `claude logs ${ID} ⏎`, `claude logs ${ID} ⏎`],
      commands: 3,
      screens: ["shell"],
      klmOps: [...typed("claude agents --json"), ...typed(`claude logs ${ID}`), ...typed(`claude logs ${ID}`)],
    },
    notVerified: [
      "What a Needs input row says for a permission prompt (the docs show only a question's row text).",
      "Whether `claude logs` output shows the pending question or permission dialog.",
    ],
    docs: [DOCS.agentView],
  },
  {
    id: 2,
    name: "See what each running session is doing right now",
    source: "from the CLI help and docs, not measured",
    supported: "yes",
    agentView: {
      how: "Working rows show what the session says it is doing. The row text updates at most every 15 s from the session's recent output, and the model writes a fresh summary at the end of each turn. Space on a row shows the full status sentence.",
      steps: ["(agent view open) read the Working group"],
      commands: 0,
      screens: ["agent view"],
      klmOps: [],
    },
    commands: {
      how: "`claude logs <id>` for each running session (ids from `claude agents --json`).",
      steps: [`claude logs ${ID} ⏎`, `claude logs ${ID} ⏎`],
      commands: 2,
      screens: ["shell"],
      klmOps: [...typed(`claude logs ${ID}`), ...typed(`claude logs ${ID}`)],
    },
    notVerified: [],
    docs: [DOCS.agentView],
  },
  {
    id: "2b",
    name: "Detail for one running session",
    source: "from the CLI help and docs, not measured",
    supported: "yes",
    agentView: {
      how: "Select its row and press Space: the peek panel shows the full status sentence (not the full transcript). Attach (→) to see the whole session.",
      steps: ["↓ × k to its row (k = rows above it; 0 in the best case)", "Space"],
      commands: 0,
      keystrokesRange: "1 to 5",
      screens: ["agent view", "peek panel"],
      klmOps: press(),
    },
    commands: {
      how: "`claude logs <id>`.",
      steps: [`claude logs ${ID} ⏎`],
      commands: 1,
      screens: ["shell"],
      klmOps: typed(`claude logs ${ID}`),
    },
    notVerified: [],
    docs: [DOCS.agentView],
  },
  {
    id: 3,
    name: "Answer a session's question",
    source: "from the CLI help and docs, not measured",
    supported: "yes",
    agentView: {
      how: "Select the row, Space to peek: the panel lists the choices by number above a reply input. Press the number, then Enter. No need to attach.",
      steps: ["↓ × k to its row (0 in the best case)", "Space", "1", "⏎"],
      commands: 0,
      keystrokesRange: "3 to 7",
      screens: ["agent view", "peek panel"],
      klmOps: [...press(), ...press(), "K"],
    },
    commands: {
      how: "`claude attach <id>` opens the session in the terminal; answer its dialog; Ctrl+Z drops back to the shell (← returns to agent view).",
      steps: [`claude attach ${ID} ⏎`, "⏎ on the chosen option (↓ to move first)", "Ctrl+Z"],
      commands: 1,
      screens: ["shell", "attached session"],
      klmOps: [...typed(`claude attach ${ID}`), ...press(), ...press()],
    },
    notVerified: ["Which choice is focused first in Claude Code's own question dialog."],
    docs: [DOCS.agentView],
  },
  {
    id: 4,
    name: "Answer a permission request",
    source: "from the CLI help and docs, not measured",
    supported: "yes, by attaching",
    agentView: {
      how: "A peek reply does not answer a permission prompt; the docs say to attach with → while the reply input is empty. Answer the dialog (Yes / Yes, and don't ask again / No), then ← to go back to agent view.",
      steps: ["↓ × k to its row (0 in the best case)", "→ (attach)", "⏎ on Yes", "← (back to agent view)"],
      commands: 0,
      keystrokesRange: "3 to 7",
      screens: ["agent view", "attached session"],
      klmOps: [...press(), ...press(), ...press()],
    },
    commands: {
      how: "`claude attach <id>`, answer the dialog, Ctrl+Z.",
      steps: [`claude attach ${ID} ⏎`, "⏎ on Yes", "Ctrl+Z"],
      commands: 1,
      screens: ["shell", "attached session"],
      klmOps: [...typed(`claude attach ${ID}`), ...press(), ...press()],
    },
    notVerified: ["That Yes is the option focused when the dialog opens (the docs say 'move to Yes or No')."],
    docs: [DOCS.agentView, DOCS.permissions],
  },
  {
    id: 5,
    name: "Review a finished session's change",
    source: "from the CLI help and docs, not measured",
    supported: "partly: report and diff yes; before and after pictures no",
    agentView: {
      how: "Space on the finished row shows its result (the session's final report: what it did and where the work is). For files and diffs, attach and run /diff: a panel lists changed files with added and removed line counts and each file's diff (needs fullscreen rendering, a 110-column terminal, v2.1.287+; otherwise a diff dialog). No before and after pictures: Claude Code has no built-in place for them.",
      steps: ["↓ × k to its row (k = rows above it)", "Space (result)", "→ (attach)", "/diff ⏎", "read; Esc", "← (back)"],
      commands: 1,
      keystrokesRange: "10 to 14",
      screens: ["agent view", "peek panel", "attached session", "diff panel"],
      klmOps: [...press(), ...press(), ...typed("/diff"), ...press(), ...press()],
    },
    commands: {
      how: "`claude attach <id>`, `/diff`, then Ctrl+Z. Or git in the session's worktree under .claude/worktrees/.",
      steps: [`claude attach ${ID} ⏎`, "/diff ⏎", "Esc", "Ctrl+Z"],
      commands: 2,
      screens: ["shell", "attached session", "diff panel"],
      klmOps: [...typed(`claude attach ${ID}`), ...typed("/diff"), ...press(), ...press()],
    },
    notVerified: ["The /diff panel on the installed 2.1.283 (the docs say the panel needs 2.1.287 or later)."],
    docs: [DOCS.agentView, DOCS.interactive, DOCS.commands],
  },
  {
    id: 6,
    name: "Hand a file from one session to another",
    source: "from the CLI help and docs, not measured",
    supported: "no",
    agentView: {
      how: "Claude Code has nothing like it. Background sessions write to their own git worktree by default, so two sessions never wait on one file: both change their copy and the clash shows up when you merge their branches, to resolve by hand. With worktree.bgIsolation set to none, both edit the same file with no warning. Nothing records who is editing a file or hands it over.",
      steps: [],
      commands: null,
      screens: [],
      klmOps: null,
      workaround:
        "Tell the sessions yourself: a peek reply to one ('wait, the other session is editing index.html'), and later another ('index.html is free now'). Nothing stops an edit in between.",
    },
    commands: null,
    notVerified: [],
    docs: [DOCS.agentView],
  },
];

/** Keystrokes and modelled time come from the operators, so the counts cannot drift from them. */
const counted = (p) =>
  p && p.klmOps
    ? {
        ...p,
        keystrokes: p.klmOps.filter((o) => o === "K").length,
        modelledHumanTimeS: {
          value: klmSeconds(p.klmOps),
          ops: p.klmOps.join(" "),
          how: "KLM operators for the counted keys only. The CLI's own response time is not included (not measured with sessions). A model, not a measurement.",
        },
      }
    : p && { ...p, keystrokes: null };

export const CLI_FLOWS = FLOWS.map((f) => ({ ...f, agentView: counted(f.agentView), commands: counted(f.commands) }));
