import {
  countWords,
  type Finding,
  findingPlace,
  type FlowStepKind,
  type Harness,
  readFindingsTool,
  reportFindingsToolName,
  type StepCall,
  stepLabels,
  type TaskFindings,
} from "@pogon/protocol";

export { reportFindingsToolName };

export const reportFindingsTool = {
  name: "report_findings",
  description: [
    "Reports what this step of the Pogon flow found, so Pogon can decide what happens next: send the work back to the builder, ask the person, or open the pull request. Call it exactly once, at the end of the step, after you ran the checks.",
    "Pass checks: passed when every check you ran passes, failed when one still fails, not_run when the repo has none or they can't run here. Pass findings: one entry per real problem, with severity (high for bugs, broken behaviour, failing checks and security holes; medium for missing tests, unhandled cases and code that doesn't fit the repo; low for nits), a short title, the file and line, and a sentence of detail. Pass an empty list when there is nothing to fix.",
  ].join("\n\n"),
  inputSchema: {
    type: "object",
    properties: {
      checks: {
        type: "string",
        enum: ["passed", "failed", "not_run"],
      },
      findings: {
        type: "array",
        items: {
          type: "object",
          properties: {
            severity: { type: "string", enum: ["high", "medium", "low"] },
            title: {
              type: "string",
              description: "One line, like: Export drops rows past 1,000",
            },
            file: {
              type: "string",
              description: "Path from the repo root, like src/export.ts",
            },
            line: { type: "number" },
            detail: {
              type: "string",
              description: "What is wrong and how to see it.",
            },
          },
          required: ["severity", "title"],
        },
      },
      summary: {
        type: "string",
        description: "One or two sentences on the overall result.",
      },
    },
    required: ["checks", "findings"],
  },
};

export type FindingsAnswer =
  | { readonly ok: true; readonly message: TaskFindings; readonly text: string }
  | { readonly ok: false; readonly text: string };

export function readFindings(
  taskId: string,
  input: Record<string, unknown>,
  at: number,
): FindingsAnswer {
  const read = readFindingsTool(input, at);
  if (!read.ok) return { ok: false, text: read.message };
  const { report } = read;
  const counts = (["high", "medium", "low"] as const)
    .map((severity) => ({
      severity,
      count: report.findings.filter((entry) => entry.severity === severity)
        .length,
    }))
    .filter((entry) => entry.count > 0)
    .map((entry) => `${entry.count} ${entry.severity}`);
  const found =
    report.findings.length === 0
      ? "no findings"
      : `${countWords(report.findings.length, "finding")} (${counts.join(", ")})`;
  const checks =
    report.checks === "passed"
      ? "the checks pass"
      : report.checks === "failed"
        ? "a check still fails"
        : "the checks didn't run";
  return {
    ok: true,
    message: { _tag: "TaskFindings", taskId, report },
    text: `Pogon recorded ${found}, and that ${checks}. Pogon decides what happens next, so end your turn now with one short sentence.`,
  };
}

function findingLine(finding: Finding) {
  const place = findingPlace(finding);
  return `- [${finding.severity}] ${finding.title}${place ? ` (${place})` : ""}${finding.detail ? `: ${finding.detail}` : ""}`;
}

export function findingLines(findings: ReadonlyArray<Finding> | undefined) {
  return (findings ?? []).map(findingLine);
}

function flowWords(kinds: ReadonlyArray<FlowStepKind>) {
  return kinds.map((kind) => stepLabels[kind]).join(", then ");
}

export function flowLine(step: StepCall) {
  return `Pogon runs this task as a flow: ${flowWords(step.kinds)}. This run is the ${stepLabels[step.kind]} step.`;
}

export function readOnlyStep(step: StepCall | undefined) {
  return step?.kind === "review" || step?.kind === "test";
}

function presentPlan(harness: Harness | undefined) {
  return (harness ?? "claude") === "claude"
    ? "with ExitPlanMode"
    : "as your proposed plan";
}

