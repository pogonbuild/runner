import { Schema } from "effect";

export const maxNoteText = 4_000;

export const TaskNote = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  by: Schema.optional(Schema.String),
  byId: Schema.optional(Schema.String),
  at: Schema.Number,
});
export type TaskNote = typeof TaskNote.Type;

export const TaskNoteAdded = Schema.TaggedStruct("TaskNoteAdded", {
  taskId: Schema.String,
  note: TaskNote,
});
export type TaskNoteAdded = typeof TaskNoteAdded.Type;

const handlePattern =
  /(?<![\w@./-])@([a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?)(?![\w-]|[./][\w-])/gi;

export function mentionedHandles(text: string) {
  return [
    ...new Set(
      [...text.matchAll(handlePattern)].map((match) =>
        (match[1] ?? "").toLowerCase(),
      ),
    ),
  ].filter(Boolean);
}

const leadingHandle =
  /^@([a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?)(?![\w-]|[./][\w-])/i;

export function leadingMention(text: string) {
  return leadingHandle.exec(text.trimStart())?.[1]?.toLowerCase() ?? null;
}

type NoteRun = { readonly notes?: ReadonlyArray<TaskNote> | undefined };
type NoteThread<Run extends NoteRun> = {
  readonly turns: ReadonlyArray<Run>;
  readonly run: Run | null;
};

export function hasNote<Run extends NoteRun>(
  thread: NoteThread<Run>,
  id: string,
) {
  const runs = thread.run ? [...thread.turns, thread.run] : thread.turns;
  return runs.some((run) => run.notes?.some((note) => note.id === id));
}

export function withNote<Run extends NoteRun, Thread extends NoteThread<Run>>(
  thread: Thread,
  note: TaskNote,
): Thread {
  if (hasNote(thread, note.id)) return thread;
  if (thread.run) {
    return {
      ...thread,
      run: { ...thread.run, notes: [...(thread.run.notes ?? []), note] },
    };
  }
  const last = thread.turns.at(-1);
  if (!last) return thread;
  return {
    ...thread,
    turns: [
      ...thread.turns.slice(0, -1),
      { ...last, notes: [...(last.notes ?? []), note] },
    ],
  };
}
