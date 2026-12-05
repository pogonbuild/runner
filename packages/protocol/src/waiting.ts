import { Schema } from "effect";
import { isFinishedStatus } from "./task-status";

export const waitingOnFeature = "waiting-on";
export const waitingOnToolName = "mcp__pogon__waiting_on";
export const maxWaitingLine = 200;
export const maxWaitConditions = 8;
export const maxWaitReasons = 6;
export const maxWaitAhead = 366 * 24 * 60 * 60_000;

export const PullWaitUntil = Schema.Literals(["merged", "review", "comment"]);
export type PullWaitUntil = typeof PullWaitUntil.Type;

export const WaitIssueSource = Schema.Literals(["github", "linear"]);
export type WaitIssueSource = typeof WaitIssueSource.Type;

export const PullWait = Schema.Struct({
  kind: Schema.Literal("pull"),
  id: Schema.String,
  repo: Schema.String,
  number: Schema.Int,
  until: PullWaitUntil,
  base: Schema.optional(Schema.String),
});
export type PullWait = typeof PullWait.Type;

export const IssueWait = Schema.Struct({
  kind: Schema.Literal("issue"),
  id: Schema.String,
  source: WaitIssueSource,
  issue: Schema.String,
});
export type IssueWait = typeof IssueWait.Type;

export const TimeWait = Schema.Struct({
  kind: Schema.Literal("time"),
  id: Schema.String,
  at: Schema.Number,
});
export type TimeWait = typeof TimeWait.Type;

export const WaitCondition = Schema.Union([PullWait, IssueWait, TimeWait]);
export type WaitCondition = typeof WaitCondition.Type;

export const WaitBack = Schema.Struct({
  at: Schema.Number,
  reasons: Schema.Array(Schema.String),
});
export type WaitBack = typeof WaitBack.Type;

export const TaskWaiting = Schema.Struct({
  line: Schema.String,
  conditions: Schema.Array(WaitCondition),
  since: Schema.Number,
  remindAt: Schema.optional(Schema.Number),
  back: Schema.optional(WaitBack),
  by: Schema.optional(Schema.String),
  resume: Schema.optional(Schema.Boolean),
});
export type TaskWaiting = typeof TaskWaiting.Type;

export const TaskWaitingOn = Schema.TaggedStruct("TaskWaitingOn", {
  taskId: Schema.String,
  line: Schema.NullOr(Schema.String),
  conditions: Schema.optional(Schema.Array(WaitCondition)),
  remindAt: Schema.optional(Schema.Number),
});
export type TaskWaitingOn = typeof TaskWaitingOn.Type;

export type WaitInput = {
  readonly line: string;
  readonly conditions: ReadonlyArray<WaitCondition>;
  readonly remindAt?: number;
};

export type WaitRead =
  | { readonly ok: true; readonly value: WaitInput | null }
  | { readonly ok: false; readonly message: string };

const repoPattern = /^[\w.-]{1,100}\/[\w.-]{1,100}$/;
const basePattern = /^(?!.*\.\.)(?!\/)[\w./-]{1,255}$/;
const githubIssuePattern = /^([\w.-]{1,100}\/[\w.-]{1,100})#(\d{1,9})$/;
const linearIssuePattern = /^[A-Za-z][A-Za-z0-9]{0,9}-\d{1,9}$/;
const idPattern = /^[\w-]{1,40}$/;

const fail = (message: string): WaitRead => ({ ok: false, message });

export function waitingLine(value: unknown) {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim();
}

export function shortPull(repo: string, number: number) {
  return `${repo.slice(repo.indexOf("/") + 1)}#${number}`;
}

export function shortIssue(condition: IssueWait) {
  if (condition.source === "linear") return condition.issue;
  const match = githubIssuePattern.exec(condition.issue);
  return match?.[1] && match[2]
    ? shortPull(match[1], Number(match[2]))
    : condition.issue;
}

export function issueSource(issue: string): WaitIssueSource | null {
  if (githubIssuePattern.test(issue)) return "github";
  if (linearIssuePattern.test(issue)) return "linear";
  return null;
}

