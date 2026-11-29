import {
  afterStep,
  builtinFlows,
  decideFlow,
  type FlowMove,
  reportFindingsToolName,
  retryFlow,
  type RunTask,
  startTaskFlow,
  type StepCall,
} from "@pogon/protocol";
import { describe, expect, it } from "vite-plus/test";
import { allowedTools, claudeArgs, readOnlyDisallowed } from "./claude-args";
import { runCost } from "./claude-session";
import { budgetSubtype, parseStreamLine } from "./claude-stream";
import { readFindings, readOnlyStep } from "./flow-steps";
import { approveDecision, mcpTools } from "./mcp";
import { continuesTask, flowPrompt } from "./tasks";

const now = Date.parse("2026-11-19T10:00:00Z");

const worktrees = [
  {
    repo: "northwind/api",
    branch: "",
    path: "/work/tasks/t/api",
    from: "main",
    target: "main",
  },
];

const passed = { checks: "passed" as const, findings: [], at: now };
const high = {
  severity: "high" as const,
  title: "Export drops rows",
  file: "src/export.ts",
  line: 41,
};

function runs(move: FlowMove) {
  if (move.kind !== "run") throw new Error(`expected a run, got ${move.kind}`);
  return move;
}

function flow(index: number) {
  const entry = builtinFlows[index];
  if (!entry) throw new Error("missing flow");
  return runs(
    startTaskFlow({ id: "f", name: entry.name, steps: entry.steps }, now),
  );
}

function message(step: StepCall, more: Partial<RunTask> = {}) {
  return {
    _tag: "RunTask" as const,
    taskId: "t",
    identifier: "PGN-12",
    title: "Fix the export",
    brief: "PGN-12: Fix the export\nRows past 1,000 go missing.",
    repos: [],
    mode: "edits" as const,
    step,
    ...more,
  };
}

describe("flowPrompt", () => {
  it("plans in plan mode and presents the plan with ExitPlanMode", () => {
    const plan = flow(2);
    const prompt = flowPrompt(message(plan.call), worktrees);
    expect(prompt).toContain("Rows past 1,000 go missing.");
    expect(prompt).toContain(
      "Pogon runs this task as a flow: Plan, then Build, then Review, then Pull request. This run is the Plan step.",
    );
    expect(prompt).toContain("present the whole plan with ExitPlanMode");
    expect(prompt).not.toContain("mcp__pogon__plan");
    expect(prompt).not.toContain(reportFindingsToolName);
  });

  it("builds the approved plan in the plan's session", () => {
    const plan = flow(2);
    const asked = afterStep(plan.flow, {
      outcome: "done",
      plan: "1. Page the export",
      sessionId: "plan-1",
      at: now,
    });
    const approved = decideFlow(asked.flow, { action: "approve" }, now);
    if (!approved.ok) throw new Error(approved.message);
    const build = runs(approved.move);
    const prompt = flowPrompt(
      message(build.call, { resume: "plan-1" }),
      worktrees,
    );
    expect(prompt.startsWith("The person approved your plan.")).toBe(true);
    expect(prompt).toContain("1. Page the export");
    expect(prompt).toContain(reportFindingsToolName);
    expect(prompt).toContain("up to 2 times");
    expect(prompt).not.toContain("Rows past 1,000 go missing.");
  });

  it("starts a first Build from the brief", () => {
    const build = flow(1);
    const prompt = flowPrompt(message(build.call), worktrees);
    expect(prompt.startsWith("PGN-12: Fix the export")).toBe(true);
    expect(prompt).toContain("Make the change the task asks for");
    expect(prompt).toContain("Pogon pushes it when this step ends");
  });

  it("reviews in a fresh session without changing files", () => {
    const build = flow(1);
    const review = runs(
      afterStep(build.flow, { outcome: "done", report: passed, at: now }),
    );
    const prompt = flowPrompt(message(review.call), worktrees, true);
    expect(prompt).not.toContain("mcp__pogon__pull_request");
    expect(prompt).toContain("You are the reviewer, in a fresh session");
    expect(prompt).toContain("review round 1 of 2");
    expect(prompt).toContain("Don't change, add or delete files");
    expect(prompt).toContain(`call ${reportFindingsToolName} exactly once`);
    expect(prompt).not.toContain("Pogon pushes it when this step ends");
  });

  it("sends the review's findings back to Build", () => {
    const build = flow(1);
    const review = runs(
      afterStep(build.flow, { outcome: "done", report: passed, at: now }),
    );
    const fix = runs(
      afterStep(review.flow, {
        outcome: "done",
        report: { checks: "passed", findings: [high], at: now },
        at: now,
      }),
    );
    const resumed = flowPrompt(
      message(fix.call, { resume: "build-1" }),
      worktrees,
    );
    expect(resumed.startsWith("A reviewer looked at your changes")).toBe(true);
    expect(resumed).toContain("- [high] Export drops rows (src/export.ts:41)");
    const fresh = flowPrompt(message(fix.call), worktrees);
    expect(fresh.startsWith("PGN-12: Fix the export")).toBe(true);
    expect(fresh).toContain("- [high] Export drops rows (src/export.ts:41)");
  });

  it("names the repair it is on", () => {
    const build = flow(1);
    const repair = runs(
      afterStep(build.flow, {
        outcome: "done",
        report: { checks: "failed", findings: [high], at: now },
        at: now,
      }),
    );
    expect(
      flowPrompt(message(repair.call, { resume: "b" }), worktrees),
    ).toContain("This is repair 1 of 2");
  });

  it("tells a test step to run the checks or the end-to-end tests", () => {
    const build = flow(1);
    const test: StepCall = {
      ...build.call,
      kind: "test",
      step: "test",
      round: 1,
      rounds: 1,
      fresh: true,
      report: true,
      target: "e2e",
    };
    const prompt = flowPrompt(message(test), worktrees, false, false, {
      url: "http://localhost:5173",
    });
    expect(prompt).toContain("against the running dev server");
    expect(
      flowPrompt(message({ ...test, target: "checks" }), worktrees),
    ).toContain("typecheck, lint and the whole test suite");
  });

  it("says the safer mode in every step", () => {
    const plan = flow(2);
    expect(
      flowPrompt(message(plan.call, { trust: "untrusted" }), worktrees),
    ).toContain("safer mode");
  });
});

