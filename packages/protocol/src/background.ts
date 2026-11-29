import { Schema } from "effect";

export const backgroundTasksFeature = "background-tasks";
export const backgroundMovesFeature = "background-moves";

export const maxBackgroundWork = 12;
export const backgroundOutputLines = 20;
export const backgroundOutputChars = 2_000;
export const backgroundSummaryChars = 600;

export const BackgroundKind = Schema.Literals(["command", "agent"]);
export type BackgroundKind = typeof BackgroundKind.Type;

export const BackgroundStatus = Schema.Literals([
  "foreground",
  "running",
  "done",
  "failed",
  "stopped",
]);
export type BackgroundStatus = typeof BackgroundStatus.Type;

export const BackgroundWork = Schema.Struct({
  id: Schema.String,
  toolUseId: Schema.optional(Schema.String),
  kind: BackgroundKind,
  title: Schema.String,
  status: BackgroundStatus,
  startedAt: Schema.Number,
  movedAt: Schema.optional(Schema.Number),
  finishedAt: Schema.optional(Schema.Number),
  output: Schema.optional(Schema.String),
  exit: Schema.optional(Schema.Int),
  activity: Schema.optional(Schema.String),
  summary: Schema.optional(Schema.String),
  byClaude: Schema.optional(Schema.Boolean),
});
export type BackgroundWork = typeof BackgroundWork.Type;

export const MoveToBackground = Schema.TaggedStruct("MoveToBackground", {
  taskId: Schema.String,
  requestId: Schema.String,
  toolUseId: Schema.optional(Schema.String),
});
export type MoveToBackground = typeof MoveToBackground.Type;

export const MovedToBackground = Schema.TaggedStruct("MovedToBackground", {
  taskId: Schema.String,
  requestId: Schema.String,
  moved: Schema.Boolean,
  error: Schema.optional(Schema.String),
});
export type MovedToBackground = typeof MovedToBackground.Type;

export const StopBackgroundWork = Schema.TaggedStruct("StopBackgroundWork", {
  taskId: Schema.String,
  workId: Schema.String,
});
export type StopBackgroundWork = typeof StopBackgroundWork.Type;

export function isBackgrounded(work: BackgroundWork) {
  return work.status !== "foreground";
}

export function runningInBackground(
  work: ReadonlyArray<BackgroundWork> | undefined,
) {
  return (work ?? []).filter((entry) => entry.status === "running");
}

export function movableWork(work: ReadonlyArray<BackgroundWork> | undefined) {
  return (work ?? []).filter(
    (entry) => entry.status === "foreground" && entry.toolUseId,
  );
}

export function settleBackground(
  work: ReadonlyArray<BackgroundWork> | undefined,
  at: number,
): BackgroundWork[] | undefined {
  const kept = (work ?? []).flatMap((entry): BackgroundWork[] => {
    if (entry.status === "foreground") return [];
    if (entry.status !== "running") return [entry];
    return [
      { ...entry, status: "stopped", finishedAt: entry.finishedAt ?? at },
    ];
  });
  return kept.length > 0 ? kept : undefined;
}
