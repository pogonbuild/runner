import { Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { RunnerMessageJson, RunTask } from "./index";
import {
  parked,
  readWaitingEdit,
  readWaitingTool,
  type TaskWaiting,
  waitConditionText,
  waitDueAt,
  waitingSummary,
} from "./waiting";

const now = Date.parse("2026-11-19T10:00:00Z");
const ids = () => {
  let next = 0;
  return () => `w${++next}`;
};

describe("readWaitingTool", () => {
  it("reads a line with a pull request, issues, a time and a reminder", () => {
    const read = readWaitingTool(
      {
        line: "  Release of api#131   into prod ",
        pull_requests: [
          { repo: "northwind/api", number: 131, until: "merged", base: "prod" },
          { repo: "northwind/api", number: 140, until: "review" },
        ],
        issues: ["northwind/storefront#88", "eng-12"],
        check_at: "2026-11-23T03:10:00Z",
        remind_at: "2026-11-20T09:00:00Z",
      },
      now,
      ids(),
    );
    expect(read).toEqual({
      ok: true,
      value: {
        line: "Release of api#131 into prod",
        conditions: [
          {
            kind: "pull",
            id: "w1",
            repo: "northwind/api",
            number: 131,
            until: "merged",
            base: "prod",
          },
          {
            kind: "pull",
            id: "w2",
            repo: "northwind/api",
            number: 140,
            until: "review",
          },
          {
            kind: "issue",
            id: "w3",
            source: "github",
            issue: "northwind/storefront#88",
          },
          { kind: "issue", id: "w4", source: "linear", issue: "ENG-12" },
          { kind: "time", id: "w5", at: Date.parse("2026-11-23T03:10:00Z") },
        ],
        remindAt: Date.parse("2026-11-20T09:00:00Z"),
      },
    });
  });

  it("takes a line with only a reminder for things Pogon can't check", () => {
    const read = readWaitingTool(
      {
        line: "Waiting for Angelica Tripp to answer on Slack",
        remind_at: "2026-11-20T09:00:00Z",
      },
      now,
      ids(),
    );
    expect(read.ok && read.value?.conditions).toEqual([]);
    expect(read.ok && read.value?.remindAt).toBe(
      Date.parse("2026-11-20T09:00:00Z"),
    );
  });

  it("clears the line", () => {
    expect(readWaitingTool({ clear: true }, now, ids())).toEqual({
      ok: true,
      value: null,
    });
  });

  it("explains what it can't read", () => {
    expect(readWaitingTool({ line: "" }, now, ids())).toEqual({
      ok: false,
      message: "Say in one short sentence what is still open.",
    });
    expect(
      readWaitingTool(
        { line: "x", pull_requests: [{ repo: "api", number: 1 }] },
        now,
        ids(),
      ),
    ).toEqual({
      ok: false,
      message: "Give each pull request's repo as owner/name.",
    });
    expect(
      readWaitingTool(
        {
          line: "x",
          pull_requests: [
            { repo: "northwind/api", number: 1, until: "review", base: "prod" },
          ],
        },
        now,
        ids(),
      ),
    ).toEqual({ ok: false, message: "base only goes with until merged." });
    expect(
      readWaitingTool({ line: "x", issues: ["slack thread"] }, now, ids()),
    ).toMatchObject({ ok: false });
    expect(
      readWaitingTool(
        { line: "x", check_at: "2026-11-18T09:00:00Z" },
        now,
        ids(),
      ),
    ).toEqual({ ok: false, message: "check_at has already passed." });
    expect(
      readWaitingTool({ line: "x", remind_at: "next week" }, now, ids()),
    ).toMatchObject({ ok: false });
    expect(
      readWaitingTool({ line: "x".repeat(201) }, now, ids()),
    ).toMatchObject({ ok: false });
  });

  it("defaults a pull request to waiting for its merge and drops duplicates", () => {
    const read = readWaitingTool(
      {
        line: "Merge",
        pull_requests: [
          { repo: "northwind/api", number: "131" },
          { repo: "northwind/api", number: 131, until: "merged" },
        ],
      },
      now,
      ids(),
    );
    expect(read.ok && read.value?.conditions).toEqual([
      {
        kind: "pull",
        id: "w1",
        repo: "northwind/api",
        number: 131,
        until: "merged",
      },
    ]);
  });
});

describe("readWaitingEdit", () => {
  it("keeps the ids the person's conditions already have", () => {
    const read = readWaitingEdit(
      {
        line: "Export check on Monday",
        conditions: [
          { kind: "time", id: "keep-1", at: now + 60_000 },
          { kind: "issue", issue: "ENG-4" },
        ],
        remindAt: null,
      },
      now,
      ids(),
    );
    expect(read).toEqual({
      ok: true,
      value: {
        line: "Export check on Monday",
        conditions: [
          { kind: "time", id: "keep-1", at: now + 60_000 },
          { kind: "issue", id: "w1", source: "linear", issue: "ENG-4" },
        ],
      },
    });
  });

  it("clears with a null line", () => {
    expect(readWaitingEdit({ line: null }, now, ids())).toEqual({
      ok: true,
      value: null,
    });
  });
});

describe("waiting state", () => {
  const waiting: TaskWaiting = {
    line: "Release into prod",
    since: now,
    conditions: [
      {
        kind: "pull",
        id: "a",
        repo: "northwind/api",
        number: 131,
        until: "merged",
        base: "prod",
      },
      { kind: "time", id: "b", at: now + 5_000 },
    ],
    remindAt: now + 2_000,
  };

  it("wakes at the earliest time", () => {
    expect(waitDueAt(waiting)).toBe(now + 2_000);
    expect(waitDueAt({ conditions: [] })).toBeNull();
  });

  it("describes what it watches", () => {
    expect(waitConditionText(waiting.conditions[0]!)).toBe(
      "api#131 to merge into prod",
    );
    expect(waitingSummary(waiting)).toBe(
      '"Release into prod". Pogon watches api#131 to merge into prod and checking back at Thu, Nov 19, 10:00 UTC. A reminder is set for Thu, Nov 19, 10:00 UTC.',
    );
  });

  it("parks finished tasks until they come back", () => {
    expect(parked({ status: "done", waiting })).toBe(true);
    expect(parked({ status: "running", waiting })).toBe(false);
    expect(
      parked({
        status: "done",
        waiting: { ...waiting, back: { at: now, reasons: ["Reminder"] } },
      }),
    ).toBe(false);
    expect(parked({ status: "done", waiting: null })).toBe(false);
  });
});

describe("waiting messages", () => {
  it("decodes the runner's waiting line", () => {
    const message = {
      _tag: "TaskWaitingOn",
      taskId: "t1",
      line: "Release into prod",
      conditions: [{ kind: "time", id: "w1", at: now + 1 }],
      remindAt: now + 2,
    };
    expect(
      Schema.decodeUnknownSync(RunnerMessageJson)(JSON.stringify(message)),
    ).toEqual(message);
    expect(
      Schema.decodeUnknownSync(RunnerMessageJson)(
        JSON.stringify({ _tag: "TaskWaitingOn", taskId: "t1", line: null }),
      ),
    ).toEqual({ _tag: "TaskWaitingOn", taskId: "t1", line: null });
  });

  it("lets an old runner ignore the waiting fields on a run", () => {
    const decoded = Schema.decodeUnknownSync(RunTask)({
      _tag: "RunTask",
      taskId: "t1",
      identifier: "PGN-1",
      title: "Fix",
      brief: "Fix it",
      repos: [],
      waitingOn: true,
      waiting: '"Release into prod"',
    });
    expect(decoded.waitingOn).toBe(true);
    expect(decoded.waiting).toBe('"Release into prod"');
  });
});
