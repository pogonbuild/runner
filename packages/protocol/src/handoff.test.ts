import { Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";
import {
  HandoffReply,
  maxHandoffs,
  pendingHandoffs,
  type TaskHandoff,
  withHandled,
  withHandoff,
} from "./handoff";
import {
  BrowserMessageJson,
  RoomMessageJson,
  RunnerMessageJson,
} from "./index";

const decodeRunner = Schema.decodeUnknownSync(RunnerMessageJson);

function handoff(id: string, extra: Partial<TaskHandoff> = {}): TaskHandoff {
  return {
    id,
    task: "PGN-10",
    message: "https://github.com/northwind/api/pull/1866 comments",
    at: 1,
    ...extra,
  };
}

describe("handoff messages", () => {
  it("decodes a proposal for an existing task", () => {
    const message = {
      _tag: "TaskHandoffProposed",
      taskId: "t",
      handoff: {
        id: "h1",
        task: "PGN-10",
        message: "Address the review comments on northwind/api#1866.",
      },
    } as const;
    expect(decodeRunner(JSON.stringify(message))).toEqual(message);
  });

  it("decodes a proposal for a new task", () => {
    const message = {
      _tag: "TaskHandoffProposed",
      taskId: "t",
      handoff: {
        id: "h1",
        title: "Address review comments on northwind/api#1866",
        repo: "northwind/api",
        message: "https://github.com/northwind/api/pull/1866 comments",
      },
    } as const;
    expect(decodeRunner(JSON.stringify(message))).toEqual(message);
  });

  it("rejects an empty message, a bad repo and a bad identifier", () => {
    const base = { _tag: "TaskHandoffProposed", taskId: "t" };
    for (const bad of [
      { id: "h", task: "PGN-10", message: "   " },
      { id: "h", title: "Fix it", repo: "not a repo", message: "x" },
      { id: "h", task: "PGN 10; rm", message: "x" },
      { id: "h", task: "PGN-10", message: "x".repeat(4_001) },
    ]) {
      expect(() =>
        decodeRunner(JSON.stringify({ ...base, handoff: bad })),
      ).toThrow();
    }
  });

  it("carries the other tasks on RunTask", () => {
    const run = {
      _tag: "RunTask",
      taskId: "t",
      identifier: "PGN-12",
      title: "Fix the flaky checkout test",
      brief: "b",
      repos: [{ repo: "northwind/web", branch: "pogon/pgn-12-fix" }],
      otherTasks: [
        {
          identifier: "PGN-10",
          title: "Address review comments",
          status: "running",
          repos: ["northwind/api"],
          branch: "feature/export",
          pulls: [{ repo: "northwind/api", number: 1866, state: "open" }],
        },
      ],
    } as const;
    const json = Schema.encodeSync(RoomMessageJson)(run);
    expect(Schema.decodeUnknownSync(RoomMessageJson)(json)).toEqual(run);
  });

  it("keeps handoffs and their outcomes on the run for browsers", () => {
    const message = {
      _tag: "TaskRunChanged",
      taskId: "t",
      run: {
        phase: "done",
        plan: [],
        log: [],
        changes: [],
        handoffs: [handoff("h1"), handoff("h2", { task: undefined })],
        handled: {
          h1: {
            kind: "sent",
            taskId: "t10",
            identifier: "PGN-10",
            title: "Address review comments",
            at: 2,
          },
          h2: { kind: "dismissed", at: 3 },
        },
      },
    };
    const decoded = Schema.decodeUnknownSync(BrowserMessageJson)(
      JSON.stringify(message),
    );
    expect(decoded).toMatchObject({ run: { handled: { h2: { at: 3 } } } });
  });

  it("decodes the browser's reply", () => {
    const decode = Schema.decodeUnknownOption(HandoffReply);
    expect(decode({ handoffId: "h", action: "send" })._tag).toBe("Some");
    expect(decode({ handoffId: "h", action: "maybe" })._tag).toBe("None");
  });
});

describe("handoff helpers", () => {
  it("replaces a proposal with the same id and keeps the newest few", () => {
    let run: { handoffs?: TaskHandoff[] } = {};
    for (let index = 0; index < maxHandoffs + 2; index++) {
      run = withHandoff(run, handoff(`h${index}`));
    }
    run = withHandoff(run, handoff("h6", { message: "again" }));
    expect(run.handoffs).toHaveLength(maxHandoffs);
    expect(run.handoffs?.at(-1)).toMatchObject({ id: "h6", message: "again" });
    expect(run.handoffs?.[0]?.id).toBe("h2");
  });

  it("lists the proposals nobody acted on yet", () => {
    const run = withHandled(
      { handoffs: [handoff("h1"), handoff("h2")] },
      "h1",
      { kind: "dismissed", at: 1 },
    );
    expect(pendingHandoffs(run).map((entry) => entry.id)).toEqual(["h2"]);
    expect(pendingHandoffs(null)).toEqual([]);
  });
});
