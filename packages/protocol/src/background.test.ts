import { Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";
import {
  type BackgroundWork,
  movableWork,
  runningInBackground,
  settleBackground,
} from "./background";
import {
  RoomMessageJson,
  RunnerMessageJson,
  TaskProgress,
  TaskRun,
} from "./index";

const command: BackgroundWork = {
  id: "b1",
  toolUseId: "toolu_1",
  kind: "command",
  title: "Run the test suite",
  status: "running",
  startedAt: 1_000,
  movedAt: 4_000,
  output: "tick 1\ntick 2",
};

describe("background messages", () => {
  it("carries backgrounded work and the idle turn on TaskProgress", () => {
    const progress = {
      _tag: "TaskProgress" as const,
      taskId: "t1",
      background: [command],
      idle: true,
    };
    const json = Schema.encodeSync(RunnerMessageJson)(progress);
    expect(Schema.decodeUnknownSync(RunnerMessageJson)(json)).toEqual(progress);
  });

  it("decodes the runner's reply to a move", () => {
    expect(
      Schema.decodeUnknownSync(RunnerMessageJson)(
        JSON.stringify({
          _tag: "MovedToBackground",
          taskId: "t1",
          requestId: "r1",
          moved: false,
          error: "Claude Code didn't answer in time.",
        }),
      ),
    ).toMatchObject({ _tag: "MovedToBackground", moved: false });
  });

  it("decodes moving a tool, or everything, and stopping work", () => {
    const decode = Schema.decodeUnknownSync(RoomMessageJson);
    expect(
      decode(
        JSON.stringify({
          _tag: "MoveToBackground",
          taskId: "t1",
          requestId: "r1",
          toolUseId: "toolu_1",
        }),
      ),
    ).toEqual({
      _tag: "MoveToBackground",
      taskId: "t1",
      requestId: "r1",
      toolUseId: "toolu_1",
    });
    expect(
      decode(
        JSON.stringify({
          _tag: "MoveToBackground",
          taskId: "t1",
          requestId: "r2",
        }),
      ),
    ).toEqual({ _tag: "MoveToBackground", taskId: "t1", requestId: "r2" });
    expect(
      decode(
        JSON.stringify({
          _tag: "StopBackgroundWork",
          taskId: "t1",
          workId: "b1",
        }),
      ),
    ).toEqual({ _tag: "StopBackgroundWork", taskId: "t1", workId: "b1" });
  });

  it("rejects work with a status it doesn't know", () => {
    expect(() =>
      Schema.decodeUnknownSync(TaskProgress)({
        _tag: "TaskProgress",
        taskId: "t1",
        background: [{ ...command, status: "paused" }],
      }),
    ).toThrow();
  });

  it("keeps a run without background work decoding as before", () => {
    const run = Schema.decodeUnknownSync(TaskRun)({
      phase: "running",
      plan: [],
      log: [],
      changes: [],
    });
    expect(run.background).toBeUndefined();
    expect(run.idle).toBeUndefined();
  });
});

describe("background helpers", () => {
  const foreground: BackgroundWork = {
    ...command,
    id: "b2",
    toolUseId: "toolu_2",
    status: "foreground",
    output: undefined,
  };
  const done: BackgroundWork = {
    ...command,
    id: "b3",
    toolUseId: "toolu_3",
    status: "done",
    finishedAt: 9_000,
  };

  it("lists what can move and what runs in the background", () => {
    expect(movableWork([command, foreground, done])).toEqual([foreground]);
    expect(runningInBackground([command, foreground, done])).toEqual([command]);
    expect(movableWork(undefined)).toEqual([]);
  });

  it("settles a finished run: drops foreground work and stops what still ran", () => {
    expect(settleBackground([command, foreground, done], 12_000)).toEqual([
      { ...command, status: "stopped", finishedAt: 12_000 },
      done,
    ]);
    expect(settleBackground([foreground], 12_000)).toBeUndefined();
    expect(settleBackground(undefined, 12_000)).toBeUndefined();
  });
});
