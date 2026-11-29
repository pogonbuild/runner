import { Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";
import {
  afterStep,
  blocks,
  builtinFlows,
  callLabel,
  callMessage,
  decideFlow,
  describeFlow,
  fallbackFlow,
  type FlowMove,
  type FlowStep,
  flowName,
  handedOver,
  plainBuild,
  planSize,
  publishedFlow,
  readFindingsTool,
  readFlowSteps,
  maxStepBudget,
  raisedBudget,
  retryableFlow,
  retryFlow,
  retryText,
  startTaskFlow,
  type StepReport,
  type TaskFlow,
} from "./flow";
import { RoomMessageJson, RunnerMessageJson, TaskRun } from "./index";

const at = Date.parse("2026-11-19T10:00:00Z");

function builtin(key: string) {
  const found = builtinFlows.find((entry) => entry.key === key);
  if (!found) throw new Error(key);
  return {
    id: `flow-${key}`,
    name: found.name,
    builtin: found.key,
    steps: found.steps,
  };
}

function started(key: string) {
  const move = startTaskFlow(builtin(key), at);
  if (move.kind !== "run") throw new Error("expected a run");
  return move;
}

function run(move: FlowMove) {
  if (move.kind !== "run") throw new Error(`expected a run, got ${move.kind}`);
  return move;
}

function report(
  checks: StepReport["checks"],
  findings: StepReport["findings"] = [],
): StepReport {
  return { checks, findings, at };
}

const high = {
  severity: "high" as const,
  title: "Export drops rows",
  file: "src/export.ts",
  line: 41,
};
const nit = { severity: "low" as const, title: "Rename the helper" };

function done(
  flow: TaskFlow,
  extra: Partial<Parameters<typeof afterStep>[1]> = {},
) {
  return afterStep(flow, { outcome: "done", at: at + 1, ...extra });
}

describe("built-in flows", () => {
  it("ships Just build, Build review PR and Plan build review PR", () => {
    expect(builtinFlows.map((entry) => entry.name)).toEqual([
      "Just build",
      "Build, review, PR",
      "Plan, build, review, PR",
    ]);
    for (const entry of builtinFlows) {
      expect(flowName(entry.steps)).toBe(entry.name);
      expect(describeFlow(entry.steps)).toBe(entry.description);
      expect(readFlowSteps(entry.steps)).toEqual({
        ok: true,
        steps: entry.steps,
      });
    }
  });

  it("keeps Just build exactly one build without repairs", () => {
    expect(plainBuild(builtin("just_build").steps)).toBe(true);
    expect(plainBuild(builtin("build_review").steps)).toBe(false);
  });

  it("names and describes an edited flow from its steps", () => {
    const read = readFlowSteps([
      {
        id: "x",
        kind: "pull_request",
        agent: { harness: "claude", runOn: "task" },
        ready: true,
      },
      {
        id: "y",
        kind: "test",
        agent: { harness: "claude", runOn: "cloud" },
        rounds: 1,
      },
      {
        id: "z",
        kind: "build",
        agent: { harness: "claude", runOn: "task" },
        repairs: 1,
      },
    ]);
    if (!read.ok) throw new Error(read.message);
    expect(read.steps.map((step) => step.kind)).toEqual([
      "build",
      "test",
      "pull_request",
    ]);
    expect(flowName(read.steps)).toBe("Build, test, PR");
    expect(describeFlow(read.steps)).toBe(
      "Build repairs failing checks up to 1 time, a fresh session runs the checks, up to 1 round, then a PR ready for review.",
    );
  });
});

describe("readFlowSteps", () => {
  const claude = { harness: "claude", runOn: "task" };

  it("needs a build and a pull request step", () => {
    expect(readFlowSteps([{ id: "b", kind: "build", agent: claude }])).toEqual({
      ok: false,
      message: "An automation ends with a Pull request step.",
    });
    expect(
      readFlowSteps([{ id: "p", kind: "pull_request", agent: claude }]),
    ).toEqual({ ok: false, message: "An automation needs a Build step." });
  });

  it("refuses a second step of one kind", () => {
    const read = readFlowSteps([
      { id: "b", kind: "build", agent: claude },
      { id: "r", kind: "review", agent: claude },
      { id: "r2", kind: "review", agent: claude },
      { id: "p", kind: "pull_request", agent: claude },
    ]);
    expect(read).toEqual({
      ok: false,
      message: "An automation has one Review step at most.",
    });
  });

  it("clamps repairs and rounds and fills defaults", () => {
    const read = readFlowSteps([
      { id: "b", kind: "build", agent: claude, repairs: 40 },
      { id: "r", kind: "review", agent: claude, rounds: 0 },
      { id: "t", kind: "test", agent: claude },
      { id: "p", kind: "pull_request", agent: claude },
    ]);
    if (!read.ok) throw new Error(read.message);
    expect(read.steps[0]).toMatchObject({ repairs: 5 });
    expect(read.steps[1]).toMatchObject({ rounds: 1 });
    expect(read.steps[2]).toMatchObject({ rounds: 2, target: "checks" });
    expect(read.steps[3]).not.toHaveProperty("ready");
  });

  it("only takes known harnesses, and known models for Claude", () => {
    expect(
      readFlowSteps([
        { id: "b", kind: "build", agent: { harness: "other", runOn: "task" } },
        { id: "p", kind: "pull_request", agent: claude },
      ]).ok,
    ).toBe(false);
    expect(
      readFlowSteps([
        { id: "b", kind: "build", agent: { ...claude, model: "gpt" } },
        { id: "p", kind: "pull_request", agent: claude },
      ]).ok,
    ).toBe(false);
  });

  it("keeps a Codex step and takes any model name for it", () => {
    const read = readFlowSteps([
      {
        id: "b",
        kind: "build",
        agent: { harness: "codex", model: " gpt-6-sol ", runOn: "task" },
      },
      { id: "p", kind: "pull_request", agent: claude },
    ]);
    if (!read.ok) throw new Error(read.message);
    expect(read.steps[0]?.agent).toEqual({
      harness: "codex",
      model: "gpt-6-sol",
      runOn: "task",
    });
    expect(read.steps[1]?.agent.harness).toBe("claude");
    expect(
      readFlowSteps([
        {
          id: "b",
          kind: "build",
          agent: { harness: "codex", model: " ", runOn: "task" },
        },
        { id: "p", kind: "pull_request", agent: claude },
      ]).ok,
    ).toBe(false);
  });

  it("keeps budgets and fallbacks for later phases", () => {
    const read = readFlowSteps([
      {
        id: "b",
        kind: "build",
        agent: { harness: "claude", runOn: "local" },
        budget: { minutes: 30, dollars: 4 },
        fallback: { runOn: "cloud", when: "offline" },
      },
      { id: "p", kind: "pull_request", agent: claude },
    ]);
    if (!read.ok) throw new Error(read.message);
    expect(read.steps[0]).toMatchObject({
      budget: { minutes: 30, dollars: 4 },
      fallback: { runOn: "cloud", when: "offline" },
    });
  });
});

describe("Just build", () => {
  it("runs one build without a report, then opens a draft pull request", () => {
    const first = started("just_build");
    expect(first.call).toMatchObject({
      kind: "build",
      cause: "start",
      report: false,
      fresh: false,
    });
    const next = done(first.flow, { report: report("failed", [high]) });
    expect(next).toMatchObject({ kind: "publish", ready: false });
    const final = publishedFlow(next.flow, true, at + 2);
    expect(final).toMatchObject({
      state: "done",
      outcome: "pull_request",
      pullAt: at + 2,
    });
    expect(final.history.map((entry) => [entry.kind, entry.outcome])).toEqual([
      ["build", "checks_failed"],
      ["pull_request", "opened"],
    ]);
  });
});

describe("Build, review, PR", () => {
  it("reviews in a fresh session and sends findings back to Build", () => {
    const build = started("build_review");
    expect(build.call).toMatchObject({
      kind: "build",
      report: true,
      repairs: 2,
    });
    const review = run(
      done(build.flow, { report: report("passed"), sessionId: "build-1" }),
    );
    expect(review.call).toMatchObject({
      kind: "review",
      round: 1,
      rounds: 2,
      fresh: true,
      report: true,
    });
    expect(review.flow.session).toBe("build-1");
    const fix = run(
      done(review.flow, {
        report: report("passed", [high, nit]),
        sessionId: "review-1",
      }),
    );
    expect(fix.call).toMatchObject({
      kind: "build",
      cause: "review",
      fresh: false,
    });
    expect(fix.call.findings).toEqual([high]);
    expect(fix.flow.session).toBe("build-1");
    expect(callLabel(fix.call)).toBe("Build, fixing 1 review finding");
    const again = run(done(fix.flow, { report: report("passed") }));
    expect(again.call).toMatchObject({
      kind: "review",
      cause: "again",
      round: 2,
      rounds: 2,
    });
    expect(callLabel(again.call)).toBe("Review round 2 of 2");
    const stuck = done(again.flow, { report: report("failed", [high]) });
    expect(stuck.kind).toBe("ask");
    expect(stuck.flow).toMatchObject({
      state: "needs_you",
      ask: {
        kind: "stuck",
        step: "review",
        reason: "findings",
        round: 2,
        checks: "failed",
      },
    });
  });

  it("moves on when the review only has low findings", () => {
    const build = started("build_review");
    const review = run(done(build.flow, { report: report("passed") }));
    expect(
      done(review.flow, { report: report("passed", [nit]) }),
    ).toMatchObject({
      kind: "publish",
      ready: false,
    });
  });

  it("asks the person when the reviewer never reports", () => {
    const build = started("build_review");
    const review = run(done(build.flow, { report: report("passed") }));
    expect(done(review.flow).flow.ask).toMatchObject({
      kind: "stuck",
      reason: "unreported",
    });
  });

  it("gives Another round one more review", () => {
    let move: FlowMove = started("build_review");
    move = done(move.flow, { report: report("passed") });
    move = done(move.flow, { report: report("passed", [high]) });
    move = done(move.flow, { report: report("passed") });
    move = done(move.flow, { report: report("passed", [high]) });
    expect(move.kind).toBe("ask");
    const decided = decideFlow(move.flow, { action: "round" }, at + 5);
    if (!decided.ok) throw new Error(decided.message);
    const fix = run(decided.move);
    expect(fix.call).toMatchObject({
      kind: "build",
      cause: "review",
      findings: [high],
    });
    expect(fix.flow.extra).toBe(1);
    const review = run(done(fix.flow, { report: report("passed") }));
    expect(review.call).toMatchObject({ round: 3, rounds: 3 });
    expect(done(review.flow, { report: report("passed") }).kind).toBe(
      "publish",
    );
  });

  it("opens the pull request anyway when asked", () => {
    let move: FlowMove = started("build_review");
    move = done(move.flow, { report: report("passed") });
    const flow = {
      ...move.flow,
      steps: move.flow.steps.map((step) =>
        step.kind === "review" ? { ...step, rounds: 1 } : step,
      ),
    };
    const stuck = done(
      { ...flow, next: move.flow.next },
      { report: report("failed") },
    );
    expect(stuck.kind).toBe("ask");
    const decided = decideFlow(stuck.flow, { action: "anyway" }, at + 3);
    if (!decided.ok) throw new Error(decided.message);
    expect(decided.move).toMatchObject({
      kind: "publish",
      flow: { anyway: true },
    });
    expect(publishedFlow(decided.move.flow, true, at + 4).outcome).toBe(
      "anyway",
    );
  });

  it("stops the flow when the person picks Stop", () => {
    let move: FlowMove = started("build_review");
    move = done(move.flow, { report: report("passed") });
    move = done(move.flow);
    const decided = decideFlow(move.flow, { action: "stop" }, at + 3);
    expect(decided).toMatchObject({
      ok: true,
      move: { kind: "end", flow: { state: "stopped", outcome: "stopped" } },
    });
  });
});

describe("repair loop", () => {
  it("repairs failing checks up to the limit, then moves on", () => {
    const build = started("build_review");
    const first = run(done(build.flow, { report: report("failed", [high]) }));
    expect(first.call).toMatchObject({
      kind: "build",
      cause: "repair",
      repair: 1,
      repairs: 2,
      findings: [high],
    });
    expect(callLabel(first.call)).toBe("Build, repair 1 of 2");
    const second = run(done(first.flow, { report: report("failed", [high]) }));
    expect(second.call).toMatchObject({ cause: "repair", repair: 2 });
    const onward = run(done(second.flow, { report: report("failed", [high]) }));
    expect(onward.call.kind).toBe("review");
    expect(onward.flow.repairs).toBe(0);
    expect(
      onward.flow.history.filter((entry) => entry.cause === "repair"),
    ).toHaveLength(2);
  });

  it("doesn't repair a build with repairs off", () => {
    const steps: FlowStep[] = builtin("build_review").steps.map((step) =>
      step.kind === "build" ? { ...step, repairs: 0 } : step,
    );
    const first = run(startTaskFlow({ id: "f", name: "Custom", steps }, at));
    expect(first.call.report).toBe(false);
    expect(run(done(first.flow, { report: report("failed") })).call.kind).toBe(
      "review",
    );
  });

  it("returns to the review that sent the work back after repairs", () => {
    let move: FlowMove = started("build_review");
    move = done(move.flow, { report: report("passed") });
    move = done(move.flow, { report: report("passed", [high]) });
    move = done(move.flow, { report: report("failed") });
    expect(run(move).call.cause).toBe("repair");
    move = done(move.flow, { report: report("passed") });
    expect(run(move).call).toMatchObject({ kind: "review", round: 2 });
  });
});

describe("Plan, build, review, PR", () => {
  it("asks for approval after the plan step", () => {
    const plan = started("plan_build_review");
    expect(plan.call).toMatchObject({
      kind: "plan",
      report: false,
      fresh: false,
    });
    const asked = done(plan.flow, {
      plan: "1. Change the export\n2. Add a test",
      sessionId: "plan-1",
    });
    expect(asked.kind).toBe("ask");
    expect(asked.flow).toMatchObject({
      state: "needs_you",
      session: "plan-1",
      ask: { kind: "plan" },
    });
  });

  it("builds the approved plan in the plan's session", () => {
    const plan = started("plan_build_review");
    const asked = done(plan.flow, {
      plan: "1. Change the export",
      sessionId: "plan-1",
    });
    const decided = decideFlow(asked.flow, { action: "approve" }, at + 2);
    if (!decided.ok) throw new Error(decided.message);
    const build = run(decided.move);
    expect(build.call).toMatchObject({
      kind: "build",
      cause: "plan",
      plan: "1. Change the export",
      fresh: false,
    });
    expect(build.flow).toMatchObject({
      session: "plan-1",
      plan: "1. Change the export",
    });
  });

  it("revises the plan with the person's words", () => {
    const plan = started("plan_build_review");
    const asked = done(plan.flow, { plan: "1. Rewrite everything" });
    const decided = decideFlow(
      asked.flow,
      { action: "revise", text: " Keep the old API " },
      at + 2,
      "Angelica Tripp",
    );
    if (!decided.ok) throw new Error(decided.message);
    const revise = run(decided.move);
    expect(revise.call).toMatchObject({
      kind: "plan",
      cause: "revise",
      round: 2,
      feedback: "Keep the old API",
      by: "Angelica Tripp",
    });
    expect(callLabel(revise.call)).toBe("Plan, revised");
    expect(
      decideFlow(asked.flow, { action: "revise", text: "  " }, at),
    ).toEqual({ ok: false, message: "Say what should change." });
  });

  it("refuses choices that don't fit the question", () => {
    const plan = started("plan_build_review");
    const asked = done(plan.flow, { plan: "1. Step" });
    expect(decideFlow(asked.flow, { action: "round" }, at).ok).toBe(false);
    expect(decideFlow(plan.flow, { action: "approve" }, at)).toEqual({
      ok: false,
      message: "This automation isn't waiting on you anymore.",
    });
  });

  it("counts the steps of a plan", () => {
    expect(planSize("1. One\n2. Two\n   3. Three\n4) Four")).toBe(4);
    expect(planSize("## Api\n## Web")).toBe(2);
    expect(planSize("- one\n- two\n  - nested")).toBe(2);
  });
});

describe("ending a flow", () => {
  it("ends on a failed or stopped step", () => {
    const build = started("build_review");
    expect(afterStep(build.flow, { outcome: "failed", at })).toMatchObject({
      kind: "end",
      flow: { state: "failed", outcome: "failed" },
    });
    expect(afterStep(build.flow, { outcome: "stopped", at })).toMatchObject({
      kind: "end",
      flow: { state: "stopped" },
    });
  });

  it("hands the task to the person when they write", () => {
    const build = started("build_review");
    expect(handedOver(build.flow, at)).toMatchObject({
      state: "stopped",
      outcome: "handed_over",
    });
    const final = publishedFlow(build.flow, true, at);
    expect(handedOver(final, at)).toBe(final);
  });

  it("falls back to Just build on an old runner", () => {
    const plan = started("plan_build_review");
    const fallback = fallbackFlow(plan.flow);
    expect(fallback).toMatchObject({
      kind: "publish",
      ready: false,
      flow: { fallback: true, at: 3 },
    });
    expect(fallback.flow.history[0]).toMatchObject({ kind: "build" });
  });

  it("keeps a deferred waiting line for the final outcome", () => {
    const build = started("build_review");
    const review = done(build.flow, {
      report: report("passed"),
      waiting: { line: "Release of api#131" },
    });
    expect(review.flow.waiting).toEqual({ line: "Release of api#131" });
    expect(
      done(review.flow, { report: report("passed") }).flow.waiting,
    ).toEqual({ line: "Release of api#131" });
  });
});

describe("readFindingsTool", () => {
  it("reads findings with file and line", () => {
    const read = readFindingsTool(
      {
        checks: "failed",
        findings: [
          {
            severity: "critical",
            title: "  Export\n drops rows ",
            file: "./src/export.ts:41",
            detail: "Past 1,000 rows.",
          },
          { severity: "nit", title: "Rename it", file: "src/a.ts", line: "7" },
        ],
        summary: "Two problems.",
      },
      at,
    );
    expect(read).toEqual({
      ok: true,
      report: {
        checks: "failed",
        findings: [
          {
            severity: "high",
            title: "Export drops rows",
            file: "src/export.ts",
            line: 41,
            detail: "Past 1,000 rows.",
          },
          { severity: "low", title: "Rename it", file: "src/a.ts", line: 7 },
        ],
        summary: "Two problems.",
        at,
      },
    });
  });

  it("defaults to no findings and checks not run", () => {
    expect(readFindingsTool({}, at)).toEqual({
      ok: true,
      report: { checks: "not_run", findings: [], at },
    });
  });

  it("says what to fix in a bad call", () => {
    expect(readFindingsTool({ checks: "green" }, at)).toEqual({
      ok: false,
      message: "Set checks to passed, failed or not_run.",
    });
    expect(readFindingsTool({ findings: "none" }, at).ok).toBe(false);
    expect(readFindingsTool({ findings: [{ severity: "high" }] }, at)).toEqual({
      ok: false,
      message: "Finding 1 needs a title.",
    });
    expect(
      readFindingsTool({ findings: [{ title: "x", severity: "urgent" }] }, at),
    ).toEqual({
      ok: false,
      message: "Finding 1 needs a severity: high, medium or low.",
    });
    expect(
      readFindingsTool(
        {
          findings: Array.from({ length: 31 }, () => ({
            title: "x",
            severity: "low",
          })),
        },
        at,
      ).ok,
    ).toBe(false);
  });

  it("drops a line without a file", () => {
    const read = readFindingsTool(
      { findings: [{ severity: "medium", title: "Slow", line: 4 }] },
      at,
    );
    expect(read.ok && read.report.findings[0]).toEqual({
      severity: "medium",
      title: "Slow",
    });
  });

  it("blocks on failing checks or medium and high findings", () => {
    expect(blocks(report("passed", [nit]))).toBe(false);
    expect(blocks(report("failed"))).toBe(true);
    expect(blocks(report("not_run", [high]))).toBe(true);
  });
});

describe("messages", () => {
  it("sends a step on RunTask and findings from the runner", () => {
    const move = started("build_review");
    const encoded = Schema.encodeSync(RoomMessageJson)({
      _tag: "RunTask",
      taskId: "t1",
      identifier: "PGN-1",
      title: "Export",
      brief: "Fix the export",
      repos: [],
      step: move.call,
    });
    const decoded = Schema.decodeUnknownSync(RoomMessageJson)(encoded);
    expect(decoded._tag === "RunTask" && decoded.step).toEqual(move.call);
    const findings = Schema.decodeUnknownSync(RunnerMessageJson)(
      JSON.stringify({
        _tag: "TaskFindings",
        taskId: "t1",
        report: report("passed", [high]),
      }),
    );
    expect(findings._tag).toBe("TaskFindings");
  });

  it("carries a deny message on AnswerAsk", () => {
    const decoded = Schema.decodeUnknownSync(RoomMessageJson)(
      JSON.stringify({
        _tag: "AnswerAsk",
        taskId: "t1",
        askId: "a1",
        allow: false,
        message: "End your turn.",
      }),
    );
    expect(decoded).toMatchObject({ allow: false, message: "End your turn." });
  });

  it("keeps runs without a step readable", () => {
    const decoded = Schema.decodeUnknownSync(TaskRun)({
      phase: "done",
      plan: [],
      log: [],
      changes: [],
    });
    expect(decoded.step).toBeUndefined();
  });
});

function budgeted(key: string, dollars: number) {
  const found = builtin(key);
  return {
    ...found,
    steps: found.steps.map((step) =>
      step.kind === "pull_request" ? step : { ...step, budget: { dollars } },
    ),
  };
}

describe("step budgets", () => {
  it("puts the step's cap on its call", () => {
    const move = startTaskFlow(budgeted("build_review", 2), at);
    expect(run(move).call.budget).toBe(2);
    expect(started("build_review").call.budget).toBeUndefined();
  });

  it("asks the person when a step hits its cap, and keeps the cost", () => {
    const build = run(startTaskFlow(budgeted("build_review", 2), at));
    const move = afterStep(build.flow, {
      outcome: "stopped",
      sessionId: "build-session",
      cost: 2.03,
      overBudget: 2.03,
      at: at + 10,
    });
    expect(move.kind).toBe("ask");
    expect(move.flow.state).toBe("needs_you");
    expect(move.flow.ask).toEqual({
      kind: "budget",
      step: "build",
      dollars: 2,
      spent: 2.03,
      at: at + 10,
    });
    expect(move.flow.session).toBe("build-session");
    expect(move.flow.history.at(-1)).toMatchObject({
      kind: "build",
      outcome: "over_budget",
      asked: true,
      cost: 2.03,
    });
  });

  it("raises the cap and continues the step in its session", () => {
    const build = run(startTaskFlow(budgeted("build_review", 2), at));
    const asked = afterStep(build.flow, {
      outcome: "stopped",
      overBudget: 2.03,
      at: at + 10,
    });
    const raised = decideFlow(
      asked.flow,
      { action: "raise" },
      at + 20,
      "Angelica Tripp",
      { call: build.call, session: "build-session" },
    );
    if (!raised.ok) throw new Error(raised.message);
    const next = run(raised.move);
    expect(next.call).toMatchObject({
      step: "build",
      kind: "build",
      cause: "start",
      budget: 4,
      session: "build-session",
      by: "Angelica Tripp",
      at: at + 20,
    });
    expect(next.call.retry).toContain("raised it to $4.00");
    expect(
      next.flow.steps.find((step) => step.kind === "build")?.budget,
    ).toEqual({ dollars: 4 });
    expect(next.flow.state).toBe("running");
    expect(next.flow.history.at(-1)).toMatchObject({
      kind: "build",
      startedAt: at + 20,
    });
  });

  it("refuses a lower cap and stops when asked", () => {
    const build = run(startTaskFlow(budgeted("build_review", 2), at));
    const asked = afterStep(build.flow, {
      outcome: "stopped",
      overBudget: 2.03,
      at,
    });
    expect(
      decideFlow(asked.flow, { action: "raise", dollars: 1 }, at, undefined, {
        call: build.call,
      }),
    ).toEqual({ ok: false, message: "Raise it above $2.00." });
    expect(decideFlow(asked.flow, { action: "anyway" }, at).ok).toBe(false);
    const stopped = decideFlow(asked.flow, { action: "stop" }, at);
    expect(stopped.ok && stopped.move.flow.outcome).toBe("stopped");
    expect(raisedBudget(2)).toBe(4);
    expect(raisedBudget(400)).toBe(maxStepBudget);
  });

  it("adds each run's reported cost to its step record", () => {
    const build = started("build_review");
    const review = run(
      afterStep(build.flow, {
        outcome: "done",
        report: report("passed"),
        cost: 0.4,
        at,
      }),
    );
    const done = afterStep(review.flow, {
      outcome: "done",
      report: report("passed"),
      cost: 0.12,
      at,
    });
    expect(done.flow.history.map((record) => record.cost)).toEqual([0.4, 0.12]);
  });
});

describe("retrying a step", () => {
  it("resumes the flow from the failed step", () => {
    const build = started("build_review");
    const review = run(
      afterStep(build.flow, { outcome: "done", report: report("passed"), at }),
    );
    const failed = afterStep(review.flow, { outcome: "failed", at: at + 5 });
    expect(retryableFlow(failed.flow, review.call)).toBe(true);
    const retried = retryFlow(failed.flow, review.call, {
      text: retryText("Claude Code stopped.", false),
      session: "review-session",
      by: "Angelica Tripp",
      at: at + 9,
    });
    if (!retried.ok) throw new Error(retried.message);
    const next = run(retried.move);
    expect(next.call).toMatchObject({
      step: "review",
      kind: "review",
      cause: review.call.cause,
      round: 1,
      session: "review-session",
      retry: "The last run failed: Claude Code stopped.\n\nTry again.",
      at: at + 9,
    });
    expect(next.flow.state).toBe("running");
    expect(next.flow.outcome).toBeUndefined();
    expect(next.flow.finishedAt).toBeUndefined();
    expect(next.flow.at).toBe(1);
    expect(callMessage(next.call)).toEqual({
      text: "The last run failed: Claude Code stopped.\n\nTry again.",
      by: "Angelica Tripp",
    });
  });

  it("continues a stopped step and never retries a handed-over flow", () => {
    const build = started("build_review");
    const stopped = afterStep(build.flow, { outcome: "stopped", at });
    expect(retryText(undefined, true)).toBe("Continue where you left off.");
    expect(retryFlow(stopped.flow, build.call, { text: "Go", at }).ok).toBe(
      true,
    );
    const handed = handedOver(build.flow, at);
    expect(retryableFlow(handed, build.call)).toBe(false);
    expect(retryFlow(handed, build.call, { text: "Go", at }).ok).toBe(false);
    expect(retryableFlow(stopped.flow, null)).toBe(false);
  });
});
