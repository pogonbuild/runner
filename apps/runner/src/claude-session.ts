import {
  backgroundOutputChars,
  backgroundOutputLines,
  type BackgroundKind,
  type BackgroundStatus,
  backgroundSummaryChars,
  type BackgroundWork,
  maxBackgroundWork,
  type TokenUsage,
} from "@pogon/protocol";
import {
  type Cause,
  Deferred,
  type Duration,
  Effect,
  Option,
  Queue,
  Schema,
  Stream,
} from "effect";
import {
  type AttachmentBudget,
  budgetLimit,
  type ImageType,
  inlineBytes,
  type InlineFile,
  inlineImage,
  maxInlinePdfBytes,
  pdfPages,
} from "./attachments";
import { previewUrls } from "./preview";

export type ControlRequest =
  | { readonly subtype: "interrupt" }
  | { readonly subtype: "background_tasks"; readonly tool_use_id?: string }
  | { readonly subtype: "stop_task"; readonly task_id: string }
  | { readonly subtype: "get_task_output"; readonly task_id: string };

export type ControlReply =
  | { readonly ok: true; readonly response: unknown }
  | { readonly ok: false; readonly error: string };

export type ClaudeBlock =
  | { readonly type: "text"; readonly text: string }
  | {
      readonly type: "image";
      readonly source: {
        readonly type: "base64";
        readonly media_type: ImageType;
        readonly data: string;
      };
    }
  | {
      readonly type: "document";
      readonly source: {
        readonly type: "base64";
        readonly media_type: "application/pdf";
        readonly data: string;
      };
    };

export type ClaudeContent = string | ReadonlyArray<ClaudeBlock>;

function base64(bytes: Uint8Array) {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString(
    "base64",
  );
}

export function claudeContent(
  text: string,
  files: ReadonlyArray<InlineFile>,
  used: AttachmentBudget,
  command?: string,
): { readonly content: ClaudeContent; readonly used: AttachmentBudget } {
  let { pages, bytes, images } = used;
  const imageBlocks = new Map<number, ClaudeBlock>();
  for (const [index, file] of files.entries()) {
    if (file.kind !== "image") continue;
    const image = inlineImage(file.bytes);
    if (!image) continue;
    const cost = inlineBytes(file.bytes.length);
    if (bytes + cost > budgetLimit.bytes || images + 1 > budgetLimit.images) {
      continue;
    }
    bytes += cost;
    images += 1;
    imageBlocks.set(index, {
      type: "image",
      source: {
        type: "base64",
        media_type: image.type,
        data: base64(file.bytes),
      },
    });
  }
  const content: ClaudeBlock[] = [];
  for (const [index, file] of files.entries()) {
    if (file.kind === "image") {
      const block = imageBlocks.get(index);
      if (block) content.push(block);
      continue;
    }
    if (pages >= budgetLimit.pages) continue;
    const room = Math.min(
      maxInlinePdfBytes,
      Math.floor(((budgetLimit.bytes - bytes - 1024) * 3) / 4),
    );
    if (room <= 0 || file.bytes.length > room) continue;
    const count = pdfPages(file.bytes);
    if (count === null || count <= 0) continue;
    const cost = inlineBytes(file.bytes.length);
    if (pages + count > budgetLimit.pages || bytes + cost > budgetLimit.bytes) {
      continue;
    }
    pages += count;
    bytes += cost;
    content.push({
      type: "document",
      source: {
        type: "base64",
        media_type: "application/pdf",
        data: base64(file.bytes),
      },
    });
  }
  const spent = { pages, bytes, images };
  if (command !== undefined) {
    const lead: ClaudeBlock[] = text.trim() ? [{ type: "text", text }] : [];
    if (lead.length === 0 && content.length === 0) {
      return { content: command, used };
    }
    return {
      content: [...lead, ...content, { type: "text", text: command }],
      used: content.length > 0 ? spent : used,
    };
  }
  if (content.length === 0) return { content: text, used };
  content.push({ type: "text", text });
  return { content, used: spent };
}

export function userLine(content: ClaudeContent) {
  return `${JSON.stringify({
    type: "user",
    message: { role: "user", content },
    parent_tool_use_id: null,
    session_id: "",
  })}\n`;
}

export function steerLine(id: string, content: ClaudeContent) {
  return `${JSON.stringify({
    type: "user",
    message: { role: "user", content },
    parent_tool_use_id: null,
    session_id: "",
    priority: "next",
    uuid: id,
  })}\n`;
}

