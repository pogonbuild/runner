import { describe, expect, it } from "vite-plus/test";
import type { FlowAsk } from "./flow";
import {
  needsYou,
  returnedAt,
  settleAfter,
  settledOrder,
  type TaskView,
  type TaskViewInput,
  taskView,
  taskViewLabel,
} from "./task-view";
import type { TaskWaiting } from "./waiting";

const now = Date.parse("2026-11-25T12:00:00Z");
const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

const created = now - 2 * hour;
const started = now - hour;
const ended = now - 30 * minute;
const old = now - 3 * day;

const ask = { id: "a1", tool: "Bash", detail: "pnpm test" };
const question = { id: "q1", questions: [] };
const merge = { id: "m1", repo: "northwind/api", number: 131 };

const line: TaskWaiting = {
  line: "Release of api#131 into prod",
  conditions: [],
  since: ended,
};

const back: TaskWaiting = {
  ...line,
  back: { at: now - 5 * minute, reasons: ["api#131 merged into prod"] },
};

const plan: FlowAsk = { kind: "plan", plan: "1. Build", at: now - 4 * minute };
const stuck: FlowAsk = {
  kind: "stuck",
  step: "review",
  reason: "findings",
  findings: [],
  checks: "passed",
  round: 2,
  at: now - 3 * minute,
};
const budget: FlowAsk = {
  kind: "budget",
  step: "build",
  dollars: 5,
  spent: 5.2,
  at: now - 2 * minute,
};

function done(extra: Partial<TaskViewInput> = {}): TaskViewInput {
  return {
    status: "done",
    run: { phase: "done", startedAt: started, finishedAt: ended },
    finishedAt: ended,
    createdAt: created,
    ...extra,
  };
}

function oldDone(extra: Partial<TaskViewInput> = {}): TaskViewInput {
  return done({
    run: { phase: "done", startedAt: old - hour, finishedAt: old },
    finishedAt: old,
    createdAt: old - 2 * hour,
    ...extra,
  });
}

function asking(
  run: Record<string, unknown>,
  extra: Partial<TaskViewInput> = {},
): TaskViewInput {
  return {
    status: "waiting",
    run: {
      phase: "waiting",
      startedAt: started,
      askedAt: now - 5 * minute,
      ...run,
    },
    createdAt: created,
    ...extra,
  };
}

function view(
  state: TaskView["state"],
  shelf: TaskView["shelf"],
  since?: number,
  needs?: TaskView["needs"],
): TaskView {
  return {
    state,
    ...(needs ? { needs } : {}),
    shelf,
    ...(since !== undefined ? { since } : {}),
  };
}

type Case = readonly [string, TaskViewInput, TaskView];

