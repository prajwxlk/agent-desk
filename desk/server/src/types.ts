/**
 * Shapes the desk server returns to the UI. Shared with desk/web (imported as @server/types).
 * Nothing here names a Native type or kind: that mapping lives in native/repo.ts only.
 */

export type Place = "here" | "worktree" | "cloud";
/** Values of `claude --permission-mode`. */
export type PermissionMode = "default" | "acceptEdits" | "auto" | "plan" | "bypassPermissions" | "dontAsk" | "manual";
export type Column = "needs" | "running" | "review" | "ended";

/** Where a session stands, combining Claude Code's live state with what Native holds. */
export type SessionState =
  | "starting" // launched, nothing reported yet
  | "working" // the CLI reports working
  | "asking" // an unanswered question is open
  | "blocked" // the CLI reports blocked (permission prompt or input)
  | "failed" // the CLI reports failed
  | "finished" // desk_finish was called and no question is open
  | "idle" // the turn ended without desk_finish or a question
  | "stopped" // stopped from the desk
  | "ended" // the session process ended
  | "cloud"; // a cloud session: launched only, no reporting in v1

export type ItemStatus = "todo" | "running" | "waiting" | "done" | "parked" | "fixed" | "dropped";
export type ItemOrigin = "asked" | "found" | "suggested";

export interface ProjectDTO {
  id: string;
  name: string;
  path: string;
  sessionCount: number;
}

export interface QuestionOption {
  title: string;
  consequence: string;
  recommended?: boolean;
  tag?: string;
}

export interface QuestionDTO {
  id: string;
  question: string;
  context: string;
  options: QuestionOption[];
  askedAt: string;
  /** The change it blocks, if the session named one. */
  changeId?: string;
}

export interface AnswerDTO {
  id: string;
  questionId: string;
  answer: string;
  answeredAt: string;
}

export interface CheckDTO {
  text: string;
  met: boolean;
}

export interface GoalDTO {
  id: string;
  sentence: string;
  checks: CheckDTO[];
}

export interface ItemDTO {
  id: string;
  title: string;
  origin: ItemOrigin;
  status: ItemStatus;
  /** Short phrase shown on the row: "3 files", "Waiting on you", "Parked". */
  note: string;
  files: string[];
  /** For found or suggested items: the hover card. */
  goal?: string;
  description?: string;
  /** For a found item that was fixed: what was found and what was done. */
  found?: string;
  did?: string;
  /** "Found while building the plan cards. Not started." */
  originLine?: string;
  /** Plain-words line for the Working state headline. */
  doing?: string;
  approach?: string;
  visible?: boolean;
  /** A session started from this item, if any. */
  startedSessionId?: string;
  updatedAt: string;
}

export interface ShotDTO {
  url: string; // served by the desk server: /api/shots/<file>
  capturedAt: string;
  sha256: string;
  pageUrl?: string;
}

export interface ShotPairDTO {
  id: string;
  changeId?: string;
  label: string;
  before?: ShotDTO;
  after?: ShotDTO;
  /** Placeholder text when a side is missing, for seeded sample pairs. */
  sample?: { before?: string; after?: string };
  reviewed?: "looks-right" | "change-asked";
}

export interface NoteDTO {
  id: string;
  title: string;
  body: string;
  scope: "all" | "project" | "session";
  scopeId?: string;
  scopeName: string;
  updatedAt: string;
}

export interface ActivityDTO {
  at: string;
  /** Monospace line: "Edit src/pricing/BillingToggle.tsx" */
  line: string;
  /** Plain words: "Edited BillingToggle.tsx" */
  text: string;
}

export interface BlockedDTO {
  kind: "permission" | "input" | "failed" | "untrusted" | "other";
  text: string;
  /** Command to copy when the answer must be given in a terminal. */
  command?: string;
  permission?: PermissionDTO;
  /**
   * A prompt only Claude Code's own dialog holds (the desk restarted while it
   * waited, for example). Answered from the desk by stopping and resuming the session.
   */
  stranded?: StrandedDTO;
}

export interface PermissionDTO {
  id: string;
  toolName: string;
  summary: string;
  input: unknown;
  askedAt: string;
  /** "Yes, and don't ask again for …" choices, as Claude Code's dialog offers them. */
  options?: Array<{ id: number; label: string }>;
}

export interface StrandedDTO {
  toolName: string;
  summary: string;
  input: unknown;
}

export interface SessionCardDTO {
  id: string;
  ref: string;
  title: string;
  project: { id: string; name: string };
  place: Place;
  state: SessionState;
  column: Column;
  createdAt: string;
  updatedAt: string;
  /** When the current state began: "asked 12 min ago", "finished 4 min ago". */
  stateSince: string;
  /** One state line: the question, the current step, or the pull request. */
  stateLine: string;
  progress: { done: number; total: number };
  /** "3 of 6 tasks · 2 found" */
  meta: string;
  goal?: string;
  question?: QuestionDTO;
  blocked?: BlockedDTO;
  /** For the hover card. */
  preview: {
    now: string;
    latest: string;
    changes: string;
    shots: { captured: number; total: number; pairs: ShotPairDTO[] };
    suggestedCount: number;
    notesCount: number;
  };
  prUrl?: string;
  claudeId?: string;
  cloudUrl?: string;
  /** The permission mode picked for this session, or the desk's default. Not for cloud sessions. */
  permissionMode?: PermissionMode;
  /** The mode Claude Code last reported in a hook, when known. */
  liveMode?: PermissionMode;
  /** A mode picked mid-turn, waiting for the session's next step. */
  modeSwitching?: boolean;
  /** --- claims --- The first file this session waits for: its edit was refused while another session holds it. */
  clash?: ClashDTO;
}

// --- claims ---
/** An edit Native refused because another session holds the file. Live only, never stored. */
export interface ClashDTO {
  /** The file's record in Native. */
  fileId: string;
  /** Relative to the top folder of the project's repository. */
  path: string;
  /** The session holding it, when it is a desk session. */
  holderId?: string;
  holderTitle: string;
  since: string;
}

/** A file a session holds in Native while it edits it. */
export interface HeldFileDTO {
  fileId: string;
  path: string;
}

export interface SessionPageDTO {
  card: SessionCardDTO;
  goal?: GoalDTO;
  changes: ItemDTO[];
  found: ItemDTO[];
  suggested: ItemDTO[];
  shots: ShotPairDTO[];
  notes: NoteDTO[];
  answers: AnswerDTO[];
  /** Working state: what it is building, the approach, and the last things it did. */
  working?: { doing: string; approach: string; activity: ActivityDTO | null; latest: ActivityDTO[] };
  /** Finished state. */
  finished?: { summary: string; prUrl?: string; testsPass?: boolean; filesChanged: number };
  filesChanged: number;
  testsPass?: boolean;
  /** Ids of sessions that need you, in Home order, for the "next" button. */
  needsYou: string[];
  cwd?: string;
  attachCommand?: string;
  /** --- claims --- Files it holds in Native, and the ones it waits for. */
  files?: { held: HeldFileDTO[]; clashes: ClashDTO[] };
}

export interface StreamEvent {
  type: "sessions" | "session" | "activity" | "notes" | "projects" | "toast";
  sessionId?: string;
  activity?: ActivityDTO;
  message?: string;
}
