import {
  maxTaskTerminals,
  maxTerminalChunk,
  type OpenTerminal,
  type RunnerMessage,
  type TerminalRequest,
} from "@pogon/protocol";
import { Effect, FiberSet, FileSystem, Option, type Path, Queue } from "effect";
import type { ChildProcessSpawner } from "effect/process";
import { safeSegment, taskFolder, taskTree, type WorkLayout } from "./layout";
import { accountShell, shellEnv } from "./shell";

type Env = Readonly<Record<string, string | undefined>>;

type Services =
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | Path.Path;

export type PtyOptions = {
  readonly bin: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly cols: number;
  readonly rows: number;
  readonly onData: (data: Uint8Array) => void;
};

export type Pty = {
  readonly write: (data: Uint8Array) => void;
  readonly resize: (cols: number, rows: number) => void;
  readonly kill: () => void;
  readonly exited: Promise<number | null>;
};

export type SpawnPty = (options: PtyOptions) => Pty;

export const terminalHints = {
  gone: "The task's files are no longer on this computer.",
  full: `This task already has ${maxTaskTerminals} terminals open. Close one to open another.`,
  failed: "Pogon couldn't start your shell on this Mac.",
  cloud: "Cloud machines open their terminal through the machine itself.",
} as const;

const loginArgs = ["-l", "-i"];
const fallbackShell = "/bin/zsh";
const maxPending = 256;

export function loginShells(env: Env, account: string | null = accountShell()) {
  const shells: string[] = [];
  for (const candidate of [account, env.SHELL, fallbackShell]) {
    const shell = candidate?.trim();
    if (shell?.startsWith("/") && !shells.includes(shell)) shells.push(shell);
  }
  return shells;
}

export function terminalDirs(
  layout: WorkLayout,
  taskId: string,
  repos: ReadonlyArray<string>,
) {
  if (!safeSegment(taskId)) return [];
  const [only] = repos;
  if (repos.length === 1 && only) {
    return Option.toArray(taskTree(layout, taskId, [{ repo: only }], only));
  }
  return [taskFolder(layout, taskId)];
}

export function terminalEnv(base: Env, cwd: string) {
  const { env } = shellEnv(base, false);
  delete env.TERM_PROGRAM;
  delete env.TERM_PROGRAM_VERSION;
  delete env.TERM_SESSION_ID;
  delete env.OLDPWD;
  env.TERM = "xterm-256color";
  env.COLORTERM = "truecolor";
  env.PWD = cwd;
  if (!env.LANG && !env.LC_ALL && !env.LC_CTYPE) env.LANG = "en_US.UTF-8";
  return env;
}

export function joinFrames(
  chunks: ReadonlyArray<Uint8Array>,
  max = maxTerminalChunk,
) {
  let remaining = chunks.reduce((total, chunk) => total + chunk.length, 0);
  const frames: Uint8Array[] = [];
  let frame: Uint8Array | null = null;
  let at = 0;
  for (const chunk of chunks) {
    let offset = 0;
    while (offset < chunk.length) {
      if (!frame) {
        frame = new Uint8Array(Math.min(max, remaining));
        at = 0;
      }
      const size = Math.min(chunk.length - offset, frame.length - at);
      frame.set(chunk.subarray(offset, offset + size), at);
      at += size;
      offset += size;
      remaining -= size;
      if (at === frame.length) {
        frames.push(frame);
        frame = null;
      }
    }
  }
  return frames;
}

export function outputBatch(max = maxTerminalChunk) {
  let chunks: Uint8Array[] = [];
  let size = 0;
  return {
    get size() {
      return size;
    },
    push(chunk: Uint8Array) {
      if (chunk.length === 0) return;
      chunks.push(chunk);
      size += chunk.length;
    },
    take() {
      const frames = joinFrames(chunks, max);
      chunks = [];
      size = 0;
      return frames;
    },
  };
}

export function spawnShell(
  spawn: SpawnPty,
  shells: ReadonlyArray<string>,
  options: Omit<PtyOptions, "bin" | "args">,
) {
  for (const bin of shells) {
    try {
      return spawn({ ...options, bin, args: loginArgs });
    } catch {}
  }
  return null;
}

type Session = {
  readonly taskId: string;
  readonly batch: ReturnType<typeof outputBatch>;
  pty: Pty | null;
  pending: Uint8Array[];
  cols: number;
  rows: number;
  closed: boolean;
  timer: ReturnType<typeof setTimeout> | null;
};

export type TerminalOptions = {
  readonly layout: WorkLayout;
  readonly spawn: SpawnPty;
  readonly checkout?: (
    repo: string,
  ) => Effect.Effect<Option.Option<string>, never, Services>;
  readonly env?: Env;
  readonly shells?: ReadonlyArray<string>;
  readonly flushEvery?: number;
  readonly maxFrame?: number;
};

