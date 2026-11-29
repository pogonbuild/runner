import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as BunChildProcessSpawner from "@effect/platform-bun/BunChildProcessSpawner";
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import * as BunPath from "@effect/platform-bun/BunPath";
import {
  maxTaskTerminals,
  type RunnerMessage,
  type TerminalRequest,
} from "@pogon/protocol";
import { Effect, Layer, Option, Queue } from "effect";
import { afterAll, describe, expect, it } from "vite-plus/test";
import { localLayout } from "./layout";
import {
  joinFrames,
  loginShells,
  makeTerminals,
  outputBatch,
  type PtyOptions,
  refuseTerminals,
  type SpawnPty,
  terminalDirs,
  terminalEnv,
  terminalHints,
} from "./terminal";

const services = BunChildProcessSpawner.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
);

const root = mkdtempSync(join(tmpdir(), "pogon-terminal-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const layout = localLayout(root);
mkdirSync(join(layout.tasks, "task-1", "api"), { recursive: true });
mkdirSync(join(layout.tasks, "task-2", "api"), { recursive: true });
mkdirSync(join(layout.tasks, "task-2", "web"), { recursive: true });
const checkoutDir = join(root, "checkouts", "api");
mkdirSync(checkoutDir, { recursive: true });

const bytes = (text: string) => new TextEncoder().encode(text);
const text = (data: Uint8Array) => new TextDecoder().decode(data);

type Spawned = {
  options: PtyOptions;
  writes: string[];
  sizes: Array<[number, number]>;
  killed: boolean;
  exit: (code: number | null) => void;
  exited: Promise<number | null>;
};

function fakeSpawn(failing: ReadonlyArray<string> = []) {
  const spawned: Spawned[] = [];
  const spawn: SpawnPty = (options) => {
    if (failing.includes(options.bin)) throw new Error("ENOENT");
    let exit: (code: number | null) => void = () => {};
    const exited = new Promise<number | null>((resolve) => {
      exit = resolve;
    });
    const entry: Spawned = {
      options,
      writes: [],
      sizes: [],
      killed: false,
      exit,
      exited,
    };
    spawned.push(entry);
    return {
      write: (data) => entry.writes.push(text(data)),
      resize: (cols, rows) => entry.sizes.push([cols, rows]),
      kill: () => {
        entry.killed = true;
        exit(null);
      },
      exited,
    };
  };
  return { spawn, spawned };
}

const open = (
  terminalId: string,
  extra: Partial<Extract<TerminalRequest, { _tag: "OpenTerminal" }>> = {},
): TerminalRequest => ({
  _tag: "OpenTerminal",
  taskId: "task-1",
  terminalId,
  cols: 100,
  rows: 30,
  repos: ["northwind/api"],
  ...extra,
});

const exited = (pty: Spawned | undefined) =>
  Effect.promise(() => pty?.exited ?? Promise.resolve(null));

function withTerminals<A>(
  spawn: SpawnPty,
  body: (terminals: {
    handle: (message: TerminalRequest) => Effect.Effect<void>;
    started: Effect.Effect<void>;
    next: Effect.Effect<RunnerMessage>;
    sent: Effect.Effect<RunnerMessage[]>;
  }) => Effect.Effect<A>,
  extra: {
    checkout?: (repo: string) => Effect.Effect<Option.Option<string>>;
  } = {},
) {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const outbox = yield* Queue.unbounded<RunnerMessage>();
        const terminals = yield* makeTerminals(outbox, {
          layout,
          spawn,
          env: { PATH: "/usr/bin:/bin", SHELL: "/bin/zsh", HOME: root },
          shells: ["/bin/zsh"],
          flushEvery: 5,
          ...extra,
        });
        return yield* body({
          handle: terminals.handle,
          started: terminals.started,
          next: Queue.take(outbox),
          sent: Queue.clear(outbox),
        });
      }),
    ).pipe(Effect.provide(services)),
  );
}

describe("loginShells", () => {
  it("prefers the account's shell, then $SHELL, then zsh", () => {
    expect(
      loginShells({ SHELL: "/bin/zsh" }, "/opt/homebrew/bin/fish"),
    ).toEqual(["/opt/homebrew/bin/fish", "/bin/zsh"]);
    expect(loginShells({ SHELL: "/bin/bash" }, null)).toEqual([
      "/bin/bash",
      "/bin/zsh",
    ]);
    expect(loginShells({}, null)).toEqual(["/bin/zsh"]);
    expect(loginShells({ SHELL: "zsh" }, "/bin/zsh")).toEqual(["/bin/zsh"]);
  });
});

