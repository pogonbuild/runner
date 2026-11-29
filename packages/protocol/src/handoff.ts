import { Schema } from "effect";

export const maxOtherTasks = 20;
export const maxHandoffMessage = 4_000;
export const maxHandoffTitle = 160;
export const maxHandoffs = 5;

const identifierPattern = /^[\w.#-]{1,64}$/;
const repoPattern = /^[\w.-]{1,100}\/[\w.-]{1,100}$/;

export function isTaskIdentifier(value: unknown): value is string {
  return typeof value === "string" && identifierPattern.test(value);
}

export function isRepoName(value: unknown): value is string {
  return typeof value === "string" && repoPattern.test(value);
}

const TaskIdentifier = Schema.String.check(Schema.isPattern(identifierPattern));
const RepoName = Schema.String.check(Schema.isPattern(repoPattern));

function boundedText(max: number, empty: string) {
  return Schema.String.check(
    Schema.makeFilter((value: string) => {
      if (!value.trim()) return empty;
      if (value.length > max) return `Keep it under ${max} characters.`;
      return undefined;
    }),
  );
}

export const OtherTaskPull = Schema.Struct({
  repo: Schema.String,
  number: Schema.Int,
  state: Schema.Literals(["open", "closed", "merged"]),
  draft: Schema.optional(Schema.Boolean),
});
export type OtherTaskPull = typeof OtherTaskPull.Type;

export const OtherTask = Schema.Struct({
  identifier: Schema.String,
  title: Schema.String,
  status: Schema.String,
  repos: Schema.Array(Schema.String),
  branch: Schema.optional(Schema.String),
  pulls: Schema.optional(Schema.Array(OtherTaskPull)),
});
export type OtherTask = typeof OtherTask.Type;

export const HandoffProposal = Schema.Struct({
  id: Schema.String,
  task: Schema.optional(TaskIdentifier),
  title: Schema.optional(
    boundedText(maxHandoffTitle, "Give the task a title."),
  ),
  repo: Schema.optional(RepoName),
  message: boundedText(maxHandoffMessage, "Say what to send."),
});
export type HandoffProposal = typeof HandoffProposal.Type;

export const TaskHandoff = Schema.Struct({
  ...HandoffProposal.fields,
  at: Schema.Number,
});
export type TaskHandoff = typeof TaskHandoff.Type;

export const HandoffOutcome = Schema.Union([
  Schema.Struct({
    kind: Schema.Literals(["sent", "started"]),
    taskId: Schema.String,
    identifier: Schema.String,
    title: Schema.String,
    by: Schema.optional(Schema.String),
    at: Schema.Number,
  }),
  Schema.Struct({
    kind: Schema.Literal("dismissed"),
    by: Schema.optional(Schema.String),
    at: Schema.Number,
  }),
]);
export type HandoffOutcome = typeof HandoffOutcome.Type;

export const TaskHandoffProposed = Schema.TaggedStruct("TaskHandoffProposed", {
  taskId: Schema.String,
  handoff: HandoffProposal,
});
export type TaskHandoffProposed = typeof TaskHandoffProposed.Type;

export const HandoffReply = Schema.Struct({
  handoffId: Schema.String,
  action: Schema.Literals(["send", "here", "dismiss"]),
});
export type HandoffReply = typeof HandoffReply.Type;

type HandoffRun = {
  readonly handoffs?: ReadonlyArray<TaskHandoff> | undefined;
  readonly handled?: Readonly<Record<string, HandoffOutcome>> | undefined;
};

export function withHandoff<Run extends HandoffRun>(
  run: Run,
  handoff: TaskHandoff,
): Run {
  return {
    ...run,
    handoffs: [
      ...(run.handoffs ?? []).filter((entry) => entry.id !== handoff.id),
      handoff,
    ].slice(-maxHandoffs),
  };
}

export function withHandled<Run extends HandoffRun>(
  run: Run,
  handoffId: string,
  outcome: HandoffOutcome,
): Run {
  return { ...run, handled: { ...run.handled, [handoffId]: outcome } };
}

export function pendingHandoffs(run: HandoffRun | null | undefined) {
  return (run?.handoffs ?? []).filter((entry) => !run?.handled?.[entry.id]);
}
