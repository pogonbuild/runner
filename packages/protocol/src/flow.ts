import { Schema } from "effect";
import { FlowTrigger, type TriggerView } from "./flow-trigger";
import { harnesses } from "./harness";
import { Effort, isClaudeModel } from "./models";
import { continuePrompt, retryPrompt } from "./resume-prompt";
import { WaitCondition } from "./waiting";

export const flowsFeature = "flows";
export const stepBudgetFeature = "step-budget";
export const reportFindingsToolName = "mcp__pogon__report_findings";

export const flowStepKinds = [
  "plan",
  "build",
  "review",
  "test",
  "pull_request",
] as const;
export const FlowStepKind = Schema.Literals(flowStepKinds);
export type FlowStepKind = typeof FlowStepKind.Type;

export const RunStepKind = Schema.Literals(["plan", "build", "review", "test"]);
export type RunStepKind = typeof RunStepKind.Type;

export const StepHarness = Schema.Literals(harnesses);
export type StepHarness = typeof StepHarness.Type;

export const StepPlace = Schema.Literals(["task", "local", "cloud"]);
export type StepPlace = typeof StepPlace.Type;

export const maxStepModel = 120;

export const StepAgent = Schema.Struct({
  harness: StepHarness,
  model: Schema.optional(Schema.String),
  effort: Schema.optional(Effort),
  runOn: StepPlace,
});
export type StepAgent = typeof StepAgent.Type;

export const StepBudget = Schema.Struct({
  minutes: Schema.optional(Schema.Int),
  dollars: Schema.optional(Schema.Number),
});
export type StepBudget = typeof StepBudget.Type;

export const StepFallback = Schema.Struct({
  runOn: Schema.Literal("cloud"),
  when: Schema.Literals(["offline", "busy"]),
});
export type StepFallback = typeof StepFallback.Type;

export const TestTarget = Schema.Literals(["checks", "e2e"]);
export type TestTarget = typeof TestTarget.Type;

export const FlowStep = Schema.Struct({
  id: Schema.String,
  kind: FlowStepKind,
  agent: StepAgent,
  repairs: Schema.optional(Schema.Int),
  rounds: Schema.optional(Schema.Int),
  target: Schema.optional(TestTarget),
  ready: Schema.optional(Schema.Boolean),
  budget: Schema.optional(StepBudget),
  fallback: Schema.optional(StepFallback),
});
export type FlowStep = typeof FlowStep.Type;

export const builtinFlowKeys = [
  "just_build",
  "build_review",
  "plan_build_review",
] as const;
export const BuiltinFlow = Schema.Literals(builtinFlowKeys);
export type BuiltinFlow = typeof BuiltinFlow.Type;

export const Flow = Schema.Struct({
  id: Schema.String,
  builtin: Schema.NullOr(BuiltinFlow),
  name: Schema.String,
  description: Schema.String,
  steps: Schema.Array(FlowStep),
  triggers: Schema.Array(FlowTrigger),
  isDefault: Schema.Boolean,
});
export type Flow = typeof Flow.Type;

export type FlowView = Omit<Flow, "triggers"> & {
  readonly triggers: ReadonlyArray<TriggerView>;
};

export const defaultRepairs = 2;
export const defaultRounds = 2;
export const maxRepairs = 5;
export const maxRounds = 5;

const claude: StepAgent = { harness: "claude", runOn: "task" };

function planStep(): FlowStep {
  return { id: "plan", kind: "plan", agent: claude };
}

function buildStep(repairs: number): FlowStep {
  return { id: "build", kind: "build", agent: claude, repairs };
}

function reviewStep(): FlowStep {
  return { id: "review", kind: "review", agent: claude, rounds: defaultRounds };
}

function pullStep(): FlowStep {
  return { id: "pull_request", kind: "pull_request", agent: claude };
}

export const builtinFlows: ReadonlyArray<{
  readonly key: BuiltinFlow;
  readonly name: string;
  readonly description: string;
  readonly steps: ReadonlyArray<FlowStep>;
}> = [
  {
    key: "just_build",
    name: "Just build",
    description: "One Build run, then the pull request.",
    steps: [buildStep(0), pullStep()],
  },
  {
    key: "build_review",
    name: "Build, review, PR",
    description:
      "A fresh session reviews the diff and runs the checks, and findings go back to Build.",
    steps: [buildStep(defaultRepairs), reviewStep(), pullStep()],
  },
  {
    key: "plan_build_review",
    name: "Plan, build, review, PR",
    description:
      "Claude plans first without changing files, you approve the plan, then Build and Review.",
    steps: [planStep(), buildStep(defaultRepairs), reviewStep(), pullStep()],
  },
];

export const defaultBuiltin: BuiltinFlow = "just_build";

const stepWords: Record<FlowStepKind, string> = {
  plan: "plan",
  build: "build",
  review: "review",
  test: "test",
  pull_request: "PR",
};

export const stepLabels: Record<FlowStepKind, string> = {
  plan: "Plan",
  build: "Build",
  review: "Review",
  test: "Test",
  pull_request: "Pull request",
};

export function plainBuild(steps: ReadonlyArray<FlowStep>) {
  const [build, pull] = steps;
  return (
    steps.length === 2 &&
    build?.kind === "build" &&
    (build.repairs ?? 0) === 0 &&
    pull?.kind === "pull_request"
  );
}