describe("terminalDirs", () => {
  it("opens a one repo task in its worktree", () => {
    expect(terminalDirs(layout, "task-1", ["northwind/api"])).toEqual([
      join(layout.tasks, "task-1", "api"),
    ]);
  });

  it("opens a task with several repos in the task folder", () => {
    expect(
      terminalDirs(layout, "task-2", ["northwind/api", "northwind/web"]),
    ).toEqual([join(layout.tasks, "task-2")]);
  });

  it("opens a task without repos in its scratch folder", () => {
    expect(terminalDirs(layout, "task-3", [])).toEqual([
      join(layout.tasks, "task-3"),
    ]);
  });

  it("refuses unsafe ids and repos it can't use as folders", () => {
    expect(terminalDirs(layout, "../etc", ["northwind/api"])).toEqual([]);
    expect(terminalDirs(layout, "../etc", [])).toEqual([]);
    expect(terminalDirs(layout, "task-1", ["not a repo"])).toEqual([]);
  });
});

describe("terminalEnv", () => {
  it("hides credentials and sets the terminal", () => {
    const env = terminalEnv(
      {
        PATH: "/usr/bin",
        GH_TOKEN: "ghs_secret",
        ANTHROPIC_API_KEY: "sk-ant",
        POGON_HOME: "/tmp",
        TERM_PROGRAM: "iTerm.app",
        TERM: "dumb",
      },
      "/work/api",
    );
    expect(env).toMatchObject({
      PATH: "/usr/bin",
      TERM: "xterm-256color",
      COLORTERM: "truecolor",
      PWD: "/work/api",
      LANG: "en_US.UTF-8",
    });
    expect(env.GH_TOKEN).toBeUndefined();
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.POGON_HOME).toBeUndefined();
    expect(env.TERM_PROGRAM).toBeUndefined();
    expect(env.GIT_TERMINAL_PROMPT).toBeUndefined();
  });

  it("keeps the user's locale", () => {
    expect(terminalEnv({ LANG: "de_DE.UTF-8" }, "/").LANG).toBe("de_DE.UTF-8");
    expect(terminalEnv({ LC_ALL: "C" }, "/").LANG).toBeUndefined();
  });
});

describe("output batching", () => {
  it("joins small chunks into one frame", () => {
    const frames = joinFrames([bytes("ab"), bytes("cd"), bytes("e")], 16);
    expect(frames.map(text)).toEqual(["abcde"]);
  });

  it("splits into frames no larger than the limit", () => {
    const frames = joinFrames([bytes("abc"), bytes("defgh"), bytes("ij")], 4);
    expect(frames.map(text)).toEqual(["abcd", "efgh", "ij"]);
    expect(joinFrames([], 4)).toEqual([]);
  });

  it("empties the batch when taken", () => {
    const batch = outputBatch(8);
    batch.push(bytes("hello "));
    batch.push(new Uint8Array());
    batch.push(bytes("world"));
    expect(batch.size).toBe(11);
    expect(batch.take().map(text)).toEqual(["hello wo", "rld"]);
    expect(batch.size).toBe(0);
    expect(batch.take()).toEqual([]);
  });
});