const states: ReadonlyArray<Case> = [
  [
    "an approval",
    asking({ ask }),
    view("needs", "inbox", now - 5 * minute, "approval"),
  ],
  [
    "a question",
    asking({ question }),
    view("needs", "inbox", now - 5 * minute, "question"),
  ],
  [
    "a merge",
    asking({ merge }),
    view("needs", "inbox", now - 5 * minute, "merge"),
  ],
  [
    "a waiting run with nothing on it as an approval",
    asking({ askedAt: undefined }),
    view("needs", "inbox", started, "approval"),
  ],
  [
    "a pick of repos",
    { status: "needs_repos", run: null, createdAt: created },
    view("needs", "inbox", created, "repos"),
  ],
  [
    "a pick of repos from days ago, never settled",
    { status: "needs_repos", run: null, createdAt: old },
    view("needs", "inbox", old, "repos"),
  ],
  [
    "a plan to approve",
    done({ flow: { state: "needs_you", ask: plan } }),
    view("needs", "inbox", plan.at, "plan"),
  ],
  [
    "a stuck review",
    done({ flow: { state: "needs_you", ask: stuck } }),
    view("needs", "inbox", stuck.at, "stuck"),
  ],
  [
    "a budget",
    done({ flow: { state: "needs_you", ask: budget } }),
    view("needs", "inbox", budget.at, "budget"),
  ],
  [
    "a flow ask only while the flow needs you",
    done({ flow: { state: "running", ask: plan } }),
    view("done", "inbox", ended),
  ],
  [
    "a waited-on thing that came back",
    done({ waiting: back }),
    view("needs", "inbox", now - 5 * minute, "back"),
  ],
  [
    "something that came back days ago, never settled",
    oldDone({ waiting: { ...back, back: { at: old, reasons: ["Merged"] } } }),
    view("needs", "inbox", old, "back"),
  ],
  [
    "a running task that came back as Working",
    {
      status: "running",
      run: { phase: "running", startedAt: started },
      waiting: back,
      createdAt: created,
    },
    view("working", "working", started),
  ],
  [
    "a running task",
    {
      status: "running",
      run: { phase: "running", startedAt: started },
      createdAt: created,
    },
    view("working", "working", started),
  ],
  [
    "a queued new task",
    { status: "queued", run: null, createdAt: created },
    view("working", "working", created),
  ],
  [
    "a queued follow-up",
    done({
      status: "queued",
      run: { phase: "queued", followUpAt: now - minute },
    }),
    view("working", "working", now - minute),
  ],
  [
    "a queued task with the last run still finished",
    done({ status: "queued" }),
    view("working", "working", created),
  ],
  [
    "a task setting up",
    {
      status: "preparing",
      run: { phase: "preparing", startedAt: started },
      createdAt: created,
    },
    view("setting_up", "working", started),
  ],
  [
    "the live run over the stored status",
    {
      status: "running",
      run: { phase: "waiting", ask, askedAt: now - minute },
      createdAt: created,
    },
    view("needs", "inbox", now - minute, "approval"),
  ],
  ["a parked task", done({ waiting: line }), view("waiting", "working", ended)],
  [
    "a parked task from days ago, never settled",
    oldDone({ waiting: line }),
    view("waiting", "working", old),
  ],
  [
    "a task whose delegated children still run",
    done({ childrenActive: 2 }),
    view("waiting", "working", ended),
  ],
  [
    "an old task whose children still run, never settled",
    oldDone({ childrenActive: 1, seenAt: now }),
    view("waiting", "working", old),
  ],
  [
    "a running parent of running children as Working",
    {
      status: "running",
      run: { phase: "running", startedAt: started },
      childrenActive: 1,
      createdAt: created,
    },
    view("working", "working", started),
  ],
  [
    "a parent whose children finished",
    done({ childrenActive: 0, seenAt: now }),
    view("seen", "inbox", ended),
  ],
  [
    "a woken task not opened since",
    oldDone({ wokeAt: now - 10 * minute, seenAt: now - hour }),
    view("woke", "inbox", now - 10 * minute),
  ],
  [
    "a woken task never opened",
    oldDone({ wokeAt: now - 10 * minute }),
    view("woke", "inbox", now - 10 * minute),
  ],
  [
    "a woken task opened since",
    oldDone({ wokeAt: now - 10 * minute, seenAt: now - minute }),
    view("seen", "inbox", old),
  ],
  [
    "a woken parked task as Woke",
    oldDone({ waiting: line, wokeAt: now - 10 * minute }),
    view("woke", "inbox", now - 10 * minute),
  ],
  [
    "a woken task that came back as Back",
    oldDone({ waiting: back, wokeAt: now - 10 * minute }),
    view("needs", "inbox", now - 5 * minute, "back"),
  ],
  [
    "a task done since it was last seen",
    done({ seenAt: started }),
    view("done", "inbox", ended),
  ],
  ["a task done and never seen", done(), view("done", "inbox", ended)],
  [
    "a task done and seen",
    done({ seenAt: now - minute }),
    view("seen", "inbox", ended),
  ],
  [
    "a failed task until it is opened",
    done({ status: "failed", run: { phase: "failed", finishedAt: ended } }),
    view("failed", "inbox", ended),
  ],
  [
    "a failed task once it is opened",
    done({
      status: "failed",
      run: { phase: "failed", finishedAt: ended },
      seenAt: now,
    }),
    view("seen", "inbox", ended),
  ],
  [
    "a stopped task",
    done({ status: "stopped", run: { phase: "stopped", finishedAt: ended } }),
    view("stopped", "inbox", ended),
  ],
  [
    "a stopped task after it is opened",
    done({
      status: "stopped",
      run: { phase: "stopped", finishedAt: ended },
      seenAt: now,
    }),
    view("stopped", "inbox", ended),
  ],
  [
    "a finished task with no times as long settled",
    { status: "done", run: null },
    view("seen", "settled"),
  ],
];