describe("step arguments", () => {
  const run = {
    prompt: "Review",
    sessionId: "session-1",
    mcpUrl: "http://127.0.0.1:4000/t1",
    mcpSecret: "run-secret",
    addDirs: [],
  };

  function flagAfter(args: string[], flag: string) {
    return args[args.indexOf(flag) + 1];
  }

  it("blocks edits and commits in review and test steps", () => {
    const args = claudeArgs({ ...run, readOnly: true }, "/run");
    const disallowed = args.slice(
      args.indexOf("--disallowedTools"),
      args.indexOf("--allowedTools"),
    );
    for (const tool of readOnlyDisallowed) expect(disallowed).toContain(tool);
    expect(claudeArgs(run, "/run")).not.toContain("MultiEdit");
  });

  it("allows the findings tool without a prompt", () => {
    expect(allowedTools).toContain(reportFindingsToolName);
  });

  it("runs the plan step in plan mode, also in the safer mode", () => {
    expect(
      flagAfter(
        claudeArgs({ ...run, mode: "plan" }, "/run"),
        "--permission-mode",
      ),
    ).toBe("plan");
    expect(
      flagAfter(
        claudeArgs({ ...run, mode: "plan", safer: true }, "/run"),
        "--permission-mode",
      ),
    ).toBe("plan");
    expect(
      flagAfter(
        claudeArgs({ ...run, mode: "auto", safer: true }, "/run"),
        "--permission-mode",
      ),
    ).toBe("acceptEdits");
  });

  it("reuses the worktrees for every step after the first", () => {
    const build = flow(1);
    expect(continuesTask(message(build.call))).toBe(false);
    const review = runs(
      afterStep(build.flow, { outcome: "done", report: passed, at: now }),
    );
    expect(continuesTask(message(review.call))).toBe(true);
    const { step: _, ...plain } = message(build.call);
    expect(continuesTask(plain)).toBe(false);
    expect(continuesTask({ ...plain, followUp: "Also the CSV" })).toBe(true);
  });

  it("knows which steps are read only", () => {
    const build = flow(1);
    expect(readOnlyStep(build.call)).toBe(false);
    expect(readOnlyStep({ ...build.call, kind: "review" })).toBe(true);
    expect(readOnlyStep(undefined)).toBe(false);
  });
});