function readTime(value: unknown, now: number, label: string) {
  const at =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim()
        ? Date.parse(value.trim())
        : Number.NaN;
  if (!Number.isFinite(at)) {
    return {
      ok: false as const,
      message: `${label} isn't a time Pogon can read. Use an ISO 8601 time like 2026-11-23T03:10:00Z.`,
    };
  }
  if (at <= now)
    return { ok: false as const, message: `${label} has already passed.` };
  if (at > now + maxWaitAhead) {
    return {
      ok: false as const,
      message: `${label} is more than a year away.`,
    };
  }
  return { ok: true as const, at: Math.round(at) };
}

function conditionKey(condition: WaitCondition) {
  switch (condition.kind) {
    case "pull":
      return `pull:${condition.repo.toLowerCase()}#${condition.number}:${condition.until}:${condition.base?.toLowerCase() ?? ""}`;
    case "issue":
      return `issue:${condition.source}:${condition.issue.toLowerCase()}`;
    case "time":
      return `time:${condition.at}`;
  }
}

function readPull(
  value: unknown,
  id: string,
): WaitCondition | { error: string } {
  if (!value || typeof value !== "object") {
    return { error: "Each pull request needs a repo and a number." };
  }
  const entry = value as Record<string, unknown>;
  const repo = typeof entry.repo === "string" ? entry.repo.trim() : "";
  const number =
    typeof entry.number === "string" ? Number(entry.number) : entry.number;
  if (!repoPattern.test(repo)) {
    return { error: "Give each pull request's repo as owner/name." };
  }
  if (typeof number !== "number" || !Number.isInteger(number) || number < 1) {
    return { error: `Give the pull request in ${repo} a number.` };
  }
  const until = entry.until ?? "merged";
  if (until !== "merged" && until !== "review" && until !== "comment") {
    return { error: "until is one of merged, review or comment." };
  }
  const base = typeof entry.base === "string" ? entry.base.trim() : "";
  if (base && (until !== "merged" || !basePattern.test(base))) {
    return {
      error:
        until === "merged"
          ? `${base} isn't a branch name.`
          : "base only goes with until merged.",
    };
  }
  return {
    kind: "pull",
    id,
    repo,
    number,
    until,
    ...(base ? { base } : {}),
  };
}

function readIssue(
  value: unknown,
  id: string,
): WaitCondition | { error: string } {
  const raw =
    typeof value === "string"
      ? value
      : value && typeof value === "object"
        ? (value as Record<string, unknown>).issue
        : undefined;
  const issue = typeof raw === "string" ? raw.trim() : "";
  const source = issueSource(issue);
  if (!source) {
    return {
      error: `${issue || "That issue"} isn't an issue Pogon can watch. Use owner/name#12 for GitHub or ENG-12 for Linear.`,
    };
  }
  return {
    kind: "issue",
    id,
    source,
    issue: source === "linear" ? issue.toUpperCase() : issue,
  };
}

function keepId(value: unknown, makeId: () => string) {
  if (value && typeof value === "object") {
    const id = (value as Record<string, unknown>).id;
    if (typeof id === "string" && idPattern.test(id)) return id;
  }
  return makeId();
}