export function planStepLinesFor(harness?: Harness) {
  return [
    "You are in plan mode, so nothing changes on disk. Read the code this task touches and make a concrete plan: the files and functions to change in each repo, the order, the tests to add or update, and the risks or open questions.",
    `When the plan is ready, present the whole plan ${presentPlan(harness)}. Pogon shows it to the person, who approves it or asks for changes. Don't start the work and don't ask the person in the chat.`,
  ];
}

export const planStepLines = planStepLinesFor("claude");

export function planReviseLines(
  feedback: string | undefined,
  harness?: Harness,
) {
  return [
    "The person read your plan and asks for changes:",
    "",
    feedback ?? "Revise the plan.",
    "",
    `You are still in plan mode. Revise the plan, then present the whole revised plan again ${presentPlan(harness)}.`,
  ];
}

export function buildRepairNote(step: StepCall) {
  const repairs = step.repairs ?? 0;
  if (!step.report || repairs === 0) return [];
  return [
    `Before you end, run the checks that cover your change (typecheck, lint and the tests near it) and call ${reportFindingsToolName} once: checks passed or failed, with one high finding per check that still fails, and its file and line when you have them. While a check fails, Pogon sends you back to fix it, up to ${countWords(repairs, "time")}.`,
  ];
}

export function buildStartLines(step: StepCall) {
  if (step.cause === "plan") {
    return [
      "The person approved your plan. Build it now, in the same worktrees, step by step.",
      ...(step.plan ? ["", "The plan:", "", step.plan] : []),
    ];
  }
  if (step.cause === "repair") {
    return [
      `The checks still fail after your last run. This is repair ${step.repair ?? 1} of ${step.repairs ?? 1}: fix what fails, then run the checks again.`,
      ...(step.findings?.length ? ["", ...findingLines(step.findings)] : []),
    ];
  }
  if (
    step.cause === "review" ||
    step.cause === "test" ||
    step.cause === "round"
  ) {
    const who = step.cause === "test" ? "The test step" : "A reviewer";
    return [
      `${who} looked at your changes in a fresh session and found these problems. Fix each one, or explain in your summary why it isn't one:`,
      "",
      ...findingLines(step.findings),
    ];
  }
  return [];
}

export function reviewLines(step: StepCall) {
  return [
    `You are the reviewer, in a fresh session: you didn't write this change. This is review round ${step.round} of ${step.rounds}.`,
    "Read the task above, then review what this task changed in each worktree: the commits on top of where the worktree starts, and anything uncommitted (git status, git log and git diff against that start). Read the code around each change, and run the checks that cover it (typecheck, lint and the tests).",
    "Don't change, add or delete files, don't commit, push or open pull requests, and don't fix anything yourself: the builder fixes what you report.",
    `When you're done, call ${reportFindingsToolName} exactly once with checks and one finding per real problem. High and medium findings go back to the builder, low ones are only noted. Then end your turn with one short sentence.`,
  ];
}

export function testLines(step: StepCall, devServer: boolean) {
  const target =
    step.target === "e2e"
      ? devServer
        ? "Run the repo's end-to-end tests against the running dev server, or click through the change in the browser when the repo has none."
        : "Run the repo's end-to-end tests. When they need a running app, start the dev server the repo documents, and stop it when you're done."
      : "Run the repo's checks: typecheck, lint and the whole test suite, the way its README, package scripts or CI run them.";
  return [
    `You are the test step, in a fresh session. This is test round ${step.round} of ${step.rounds}.`,
    target,
    "Don't change, add or delete files, don't commit, push or open pull requests, and don't fix anything yourself: the builder fixes what you report.",
    `When you're done, call ${reportFindingsToolName} exactly once: checks passed or failed, with one high finding per failing test or check, its file and line, and the error in detail. Then end your turn with one short sentence.`,
  ];
}

export const flowPushLine =
  "Commit your work in these worktrees. Pogon pushes it when this step ends, and opens the pull request once the flow's last step passes, so don't push or open pull requests yourself.";
