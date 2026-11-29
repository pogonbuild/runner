import { Schema } from "effect";
import type { ScheduleRule } from "./schedule";

const triggerFields = {
  id: Schema.String,
  enabled: Schema.Boolean,
  owner: Schema.String,
  createdAt: Schema.Number,
};

export const FlowTrigger = Schema.Union([
  Schema.Struct({
    ...triggerFields,
    kind: Schema.Literal("linear_status"),
    state: Schema.String,
    teams: Schema.Array(Schema.String),
  }),
  Schema.Struct({
    ...triggerFields,
    kind: Schema.Literal("label"),
    source: Schema.Literals(["github", "linear"]),
    label: Schema.String,
    repos: Schema.Array(Schema.String),
    teams: Schema.Array(Schema.String),
    push: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    ...triggerFields,
    kind: Schema.Literal("pull_request"),
    by: Schema.Literal("teammate"),
    repos: Schema.Array(Schema.String),
    push: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    ...triggerFields,
    kind: Schema.Literal("schedule"),
    scheduleId: Schema.String,
  }),
  Schema.Struct({
    ...triggerFields,
    kind: Schema.Literal("merge"),
    into: Schema.Literal("work_branch"),
    repos: Schema.Array(Schema.String),
    prompt: Schema.String,
  }),
]);
export type FlowTrigger = typeof FlowTrigger.Type;
export type TriggerKind = FlowTrigger["kind"];

export const triggerKinds: ReadonlyArray<TriggerKind> = [
  "linear_status",
  "label",
  "pull_request",
  "schedule",
  "merge",
];

export const triggerLabels: Record<TriggerKind, string> = {
  linear_status: "Linear status",
  label: "Label",
  pull_request: "Teammate's pull request",
  schedule: "Schedule",
  merge: "Merge into the work branch",
};

export const maxTriggers = 10;
export const maxTriggerRepos = 20;
export const maxTriggerPrompt = 4_000;
export const maxTriggerName = 80;
export const triggerHourlyLimit = 10;

const repoName = /^[\w.-]+\/[\w.-]+$/;

export type TriggerDraft =
  | {
      readonly kind: "linear_status";
      readonly state: string;
      readonly teams: ReadonlyArray<string>;
    }
  | {
      readonly kind: "label";
      readonly source: "github" | "linear";
      readonly label: string;
      readonly repos: ReadonlyArray<string>;
      readonly teams: ReadonlyArray<string>;
      readonly push: boolean;
    }
  | {
      readonly kind: "pull_request";
      readonly repos: ReadonlyArray<string>;
      readonly push: boolean;
    }
  | {
      readonly kind: "merge";
      readonly repos: ReadonlyArray<string>;
      readonly prompt: string;
    };

export type TriggerRead =
  | { readonly ok: true; readonly draft: TriggerDraft }
  | { readonly ok: false; readonly message: string };

function line(value: unknown, max: number) {
  if (typeof value !== "string") return "";
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > max ? "" : text;
}

function list(
  value: unknown,
  check: (entry: string) => boolean,
  max: number,
): string[] | null {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return null;
  const entries = value.filter(
    (entry): entry is string => typeof entry === "string",
  );
  if (entries.length !== value.length || !entries.every(check)) return null;
  return [...new Set(entries.map((entry) => entry.trim()))].slice(0, max);
}

function teamId(value: string) {
  return /^[\w-]{1,64}$/.test(value);
}