describe("the findings tool", () => {
  it("is offered only to runs that report, and review hides the publishing tools", () => {
    const names = (tools: ReadonlyArray<{ name: string }>) =>
      tools.map((tool) => tool.name);
    expect(names(mcpTools(false))).not.toContain("report_findings");
    expect(
      names(mcpTools(false, "now", false, false, false, false, true)),
    ).toContain("report_findings");
    const review = names(
      mcpTools(true, "any", true, true, true, true, true, true),
    );
    expect(review).toEqual(["approve", "plan", "show_ui", "report_findings"]);
  });

  it("turns a call into TaskFindings and a short answer", () => {
    const read = readFindings(
      "t",
      { checks: "failed", findings: [high, { severity: "low", title: "Nit" }] },
      now,
    );
    expect(read).toEqual({
      ok: true,
      message: {
        _tag: "TaskFindings",
        taskId: "t",
        report: {
          checks: "failed",
          findings: [high, { severity: "low", title: "Nit" }],
          at: now,
        },
      },
      text: "Pogon recorded 2 findings (1 high, 1 low), and that a check still fails. Pogon decides what happens next, so end your turn now with one short sentence.",
    });
    expect(readFindings("t", { checks: "maybe" }, now)).toEqual({
      ok: false,
      text: "Set checks to passed, failed or not_run.",
    });
  });

  it("passes the room's reason when it denies a tool", () => {
    expect(
      approveDecision({ allow: false, message: "End your turn." }, {}),
    ).toEqual({ behavior: "deny", message: "End your turn." });
    expect(approveDecision({ allow: false }, {})).toEqual({
      behavior: "deny",
      message: "Not allowed in Pogon.",
    });
    expect(approveDecision({ allow: true }, { plan: "x" })).toEqual({
      behavior: "allow",
      updatedInput: { plan: "x" },
    });
  });
});

describe("step budgets", () => {
  const run = {
    prompt: "Build",
    sessionId: "session-1",
    mcpUrl: "http://127.0.0.1:4000/t1",
    mcpSecret: "run-secret",
    addDirs: [],
  };

  it("caps a step with Claude Code's own budget flag", () => {
    const args = claudeArgs({ ...run, budget: 2 }, "/run");
    expect(args[args.indexOf("--max-budget-usd") + 1]).toBe("2.00");
    expect(claudeArgs(run, "/run")).not.toContain("--max-budget-usd");
    expect(claudeArgs({ ...run, budget: 0 }, "/run")).not.toContain(
      "--max-budget-usd",
    );
  });

  it("reads Claude's cost and a budget stop from the result", () => {
    const [done] = parseStreamLine(
      JSON.stringify({
        type: "result",
        subtype: "success",
        result: "Done",
        total_cost_usd: 0.4213,
      }),
      [],
    );
    expect(done).toMatchObject({ kind: "result", ok: true, cost: 0.4213 });
    expect(done).not.toHaveProperty("overBudget");
    const [capped] = parseStreamLine(
      JSON.stringify({
        type: "result",
        subtype: budgetSubtype,
        is_error: true,
        errors: ["Reached maximum budget ($2)"],
        total_cost_usd: 2.031,
      }),
      [],
    );
    expect(capped).toMatchObject({
      kind: "result",
      ok: false,
      cost: 2.031,
      overBudget: true,
      summary: "Reached maximum budget ($2)",
    });
  });

  it("keeps the highest cost Claude reported in one process", () => {
    expect(runCost(undefined, 0.2)).toBe(0.2);
    expect(runCost(0.2, 0.5)).toBe(0.5);
    expect(runCost(0.5, 0.3)).toBe(0.5);
    expect(runCost(0.5, undefined)).toBe(0.5);
  });
});

describe("retrying a step", () => {
  it("resumes the failed step in its session with the retry text", () => {
    const build = flow(1);
    const failed = afterStep(build.flow, {
      outcome: "failed",
      sessionId: "build-session",
      at: now,
    });
    const retried = retryFlow(failed.flow, build.call, {
      text: "The last run failed: Claude Code stopped.\n\nTry again.",
      session: "build-session",
      at: now + 1,
    });
    if (!retried.ok) throw new Error(retried.message);
    const call = runs(retried.move).call;
    const prompt = flowPrompt(
      message(call, { resume: "build-session" }),
      worktrees,
    );
    expect(prompt.startsWith("The last run failed: Claude Code stopped.")).toBe(
      true,
    );
    expect(prompt).not.toContain("Rows past 1,000 go missing.");
    expect(prompt).toContain("This run is the Build step.");
    const fresh = flowPrompt(message(call), worktrees);
    expect(fresh).toContain("Rows past 1,000 go missing.");
    expect(fresh).toContain("Try again.");
  });

  it("keeps a retried review read only and in review mode", () => {
    const build = flow(1);
    const review = runs(
      afterStep(build.flow, { outcome: "done", report: passed, at: now }),
    );
    const stopped = afterStep(review.flow, { outcome: "stopped", at: now });
    const retried = retryFlow(stopped.flow, review.call, {
      text: "Continue where you left off.",
      at: now + 1,
    });
    if (!retried.ok) throw new Error(retried.message);
    const call = runs(retried.move).call;
    expect(readOnlyStep(call)).toBe(true);
    expect(flowPrompt(message(call), worktrees)).toContain(
      "You are the reviewer",
    );
    expect(continuesTask(message(call))).toBe(true);
    expect(continuesTask(message({ ...build.call, retry: "Try again." }))).toBe(
      true,
    );
  });
});