export function controlLine(requestId: string, request: ControlRequest) {
  return `${JSON.stringify({
    type: "control_request",
    request_id: requestId,
    request,
  })}\n`;
}

export function refusalLine(requestId: string) {
  return `${JSON.stringify({
    type: "control_response",
    response: {
      subtype: "error",
      request_id: requestId,
      error: "Pogon doesn't answer this request.",
    },
  })}\n`;
}

export type SessionEvent =
  | { readonly kind: "turn" }
  | {
      readonly kind: "started";
      readonly id: string;
      readonly toolUseId?: string;
      readonly title: string;
      readonly type: BackgroundKind | null;
      readonly backgrounded: boolean;
      readonly nested: boolean;
    }
  | {
      readonly kind: "updated";
      readonly id: string;
      readonly backgrounded?: boolean;
      readonly status?: string;
    }
  | {
      readonly kind: "progress";
      readonly id: string;
      readonly activity: string;
    }
  | {
      readonly kind: "notified";
      readonly id: string;
      readonly status: string;
      readonly summary: string;
    }
  | { readonly kind: "live"; readonly ids: ReadonlyArray<string> }
  | {
      readonly kind: "reply";
      readonly requestId: string;
      readonly reply: ControlReply;
    }
  | { readonly kind: "asked"; readonly requestId: string }
  | {
      readonly kind: "lifecycle";
      readonly id: string;
      readonly state: string;
    }
  | { readonly kind: "compacting" }
  | { readonly kind: "compacted"; readonly full: boolean }
  | { readonly kind: "reset" };

const Init = Schema.Struct({
  type: Schema.Literal("system"),
  subtype: Schema.Literal("init"),
});

const Started = Schema.Struct({
  type: Schema.Literal("system"),
  subtype: Schema.Literal("task_started"),
  task_id: Schema.String,
  tool_use_id: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  task_type: Schema.optional(Schema.String),
  is_backgrounded: Schema.optional(Schema.Boolean),
  owned_by_subagent: Schema.optional(Schema.Boolean),
  parent_task_id: Schema.optional(Schema.String),
});

const Updated = Schema.Struct({
  type: Schema.Literal("system"),
  subtype: Schema.Literal("task_updated"),
  task_id: Schema.String,
  patch: Schema.Struct({
    is_backgrounded: Schema.optional(Schema.Boolean),
    status: Schema.optional(Schema.String),
  }),
});

const Progress = Schema.Struct({
  type: Schema.Literal("system"),
  subtype: Schema.Literal("task_progress"),
  task_id: Schema.String,
  description: Schema.optional(Schema.String),
});

const Notified = Schema.Struct({
  type: Schema.Literal("system"),
  subtype: Schema.Literal("task_notification"),
  task_id: Schema.String,
  status: Schema.String,
  summary: Schema.optional(Schema.String),
});

const Live = Schema.Struct({
  type: Schema.Literal("system"),
  subtype: Schema.Literal("background_tasks_changed"),
  tasks: Schema.Array(
    Schema.Struct({
      task_id: Schema.String,
      ambient: Schema.optional(Schema.Boolean),
    }),
  ),
});

const Reply = Schema.Struct({
  type: Schema.Literal("control_response"),
  response: Schema.Struct({
    subtype: Schema.String,
    request_id: Schema.String,
    response: Schema.optional(Schema.Unknown),
    error: Schema.optional(Schema.Unknown),
  }),
});

const Asked = Schema.Struct({
  type: Schema.Literal("control_request"),
  request_id: Schema.String,
});

const Lifecycle = Schema.Struct({
  type: Schema.Literal("command_lifecycle"),
  command_uuid: Schema.optional(Schema.String),
  uuid: Schema.optional(Schema.String),
  state: Schema.String,
});

const Status = Schema.Struct({
  type: Schema.Literal("system"),
  subtype: Schema.Literal("status"),
  status: Schema.optional(Schema.NullOr(Schema.String)),
  compact_result: Schema.optional(Schema.String),
});

const Compacted = Schema.Struct({
  type: Schema.Literal("system"),
  subtype: Schema.Literal("compact_boundary"),
  compact_metadata: Schema.optional(
    Schema.Struct({
      preserved_segment: Schema.optional(Schema.Unknown),
      preserved_messages: Schema.optional(Schema.Unknown),
    }),
  ),
});

