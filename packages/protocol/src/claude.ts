import { Schema } from "effect";
import { TranscriptItem } from "./transcript";

export const claudeSessionsFeature = "claude-sessions";
export const codexSessionsFeature = "codex-sessions";
export const ultracodeFeature = "ultracode";
export const fable52Feature = "claude-fable-5-2";
export const claudeSessionDays = 30;
export const maxClaudeSessions = 1_000;
export const maxImportSessions = 20;
export const maxProjectImports = 100;
export const maxImportItems = 300;
export const maxImportBytes = 512 * 1024;

export const sessionSources = ["claude", "codex"] as const;
export const SessionSource = Schema.Literals(sessionSources);
export type SessionSource = typeof SessionSource.Type;

export const sessionSourceLabels: Record<SessionSource, string> = {
  claude: "Claude Code",
  codex: "Codex",
};

export function sourceOf(session: { readonly source?: SessionSource }) {
  return session.source ?? "claude";
}

const sessionIdPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isClaudeSessionId(value: unknown): value is string {
  return typeof value === "string" && sessionIdPattern.test(value);
}

export function isSessionDir(value: string) {
  if (value === "") return true;
  if (value.length > 1_024 || value.includes("\0") || value.includes("\\")) {
    return false;
  }
  return value
    .split("/")
    .every((part) => part !== "" && part !== "." && part !== "..");
}

export const ClaudeSessionId = Schema.String.check(
  Schema.isPattern(sessionIdPattern),
);

export function isWorktreePath(value: string) {
  return (
    value.startsWith("/") &&
    value.length <= 1_024 &&
    !value.includes("\0") &&
    value
      .split("/")
      .slice(1)
      .every((part) => part !== "" && part !== "." && part !== "..")
  );
}

export const WorktreePath = Schema.String.check(
  Schema.makeFilter((value: string) =>
    isWorktreePath(value) ? undefined : "Use the worktree's absolute path.",
  ),
);

export const SessionDir = Schema.String.check(
  Schema.makeFilter((value: string) =>
    isSessionDir(value) ? undefined : "Use a folder inside the checkout.",
  ),
);

export const ClaudeSession = Schema.Struct({
  id: ClaudeSessionId,
  source: Schema.optional(SessionSource),
  repo: Schema.String,
  root: Schema.optional(Schema.String),
  cwd: Schema.String,
  dir: SessionDir,
  worktree: Schema.optional(WorktreePath),
  title: Schema.String,
  model: Schema.optional(Schema.String),
  startedAt: Schema.optional(Schema.Number),
  lastActivity: Schema.Number,
  messages: Schema.Int,
  parentId: Schema.optional(ClaudeSessionId),
});
export type ClaudeSession = typeof ClaudeSession.Type;

export const ClaudeTurn = Schema.Struct({
  prompt: Schema.String,
  startedAt: Schema.Number,
  finishedAt: Schema.Number,
  transcript: Schema.Array(TranscriptItem),
});
export type ClaudeTurn = typeof ClaudeTurn.Type;

export const ClaudeTranscript = Schema.Struct({
  session: ClaudeSession,
  prompt: Schema.String,
  turns: Schema.Array(ClaudeTurn),
  dropped: Schema.Int,
  truncated: Schema.Boolean,
});
export type ClaudeTranscript = typeof ClaudeTranscript.Type;

export const ListClaudeSessions = Schema.TaggedStruct("ListClaudeSessions", {
  requestId: Schema.String,
});
export type ListClaudeSessions = typeof ListClaudeSessions.Type;

export const ReadClaudeSession = Schema.TaggedStruct("ReadClaudeSession", {
  requestId: Schema.String,
  sessionId: ClaudeSessionId,
});
export type ReadClaudeSession = typeof ReadClaudeSession.Type;

export const ClaudeSessionsListed = Schema.TaggedStruct(
  "ClaudeSessionsListed",
  {
    requestId: Schema.String,
    sessions: Schema.Array(ClaudeSession),
    truncated: Schema.optional(Schema.Boolean),
    error: Schema.optional(Schema.String),
  },
);
export type ClaudeSessionsListed = typeof ClaudeSessionsListed.Type;

export const ClaudeSessionRead = Schema.TaggedStruct("ClaudeSessionRead", {
  requestId: Schema.String,
  transcript: Schema.optional(ClaudeTranscript),
  error: Schema.optional(Schema.String),
});
export type ClaudeSessionRead = typeof ClaudeSessionRead.Type;

export type ClaudeImportRef = {
  readonly sessionId: string;
  readonly dir: string;
  readonly parentSessionId?: string;
  readonly source?: SessionSource;
  readonly worktree?: string;
};

export const ImportClaudeSessions = Schema.Struct({
  sessionIds: Schema.Array(ClaudeSessionId).check(
    Schema.isBetweenLength(1, maxImportSessions),
  ),
});
export type ImportClaudeSessions = typeof ImportClaudeSessions.Type;