const shelves: ReadonlyArray<Case> = [
  [
    "a snoozed finished task",
    done({ snoozedUntil: now + hour }),
    view("done", "snoozed", ended),
  ],
  [
    "a snooze over a question",
    asking({ question }, { snoozedUntil: now + hour }),
    view("needs", "snoozed", now - 5 * minute, "question"),
  ],
  [
    "a snooze over a running task",
    {
      status: "running",
      run: { phase: "running", startedAt: started },
      snoozedUntil: now + day,
      createdAt: created,
    },
    view("working", "snoozed", started),
  ],
  [
    "a snooze over a settled task",
    oldDone({ archivedAt: now - day, snoozedUntil: now + hour }),
    view("done", "snoozed", old),
  ],
  [
    "a snooze over a pin",
    done({ pinned: true, snoozedUntil: now + hour, seenAt: now }),
    view("seen", "snoozed", ended),
  ],
  [
    "a snooze over a parked task",
    done({ waiting: line, snoozedUntil: now + hour }),
    view("waiting", "snoozed", ended),
  ],
  [
    "a snooze that already ended",
    done({ snoozedUntil: now - minute, seenAt: now }),
    view("seen", "inbox", ended),
  ],
  [
    "a snooze ending this very moment",
    done({ snoozedUntil: now, seenAt: now }),
    view("seen", "inbox", ended),
  ],
  [
    "an early wake once the worker clears the snooze",
    asking({ ask }, { snoozedUntil: null }),
    view("needs", "inbox", now - 5 * minute, "approval"),
  ],
  [
    "a task settled by hand",
    done({ archivedAt: now - minute, seenAt: now }),
    view("seen", "settled", ended),
  ],
  [
    "a pinned task settled by hand",
    done({ archivedAt: now - minute, pinned: true }),
    view("done", "settled", ended),
  ],
  [
    "a task quiet for over a day",
    oldDone({ seenAt: now }),
    view("seen", "settled", old),
  ],
  [
    "a done task unseen for over a day",
    oldDone(),
    view("done", "settled", old),
  ],
  [
    "a failed task quiet for over a day",
    oldDone({ status: "failed", run: { phase: "failed", finishedAt: old } }),
    view("failed", "settled", old),
  ],
  [
    "a stopped task quiet for over a day",
    oldDone({ status: "stopped", run: { phase: "stopped", finishedAt: old } }),
    view("stopped", "settled", old),
  ],
  [
    "a task quiet for exactly a day",
    done({
      run: { phase: "done", finishedAt: now - settleAfter },
      finishedAt: now - settleAfter,
      createdAt: now - settleAfter - hour,
      seenAt: now,
    }),
    view("seen", "inbox", now - settleAfter),
  ],
  [
    "a task that woke over a day ago",
    oldDone({ wokeAt: now - settleAfter - minute }),
    view("woke", "settled", now - settleAfter - minute),
  ],
  [
    "an old task un-settled an hour ago",
    oldDone({ unsettledAt: now - hour, seenAt: now }),
    view("seen", "inbox", old),
  ],
  [
    "an old task asked again an hour ago",
    oldDone({
      run: { phase: "done", followUpAt: now - hour, finishedAt: old },
      seenAt: now,
    }),
    view("seen", "inbox", old),
  ],
  [
    "a pinned finished task",
    done({ pinned: true }),
    view("done", "pinned", ended),
  ],
  [
    "a pinned running task",
    {
      status: "running",
      run: { phase: "running", startedAt: started },
      pinned: true,
      createdAt: created,
    },
    view("working", "pinned", started),
  ],
  [
    "a pinned question",
    asking({ question }, { pinned: true }),
    view("needs", "pinned", now - 5 * minute, "question"),
  ],
  [
    "a pinned task quiet for over a day",
    oldDone({ pinned: true }),
    view("done", "settled", old),
  ],
];

describe("taskView states", () => {
  it.each(states)("reads %s", (_, input, expected) => {
    expect(taskView(input, now)).toEqual(expected);
  });
});

