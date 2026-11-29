import { Option, Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";
import {
  BrowserMessageJson,
  maxShellCommand,
  maxShellContextEntries,
  maxShellContextOutput,
  outputTail,
  RoomMessageJson,
  RunnerMessageJson,
  runningShell,
  type ShellEntry,
  shellContext,
  ShellRequest,
  type TaskRun,
  TaskRun as TaskRunSchema,
  withShellEntry,
} from "./index";

const entry = (id: string, extra: Partial<ShellEntry> = {}): ShellEntry => ({
  id,
  command: "git status",
  startedAt: 1,
  output: "",
  ...extra,
});

const run = (shell?: ShellEntry[]): TaskRun => ({
  phase: "done",
  plan: [],
  log: [],
  changes: [],
  ...(shell ? { shell } : {}),
});

describe("shell protocol", () => {
  it("round-trips a shell command for the runner", () => {
    const message = {
      _tag: "RunShell",
      taskId: "task-1",
      shellId: "shell-1",
      command: "git status",
      repos: ["northwind/api"],
      env: { DATABASE_URL: "postgres://northwind" },
    } as const;
    const json = Schema.encodeSync(RoomMessageJson)(message);
    expect(Schema.decodeUnknownSync(RoomMessageJson)(json)).toEqual(message);
  });

  it("round-trips a stop for a shell command", () => {
    const message = {
      _tag: "StopShell",
      taskId: "task-1",
      shellId: "shell-1",
    } as const;
    const json = Schema.encodeSync(RoomMessageJson)(message);
    expect(Schema.decodeUnknownSync(RoomMessageJson)(json)).toEqual(message);
  });

  it("rejects a shell command that is empty or too long", () => {
    const decode = Schema.decodeUnknownSync(RoomMessageJson);
    const shell = (command: unknown) =>
      JSON.stringify({
        _tag: "RunShell",
        taskId: "t",
        shellId: "s",
        command,
        repos: [],
      });
    expect(() => decode(shell("   "))).toThrow();
    expect(() => decode(shell("x".repeat(maxShellCommand + 1)))).toThrow();
    expect(() => decode(shell("echo \u0000"))).toThrow();
    expect(() => decode(shell(42))).toThrow();
  });

  it("round-trips output and the finish from the runner", () => {
    const decode = Schema.decodeUnknownSync(RunnerMessageJson);
    const encode = Schema.encodeSync(RunnerMessageJson);
    const output = {
      _tag: "TaskShellOutput",
      taskId: "task-1",
      shellId: "shell-1",
      output: "On branch main\n",
      truncated: false,
    } as const;
    const finished = {
      _tag: "TaskShellFinished",
      taskId: "task-1",
      shellId: "shell-1",
      output: "On branch main\n",
      truncated: false,
      exitCode: 1,
    } as const;
    expect(decode(encode(output))).toEqual(output);
    expect(decode(encode(finished))).toEqual(finished);
  });

  it("rejects a finish without an exit code that is a whole number", () => {
    expect(() =>
      Schema.decodeUnknownSync(RunnerMessageJson)(
        '{"_tag":"TaskShellFinished","taskId":"t","shellId":"s","output":"","truncated":false,"exitCode":1.5}',
      ),
    ).toThrow();
  });

  it("sends shell entries to the browser and keeps them on a run", () => {
    const message = {
      _tag: "TaskShellChanged",
      taskId: "task-1",
      entry: entry("shell-1", { by: "Northwind Dev" }),
    } as const;
    const json = Schema.encodeSync(BrowserMessageJson)(message);
    expect(Schema.decodeUnknownSync(BrowserMessageJson)(json)).toEqual(message);
    const stored = run([entry("a", { finishedAt: 2, exitCode: 0 })]);
    expect(Schema.decodeUnknownSync(TaskRunSchema)(stored)).toEqual(stored);
  });

  it("decodes the request body for the shell route", () => {
    const decode = Schema.decodeUnknownOption(ShellRequest);
    expect(decode({ command: "git status" })).toEqual(
      Option.some({ command: "git status" }),
    );
    expect(Option.isNone(decode({ command: "" }))).toBe(true);
    expect(Option.isNone(decode({}))).toBe(true);
  });
});

describe("outputTail", () => {
  it("keeps the end of long output from a line start", () => {
    const text = Array.from({ length: 100 }, (_, index) => `line ${index}`)
      .join("\n")
      .concat("\n");
    const tail = outputTail(text, 40);
    expect(tail.truncated).toBe(true);
    expect(tail.text.endsWith("line 99\n")).toBe(true);
    expect(tail.text.startsWith("line ")).toBe(true);
    expect(outputTail("short", 40)).toEqual({
      text: "short",
      truncated: false,
    });
  });
});

describe("shellContext", () => {
  it("keeps finished commands, the newest ones, with capped output", () => {
    const entries = [
      ...Array.from({ length: maxShellContextEntries + 2 }, (_, index) =>
        entry(`e${index}`, {
          finishedAt: 2,
          exitCode: 0,
          command: `echo ${index}`,
        }),
      ),
      entry("running"),
      entry("long", {
        finishedAt: 3,
        exitCode: 2,
        output: "x".repeat(maxShellContextOutput + 50),
      }),
    ];
    const context = shellContext(entries);
    expect(context).toHaveLength(maxShellContextEntries);
    expect(context.some((item) => item.command === "echo 0")).toBe(false);
    const last = context.at(-1);
    expect(last?.exitCode).toBe(2);
    expect(last?.truncated).toBe(true);
    expect(last?.output.length).toBeLessThanOrEqual(maxShellContextOutput);
  });
});

describe("withShellEntry", () => {
  it("appends a new entry to the current run", () => {
    const thread = { turns: [run()], run: run() };
    const next = withShellEntry(thread, entry("a"));
    expect(next.run?.shell).toEqual([entry("a")]);
    expect(next.turns).toBe(thread.turns);
  });

  it("replaces an entry in place, even after it moved into a turn", () => {
    const thread = { turns: [run([entry("a")])], run: run() };
    const done = entry("a", { finishedAt: 5, exitCode: 0, output: "ok\n" });
    const next = withShellEntry(thread, done);
    expect(next.turns[0]?.shell).toEqual([done]);
    expect(next.run).toBe(thread.run);
  });

  it("leaves a thread without a run alone", () => {
    const thread = { turns: [], run: null };
    expect(withShellEntry(thread, entry("a"))).toBe(thread);
  });

  it("finds the command that is still running", () => {
    expect(runningShell({ turns: [], run: run([entry("a")]) })?.id).toBe("a");
    expect(
      runningShell({ turns: [], run: run([entry("a", { finishedAt: 2 })]) }),
    ).toBeNull();
  });
});