function finish(
  line: string,
  conditions: ReadonlyArray<WaitCondition>,
  remindAt: number | undefined,
): WaitRead {
  if (!line) return fail("Say in one short sentence what is still open.");
  if (line.length > maxWaitingLine) {
    return fail(`Keep the line under ${maxWaitingLine} characters.`);
  }
  if (conditions.length > maxWaitConditions) {
    return fail(`Pogon watches up to ${maxWaitConditions} things per task.`);
  }
  const seen = new Set<string>();
  const unique = conditions.filter((condition) => {
    const key = conditionKey(condition);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return {
    ok: true,
    value: {
      line,
      conditions: unique,
      ...(remindAt !== undefined ? { remindAt } : {}),
    },
  };
}

export function readWaitingTool(
  input: Record<string, unknown>,
  now: number,
  makeId: () => string,
): WaitRead {
  if (input.clear === true) return { ok: true, value: null };
  const conditions: WaitCondition[] = [];
  const pulls = input.pull_requests ?? [];
  const issues = input.issues ?? [];
  if (!Array.isArray(pulls)) return fail("pull_requests is a list.");
  if (!Array.isArray(issues)) return fail("issues is a list.");
  for (const entry of pulls) {
    const read = readPull(entry, makeId());
    if ("error" in read) return fail(read.error);
    conditions.push(read);
  }
  for (const entry of issues) {
    const read = readIssue(entry, makeId());
    if ("error" in read) return fail(read.error);
    conditions.push(read);
  }
  if (input.check_at !== undefined && input.check_at !== null) {
    const read = readTime(input.check_at, now, "check_at");
    if (!read.ok) return fail(read.message);
    conditions.push({ kind: "time", id: makeId(), at: read.at });
  }
  let remindAt: number | undefined;
  if (input.remind_at !== undefined && input.remind_at !== null) {
    const read = readTime(input.remind_at, now, "remind_at");
    if (!read.ok) return fail(read.message);
    remindAt = read.at;
  }
  return finish(waitingLine(input.line), conditions, remindAt);
}

export function readWaitingEdit(
  input: unknown,
  now: number,
  makeId: () => string,
): WaitRead {
  if (!input || typeof input !== "object") return fail("Bad request.");
  const body = input as Record<string, unknown>;
  if (body.line === null) return { ok: true, value: null };
  const list = body.conditions ?? [];
  if (!Array.isArray(list)) return fail("conditions is a list.");
  const conditions: WaitCondition[] = [];
  for (const entry of list) {
    const kind =
      entry && typeof entry === "object"
        ? (entry as Record<string, unknown>).kind
        : undefined;
    const id = keepId(entry, makeId);
    if (kind === "pull") {
      const read = readPull(entry, id);
      if ("error" in read) return fail(read.error);
      conditions.push(read);
    } else if (kind === "issue") {
      const read = readIssue(entry, id);
      if ("error" in read) return fail(read.error);
      conditions.push(read);
    } else if (kind === "time") {
      const read = readTime(
        (entry as Record<string, unknown>).at,
        now,
        "The time",
      );
      if (!read.ok) return fail(read.message);
      conditions.push({ kind: "time", id, at: read.at });
    } else {
      return fail("Pogon can't watch that.");
    }
  }
  let remindAt: number | undefined;
  if (body.remindAt !== undefined && body.remindAt !== null) {
    const read = readTime(body.remindAt, now, "The reminder");
    if (!read.ok) return fail(read.message);
    remindAt = read.at;
  }
  return finish(waitingLine(body.line), conditions, remindAt);
}

export function pullUntilText(condition: PullWait) {
  const ref = shortPull(condition.repo, condition.number);
  switch (condition.until) {
    case "merged":
      return condition.base
        ? `${ref} to merge into ${condition.base}`
        : `${ref} to merge`;
    case "review":
      return `a review on ${ref}`;
    case "comment":
      return `a comment on ${ref}`;
  }
}

export function utcTime(at: number) {
  const date = new Date(at);
  const day = date.toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
  const time = date.toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  });
  return `${day}, ${time} UTC`;
}

export function waitConditionText(condition: WaitCondition) {
  switch (condition.kind) {
    case "pull":
      return pullUntilText(condition);
    case "issue":
      return `a reply on ${shortIssue(condition)}`;
    case "time":
      return `checking back at ${utcTime(condition.at)}`;
  }
}

export function listWords(items: ReadonlyArray<string>) {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

export function waitingSummary(waiting: {
  readonly line: string;
  readonly conditions: ReadonlyArray<WaitCondition>;
  readonly remindAt?: number | undefined;
}) {
  const watched = waiting.conditions.map(waitConditionText);
  const parts = [`"${waiting.line}".`];
  if (watched.length > 0) parts.push(`Pogon watches ${listWords(watched)}.`);
  if (waiting.remindAt !== undefined) {
    parts.push(`A reminder is set for ${utcTime(waiting.remindAt)}.`);
  }
  return parts.join(" ");
}

export function waitDueAt(waiting: {
  readonly conditions: ReadonlyArray<WaitCondition>;
  readonly remindAt?: number | undefined;
}) {
  const times = waiting.conditions.flatMap((condition) =>
    condition.kind === "time" ? [condition.at] : [],
  );
  if (waiting.remindAt !== undefined) times.push(waiting.remindAt);
  return times.length > 0 ? Math.min(...times) : null;
}

export function parked(task: {
  readonly status: string;
  readonly waiting?: TaskWaiting | null | undefined;
}) {
  return (
    Boolean(task.waiting) &&
    !task.waiting?.back &&
    isFinishedStatus(task.status)
  );
}