describe("makeTerminals", () => {
  it("starts a login shell in the worktree and relays input, resize, output and exit", async () => {
    const { spawn, spawned } = fakeSpawn();
    const sent = await withTerminals(spawn, ({ handle, started, next, sent }) =>
      Effect.gen(function* () {
        yield* handle(open("term-1", { env: { API_URL: "https://x.test" } }));
        yield* handle({
          _tag: "TerminalInput",
          terminalId: "term-1",
          data: bytes("early"),
        });
        yield* started;
        const [pty] = spawned;
        if (!pty) throw new Error("No shell started.");
        expect(pty.options.bin).toBe("/bin/zsh");
        expect(pty.options.args).toEqual(["-l", "-i"]);
        expect(pty.options.cwd).toBe(join(layout.tasks, "task-1", "api"));
        expect(pty.options.env.API_URL).toBeUndefined();
        expect([pty.options.cols, pty.options.rows]).toEqual([100, 30]);
        expect(pty.writes).toEqual(["early"]);
        yield* handle({
          _tag: "TerminalInput",
          terminalId: "term-1",
          data: bytes("ls\r"),
        });
        yield* handle({
          _tag: "ResizeTerminal",
          terminalId: "term-1",
          cols: 120,
          rows: 40,
        });
        expect(pty.writes).toEqual(["early", "ls\r"]);
        expect(pty.sizes).toEqual([[120, 40]]);
        pty.options.onData(bytes("total 0\r\n"));
        pty.options.onData(bytes("$ "));
        const output = yield* next;
        pty.exit(3);
        yield* exited(pty);
        return [output, ...(yield* sent)];
      }),
    );
    expect(sent).toEqual([
      {
        _tag: "TerminalOutput",
        terminalId: "term-1",
        data: bytes("total 0\r\n$ "),
      },
      { _tag: "TerminalExited", terminalId: "term-1", exitCode: 3 },
    ]);
  });

  it("flushes pending output before reporting the exit", async () => {
    const { spawn, spawned } = fakeSpawn();
    const sent = await withTerminals(spawn, ({ handle, started, sent }) =>
      Effect.gen(function* () {
        yield* handle(open("term-1"));
        yield* started;
        spawned[0]?.options.onData(bytes("logout\r\n"));
        spawned[0]?.exit(0);
        yield* exited(spawned[0]);
        return yield* sent;
      }),
    );
    expect(sent.map((message) => message._tag)).toEqual([
      "TerminalOutput",
      "TerminalExited",
    ]);
  });

  it("kills the shell on close without reporting an exit", async () => {
    const { spawn, spawned } = fakeSpawn();
    const sent = await withTerminals(spawn, ({ handle, started, sent }) =>
      Effect.gen(function* () {
        yield* handle(open("term-1"));
        yield* started;
        yield* handle({ _tag: "CloseTerminal", terminalId: "term-1" });
        yield* exited(spawned[0]);
        yield* handle({
          _tag: "TerminalInput",
          terminalId: "term-1",
          data: bytes("ignored"),
        });
        return yield* sent;
      }),
    );
    expect(spawned[0]?.killed).toBe(true);
    expect(spawned[0]?.writes).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("never starts a shell that was closed while it was opening", async () => {
    const { spawn, spawned } = fakeSpawn();
    await withTerminals(spawn, ({ handle, started }) =>
      Effect.gen(function* () {
        yield* handle(open("term-1"));
        yield* handle({ _tag: "CloseTerminal", terminalId: "term-1" });
        yield* started;
      }),
    );
    expect(spawned).toEqual([]);
  });

  it("caps the terminals open in one task", async () => {
    const { spawn, spawned } = fakeSpawn();
    const sent = await withTerminals(spawn, ({ handle, started, sent }) =>
      Effect.gen(function* () {
        for (let index = 0; index <= maxTaskTerminals; index++) {
          yield* handle(open(`term-${index}`));
        }
        yield* handle(
          open("other", {
            taskId: "task-2",
            repos: ["northwind/api", "northwind/web"],
          }),
        );
        yield* started;
        return yield* sent;
      }),
    );
    expect(spawned.map((pty) => pty.options.cwd).sort()).toEqual([
      ...Array.from({ length: maxTaskTerminals }, () =>
        join(layout.tasks, "task-1", "api"),
      ),
      join(layout.tasks, "task-2"),
    ]);
    expect(sent).toEqual([
      {
        _tag: "TerminalExited",
        terminalId: `term-${maxTaskTerminals}`,
        reason: terminalHints.full,
      },
    ]);
  });

  it("says when the task's files are gone", async () => {
    const { spawn, spawned } = fakeSpawn();
    const sent = await withTerminals(spawn, ({ handle, started, sent }) =>
      Effect.gen(function* () {
        yield* handle(open("term-1", { taskId: "task-9" }));
        yield* started;
        return yield* sent;
      }),
    );
    expect(spawned).toEqual([]);
    expect(sent).toEqual([
      {
        _tag: "TerminalExited",
        terminalId: "term-1",
        reason: terminalHints.gone,
      },
    ]);
  });

  it("opens a task that works in your checkout there", async () => {
    const { spawn, spawned } = fakeSpawn();
    await withTerminals(
      spawn,
      ({ handle, started }) =>
        Effect.gen(function* () {
          yield* handle(open("term-1", { taskId: "task-9", checkout: true }));
          yield* started;
        }),
      {
        checkout: (repo) =>
          Effect.succeed(
            repo === "northwind/api" ? Option.some(checkoutDir) : Option.none(),
          ),
      },
    );
    expect(spawned[0]?.options.cwd).toBe(checkoutDir);
  });

  it("falls back to the next shell and says when none starts", async () => {
    const { spawn } = fakeSpawn(["/bin/zsh"]);
    const sent = await withTerminals(spawn, ({ handle, started, sent }) =>
      Effect.gen(function* () {
        yield* handle(open("term-1"));
        yield* started;
        return yield* sent;
      }),
    );
    expect(sent).toEqual([
      {
        _tag: "TerminalExited",
        terminalId: "term-1",
        reason: terminalHints.failed,
      },
    ]);
  });

  it("kills every shell when the runner stops", async () => {
    const { spawn, spawned } = fakeSpawn();
    await withTerminals(spawn, ({ handle, started }) =>
      Effect.gen(function* () {
        yield* handle(open("term-1"));
        yield* handle(open("term-2"));
        yield* started;
      }),
    );
    expect(spawned.map((pty) => pty.killed)).toEqual([true, true]);
  });
});

describe("refuseTerminals", () => {
  it("answers an open on a cloud machine with a reason", async () => {
    const sent = await Effect.runPromise(
      Effect.gen(function* () {
        const outbox = yield* Queue.unbounded<RunnerMessage>();
        const refuse = refuseTerminals(outbox);
        yield* refuse(open("term-1"));
        yield* refuse({ _tag: "CloseTerminal", terminalId: "term-1" });
        return yield* Queue.clear(outbox);
      }),
    );
    expect(sent).toEqual([
      {
        _tag: "TerminalExited",
        terminalId: "term-1",
        reason: terminalHints.cloud,
      },
    ]);
  });
});