export function readTriggerDraft(body: unknown): TriggerRead {
  if (!body || typeof body !== "object") {
    return { ok: false, message: "Bad request." };
  }
  const input = body as Record<string, unknown>;
  const repos = list(
    input.repos,
    (repo) => repoName.test(repo),
    maxTriggerRepos,
  );
  if (repos === null) {
    return { ok: false, message: "Pick repos as owner/name." };
  }
  const teams = list(input.teams, teamId, 50);
  if (teams === null) return { ok: false, message: "Pick Linear teams." };
  switch (input.kind) {
    case "linear_status": {
      const state = line(input.state, 60);
      if (!state) {
        return { ok: false, message: "Name the Linear status, like Ready." };
      }
      return { ok: true, draft: { kind: "linear_status", state, teams } };
    }
    case "label": {
      const source = input.source;
      if (source !== "github" && source !== "linear") {
        return { ok: false, message: "Pick GitHub or Linear labels." };
      }
      const label = line(input.label, 60);
      if (!label) return { ok: false, message: "Name the label, like agent." };
      return {
        ok: true,
        draft: {
          kind: "label",
          source,
          label,
          repos: source === "github" ? repos : [],
          teams: source === "linear" ? teams : [],
          push: source === "github" && input.push === true,
        },
      };
    }
    case "pull_request": {
      if (repos.length === 0) {
        return { ok: false, message: "Pick the repos to watch." };
      }
      return {
        ok: true,
        draft: { kind: "pull_request", repos, push: input.push === true },
      };
    }
    case "merge": {
      if (repos.length === 0) {
        return { ok: false, message: "Pick the repos to watch." };
      }
      const prompt =
        typeof input.prompt === "string" ? input.prompt.trim() : "";
      if (!prompt || prompt.length > maxTriggerPrompt) {
        return {
          ok: false,
          message: `Say what to do after each merge, up to ${maxTriggerPrompt} characters.`,
        };
      }
      return { ok: true, draft: { kind: "merge", repos, prompt } };
    }
    default:
      return {
        ok: false,
        message:
          "Pick a Linear status, a label, a teammate's pull request or a merge.",
      };
  }
}

export function triggerFromDraft(
  draft: TriggerDraft,
  base: {
    readonly id: string;
    readonly owner: string;
    readonly createdAt: number;
    readonly enabled?: boolean;
  },
): FlowTrigger {
  const fields = {
    id: base.id,
    enabled: base.enabled ?? true,
    owner: base.owner,
    createdAt: base.createdAt,
  };
  switch (draft.kind) {
    case "linear_status":
      return {
        ...fields,
        kind: "linear_status",
        state: draft.state,
        teams: [...draft.teams],
      };
    case "label":
      return {
        ...fields,
        kind: "label",
        source: draft.source,
        label: draft.label,
        repos: [...draft.repos],
        teams: [...draft.teams],
        ...(draft.push ? { push: true } : {}),
      };
    case "pull_request":
      return {
        ...fields,
        kind: "pull_request",
        by: "teammate",
        repos: [...draft.repos],
        ...(draft.push ? { push: true } : {}),
      };
    case "merge":
      return {
        ...fields,
        kind: "merge",
        into: "work_branch",
        repos: [...draft.repos],
        prompt: draft.prompt,
      };
  }
}

function names(values: ReadonlyArray<string>) {
  if (values.length <= 1) return values.join("");
  return `${values.slice(0, -1).join(", ")} and ${values.at(-1)}`;
}

export function triggerText(
  trigger: FlowTrigger,
  teamName: (id: string) => string = (id) => id,
) {
  const where = (repos: ReadonlyArray<string>) =>
    repos.length > 0 ? ` in ${names(repos)}` : " in any repo";
  const teams = (ids: ReadonlyArray<string>) =>
    ids.length > 0 ? ` in ${names(ids.map(teamName))}` : "";
  switch (trigger.kind) {
    case "linear_status":
      return `A Linear issue moves to ${trigger.state}${teams(trigger.teams)}`;
    case "label":
      return trigger.source === "github"
        ? `The ${trigger.label} label is added to a GitHub issue or pull request${where(trigger.repos)}`
        : `The ${trigger.label} label is added to a Linear issue${teams(trigger.teams)}`;
    case "pull_request":
      return `A teammate opens a pull request${where(trigger.repos)}`;
    case "schedule":
      return "On a schedule";
    case "merge":
      return `A pull request merges into the work branch${where(trigger.repos)}`;
  }
}

export function triggerRepoMatch(repos: ReadonlyArray<string>, repo: string) {
  const wanted = repo.toLowerCase();
  return (
    repos.length === 0 || repos.some((entry) => entry.toLowerCase() === wanted)
  );
}

export type TriggerFiring = {
  readonly at: number;
  readonly item: string;
  readonly task: {
    readonly id: string;
    readonly identifier: string;
    readonly title: string;
  } | null;
};

export type TriggerSchedule = {
  readonly id: string;
  readonly name: string;
  readonly prompt: string;
  readonly rule: ScheduleRule;
  readonly ruleText: string;
  readonly timeZone: string;
  readonly repos: ReadonlyArray<string>;
  readonly paused: boolean;
  readonly nextRunAt: number | null;
};

export type TriggerView = FlowTrigger & {
  readonly ownerName: string | null;
  readonly mine: boolean;
  readonly last: TriggerFiring | null;
  readonly schedule?: TriggerSchedule;
};
