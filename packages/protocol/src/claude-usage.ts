import { Schema } from "effect";

export const claudeUsageFeature = "claude-usage";
export const maxUsageWindows = 12;
export const sessionMinutes = 5 * 60;
export const weekMinutes = 7 * 24 * 60;

const windowIdPattern = /^[a-z0-9-]{1,64}$/;

export const ClaudeUsageWindow = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(windowIdPattern)),
  label: Schema.String.check(Schema.isBetweenLength(1, 80)),
  usedPercent: Schema.Finite.check(
    Schema.isBetween({ minimum: 0, maximum: 100 }),
  ),
  resetsAt: Schema.optional(Schema.Finite),
  minutes: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 60 * 24 * 31 })),
  ),
});
export type ClaudeUsageWindow = typeof ClaudeUsageWindow.Type;

export const ClaudeUsage = Schema.Struct({
  available: Schema.Boolean,
  plan: Schema.optional(Schema.String.check(Schema.isBetweenLength(1, 40))),
  windows: Schema.Array(ClaudeUsageWindow).check(
    Schema.isMaxLength(maxUsageWindows),
  ),
});
export type ClaudeUsage = typeof ClaudeUsage.Type;

export const GetClaudeUsage = Schema.TaggedStruct("GetClaudeUsage", {
  requestId: Schema.String,
});
export type GetClaudeUsage = typeof GetClaudeUsage.Type;

export const ClaudeUsageRead = Schema.TaggedStruct("ClaudeUsageRead", {
  requestId: Schema.String,
  usage: Schema.optional(ClaudeUsage),
  error: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
});
export type ClaudeUsageRead = typeof ClaudeUsageRead.Type;

export const CheckedClaudeUsage = Schema.Struct({
  ...ClaudeUsage.fields,
  checkedAt: Schema.Number,
  hostname: Schema.String,
  kind: Schema.Literals(["local", "cloud"]),
});
export type CheckedClaudeUsage = typeof CheckedClaudeUsage.Type;

export const ClaudeUsageState = Schema.Literals([
  "ready",
  "offline",
  "outdated",
  "slow",
  "error",
]);
export type ClaudeUsageState = typeof ClaudeUsageState.Type;

export const ClaudeUsageReport = Schema.Struct({
  state: ClaudeUsageState,
  hostname: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  usage: Schema.NullOr(CheckedClaudeUsage),
});
export type ClaudeUsageReport = typeof ClaudeUsageReport.Type;