export const makeTerminals = Effect.fnUntraced(function* (
  outbox: Queue.Queue<RunnerMessage>,
  options: TerminalOptions,
) {
  const services = yield* Effect.context<Services>();
  const base = options.env ?? process.env;
  const flushEvery = options.flushEvery ?? 8;
  const maxFrame = options.maxFrame ?? maxTerminalChunk;
  const sessions = new Map<string, Session>();
  const starting = yield* FiberSet.make();
  const emit = (message: RunnerMessage) => {
    Queue.offerUnsafe(outbox, message);
  };
  const refuse = (terminalId: string, reason: string) =>
    emit({ _tag: "TerminalExited", terminalId, reason });

  const flush = (terminalId: string, session: Session) => {
    if (session.timer) clearTimeout(session.timer);
    session.timer = null;
    for (const data of session.batch.take()) {
      emit({ _tag: "TerminalOutput", terminalId, data });
    }
  };

  const output = (terminalId: string, session: Session, data: Uint8Array) => {
    if (session.closed) return;
    session.batch.push(data);
    if (session.batch.size >= maxFrame) {
      flush(terminalId, session);
    } else if (!session.timer) {
      session.timer = setTimeout(() => flush(terminalId, session), flushEvery);
    }
  };

  const end = (terminalId: string, session: Session) => {
    session.closed = true;
    if (session.timer) clearTimeout(session.timer);
    session.timer = null;
    session.pending = [];
    if (sessions.get(terminalId) === session) sessions.delete(terminalId);
    session.pty?.kill();
  };

  const closeAll = Effect.sync(() => {
    for (const [terminalId, session] of sessions) end(terminalId, session);
  });
  yield* Effect.addFinalizer(() => closeAll);

  const isDirectory = (dir: string) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      return yield* fs.stat(dir).pipe(
        Effect.map((info) => info.type === "Directory"),
        Effect.orElseSucceed(() => false),
      );
    });

  const workingDir = Effect.fnUntraced(function* (message: OpenTerminal) {
    const checkout = options.checkout;
    const candidates =
      message.checkout && checkout
        ? (yield* Effect.forEach(message.repos, (repo) =>
            checkout(repo),
          )).flatMap((found) => Option.toArray(found))
        : terminalDirs(options.layout, message.taskId, message.repos);
    for (const dir of candidates) {
      if (yield* isDirectory(dir)) return Option.some(dir);
    }
    return Option.none<string>();
  });

  const start = Effect.fnUntraced(function* (
    message: OpenTerminal,
    session: Session,
  ) {
    const { terminalId } = message;
    const cwd = yield* workingDir(message);
    if (session.closed) return;
    if (Option.isNone(cwd)) {
      end(terminalId, session);
      refuse(terminalId, terminalHints.gone);
      return;
    }
    const pty = spawnShell(options.spawn, options.shells ?? loginShells(base), {
      cwd: cwd.value,
      env: terminalEnv(base, cwd.value),
      cols: session.cols,
      rows: session.rows,
      onData: (data) => output(terminalId, session, data),
    });
    if (!pty) {
      end(terminalId, session);
      refuse(terminalId, terminalHints.failed);
      return;
    }
    session.pty = pty;
    for (const data of session.pending) pty.write(data);
    session.pending = [];
    const exited = (code: number | null) => {
      if (session.closed) return;
      flush(terminalId, session);
      end(terminalId, session);
      emit({
        _tag: "TerminalExited",
        terminalId,
        ...(code === null ? {} : { exitCode: code }),
      });
    };
    void pty.exited.then(exited, () => exited(null));
  });

  const handle = (message: TerminalRequest) =>
    Effect.gen(function* () {
      switch (message._tag) {
        case "OpenTerminal": {
          const { terminalId, taskId } = message;
          if (sessions.has(terminalId)) return;
          const open = [...sessions.values()].filter(
            (session) => session.taskId === taskId,
          ).length;
          if (open >= maxTaskTerminals) {
            refuse(terminalId, terminalHints.full);
            return;
          }
          const session: Session = {
            taskId,
            batch: outputBatch(maxFrame),
            pty: null,
            pending: [],
            cols: message.cols,
            rows: message.rows,
            closed: false,
            timer: null,
          };
          sessions.set(terminalId, session);
          yield* FiberSet.run(
            starting,
            start(message, session).pipe(
              Effect.provideContext(services),
              Effect.catchCause(() =>
                Effect.sync(() => {
                  if (session.closed) return;
                  end(terminalId, session);
                  refuse(terminalId, terminalHints.failed);
                }),
              ),
            ),
          );
          return;
        }
        case "TerminalInput": {
          const session = sessions.get(message.terminalId);
          if (!session) return;
          if (session.pty) session.pty.write(message.data);
          else if (session.pending.length < maxPending) {
            session.pending.push(message.data);
          }
          return;
        }
        case "ResizeTerminal": {
          const session = sessions.get(message.terminalId);
          if (!session) return;
          session.cols = message.cols;
          session.rows = message.rows;
          session.pty?.resize(message.cols, message.rows);
          return;
        }
        case "CloseTerminal": {
          const session = sessions.get(message.terminalId);
          if (session) end(message.terminalId, session);
          return;
        }
      }
    });

  return {
    handle,
    closeAll,
    open: () => sessions.size,
    started: FiberSet.awaitEmpty(starting),
  };
});

export const refuseTerminals =
  (outbox: Queue.Queue<RunnerMessage>) => (message: TerminalRequest) =>
    message._tag === "OpenTerminal"
      ? Queue.offer(outbox, {
          _tag: "TerminalExited",
          terminalId: message.terminalId,
          reason: terminalHints.cloud,
        }).pipe(Effect.asVoid)
      : Effect.void;
