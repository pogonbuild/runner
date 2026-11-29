import { Schema } from "effect";

export const maxShellCommand = 4_000;
export const maxShellOutput = 64_000;
export const shellTimeoutMs = 120_000;
export const maxShellContextOutput = 8_000;
export const maxShellContextEntries = 10;

export const ShellCommandText = Schema.String.check(
  Schema.makeFilter((value: string) => {
    const trimmed = value.trim();
    if (!trimmed) return "Type a command after the !.";
    if (value.length > maxShellCommand) {
      return `Commands can be up to ${maxShellCommand} characters.`;
    }
    if (value.includes("\0")) return "Commands can't contain a null character.";
    return undefined;
  }),
);

export const ShellRequest = Schema.Struct({ command: ShellCommandText });
export type ShellRequest = typeof ShellRequest.Type;

export const ShellEntry = Schema.Struct({
  id: Schema.String,
  command: Schema.String,
  by: Schema.optional(Schema.String),
  startedAt: Schema.Number,
  finishedAt: Schema.optional(Schema.Number),
  output: Schema.String,
  truncated: Schema.optional(Schema.Boolean),
  exitCode: Schema.optional(Schema.Int),
  timedOut: Schema.optional(Schema.Boolean),
  stopped: Schema.optional(Schema.Boolean),
  error: Schema.optional(Schema.String),
});
export type ShellEntry = typeof ShellEntry.Type;

export const ShellResult = Schema.Struct({
  command: Schema.String,
  output: Schema.String,
  truncated: Schema.optional(Schema.Boolean),
  exitCode: Schema.optional(Schema.Int),
  timedOut: Schema.optional(Schema.Boolean),
  stopped: Schema.optional(Schema.Boolean),
  error: Schema.optional(Schema.String),
});
export type ShellResult = typeof ShellResult.Type;

export const RunShell = Schema.TaggedStruct("RunShell", {
  taskId: Schema.String,
  shellId: Schema.String,
  command: ShellCommandText,
  repos: Schema.Array(Schema.String),
  env: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});
export type RunShell = typeof RunShell.Type;

export const StopShell = Schema.TaggedStruct("StopShell", {
  taskId: Schema.String,
  shellId: Schema.String,
});
export type StopShell = typeof StopShell.Type;

export const TaskShellOutput = Schema.TaggedStruct("TaskShellOutput", {
  taskId: Schema.String,
  shellId: Schema.String,
  output: Schema.String,
  truncated: Schema.Boolean,
});
export type TaskShellOutput = typeof TaskShellOutput.Type;

export const TaskShellFinished = Schema.TaggedStruct("TaskShellFinished", {
  taskId: Schema.String,
  shellId: Schema.String,
  output: Schema.String,
  truncated: Schema.Boolean,
  exitCode: Schema.optional(Schema.Int),
  timedOut: Schema.optional(Schema.Boolean),
  stopped: Schema.optional(Schema.Boolean),
  error: Schema.optional(Schema.String),
});
export type TaskShellFinished = typeof TaskShellFinished.Type;

export const TaskShellChanged = Schema.TaggedStruct("TaskShellChanged", {
  taskId: Schema.String,
  entry: ShellEntry,
});
export type TaskShellChanged = typeof TaskShellChanged.Type;

export function outputTail(text: string, max: number) {
  if (text.length <= max) return { text, truncated: false };
  const cut = text.slice(text.length - max);
  const line = cut.indexOf("\n");
  return {
    text: line >= 0 && line < 200 ? cut.slice(line + 1) : cut,
    truncated: true,
  };
}

export function shellContext(
  entries: ReadonlyArray<ShellEntry> | undefined,
): ShellResult[] {
  return (entries ?? [])
    .filter((entry) => entry.finishedAt !== undefined)
    .slice(-maxShellContextEntries)
    .map((entry) => {
      const tail = outputTail(entry.output, maxShellContextOutput);
      return {
        command: entry.command,
        output: tail.text,
        ...(entry.truncated || tail.truncated ? { truncated: true } : {}),
        ...(entry.exitCode !== undefined ? { exitCode: entry.exitCode } : {}),
        ...(entry.timedOut ? { timedOut: true } : {}),
        ...(entry.stopped ? { stopped: true } : {}),
        ...(entry.error ? { error: entry.error } : {}),
      };
    });
}

type ShellRun = { readonly shell?: ReadonlyArray<ShellEntry> | undefined };
type ShellThread<Run extends ShellRun> = {
  readonly turns: ReadonlyArray<Run>;
  readonly run: Run | null;
};

function replaced<Run extends ShellRun>(run: Run, entry: ShellEntry) {
  const shell = run.shell ?? [];
  const index = shell.findIndex((item) => item.id === entry.id);
  if (index < 0) return null;
  return {
    ...run,
    shell: shell.map((item, at) => (at === index ? entry : item)),
  };
}

export function withShellEntry<
  Run extends ShellRun,
  Thread extends ShellThread<Run>,
>(thread: Thread, entry: ShellEntry): Thread {
  if (thread.run) {
    const run = replaced(thread.run, entry);
    if (run) return { ...thread, run };
  }
  for (let index = thread.turns.length - 1; index >= 0; index--) {
    const turn = thread.turns[index];
    const next = turn ? replaced(turn, entry) : null;
    if (next) {
      return {
        ...thread,
        turns: thread.turns.map((item, at) => (at === index ? next : item)),
      };
    }
  }
  if (!thread.run) return thread;
  return {
    ...thread,
    run: { ...thread.run, shell: [...(thread.run.shell ?? []), entry] },
  };
}

export function runningShell(thread: ShellThread<ShellRun> | null | undefined) {
  if (!thread) return null;
  const runs = thread.run ? [...thread.turns, thread.run] : thread.turns;
  for (const run of runs.toReversed()) {
    const open = run.shell?.find((entry) => entry.finishedAt === undefined);
    if (open) return open;
  }
  return null;
}
