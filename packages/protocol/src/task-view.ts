import { type FlowAsk, flowAsking, type TaskFlow } from "./flow";
import { isFinishedStatus } from "./task-status";
import { parked, type TaskWaiting } from "./waiting";

export const settleAfter = 24 * 60 * 60_000;

export const needsKinds = [
  "approval",
  "question",
  "merge",
  "repos",
  "plan",
  "stuck",
  "budget",
  "back",
] as const;
export type NeedsKind = (typeof needsKinds)[number];

export const taskViewStates = [
  "needs",
  "working",
  "setting_up",
  "waiting",
  "woke",
  "done",
  "failed",
  "stopped",
  "seen",
] as const;
export type TaskViewState = (typeof taskViewStates)[number];

export const taskShelves = [
  "snoozed",
  "settled",
  "pinned",
  "working",
  "inbox",
] as const;
export type TaskShelf = (typeof taskShelves)[number];

export type TaskViewRun = {
  readonly phase: string;
  readonly ask?: unknown;
  readonly question?: unknown;
  readonly merge?: unknown;
  readonly askedAt?: number | undefined;
  readonly startedAt?: number | undefined;
  readonly finishedAt?: number | undefined;
  readonly followUpAt?: number | undefined;
  readonly imported?: boolean | undefined;
};

export type TaskViewInput = {
  readonly status: string;
  readonly run?: TaskViewRun | null | undefined;
  readonly waiting?: TaskWaiting | null | undefined;
  readonly flow?: Pick<TaskFlow, "state" | "ask"> | null | undefined;
  readonly archivedAt?: number | null | undefined;
  readonly snoozedUntil?: number | null | undefined;
  readonly wokeAt?: number | null | undefined;
  readonly unsettledAt?: number | null | undefined;
  readonly finishedAt?: number | null | undefined;
  readonly createdAt?: number | null | undefined;
  readonly pinned?: boolean | undefined;
  readonly seenAt?: number | null | undefined;
  readonly childrenActive?: number | undefined;
};

export type TaskView = {
  readonly state: TaskViewState;
  readonly needs?: NeedsKind;
  readonly shelf: TaskShelf;
  readonly since?: number;
};

type State = Omit<TaskView, "shelf">;

const quiet = new Set<TaskViewState>([
  "woke",
  "done",
  "failed",
  "stopped",
  "seen",
]);

function time(value: number | null | undefined) {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : 0;
}

function at(state: TaskViewState, since: number, needs?: NeedsKind): State {
  return {
    state,
    ...(needs ? { needs } : {}),
    ...(since > 0 ? { since } : {}),
  };
}

function phaseOf(input: TaskViewInput) {
  const phase = input.run?.phase;
  if (!phase) return input.status;
  if (input.status === "queued" && isFinishedStatus(phase)) return "queued";
  return phase;
}

function decision(run: TaskViewRun | null | undefined): NeedsKind {
  if (run?.ask) return "approval";
  if (run?.question) return "question";
  if (run?.merge) return "merge";
  return "approval";
}

function flowNeeds(ask: FlowAsk): NeedsKind {
  return ask.kind;
}

export function finishedTime(input: TaskViewInput) {
  return Math.max(time(input.run?.finishedAt), time(input.finishedAt));
}

export function returnedAt(input: TaskViewInput) {
  return Math.max(
    time(input.createdAt),
    time(input.run?.followUpAt),
    finishedTime(input),
    time(input.wokeAt),
    time(input.unsettledAt),
    time(input.waiting?.back?.at),
  );
}

export function settledOrder(input: TaskViewInput) {
  return time(input.archivedAt) || returnedAt(input);
}

export function wokeUnseen(input: TaskViewInput) {
  const wokeAt = time(input.wokeAt);
  return wokeAt > 0 && wokeAt > time(input.seenAt);
}

export function isSnoozed(input: TaskViewInput, now: number) {
  return time(input.snoozedUntil) > now;
}

function stateOf(input: TaskViewInput): State {
  const run = input.run ?? null;
  if (input.status === "needs_repos") {
    return at("needs", time(input.createdAt), "repos");
  }
  const phase = phaseOf(input);
  if (phase === "waiting") {
    return at(
      "needs",
      time(run?.askedAt) || time(run?.startedAt),
      decision(run),
    );
  }
  if (phase === "queued" || phase === "preparing" || phase === "running") {
    const current = run && !isFinishedStatus(run.phase) ? run : null;
    const since =
      time(current?.startedAt) ||
      time(current?.followUpAt) ||
      time(input.createdAt);
    return at(phase === "preparing" ? "setting_up" : "working", since);
  }
  const ask = flowAsking(input.flow);
  if (ask) return at("needs", time(ask.at), flowNeeds(ask));
  const back = input.waiting?.back;
  if (back) return at("needs", time(back.at), "back");
  if (wokeUnseen(input)) return at("woke", time(input.wokeAt));
  const finished = finishedTime(input);
  if (
    parked({ status: phase, waiting: input.waiting }) ||
    (input.childrenActive ?? 0) > 0
  ) {
    return at("waiting", finished);
  }
  const fresh = !run?.imported && finished > time(input.seenAt);
  if (phase === "done") return at(fresh ? "done" : "seen", finished);
  if (phase === "failed") return at(fresh ? "failed" : "seen", finished);
  if (phase === "stopped") return at("stopped", finished);
  return at("seen", finished);
}

function shelfOf(input: TaskViewInput, state: TaskViewState, now: number) {
  if (isSnoozed(input, now)) return "snoozed";
  if (time(input.archivedAt) > 0) return "settled";
  if (quiet.has(state) && now - returnedAt(input) > settleAfter) {
    return "settled";
  }
  if (input.pinned) return "pinned";
  if (state === "working" || state === "setting_up" || state === "waiting") {
    return "working";
  }
  return "inbox";
}

export function taskView(input: TaskViewInput, now: number): TaskView {
  const state = stateOf(input);
  return { ...state, shelf: shelfOf(input, state.state, now) };
}

export const needsLabels: Record<NeedsKind, string> = {
  approval: "Approval",
  question: "Question",
  merge: "Merge",
  repos: "Pick a repo",
  plan: "Plan",
  stuck: "Stuck",
  budget: "Budget",
  back: "Back",
};

const stateLabels: Record<Exclude<TaskViewState, "needs">, string | null> = {
  working: "Working",
  setting_up: "Setting up",
  waiting: "Waiting",
  woke: "Woke",
  done: "Done",
  failed: "Failed",
  stopped: "Stopped",
  seen: null,
};

export function taskViewLabel(view: Pick<TaskView, "state" | "needs">) {
  if (view.state === "needs") return needsLabels[view.needs ?? "approval"];
  return stateLabels[view.state];
}

export function needsYou(view: Pick<TaskView, "state">) {
  return view.state === "needs" || view.state === "woke";
}