export function flowName(steps: ReadonlyArray<FlowStep>) {
  if (plainBuild(steps)) return "Just build";
  const words = steps.map((step) => stepWords[step.kind]);
  const text = words.join(", ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export const folderFinishes = ["push", "commit", "none"] as const;
export type FolderFinish = (typeof folderFinishes)[number];

export function folderFinish(input: {
  readonly git: boolean;
  readonly remote: boolean;
  readonly checkout: boolean;
}): FolderFinish {
  if (!input.git) return "none";
  return input.remote && !input.checkout ? "push" : "commit";
}

export const finishLabels: Record<Exclude<FolderFinish, "none">, string> = {
  push: "Push",
  commit: "Commit",
};

const finishParts: Record<FolderFinish, string | null> = {
  push: "then Pogon pushes the task's branch",
  commit: "then the work stays committed on the task's branch",
  none: null,
};

export function folderFlowName(
  flow: {
    readonly name: string;
    readonly steps: ReadonlyArray<FlowStep>;
  },
  finish: FolderFinish,
) {
  const named = builtinFlows.some((entry) => entry.name === flow.name);
  if (!named && flow.name !== flowName(flow.steps)) return flow.name;
  if (plainBuild(flow.steps)) return "Just build";
  const words = flow.steps.flatMap((step) =>
    step.kind !== "pull_request"
      ? [stepWords[step.kind]]
      : finish === "none"
        ? []
        : [finish],
  );
  const text = words.join(", ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function folderFlowDescription(
  flow: {
    readonly description: string;
    readonly steps: ReadonlyArray<FlowStep>;
  },
  finish: FolderFinish,
) {
  if (!flow.steps.some((step) => step.kind === "pull_request")) {
    return flow.description;
  }
  const builtin = builtinFlows.find((entry) =>
    sameSteps(entry.steps, flow.steps),
  );
  const finished = finishParts[finish];
  if (builtin && builtin.key !== "just_build") return builtin.description;
  if (builtin) {
    return finished ? `One Build run, ${finished}.` : "One Build run.";
  }
  const described = describeFlow(flow.steps);
  if (flow.description !== described) return flow.description;
  const kept = describeFlow(
    flow.steps.filter((step) => step.kind !== "pull_request"),
  ).replace(/\.$/, "");
  return finished ? `${kept}, ${finished}.` : `${kept}.`;
}

function stepKey(step: FlowStep) {
  return [
    step.kind,
    step.agent.harness,
    step.agent.runOn,
    step.agent.model ?? "",
    step.agent.effort ?? "",
    step.kind === "build" ? (step.repairs ?? 0) : "",
    step.kind === "review" || step.kind === "test"
      ? (step.rounds ?? defaultRounds)
      : "",
    step.kind === "test" ? (step.target ?? "checks") : "",
    step.kind === "pull_request" ? Boolean(step.ready) : "",
  ].join("|");
}

export function sameSteps(
  left: ReadonlyArray<FlowStep>,
  right: ReadonlyArray<FlowStep>,
) {
  return (
    left.length === right.length &&
    left.every((step, index) => {
      const other = right[index];
      return other !== undefined && stepKey(step) === stepKey(other);
    })
  );
}

export function describeFlow(steps: ReadonlyArray<FlowStep>) {
  const builtin = builtinFlows.find((entry) => sameSteps(entry.steps, steps));
  if (builtin) return builtin.description;
  const parts = steps.map((step) => {
    const rounds = step.rounds ?? defaultRounds;
    switch (step.kind) {
      case "plan":
        return "you approve a plan first";
      case "build":
        return step.repairs
          ? `Build repairs failing checks up to ${step.repairs} ${step.repairs === 1 ? "time" : "times"}`
          : "one Build run";
      case "review":
        return `a fresh session reviews it, up to ${rounds} ${rounds === 1 ? "round" : "rounds"}`;
      case "test":
        return `a fresh session runs ${step.target === "e2e" ? "the end-to-end tests" : "the checks"}, up to ${rounds} ${rounds === 1 ? "round" : "rounds"}`;
      default:
        return step.ready ? "then a PR ready for review" : "then a draft PR";
    }
  });
  const text = parts.join(", ");
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

const stepOrder: Record<FlowStepKind, number> = {
  plan: 0,
  build: 1,
  review: 2,
  test: 3,
  pull_request: 4,
};

const decodeSteps = Schema.decodeUnknownOption(Schema.Array(FlowStep));

export type StepsRead =
  | { readonly ok: true; readonly steps: FlowStep[] }
  | { readonly ok: false; readonly message: string };

function clamp(value: number | undefined, low: number, high: number) {
  if (value === undefined || !Number.isFinite(value)) return undefined;
  return Math.min(high, Math.max(low, Math.round(value)));
}

export function inheritsAgent(agent: StepAgent | undefined) {
  return !agent || (agent.harness === "claude" && agent.model === undefined);
}

export function stepHarness(
  agent: StepAgent | undefined,
  task: StepHarness | undefined,
): StepHarness {
  return inheritsAgent(agent) || !agent ? (task ?? "claude") : agent.harness;
}

export function stepModelOk(agent: Pick<StepAgent, "harness" | "model">) {
  if (agent.model === undefined) return true;
  if (agent.harness === "claude") return isClaudeModel(agent.model);
  const model = agent.model.trim();
  return model.length > 0 && model.length <= maxStepModel;
}

function cleanStep(step: FlowStep): FlowStep {
  const model = step.agent.model?.trim();
  const agent: StepAgent = {
    harness: step.agent.harness,
    runOn: step.agent.runOn,
    ...(model ? { model } : {}),
    ...(step.agent.effort ? { effort: step.agent.effort } : {}),
  };
  const budget =
    step.budget &&
    (step.budget.minutes !== undefined || step.budget.dollars !== undefined)
      ? {
          ...(step.budget.minutes !== undefined && step.budget.minutes > 0
            ? { minutes: step.budget.minutes }
            : {}),
          ...(step.budget.dollars !== undefined && step.budget.dollars > 0
            ? { dollars: step.budget.dollars }
            : {}),
        }
      : undefined;
  const base = {
    id: step.kind,
    kind: step.kind,
    agent,
    ...(budget && Object.keys(budget).length > 0 ? { budget } : {}),
    ...(step.fallback ? { fallback: step.fallback } : {}),
  };
  switch (step.kind) {
    case "build":
      return {
        ...base,
        repairs: clamp(step.repairs, 0, maxRepairs) ?? defaultRepairs,
      };
    case "review":
      return {
        ...base,
        rounds: clamp(step.rounds, 1, maxRounds) ?? defaultRounds,
      };
    case "test":
      return {
        ...base,
        rounds: clamp(step.rounds, 1, maxRounds) ?? defaultRounds,
        target: step.target ?? "checks",
      };
    case "pull_request":
      return { ...base, ...(step.ready ? { ready: true } : {}) };
    default:
      return base;
  }
}

export function readFlowSteps(value: unknown): StepsRead {
  const decoded = decodeSteps(value);
  if (decoded._tag === "None") {
    return { ok: false, message: "Pogon can't read those steps." };
  }
  const steps = [...decoded.value];
  if (!steps.every((step) => stepModelOk(step.agent))) {
    return { ok: false, message: "Pogon can't read those steps." };
  }
  const kinds = steps.map((step) => step.kind);
  for (const kind of flowStepKinds) {
    const count = kinds.filter((entry) => entry === kind).length;
    if (count > 1) {
      return {
        ok: false,
        message: `An automation has one ${stepLabels[kind]} step at most.`,
      };
    }
  }
  if (!kinds.includes("build")) {
    return { ok: false, message: "An automation needs a Build step." };
  }
  if (!kinds.includes("pull_request")) {
    return {
      ok: false,
      message: "An automation ends with a Pull request step.",
    };
  }
  const ordered = steps.toSorted(
    (a, b) => stepOrder[a.kind] - stepOrder[b.kind],
  );
  return { ok: true, steps: ordered.map(cleanStep) };
}

export const FindingSeverity = Schema.Literals(["high", "medium", "low"]);
export type FindingSeverity = typeof FindingSeverity.Type;

export const Finding = Schema.Struct({
  severity: FindingSeverity,
  title: Schema.String,
  file: Schema.optional(Schema.String),
  line: Schema.optional(Schema.Int),
  detail: Schema.optional(Schema.String),
});
export type Finding = typeof Finding.Type;

export const ChecksStatus = Schema.Literals(["passed", "failed", "not_run"]);
export type ChecksStatus = typeof ChecksStatus.Type;

export const StepReport = Schema.Struct({
  checks: ChecksStatus,
  findings: Schema.Array(Finding),
  summary: Schema.optional(Schema.String),
  at: Schema.Number,
});
export type StepReport = typeof StepReport.Type;

export const TaskFindings = Schema.TaggedStruct("TaskFindings", {
  taskId: Schema.String,
  report: StepReport,
});
export type TaskFindings = typeof TaskFindings.Type;

export const maxFindings = 30;
export const maxFindingTitle = 200;
export const maxFindingDetail = 2_000;
export const maxFindingsSummary = 1_000;

export type FindingsRead =
  | { readonly ok: true; readonly report: StepReport }
  | { readonly ok: false; readonly message: string };

const severityWords: Record<string, FindingSeverity> = {
  high: "high",
  critical: "high",
  blocker: "high",
  major: "high",
  error: "high",
  medium: "medium",
  moderate: "medium",
  warning: "medium",
  low: "low",
  minor: "low",
  nit: "low",
  info: "low",
};

function oneLine(value: unknown, max: number) {
  if (typeof value !== "string") return null;
  const line = value.replace(/\s+/g, " ").trim();
  if (!line) return null;
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

function textBlock(value: unknown, max: number) {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text) return null;
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function lineNumber(value: unknown) {
  const number =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^\d+$/.test(value.trim())
        ? Number(value.trim())
        : Number.NaN;
  return Number.isInteger(number) && number > 0 ? number : null;
}

function readFinding(
  value: unknown,
  index: number,
): Finding | { readonly error: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { error: `Finding ${index + 1} must be an object.` };
  }
  const entry = value as Record<string, unknown>;
  const title = oneLine(entry.title, maxFindingTitle);
  if (!title) return { error: `Finding ${index + 1} needs a title.` };
  const severity =
    typeof entry.severity === "string"
      ? severityWords[entry.severity.trim().toLowerCase()]
      : undefined;
  if (!severity) {
    return {
      error: `Finding ${index + 1} needs a severity: high, medium or low.`,
    };
  }
  let file = oneLine(entry.file, 300)?.replace(/^\.\//, "") ?? null;
  let line = lineNumber(entry.line);
  const joined = file ? /^(.+?):(\d+)(?::\d+)?$/.exec(file) : null;
  if (joined?.[1] && joined[2]) {
    file = joined[1];
    line = line ?? lineNumber(joined[2]);
  }
  const detail = textBlock(entry.detail, maxFindingDetail);
  return {
    severity,
    title,
    ...(file ? { file } : {}),
    ...(file && line !== null ? { line } : {}),
    ...(detail ? { detail } : {}),
  };
}

export function readFindingsTool(
  input: Record<string, unknown>,
  at: number,
): FindingsRead {
  const checks = input.checks ?? "not_run";
  if (checks !== "passed" && checks !== "failed" && checks !== "not_run") {
    return {
      ok: false,
      message: "Set checks to passed, failed or not_run.",
    };
  }
  const raw = input.findings ?? [];
  if (!Array.isArray(raw)) {
    return { ok: false, message: "Pass findings as a list, or an empty one." };
  }
  if (raw.length > maxFindings) {
    return {
      ok: false,
      message: `Report ${maxFindings} findings at most. Merge the smaller ones.`,
    };
  }
  const findings: Finding[] = [];
  for (const [index, entry] of raw.entries()) {
    const read = readFinding(entry, index);
    if ("error" in read) return { ok: false, message: read.error };
    findings.push(read);
  }
  const summary = textBlock(input.summary, maxFindingsSummary);
  return {
    ok: true,
    report: { checks, findings, ...(summary ? { summary } : {}), at },
  };
}

export function blockingFindings(report: StepReport) {
  return report.findings.filter((finding) => finding.severity !== "low");
}

export function blocks(report: StepReport) {
  return report.checks === "failed" || blockingFindings(report).length > 0;
}

export function findingPlace(finding: Finding) {
  if (!finding.file) return null;
  return finding.line ? `${finding.file}:${finding.line}` : finding.file;
}

export function countWords(count: number, word: string) {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

export const StepCause = Schema.Literals([
  "start",
  "next",
  "plan",
  "repair",
  "review",
  "test",
  "again",
  "revise",
  "round",
]);
export type StepCause = typeof StepCause.Type;

export const StepCall = Schema.Struct({
  step: Schema.String,
  kind: RunStepKind,
  cause: StepCause,
  round: Schema.Int,
  rounds: Schema.Int,
  repair: Schema.optional(Schema.Int),
  repairs: Schema.optional(Schema.Int),
  findings: Schema.optional(Schema.Array(Finding)),
  plan: Schema.optional(Schema.String),
  feedback: Schema.optional(Schema.String),
  by: Schema.optional(Schema.String),
  target: Schema.optional(TestTarget),
  fresh: Schema.Boolean,
  report: Schema.Boolean,
  flow: Schema.String,
  kinds: Schema.Array(FlowStepKind),
  at: Schema.Number,
  retry: Schema.optional(Schema.String),
  session: Schema.optional(Schema.String),
  budget: Schema.optional(Schema.Number),
});
export type StepCall = typeof StepCall.Type;

export const FlowAsk = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("plan"),
    plan: Schema.String,
    at: Schema.Number,
  }),
  Schema.Struct({
    kind: Schema.Literal("stuck"),
    step: Schema.Literals(["review", "test"]),
    reason: Schema.Literals(["findings", "unreported"]),
    findings: Schema.Array(Finding),
    checks: ChecksStatus,
    round: Schema.Int,
    at: Schema.Number,
  }),
  Schema.Struct({
    kind: Schema.Literal("budget"),
    step: RunStepKind,
    dollars: Schema.Number,
    spent: Schema.Number,
    at: Schema.Number,
  }),
]);
export type FlowAsk = typeof FlowAsk.Type;

export const FlowState = Schema.Literals([
  "running",
  "needs_you",
  "done",
  "stopped",
  "failed",
]);
export type FlowState = typeof FlowState.Type;

export const FlowOutcome = Schema.Literals([
  "pull_request",
  "no_changes",
  "anyway",
  "stopped",
  "failed",
  "handed_over",
]);
export type FlowOutcome = typeof FlowOutcome.Type;

export const StepOutcome = Schema.Literals([
  "done",
  "clean",
  "findings",
  "checks_failed",
  "unreported",
  "planned",
  "failed",
  "stopped",
  "opened",
  "skipped",
  "over_budget",
]);
export type StepOutcome = typeof StepOutcome.Type;

export const StepRecord = Schema.Struct({
  step: Schema.String,
  kind: FlowStepKind,
  cause: StepCause,
  round: Schema.Int,
  startedAt: Schema.Number,
  endedAt: Schema.optional(Schema.Number),
  outcome: Schema.optional(StepOutcome),
  findings: Schema.optional(Schema.Int),
  asked: Schema.optional(Schema.Boolean),
  cost: Schema.optional(Schema.Number),
});
export type StepRecord = typeof StepRecord.Type;

export const FlowWaiting = Schema.Struct({
  line: Schema.NullOr(Schema.String),
  conditions: Schema.optional(Schema.Array(WaitCondition)),
  remindAt: Schema.optional(Schema.Number),
});
export type FlowWaiting = typeof FlowWaiting.Type;

export const TaskFlow = Schema.Struct({
  flowId: Schema.NullOr(Schema.String),
  name: Schema.String,
  builtin: Schema.optional(BuiltinFlow),
  steps: Schema.Array(FlowStep),
  state: FlowState,
  at: Schema.Int,
  round: Schema.Int,
  repairs: Schema.Int,
  extra: Schema.Int,
  sentBy: Schema.optional(Schema.Literals(["review", "test"])),
  next: Schema.optional(StepCall),
  ask: Schema.optional(FlowAsk),
  session: Schema.optional(Schema.String),
  runnerId: Schema.optional(Schema.String),
  plan: Schema.optional(Schema.String),
  waiting: Schema.optional(FlowWaiting),
  fallback: Schema.optional(Schema.Boolean),
  anyway: Schema.optional(Schema.Boolean),
  history: Schema.Array(StepRecord),
  outcome: Schema.optional(FlowOutcome),
  startedAt: Schema.Number,
  finishedAt: Schema.optional(Schema.Number),
  pullAt: Schema.optional(Schema.Number),
});
export type TaskFlow = typeof TaskFlow.Type;

export type FlowMove =
  | { readonly kind: "run"; readonly flow: TaskFlow; readonly call: StepCall }
  | { readonly kind: "ask"; readonly flow: TaskFlow }
  | {
      readonly kind: "publish";
      readonly flow: TaskFlow;
      readonly ready: boolean;
    }
  | { readonly kind: "end"; readonly flow: TaskFlow };

function cleared(flow: TaskFlow): TaskFlow {
  const { next: _next, ask: _ask, ...rest } = flow;
  return rest;
}

function rounds(step: FlowStep | undefined) {
  return Math.max(1, step?.rounds ?? defaultRounds);
}

type Enter = {
  readonly round?: number;
  readonly findings?: ReadonlyArray<Finding>;
  readonly repair?: number;
  readonly plan?: string;
  readonly feedback?: string;
  readonly by?: string;
};

function enter(
  flow: TaskFlow,
  index: number,
  cause: StepCause,
  at: number,
  options: Enter = {},
): FlowMove {
  const step = flow.steps[index];
  const base: TaskFlow = { ...cleared(flow), at: index };
  if (!step) {
    return {
      kind: "end",
      flow: { ...base, state: "done", outcome: "no_changes", finishedAt: at },
    };
  }
  if (step.kind === "pull_request") {
    return {
      kind: "publish",
      flow: { ...base, state: "running", round: 0 },
      ready: step.ready === true,
    };
  }
  const looping = step.kind === "review" || step.kind === "test";
  const round = options.round ?? 1;
  const findings = options.findings ?? [];
  const repairs = step.kind === "build" ? (step.repairs ?? 0) : undefined;
  const call: StepCall = {
    step: step.id,
    kind: step.kind,
    cause,
    round,
    rounds: looping ? rounds(step) + flow.extra : 1,
    ...(options.repair !== undefined ? { repair: options.repair } : {}),
    ...(repairs !== undefined ? { repairs } : {}),
    ...(findings.length > 0 ? { findings: [...findings] } : {}),
    ...(options.plan ? { plan: options.plan } : {}),
    ...(options.feedback ? { feedback: options.feedback } : {}),
    ...(options.by ? { by: options.by } : {}),
    ...(step.kind === "test" ? { target: step.target ?? "checks" } : {}),
    fresh: looping,
    report: looping || (step.kind === "build" && (repairs ?? 0) > 0),
    flow: flow.name,
    kinds: flow.steps.map((entry) => entry.kind),
    at,
    ...(step.budget?.dollars ? { budget: step.budget.dollars } : {}),
  };
  return {
    kind: "run",
    call,
    flow: {
      ...base,
      state: "running",
      round: looping || step.kind === "plan" ? round : flow.round,
      next: call,
      history: [
        ...flow.history,
        { step: step.id, kind: step.kind, cause, round, startedAt: at },
      ],
    },
  };
}

export function startTaskFlow(
  source: {
    readonly id: string | null;
    readonly name: string;
    readonly builtin?: BuiltinFlow | null;
    readonly steps: ReadonlyArray<FlowStep>;
  },
  at: number,
): FlowMove {
  const flow: TaskFlow = {
    flowId: source.id,
    name: source.name,
    ...(source.builtin ? { builtin: source.builtin } : {}),
    steps: [...source.steps],
    state: "running",
    at: 0,
    round: 0,
    repairs: 0,
    extra: 0,
    history: [],
    startedAt: at,
  };
  return enter(flow, 0, "start", at);
}

export type StepEnd = {
  readonly outcome: "done" | "failed" | "stopped";
  readonly report?: StepReport | undefined;
  readonly plan?: string | undefined;
  readonly sessionId?: string | undefined;
  readonly waiting?: FlowWaiting | undefined;
  readonly cost?: number | undefined;
  readonly overBudget?: number | undefined;
  readonly at: number;
};

function closeLast(
  history: ReadonlyArray<StepRecord>,
  outcome: StepOutcome,
  at: number,
  extra: { findings?: number; asked?: boolean } = {},
): StepRecord[] {
  const last = history.at(-1);
  if (!last || last.endedAt !== undefined) return [...history];
  return [
    ...history.slice(0, -1),
    {
      ...last,
      endedAt: at,
      outcome,
      ...(extra.findings !== undefined ? { findings: extra.findings } : {}),
      ...(extra.asked ? { asked: true } : {}),
    },
  ];
}

function withCost(
  history: ReadonlyArray<StepRecord>,
  cost: number | undefined,
): StepRecord[] {
  const last = history.at(-1);
  if (
    !last ||
    last.endedAt !== undefined ||
    cost === undefined ||
    !Number.isFinite(cost) ||
    cost < 0
  ) {
    return [...history];
  }
  return [
    ...history.slice(0, -1),
    { ...last, cost: Math.round(((last.cost ?? 0) + cost) * 10_000) / 10_000 },
  ];
}

function stepIndex(flow: TaskFlow, kind: FlowStepKind) {
  return flow.steps.findIndex((step) => step.kind === kind);
}

export function afterStep(start: TaskFlow, end: StepEnd): FlowMove {
  const flow: TaskFlow = {
    ...start,
    history: withCost(start.history, end.cost),
  };
  const step = flow.steps[flow.at];
  const waiting = end.waiting ?? flow.waiting;
  const base: TaskFlow = {
    ...cleared(flow),
    ...(waiting ? { waiting } : {}),
  };
  if (end.overBudget !== undefined && step && step.kind !== "pull_request") {
    const session =
      (step.kind === "plan" || step.kind === "build") && end.sessionId
        ? end.sessionId
        : flow.session;
    return {
      kind: "ask",
      flow: {
        ...base,
        ...(session ? { session } : {}),
        state: "needs_you",
        ask: {
          kind: "budget",
          step: step.kind,
          dollars: step.budget?.dollars ?? 0,
          spent: Math.round(end.overBudget * 100) / 100,
          at: end.at,
        },
        history: closeLast(flow.history, "over_budget", end.at, {
          asked: true,
        }),
      },
    };
  }
  if (end.outcome !== "done" || !step) {
    const outcome = end.outcome === "stopped" ? "stopped" : "failed";
    return {
      kind: "end",
      flow: {
        ...base,
        state: outcome,
        outcome,
        finishedAt: end.at,
        history: closeLast(flow.history, outcome, end.at),
      },
    };
  }
  const session =
    (step.kind === "plan" || step.kind === "build") && end.sessionId
      ? end.sessionId
      : flow.session;
  const kept: TaskFlow = { ...base, ...(session ? { session } : {}) };
  if (step.kind === "plan") {
    return {
      kind: "ask",
      flow: {
        ...kept,
        state: "needs_you",
        ask: { kind: "plan", plan: end.plan?.trim() ?? "", at: end.at },
        history: closeLast(flow.history, "planned", end.at, { asked: true }),
      },
    };
  }
  if (step.kind === "build") {
    const repairs = step.repairs ?? 0;
    const failing = end.report?.checks === "failed";
    const failures = end.report?.findings.length ?? 0;
    const history = closeLast(
      flow.history,
      failing ? "checks_failed" : "done",
      end.at,
      failing ? { findings: failures } : {},
    );
    if (repairs > 0 && failing && flow.repairs < repairs) {
      return enter(
        { ...kept, history, repairs: flow.repairs + 1 },
        flow.at,
        "repair",
        end.at,
        {
          findings: end.report?.findings ?? [],
          repair: flow.repairs + 1,
        },
      );
    }
    const { sentBy, ...rest } = kept;
    const settled: TaskFlow = { ...rest, history, repairs: 0 };
    const back = sentBy ? stepIndex(flow, sentBy) : -1;
    if (back >= 0) {
      return enter(settled, back, "again", end.at, { round: flow.round + 1 });
    }
    return enter(settled, flow.at + 1, "next", end.at);
  }
  const report = end.report;
  const findings = report?.findings ?? [];
  if (report && !blocks(report)) {
    return enter(
      {
        ...kept,
        round: 0,
        history: closeLast(flow.history, "clean", end.at, {
          findings: findings.length,
        }),
      },
      flow.at + 1,
      "next",
      end.at,
    );
  }
  const limit = rounds(step) + flow.extra;
  const build = stepIndex(flow, "build");
  const kind = step.kind === "test" ? "test" : "review";
  if (report && flow.round < limit && build >= 0) {
    return enter(
      {
        ...kept,
        sentBy: kind,
        history: closeLast(flow.history, "findings", end.at, {
          findings: findings.length,
        }),
      },
      build,
      kind,
      end.at,
      { findings: blockingOrAll(report) },
    );
  }
  return {
    kind: "ask",
    flow: {
      ...kept,
      state: "needs_you",
      ask: {
        kind: "stuck",
        step: kind,
        reason: report ? "findings" : "unreported",
        findings: [...findings],
        checks: report?.checks ?? "not_run",
        round: flow.round,
        at: end.at,
      },
      history: closeLast(
        flow.history,
        report ? "findings" : "unreported",
        end.at,
        { findings: findings.length, asked: true },
      ),
    },
  };
}

function blockingOrAll(report: StepReport) {
  const blocking = blockingFindings(report);
  return blocking.length > 0 ? blocking : report.findings;
}

export const FlowDecision = Schema.Union([
  Schema.Struct({ action: Schema.Literal("approve") }),
  Schema.Struct({ action: Schema.Literal("revise"), text: Schema.String }),
  Schema.Struct({ action: Schema.Literal("stop") }),
  Schema.Struct({ action: Schema.Literal("round") }),
  Schema.Struct({ action: Schema.Literal("anyway") }),
  Schema.Struct({
    action: Schema.Literal("raise"),
    dollars: Schema.optional(Schema.Number),
  }),
  Schema.Struct({ action: Schema.Literal("retry") }),
]);
export type FlowDecision = typeof FlowDecision.Type;

export const maxStepBudget = 500;

export function money(dollars: number) {
  return `$${dollars.toFixed(2)}`;
}

export function raisedBudget(dollars: number) {
  if (!Number.isFinite(dollars) || dollars <= 0) return 1;
  return Math.min(maxStepBudget, Math.round(dollars * 2 * 100) / 100);
}

export function callMessage(call: StepCall) {
  const text = call.retry ?? call.feedback;
  return text ? { text, ...(call.by ? { by: call.by } : {}) } : null;
}

export type StepResume = {
  readonly text: string;
  readonly session?: string | undefined;
  readonly by?: string | undefined;
  readonly at: number;
};

function resumeStep(
  flow: TaskFlow,
  last: StepCall,
  resume: StepResume,
): FlowMove {
  const index = flow.steps.findIndex((entry) => entry.id === last.step);
  const step = flow.steps[index];
  const { outcome: _outcome, finishedAt: _finished, ...rest } = cleared(flow);
  const {
    retry: _retry,
    session: _session,
    budget: _budget,
    by: _by,
    ...call
  } = last;
  const next: StepCall = {
    ...call,
    at: resume.at,
    retry: resume.text,
    ...(resume.session ? { session: resume.session } : {}),
    ...(resume.by ? { by: resume.by } : {}),
    ...(step?.budget?.dollars ? { budget: step.budget.dollars } : {}),
  };
  return {
    kind: "run",
    call: next,
    flow: {
      ...rest,
      at: index,
      state: "running",
      next,
      history: [
        ...flow.history,
        {
          step: last.step,
          kind: last.kind,
          cause: last.cause,
          round: last.round,
          startedAt: resume.at,
        },
      ],
    },
  };
}

export function retryText(summary: string | undefined, stopped: boolean) {
  return stopped ? continuePrompt : retryPrompt(summary);
}

export function retryableFlow(
  flow: TaskFlow | null | undefined,
  last: StepCall | null | undefined,
) {
  if (!flow || !last || flow.fallback) return false;
  if (flow.state !== "failed" && flow.state !== "stopped") return false;
  if (flow.outcome !== "failed" && flow.outcome !== "stopped") return false;
  return flow.steps[flow.at]?.id === last.step;
}

export function retryFlow(
  flow: TaskFlow,
  last: StepCall | null | undefined,
  resume: StepResume,
): DecisionResult {
  if (!last || !retryableFlow(flow, last)) {
    return {
      ok: false,
      message: "This automation didn't stop at a step Pogon can run again.",
    };
  }
  return { ok: true, move: resumeStep(flow, last, resume) };
}

export function budgetText(ask: { dollars: number }, raised: number) {
  return `This step stopped at its ${money(ask.dollars)} budget. The person raised it to ${money(raised)}. Carry on where you left off.`;
}

export const maxPlanFeedback = 4_000;

export type DecisionResult =
  | { readonly ok: true; readonly move: FlowMove }
  | { readonly ok: false; readonly message: string };

export function decideFlow(
  flow: TaskFlow,
  decision: FlowDecision,
  at: number,
  by?: string,
  last?: { readonly call?: StepCall | undefined; readonly session?: string },
): DecisionResult {
  const ask = flow.ask;
  if (!ask || flow.state !== "needs_you") {
    return {
      ok: false,
      message: "This automation isn't waiting on you anymore.",
    };
  }
  const history = closeLast(flow.history, "done", at);
  const base: TaskFlow = { ...cleared(flow), history };
  if (decision.action === "retry") {
    return { ok: false, message: "This automation is waiting on you." };
  }
  if (decision.action === "stop") {
    return {
      ok: true,
      move: {
        kind: "end",
        flow: { ...base, state: "stopped", outcome: "stopped", finishedAt: at },
      },
    };
  }
  if (ask.kind === "plan") {
    if (decision.action === "approve") {
      const build = stepIndex(flow, "build");
      return {
        ok: true,
        move: enter(
          { ...base, plan: ask.plan },
          build,
          "plan",
          at,
          ask.plan ? { plan: ask.plan } : {},
        ),
      };
    }
    if (decision.action === "revise") {
      const text = decision.text.trim().slice(0, maxPlanFeedback);
      if (!text) return { ok: false, message: "Say what should change." };
      return {
        ok: true,
        move: enter(base, stepIndex(flow, "plan"), "revise", at, {
          round: flow.round + 1,
          feedback: text,
          ...(by ? { by } : {}),
        }),
      };
    }
    return { ok: false, message: "The plan is waiting for Approve or Revise." };
  }
  if (ask.kind === "budget") {
    if (decision.action !== "raise") {
      return {
        ok: false,
        message: "Raise the budget and continue, or stop the automation.",
      };
    }
    const call = last?.call;
    const index = flow.steps.findIndex((entry) => entry.id === call?.step);
    const step = flow.steps[index];
    if (!call || !step) {
      return { ok: false, message: "Pogon lost the step that stopped." };
    }
    const wanted = decision.dollars;
    if (
      wanted !== undefined &&
      (!Number.isFinite(wanted) || wanted <= 0 || wanted > maxStepBudget)
    ) {
      return {
        ok: false,
        message: `Pick a budget up to ${money(maxStepBudget)}.`,
      };
    }
    const dollars =
      wanted !== undefined
        ? Math.round(wanted * 100) / 100
        : raisedBudget(ask.dollars);
    if (dollars <= ask.dollars) {
      return { ok: false, message: `Raise it above ${money(ask.dollars)}.` };
    }
    const steps = flow.steps.map((entry, place) =>
      place === index
        ? { ...entry, budget: { ...entry.budget, dollars } }
        : entry,
    );
    return {
      ok: true,
      move: resumeStep({ ...base, steps }, call, {
        text: budgetText(ask, dollars),
        ...(last?.session ? { session: last.session } : {}),
        ...(by ? { by } : {}),
        at,
      }),
    };
  }
  if (decision.action === "round") {
    const build = stepIndex(flow, "build");
    return {
      ok: true,
      move: enter(
        { ...base, extra: flow.extra + 1, sentBy: ask.step },
        build,
        ask.step,
        at,
        { findings: ask.findings },
      ),
    };
  }
  if (decision.action === "anyway") {
    return {
      ok: true,
      move: enter(
        { ...base, anyway: true },
        stepIndex(flow, "pull_request"),
        "next",
        at,
      ),
    };
  }
  return {
    ok: false,
    message: "Pick Stop, Another round or Open PR anyway.",
  };
}

export function publishedFlow(
  flow: TaskFlow,
  opened: boolean,
  at: number,
): TaskFlow {
  const step = flow.steps.find((entry) => entry.kind === "pull_request");
  return {
    ...cleared(flow),
    state: "done",
    outcome: flow.anyway ? "anyway" : opened ? "pull_request" : "no_changes",
    finishedAt: at,
    ...(opened ? { pullAt: at } : {}),
    history: [
      ...closeLast(flow.history, "done", at),
      {
        step: step?.id ?? "pull_request",
        kind: "pull_request",
        cause: "next",
        round: 1,
        startedAt: at,
        endedAt: at,
        outcome: opened ? "opened" : "skipped",
      },
    ],
  };
}

export function fallbackFlow(flow: TaskFlow): FlowMove {
  const pull = flow.steps.find((step) => step.kind === "pull_request");
  const index = stepIndex(flow, "pull_request");
  return {
    kind: "publish",
    flow: {
      ...cleared(flow),
      fallback: true,
      at: index >= 0 ? index : flow.at,
      history: flow.history.map((entry) =>
        entry.endedAt === undefined
          ? { ...entry, kind: "build" as const, step: "build" }
          : entry,
      ),
    },
    ready: pull?.ready === true,
  };
}

export function handedOver(flow: TaskFlow, at: number): TaskFlow {
  if (flow.state !== "running" && flow.state !== "needs_you") return flow;
  return {
    ...cleared(flow),
    state: "stopped",
    outcome: "handed_over",
    finishedAt: at,
    history: closeLast(flow.history, "stopped", at),
  };
}

export function flowAsking(
  flow: Pick<TaskFlow, "state" | "ask"> | null | undefined,
) {
  return flow?.state === "needs_you" && flow.ask ? flow.ask : null;
}

export function callLabel(call: StepCall) {
  switch (call.kind) {
    case "plan":
      return call.cause === "revise" ? "Plan, revised" : "Plan";
    case "build":
      if (call.cause === "repair" && call.repair !== undefined) {
        return `Build, repair ${call.repair} of ${call.repairs ?? call.repair}`;
      }
      if ((call.cause === "review" || call.cause === "test") && call.findings) {
        return `Build, fixing ${countWords(call.findings.length, `${call.cause} finding`)}`;
      }
      return "Build";
    default:
      return `${stepLabels[call.kind]} round ${call.round} of ${call.rounds}`;
  }
}

export function planSize(plan: string) {
  const lines = plan.split("\n");
  const numbered = lines.filter((line) => /^\s{0,3}\d+[.)]\s+\S/.test(line));
  if (numbered.length > 0) return numbered.length;
  const headings = lines.filter((line) => /^#{2,4}\s+\S/.test(line));
  if (headings.length > 0) return headings.length;
  return lines.filter((line) => /^\s{0,1}[-*]\s+\S/.test(line)).length;
}

export function planShownText() {
  return "Pogon showed this plan to the person, who approves it or asks for changes in Pogon. Pogon starts the next run itself. End your turn now with one short sentence, without changing files or repeating the plan.";
}
