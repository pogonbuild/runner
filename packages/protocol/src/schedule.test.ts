import { Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { RoomMessageJson, RunnerMessageJson } from "./index";
import {
  intervalRule,
  minScheduleGap,
  nextRunAt,
  parseCron,
  readRule,
  readScheduleTool,
  ruleDays,
  ruleText,
  type ScheduleRule,
  timeRule,
  zonedTime,
} from "./schedule";

const iso = (at: number | null) =>
  at === null ? null : new Date(at).toISOString();

function runs(rule: ScheduleRule, zone: string, after: number, count: number) {
  const out: number[] = [];
  let at = after;
  for (let index = 0; index < count; index += 1) {
    const next = nextRunAt(rule, zone, at);
    if (next === null) break;
    out.push(next);
    at = next;
  }
  return out;
}

describe("nextRunAt", () => {
  it("runs daily at the person's time in their zone", () => {
    const after = Date.parse("2026-11-19T10:00:00Z");
    expect(
      iso(
        nextRunAt({ kind: "daily", time: "09:00" }, "Europe/Ljubljana", after),
      ),
    ).toBe("2026-11-20T08:00:00.000Z");
    expect(
      iso(
        nextRunAt({ kind: "daily", time: "12:00" }, "Europe/Ljubljana", after),
      ),
    ).toBe("2026-11-19T11:00:00.000Z");
    expect(
      iso(nextRunAt({ kind: "daily", time: "09:00" }, "Asia/Kolkata", after)),
    ).toBe("2026-11-20T03:30:00.000Z");
    expect(
      iso(
        nextRunAt(
          { kind: "daily", time: "09:00" },
          "America/Los_Angeles",
          after,
        ),
      ),
    ).toBe("2026-11-19T17:00:00.000Z");
  });

  it("skips the weekend for weekdays and finds the right weekly day", () => {
    const friday = Date.parse("2026-11-20T12:00:00Z");
    expect(
      iso(nextRunAt({ kind: "weekdays", time: "09:00" }, "UTC", friday)),
    ).toBe("2026-11-23T09:00:00.000Z");
    expect(
      iso(nextRunAt({ kind: "weekly", day: 3, time: "07:30" }, "UTC", friday)),
    ).toBe("2026-11-25T07:30:00.000Z");
  });

  it("keeps the wall-clock time across daylight saving changes", () => {
    const rule: ScheduleRule = { kind: "daily", time: "09:00" };
    const before = Date.parse("2026-03-06T20:00:00Z");
    expect(runs(rule, "America/New_York", before, 3).map(iso)).toEqual([
      "2026-03-07T14:00:00.000Z",
      "2026-03-08T13:00:00.000Z",
      "2026-03-09T13:00:00.000Z",
    ]);
    const autumn = Date.parse("2026-10-24T20:00:00Z");
    expect(runs(rule, "Europe/Ljubljana", autumn, 2).map(iso)).toEqual([
      "2026-10-25T08:00:00.000Z",
      "2026-10-26T08:00:00.000Z",
    ]);
  });

  it("moves a time the clocks skip to just after the gap, and runs a repeated time once", () => {
    const gap = Date.parse("2026-03-08T05:00:00Z");
    expect(
      iso(nextRunAt({ kind: "daily", time: "02:30" }, "America/New_York", gap)),
    ).toBe("2026-03-08T07:30:00.000Z");
    const overlap = Date.parse("2026-11-01T04:00:00Z");
    const both = runs(
      { kind: "daily", time: "01:30" },
      "America/New_York",
      overlap,
      2,
    ).map(iso);
    expect(both).toEqual([
      "2026-11-01T05:30:00.000Z",
      "2026-11-02T06:30:00.000Z",
    ]);
  });

  it("never runs more often than once an hour", () => {
    const hourly = runs(
      { kind: "hourly", minute: 15 },
      "Europe/Ljubljana",
      Date.parse("2026-03-28T20:00:00Z"),
      40,
    );
    for (let index = 1; index < hourly.length; index += 1) {
      expect(hourly[index]! - hourly[index - 1]!).toBeGreaterThanOrEqual(
        minScheduleGap,
      );
    }
    const custom = runs(
      { kind: "cron", pattern: "0 */2 * * 1-5" },
      "UTC",
      Date.parse("2026-11-19T00:30:00Z"),
      30,
    );
    expect(iso(custom[0]!)).toBe("2026-11-19T02:00:00.000Z");
    for (let index = 1; index < custom.length; index += 1) {
      expect(custom[index]! - custom[index - 1]!).toBeGreaterThanOrEqual(
        2 * minScheduleGap,
      );
    }
  });

  it("follows custom patterns with days of the month and months", () => {
    expect(
      iso(
        nextRunAt(
          { kind: "cron", pattern: "30 6 1 * *" },
          "UTC",
          Date.parse("2026-11-19T00:00:00Z"),
        ),
      ),
    ).toBe("2026-12-01T06:30:00.000Z");
    expect(
      iso(
        nextRunAt(
          { kind: "cron", pattern: "0 9 * * 7" },
          "UTC",
          Date.parse("2026-11-19T00:00:00Z"),
        ),
      ),
    ).toBe("2026-11-22T09:00:00.000Z");
  });

  it("runs on the picked days at the time", () => {
    const thursday = Date.parse("2026-11-19T10:00:00Z");
    expect(
      runs(
        { kind: "days", days: [1, 3, 5], time: "09:00" },
        "Europe/Ljubljana",
        thursday,
        4,
      ).map(iso),
    ).toEqual([
      "2026-11-20T08:00:00.000Z",
      "2026-11-23T08:00:00.000Z",
      "2026-11-25T08:00:00.000Z",
      "2026-11-27T08:00:00.000Z",
    ]);
  });

  it("runs once at the wall time in the zone, and never after", () => {
    const rule: ScheduleRule = { kind: "once", at: "2026-11-20T09:00" };
    const after = Date.parse("2026-11-19T10:00:00Z");
    expect(iso(nextRunAt(rule, "Europe/Ljubljana", after))).toBe(
      "2026-11-20T08:00:00.000Z",
    );
    expect(iso(nextRunAt(rule, "America/New_York", after))).toBe(
      "2026-11-20T14:00:00.000Z",
    );
    expect(
      nextRunAt(rule, "Europe/Ljubljana", Date.parse("2026-11-20T08:00:00Z")),
    ).toBe(null);
    expect(runs(rule, "UTC", after, 5)).toHaveLength(1);
    expect(
      iso(
        nextRunAt(
          { kind: "once", at: "2026-03-29T02:30" },
          "Europe/Ljubljana",
          Date.parse("2026-03-01T00:00:00Z"),
        ),
      ),
    ).toBe("2026-03-29T01:30:00.000Z");
    expect(nextRunAt(rule, "Mars/Base", after)).toBe(null);
  });

  it("runs every few hours on clock hours, at least an hour apart", () => {
    const every = runs(
      { kind: "interval", hours: 5, minute: 30 },
      "Europe/Ljubljana",
      Date.parse("2026-03-28T20:00:00Z"),
      12,
    );
    expect(every.slice(0, 3).map(iso)).toEqual([
      "2026-03-28T23:30:00.000Z",
      "2026-03-29T03:30:00.000Z",
      "2026-03-29T08:30:00.000Z",
    ]);
    for (let index = 1; index < every.length; index += 1) {
      expect(every[index]! - every[index - 1]!).toBeGreaterThanOrEqual(
        minScheduleGap,
      );
    }
    expect(
      iso(
        nextRunAt(
          { kind: "interval", hours: 24, minute: 0 },
          "UTC",
          Date.parse("2026-11-19T10:00:00Z"),
        ),
      ),
    ).toBe("2026-11-20T00:00:00.000Z");
  });

  it("finds nothing for an unknown zone", () => {
    expect(nextRunAt({ kind: "daily", time: "09:00" }, "Mars/Base", 0)).toBe(
      null,
    );
  });

  it("converts a wall time in a zone", () => {
    expect(
      iso(
        zonedTime(
          { year: 2026, month: 7, day: 1, hour: 9, minute: 0 },
          "Europe/Ljubljana",
        ),
      ),
    ).toBe("2026-07-01T07:00:00.000Z");
  });
});

describe("rules", () => {
  it("reads each kind and words it plainly", () => {
    const read = (value: unknown) => {
      const result = readRule(value);
      return result.ok ? ruleText(result.rule) : result.message;
    };
    expect(read({ kind: "hourly" })).toBe("Every hour");
    expect(read({ kind: "hourly", minute: 15 })).toBe("Every hour at :15");
    expect(read({ kind: "daily", time: "9:05" })).toBe("Daily at 09:05");
    expect(read({ kind: "weekdays", time: "09:00" })).toBe("Weekdays at 09:00");
    expect(read({ kind: "weekly", day: "monday", time: "08:00" })).toBe(
      "Mondays at 08:00",
    );
    expect(read({ kind: "cron", pattern: "0 9 * * 1-5" })).toBe(
      "Custom: 0 9 * * 1-5",
    );
  });

  it("reads a set of days, once and every few hours", () => {
    const read = (value: unknown) => {
      const result = readRule(value);
      return result.ok ? ruleText(result.rule) : result.message;
    };
    expect(read({ kind: "days", days: [5, 1, "wed", 1], time: "9:00" })).toBe(
      "Mon, Wed and Fri at 09:00",
    );
    expect(read({ kind: "days", days: [6, 0], time: "10:30" })).toBe(
      "Sat and Sun at 10:30",
    );
    expect(read({ kind: "once", at: "2026-11-20 9:05" })).toBe(
      "Once, Nov 20 at 09:05",
    );
    expect(read({ kind: "interval", hours: 3 })).toBe("Every 3 hours");
    expect(read({ kind: "interval", hours: 6, minute: 30 })).toBe(
      "Every 6 hours at :30",
    );
    expect(read({ kind: "days", days: [], time: "09:00" })).toBe(
      "Pick at least one day of the week.",
    );
    expect(read({ kind: "days", days: ["someday"], time: "09:00" })).toBe(
      "Pick at least one day of the week.",
    );
    expect(read({ kind: "once", at: "2026-02-30T09:00" })).toBe(
      "Pick a date and a time to run it.",
    );
    expect(read({ kind: "interval", hours: 0 })).toBe(
      "Run it every 1 to 24 hours.",
    );
    expect(read({ kind: "interval", hours: 1.5 })).toBe(
      "Run it every 1 to 24 hours.",
    );
  });

  it("writes each set of days as the plainest rule", () => {
    expect(timeRule("09:00", [0, 1, 2, 3, 4, 5, 6])).toEqual({
      kind: "daily",
      time: "09:00",
    });
    expect(timeRule("09:00", [5, 4, 3, 2, 1])).toEqual({
      kind: "weekdays",
      time: "09:00",
    });
    expect(timeRule("09:00", [7])).toEqual({
      kind: "weekly",
      day: 0,
      time: "09:00",
    });
    expect(timeRule("09:00", [3, 1, 3])).toEqual({
      kind: "days",
      days: [1, 3],
      time: "09:00",
    });
    expect(intervalRule(1, 15)).toEqual({ kind: "hourly", minute: 15 });
    expect(readRule({ kind: "interval", hours: 1, minute: 5 })).toEqual({
      ok: true,
      rule: { kind: "hourly", minute: 5 },
    });
    expect(
      readRule({ kind: "days", days: [1, 2, 3, 4, 5], time: "8:00" }),
    ).toEqual({ ok: true, rule: { kind: "weekdays", time: "08:00" } });
    expect(ruleDays({ kind: "weekly", day: 2, time: "09:00" })).toEqual([2]);
    expect(ruleDays({ kind: "hourly", minute: 0 })).toBe(null);
  });

  it("refuses anything that runs more often than hourly", () => {
    expect(typeof parseCron("*/15 * * * *")).toBe("string");
    expect(typeof parseCron("0,30 9 * * *")).toBe("string");
    expect(readRule({ kind: "cron", pattern: "* * * * *" }).ok).toBe(false);
    expect(readRule({ kind: "daily", time: "25:00" }).ok).toBe(false);
    expect(readRule({ kind: "every-minute" }).ok).toBe(false);
  });
});

describe("the schedule tool input", () => {
  it("reads a daily schedule in this task", () => {
    expect(
      readScheduleTool({
        name: "Daily Radar review",
        prompt: "Review the Radar queue and summarize what changed.",
        every: "weekday",
        at: "09:00",
        time_zone: "Europe/Ljubljana",
      }),
    ).toEqual({
      ok: true,
      request: {
        action: "create",
        name: "Daily Radar review",
        prompt: "Review the Radar queue and summarize what changed.",
        rule: { kind: "weekdays", time: "09:00" },
        timeZone: "Europe/Ljubljana",
        newTask: false,
        offline: "wait",
      },
    });
  });

  it("reads hourly, weekly, custom, a new task and skipping offline Macs", () => {
    expect(
      readScheduleTool({ name: "a", prompt: "b", every: "hour", at: ":20" }),
    ).toMatchObject({
      ok: true,
      request: { rule: { kind: "hourly", minute: 20 } },
    });
    expect(
      readScheduleTool({
        name: "a",
        prompt: "b",
        every: "week",
        day: "friday",
        at: "16:00",
        target: "new_task",
        when_offline: "skip",
      }),
    ).toMatchObject({
      ok: true,
      request: {
        rule: { kind: "weekly", day: 5, time: "16:00" },
        newTask: true,
        offline: "skip",
      },
    });
    expect(
      readScheduleTool({
        name: "a",
        prompt: "b",
        every: "custom",
        cron: "0 8 1 * *",
      }),
    ).toMatchObject({ ok: true, request: { rule: { kind: "cron" } } });
  });

  it("lists and removes by id, and explains bad input", () => {
    expect(readScheduleTool({ action: "list" })).toEqual({
      ok: true,
      request: { action: "list" },
    });
    expect(readScheduleTool({ action: "pause", id: "s-1" })).toEqual({
      ok: true,
      request: { action: "pause", id: "s-1" },
    });
    expect(readScheduleTool({ action: "remove" }).ok).toBe(false);
    expect(readScheduleTool({ name: "a", prompt: "b" })).toEqual({
      ok: false,
      message: "Pass every: hour, day, weekday, week or custom.",
    });
    expect(
      readScheduleTool({
        name: "a",
        prompt: "b",
        every: "day",
        at: "09:00",
        time_zone: "Somewhere",
      }).ok,
    ).toBe(false);
    expect(
      readScheduleTool({
        name: "a",
        prompt: "b",
        every: "custom",
        cron: "*/5 * * * *",
      }).ok,
    ).toBe(false);
  });
});

describe("schedule messages", () => {
  it("decodes the runner's request and the room's reply", () => {
    const request = {
      _tag: "ScheduleRequest",
      taskId: "t1",
      requestId: "r1",
      action: "create",
      name: "Daily Radar review",
      prompt: "Review it",
      rule: { kind: "daily", time: "09:00" },
      runnerZone: "Europe/Ljubljana",
      newTask: false,
      offline: "wait",
    };
    expect(
      Schema.decodeUnknownSync(RunnerMessageJson)(JSON.stringify(request)),
    ).toEqual(request);
    const reply = {
      _tag: "ScheduleReply",
      taskId: "t1",
      requestId: "r1",
      ok: true,
      text: "Scheduled.",
    };
    expect(
      Schema.decodeUnknownSync(RoomMessageJson)(JSON.stringify(reply)),
    ).toEqual(reply);
  });
});