const Reset = Schema.Struct({
  type: Schema.Literal("conversation_reset"),
});

const SessionLine = Schema.Union([
  Init,
  Started,
  Updated,
  Progress,
  Notified,
  Live,
  Reply,
  Asked,
  Lifecycle,
  Status,
  Compacted,
  Reset,
]);
const decodeLine = Schema.decodeUnknownOption(
  Schema.fromJsonString(SessionLine),
);

const kinds: Readonly<Record<string, BackgroundKind>> = {
  local_bash: "command",
  local_agent: "agent",
};

function oneLine(text: string, max: number) {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

export function sessionEvent(raw: string): SessionEvent | null {
  if (
    !raw.includes('"type":"system"') &&
    !raw.includes('"control_response"') &&
    !raw.includes('"control_request"') &&
    !raw.includes('"command_lifecycle"') &&
    !raw.includes('"conversation_reset"')
  ) {
    return null;
  }
  const decoded = decodeLine(raw);
  if (Option.isNone(decoded)) return null;
  const line = decoded.value;
  switch (line.type) {
    case "control_response": {
      const { response } = line;
      return {
        kind: "reply",
        requestId: response.request_id,
        reply:
          response.subtype === "success"
            ? { ok: true, response: response.response }
            : {
                ok: false,
                error:
                  typeof response.error === "string"
                    ? response.error
                    : "Claude Code refused the request.",
              },
      };
    }
    case "control_request":
      return { kind: "asked", requestId: line.request_id };
    case "command_lifecycle": {
      const id = line.command_uuid ?? line.uuid;
      return id ? { kind: "lifecycle", id, state: line.state } : null;
    }
    case "conversation_reset":
      return { kind: "reset" };
    case "system":
      break;
  }
  switch (line.subtype) {
    case "init":
      return { kind: "turn" };
    case "status":
      if (line.status === "compacting") return { kind: "compacting" };
      return line.compact_result === "failed"
        ? { kind: "compacted", full: false }
        : null;
    case "compact_boundary":
      return {
        kind: "compacted",
        full:
          line.compact_metadata?.preserved_segment === undefined &&
          line.compact_metadata?.preserved_messages === undefined,
      };
    case "task_started":
      return {
        kind: "started",
        id: line.task_id,
        ...(line.tool_use_id ? { toolUseId: line.tool_use_id } : {}),
        title: oneLine(line.description ?? "", 200) || "Background work",
        type: kinds[line.task_type ?? ""] ?? null,
        backgrounded: line.is_backgrounded === true,
        nested:
          line.owned_by_subagent === true || line.parent_task_id !== undefined,
      };
    case "task_updated":
      return {
        kind: "updated",
        id: line.task_id,
        ...(line.patch.is_backgrounded !== undefined
          ? { backgrounded: line.patch.is_backgrounded }
          : {}),
        ...(line.patch.status ? { status: line.patch.status } : {}),
      };
    case "task_progress":
      return {
        kind: "progress",
        id: line.task_id,
        activity: oneLine(line.description ?? "", 200),
      };
    case "task_notification":
      return {
        kind: "notified",
        id: line.task_id,
        status: line.status,
        summary: line.summary ?? "",
      };
    case "background_tasks_changed":
      return {
        kind: "live",
        ids: line.tasks
          .filter((task) => !task.ambient)
          .map((task) => task.task_id),
      };
  }
}

export function watchTitle(title: string) {
  const plain = /^[A-Z][a-z]/.test(title)
    ? title.charAt(0).toLowerCase() + title.slice(1)
    : title;
  return `Watching ${plain}`;
}

export function asWatcher(
  event: SessionEvent,
  watchers: ReadonlySet<string>,
): SessionEvent {
  if (event.kind !== "started" || !event.toolUseId) return event;
  if (!watchers.has(event.toolUseId)) return event;
  return { ...event, title: watchTitle(event.title) };
}

export type Tracker = {
  readonly work: ReadonlyArray<BackgroundWork>;
  readonly live: ReadonlyArray<string>;
  readonly busy: boolean;
  readonly servers: ReadonlyArray<string>;
};

export const freshTracker: Tracker = {
  work: [],
  live: [],
  busy: true,
  servers: [],
};

export function markServer(tracker: Tracker, id: string): Tracker {
  return tracker.servers.includes(id)
    ? tracker
    : { ...tracker, servers: [...tracker.servers, id] };
}

export function onlyServers(tracker: Tracker) {
  return (
    !tracker.busy &&
    tracker.live.length > 0 &&
    tracker.live.every((id) => tracker.servers.includes(id))
  );
}

export function outputPorts(output: string) {
  return previewUrls(output).map((url) => Number(new URL(url).port));
}

const portPatterns = [
  /\bport\s*[=:]?\s*(\d{2,5})\b/gi,
  /(?:^|\s)-p\s*=?\s*(\d{2,5})\b/g,
  /--port[=\s]+(\d{2,5})\b/g,
  /\bPORT=(\d{2,5})\b/g,
  /(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d{2,5})\b/g,
];

export function mentionedPorts(text: string) {
  const ports = new Set<number>();
  for (const pattern of portPatterns) {
    for (const match of text.matchAll(pattern)) {
      const port = Number(match[1]);
      if (port >= 1 && port <= 65_535) ports.add(port);
    }
  }
  return [...ports];
}

export function insideFolders(cwd: string, roots: ReadonlyArray<string>) {
  return roots.some((root) => cwd === root || cwd.startsWith(`${root}/`));
}

export function serverCommand(command: string) {
  let rest = command.trim();
  for (;;) {
    const next = rest.replace(
      /^cd\s+(?:"[^"]*"|'[^']*'|[^\s;&|]+)\s*&&\s*/,
      "",
    );
    if (next === rest) return rest;
    rest = next;
  }
}

const finalStatus: Readonly<Record<string, BackgroundStatus>> = {
  completed: "done",
  failed: "failed",
  killed: "stopped",
  stopped: "stopped",
};

function patch(
  tracker: Tracker,
  id: string,
  change: (entry: BackgroundWork) => BackgroundWork | null,
): Tracker {
  const index = tracker.work.findIndex((entry) => entry.id === id);
  const entry = tracker.work[index];
  if (!entry) return tracker;
  const next = change(entry);
  const work = [...tracker.work];
  if (next) work[index] = next;
  else work.splice(index, 1);
  return { ...tracker, work };
}

function finish(
  entry: BackgroundWork,
  status: string,
  at: number,
): BackgroundWork {
  const settled = finalStatus[status];
  if (!settled || entry.status !== "running") return entry;
  return { ...entry, status: settled, finishedAt: entry.finishedAt ?? at };
}

export function track(
  tracker: Tracker,
  event: SessionEvent,
  at: number,
): Tracker {
  switch (event.kind) {
    case "turn":
      return tracker.busy ? tracker : { ...tracker, busy: true };
    case "started": {
      if (event.nested || !event.type) return tracker;
      if (tracker.work.some((entry) => entry.id === event.id)) return tracker;
      const entry: BackgroundWork = {
        id: event.id,
        ...(event.toolUseId ? { toolUseId: event.toolUseId } : {}),
        kind: event.type,
        title: event.title,
        status: event.backgrounded ? "running" : "foreground",
        startedAt: at,
        ...(event.backgrounded ? { movedAt: at, byClaude: true } : {}),
      };
      return { ...tracker, work: [...tracker.work, entry] };
    }
    case "updated":
      return patch(tracker, event.id, (entry) => {
        const moved =
          event.backgrounded && entry.status === "foreground"
            ? { ...entry, status: "running" as const, movedAt: at }
            : entry;
        return event.status ? finish(moved, event.status, at) : moved;
      });
    case "progress":
      return event.activity
        ? patch(tracker, event.id, (entry) =>
            entry.kind === "agent" && entry.status !== "foreground"
              ? { ...entry, activity: event.activity }
              : entry,
          )
        : tracker;
    case "notified":
      return patch(tracker, event.id, (entry) => {
        if (entry.status === "foreground") return null;
        const done = finish(entry, event.status, at);
        if (done.kind === "command") {
          const exit = exitOf(event.summary);
          return exit ? { ...done, exit } : done;
        }
        const summary = oneLine(event.summary, backgroundSummaryChars);
        return summary ? { ...done, summary } : done;
      });
    case "live":
      return { ...tracker, live: [...event.ids] };
    case "reply":
    case "asked":
    case "lifecycle":
    case "compacting":
    case "compacted":
    case "reset":
      return tracker;
  }
}

export function turnEnded(tracker: Tracker): Tracker {
  return tracker.busy ? { ...tracker, busy: false } : tracker;
}

export function withOutput(tracker: Tracker, id: string, output: string) {
  return patch(tracker, id, (entry) =>
    entry.output === output ? entry : { ...entry, output },
  );
}

export function backgroundOf(tracker: Tracker): BackgroundWork[] {
  const shown = tracker.work.filter(
    (entry) => !tracker.servers.includes(entry.id),
  );
  const open = shown.filter(
    (entry) => entry.status === "foreground" || entry.status === "running",
  );
  const ended = shown.filter(
    (entry) => entry.status !== "foreground" && entry.status !== "running",
  );
  const room = Math.max(0, maxBackgroundWork - open.length);
  const kept = new Set([
    ...open.slice(-maxBackgroundWork),
    ...(room > 0 ? ended.slice(-room) : []),
  ]);
  return shown.filter((entry) => kept.has(entry));
}

export function rowDone(tracker: Tracker, toolUseId: string): Tracker {
  const work = tracker.work.filter(
    (entry) => entry.toolUseId !== toolUseId || entry.status !== "foreground",
  );
  return work.length === tracker.work.length ? tracker : { ...tracker, work };
}

export function backgroundedRow(tracker: Tracker, toolUseId: string) {
  return tracker.work.find(
    (entry) => entry.toolUseId === toolUseId && entry.status !== "foreground",
  );
}

export function endedWork(before: Tracker, after: Tracker) {
  const running = new Set(
    before.work
      .filter((entry) => entry.status === "running")
      .map((entry) => entry.id),
  );
  return after.work.filter(
    (entry) =>
      running.has(entry.id) &&
      entry.status !== "running" &&
      entry.status !== "foreground",
  );
}

export type Lifecycle = {
  readonly tracker: Tracker;
  readonly idle: boolean;
  readonly quietAt: number | null;
  readonly closed: boolean;
  readonly answered: boolean;
};

export const freshLifecycle: Lifecycle = {
  tracker: freshTracker,
  idle: false,
  quietAt: null,
  closed: false,
  answered: false,
};

export type LifecycleInput =
  | SessionEvent
  | {
      readonly kind: "result";
      readonly queued?: number;
      readonly notice?: boolean;
    }
  | { readonly kind: "tick" };

export type LifecycleStep =
  | { readonly kind: "close" }
  | { readonly kind: "idle"; readonly idle: boolean }
  | { readonly kind: "ended"; readonly work: BackgroundWork };

export function advance(
  state: Lifecycle,
  input: LifecycleInput,
  at: number,
): { readonly state: Lifecycle; readonly steps: ReadonlyArray<LifecycleStep> } {
  let { tracker, idle, quietAt, closed, answered } = state;
  const steps: LifecycleStep[] = [];
  const setIdle = (next: boolean) => {
    if (next === idle) return;
    idle = next;
    steps.push({ kind: "idle", idle: next });
  };
  const close = () => {
    if (closed) return;
    closed = true;
    steps.push({ kind: "close" });
  };
  switch (input.kind) {
    case "tick":
      if (
        answered &&
        canClose(tracker) &&
        quietAt !== null &&
        at - quietAt >= closeGraceMs
      ) {
        close();
      }
      break;
    case "result":
      tracker = turnEnded(tracker);
      if (!input.notice) answered = true;
      if (answered && canClose(tracker) && !input.queued) close();
      else if (waitingOnBackground(tracker)) setIdle(true);
      break;
    default: {
      const before = tracker;
      tracker = track(tracker, input, at);
      if (input.kind === "turn") {
        quietAt = null;
        setIdle(false);
      }
      if (input.kind === "live") {
        if (canClose(tracker)) {
          quietAt = at;
          setIdle(false);
        } else if (waitingOnBackground(tracker)) {
          setIdle(true);
        }
      }
      for (const work of endedWork(before, tracker)) {
        steps.push({ kind: "ended", work });
      }
    }
  }
  return { state: { tracker, idle, quietAt, closed, answered }, steps };
}

export function waitingOnBackground(tracker: Tracker) {
  return !tracker.busy && tracker.live.length > 0;
}

export function canClose(tracker: Tracker) {
  return !tracker.busy && tracker.live.length === 0;
}

export function runningCommands(tracker: Tracker) {
  return tracker.work.filter(
    (entry) => entry.kind === "command" && entry.status === "running",
  );
}

const ansi = new RegExp(
  `${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`,
  "g",
);

const exitTrailer = /\n*\[exited with code -?\d+\]\s*$/;

export function withoutExitTrailer(text: string) {
  return text.replace(exitTrailer, "");
}

export function outputTail(text: string) {
  const clean = withoutExitTrailer(text.replace(ansi, "")).replace(/\s+$/, "");
  const tail = clean
    .split("\n")
    .slice(-backgroundOutputLines)
    .join("\n")
    .slice(-backgroundOutputChars);
  return tail.length < clean.length ? `…\n${tail}` : tail;
}

const TaskOutput = Schema.Struct({ output: Schema.String });
const decodeOutput = Schema.decodeUnknownOption(TaskOutput);

export function taskOutputOf(reply: ControlReply): string | null {
  if (!reply.ok) return null;
  const decoded = decodeOutput(reply.response);
  return Option.isSome(decoded) ? decoded.value.output : null;
}

const Moved = Schema.Struct({ backgrounded: Schema.optional(Schema.Boolean) });
const decodeMoved = Schema.decodeUnknownOption(Moved);

export function movedOf(reply: ControlReply, toolUseId: string | undefined) {
  if (!reply.ok) return false;
  const decoded = decodeMoved(reply.response);
  if (Option.isNone(decoded)) return false;
  return toolUseId === undefined || decoded.value.backgrounded === true;
}

export function exitOf(summary: string | undefined) {
  const found = /exit code (\d+)/i.exec(summary ?? "");
  return found ? Number(found[1]) : undefined;
}

export function addUsage(
  total: TokenUsage | undefined,
  next: TokenUsage | undefined,
): TokenUsage | undefined {
  if (!total) return next;
  if (!next) return total;
  return {
    input: total.input + next.input,
    output: total.output + next.output,
    cacheRead: total.cacheRead + next.cacheRead,
    cacheWrite: total.cacheWrite + next.cacheWrite,
  };
}

export function runCost(
  total: number | undefined,
  next: number | undefined,
): number | undefined {
  if (next === undefined) return total;
  if (total === undefined) return next;
  return Math.max(total, next);
}

export const sessionTick: Duration.Input = "1 second";
export const closeGraceMs = 3_000;
export const outputEveryMs = 3_000;
export const requestTimeout: Duration.Input = "5 seconds";

const encoder = new TextEncoder();

export type Session = Effect.Success<ReturnType<typeof makeSession>>;

export const makeSession = Effect.fnUntraced(function* () {
  const input = yield* Queue.unbounded<Uint8Array, Cause.Done>();
  const pending = new Map<string, Deferred.Deferred<ControlReply>>();
  let open = true;
  const write = (line: string) =>
    Effect.suspend(() =>
      open
        ? Queue.offer(input, encoder.encode(line)).pipe(Effect.asVoid)
        : Effect.void,
    );
  const close = Effect.suspend(() => {
    if (!open) return Effect.void;
    open = false;
    return Queue.end(input).pipe(Effect.asVoid);
  });
  const answer = (requestId: string, reply: ControlReply) =>
    Effect.suspend(() => {
      const waiting = pending.get(requestId);
      return waiting ? Deferred.succeed(waiting, reply) : Effect.void;
    });
  const request = (
    body: ControlRequest,
    timeout: Duration.Input = requestTimeout,
  ): Effect.Effect<ControlReply> =>
    Effect.suspend(() => {
      if (!open) {
        return Effect.succeed<ControlReply>({
          ok: false,
          error: "Claude Code's input is closed.",
        });
      }
      const requestId = crypto.randomUUID();
      const reply = Deferred.makeUnsafe<ControlReply>();
      pending.set(requestId, reply);
      return write(controlLine(requestId, body)).pipe(
        Effect.andThen(Deferred.await(reply)),
        Effect.timeoutOption(timeout),
        Effect.map(
          Option.getOrElse((): ControlReply => ({
            ok: false,
            error: "Claude Code didn't answer in time.",
          })),
        ),
        Effect.ensuring(Effect.sync(() => pending.delete(requestId))),
      );
    });
  const send = (body: ControlRequest) =>
    write(controlLine(crypto.randomUUID(), body));
  return {
    stdin: Stream.fromQueue(input),
    write,
    close,
    answer,
    request,
    send,
    isOpen: () => open,
  };
});

export function steerOutcome(state: string) {
  if (state === "started") return "read" as const;
  if (
    state === "cancelled" ||
    state === "discarded" ||
    state === "refused" ||
    state === "dropped"
  ) {
    return "dropped" as const;
  }
  return null;
}