describe("taskView shelves", () => {
  it.each(shelves)("shelves %s", (_, input, expected) => {
    expect(taskView(input, now)).toEqual(expected);
  });

  it("keeps the same state and shelf for a teammate's task", () => {
    for (const [, input] of [...states, ...shelves]) {
      const teammate = { ...input, ownerId: "lumi" };
      const unowned = { ...input, ownerId: null };
      expect(taskView(teammate, now)).toEqual(taskView(input, now));
      expect(taskView(unowned, now)).toEqual(taskView(input, now));
    }
  });

  it("puts every needs-you state, Woke, Done, Failed, Stopped and seen in the inbox", () => {
    const inbox = [...states, ...shelves].filter(
      ([, , expected]) => expected.shelf === "inbox",
    );
    expect(new Set(inbox.map(([, , expected]) => expected.state))).toEqual(
      new Set(["needs", "woke", "done", "failed", "stopped", "seen"]),
    );
  });

  it("puts only Working, Setting up and Waiting on the working shelf", () => {
    const working = [...states, ...shelves].filter(
      ([, , expected]) => expected.shelf === "working",
    );
    expect(new Set(working.map(([, , expected]) => expected.state))).toEqual(
      new Set(["working", "setting_up", "waiting"]),
    );
  });

  it("settles a task the moment it has been quiet for a day", () => {
    const quiet = (at: number) =>
      taskView(
        done({
          run: { phase: "done", finishedAt: at },
          finishedAt: at,
          createdAt: at,
          seenAt: now,
        }),
        now,
      ).shelf;
    expect(quiet(now - settleAfter)).toBe("inbox");
    expect(quiet(now - settleAfter - 1)).toBe("settled");
  });
});

describe("imported sessions", () => {
  const imported = (extra: Partial<TaskViewInput> = {}) =>
    done({
      run: {
        phase: "done",
        startedAt: started,
        finishedAt: ended,
        imported: true,
      },
      ...extra,
    });

  it("reads an imported session as seen, never as fresh Done", () => {
    expect(taskView(imported(), now)).toEqual(view("seen", "inbox", ended));
  });

  it("keeps an imported session settled where the import put it", () => {
    expect(taskView(imported({ archivedAt: ended }), now)).toEqual(
      view("seen", "settled", ended),
    );
  });

  it("reads a follow-up on an imported session like any finished run", () => {
    expect(taskView(done(), now)).toEqual(view("done", "inbox", ended));
  });
});

describe("returnedAt", () => {
  it("takes the latest of created, asked, finished, woke, un-settled and back", () => {
    const base = oldDone();
    expect(returnedAt(base)).toBe(old);
    expect(returnedAt({ ...base, wokeAt: now - hour })).toBe(now - hour);
    expect(returnedAt({ ...base, unsettledAt: now - 2 * hour })).toBe(
      now - 2 * hour,
    );
    expect(returnedAt({ ...base, waiting: back })).toBe(now - 5 * minute);
    expect(
      returnedAt({
        ...base,
        run: { phase: "queued", followUpAt: now - minute },
      }),
    ).toBe(now - minute);
    expect(returnedAt({ status: "queued", createdAt: created })).toBe(created);
  });

  it("orders settled tasks by when they were settled, else their last activity", () => {
    expect(settledOrder(oldDone({ archivedAt: now - minute }))).toBe(
      now - minute,
    );
    expect(settledOrder(oldDone())).toBe(old);
  });
});

describe("taskViewLabel", () => {
  it.each([
    [view("needs", "inbox", 1, "approval"), "Approval"],
    [view("needs", "inbox", 1, "question"), "Question"],
    [view("needs", "inbox", 1, "merge"), "Merge"],
    [view("needs", "inbox", 1, "repos"), "Pick a repo"],
    [view("needs", "inbox", 1, "plan"), "Plan"],
    [view("needs", "inbox", 1, "stuck"), "Stuck"],
    [view("needs", "inbox", 1, "budget"), "Budget"],
    [view("needs", "inbox", 1, "back"), "Back"],
    [view("working", "working"), "Working"],
    [view("setting_up", "working"), "Setting up"],
    [view("waiting", "working"), "Waiting"],
    [view("woke", "inbox"), "Woke"],
    [view("done", "inbox"), "Done"],
    [view("failed", "inbox"), "Failed"],
    [view("stopped", "inbox"), "Stopped"],
    [view("seen", "inbox"), null],
  ] as const)("labels %j as %j", (input, label) => {
    expect(taskViewLabel(input)).toBe(label);
  });

  it("counts only needs-you states and Woke as needing you", () => {
    expect(needsYou(view("needs", "inbox", 1, "back"))).toBe(true);
    expect(needsYou(view("woke", "inbox"))).toBe(true);
    for (const state of [
      "working",
      "setting_up",
      "waiting",
      "done",
      "failed",
      "stopped",
      "seen",
    ] as const) {
      expect(needsYou(view(state, "inbox"))).toBe(false);
    }
  });
});
