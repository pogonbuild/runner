import {
  type ClaudeUsage,
  type ClaudeUsageWindow,
  type GetClaudeUsage,
  maxUsageWindows,
  type RunnerMessage,
  sessionMinutes,
  weekMinutes,
} from "@pogon/protocol";
import { Effect, Option, Queue, Schema } from "effect";
import type { ChildProcessSpawner } from "effect/process";
import {
  askClaude,
  type ControlOptions,
  type ControlReply,
  controlArgs,
  controlEnv,
  controlReply,
  controlRequest,
} from "./claude-control";

export type UsageResult =
  | { readonly usage: ClaudeUsage }
  | { readonly error: string };

export const usageMessages = {
  malformed: "Claude Code sent usage Pogon couldn't read.",
  unloaded:
    "Claude Code couldn't load your plan limits. Try again in a minute.",
  outdated: "Update Claude Code to see your usage.",
  failed: "Claude Code couldn't read your usage.",
  missing:
    "Pogon couldn't start Claude Code. Install it and sign in, then try again.",
  silent: "Claude Code stopped before it reported your usage.",
  slow: "Claude Code didn't report your usage in time.",
} as const;

export const usageArgs = controlArgs;

export const usageEnv = controlEnv;

export function usageRequest(requestId: string) {
  return controlRequest(requestId, {
    subtype: "get_usage",
    skip_behaviors: true,
  });
}

const UsageBody = Schema.Struct({
  subscription_type: Schema.optional(Schema.NullOr(Schema.String)),
  rate_limits_available: Schema.Boolean,
  rate_limits: Schema.optional(
    Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)),
  ),
});
const decodeBody = Schema.decodeUnknownOption(UsageBody);

const Reset = Schema.optional(Schema.NullOr(Schema.String));

const WindowWire = Schema.Struct({
  utilization: Schema.NullOr(Schema.Finite),
  resets_at: Reset,
});
const decodeWindow = Schema.decodeUnknownOption(WindowWire);

const ScopedWire = Schema.Struct({
  display_name: Schema.String,
  utilization: Schema.NullOr(Schema.Finite),
  resets_at: Reset,
});
const decodeScoped = Schema.decodeUnknownOption(Schema.Array(Schema.Unknown));
const decodeScopedEntry = Schema.decodeUnknownOption(ScopedWire);

const Amount = Schema.optional(Schema.NullOr(Schema.Finite));
const ExtraWire = Schema.Struct({
  is_enabled: Schema.Boolean,
  monthly_limit: Amount,
  used_credits: Amount,
  utilization: Amount,
});
const decodeExtra = Schema.decodeUnknownOption(ExtraWire);

const scopedKeys: Readonly<Record<string, string>> = {
  seven_day_opus: "Opus",
  seven_day_sonnet: "Sonnet",
};

function clampPercent(value: number) {
  return Math.min(100, Math.max(0, Math.round(value * 10) / 10));
}

function resetTime(value: string | null | undefined) {
  if (!value) return undefined;
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : undefined;
}

function token(name: string) {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

function cleanName(name: string) {
  return name.replace(/\s+/g, " ").trim().slice(0, 64);
}

function window(
  id: string,
  label: string,
  used: number,
  resetsAt: number | undefined,
  minutes?: number,
): ClaudeUsageWindow {
  return {
    id,
    label,
    usedPercent: clampPercent(used),
    ...(resetsAt !== undefined ? { resetsAt } : {}),
    ...(minutes !== undefined ? { minutes } : {}),
  };
}

function read(limits: Readonly<Record<string, unknown>>, key: string) {
  return Option.flatMap(decodeWindow(limits[key]), (wire) =>
    wire.utilization === null
      ? Option.none()
      : Option.some({
          used: wire.utilization,
          resetsAt: resetTime(wire.resets_at),
        }),
  );
}

function extraPercent(limits: Readonly<Record<string, unknown>>) {
  return Option.flatMap(decodeExtra(limits.extra_usage), (extra) => {
    if (!extra.is_enabled) return Option.none();
    const { monthly_limit: limit, used_credits: used } = extra;
    if (
      typeof limit === "number" &&
      typeof used === "number" &&
      limit > 0 &&
      used >= 0
    ) {
      return Option.some((used / limit) * 100);
    }
    return typeof extra.utilization === "number"
      ? Option.some(extra.utilization)
      : Option.none();
  });
}

export function usageWindows(
  limits: Readonly<Record<string, unknown>>,
): ClaudeUsageWindow[] {
  const windows: ClaudeUsageWindow[] = [];
  const session = read(limits, "five_hour");
  const weekly = read(limits, "seven_day");
  if (Option.isSome(session)) {
    windows.push(
      window(
        "session",
        "Session",
        session.value.used,
        session.value.resetsAt,
        sessionMinutes,
      ),
    );
  }
  if (Option.isSome(weekly)) {
    windows.push(
      window(
        "weekly",
        "Weekly",
        weekly.value.used,
        weekly.value.resetsAt,
        weekMinutes,
      ),
    );
  }
  const scoped = new Set<string>();
  const addScoped = (
    name: string,
    used: number,
    resetsAt: number | undefined,
  ) => {
    const label = cleanName(name);
    const id = token(label);
    if (!id || scoped.has(id)) return;
    scoped.add(id);
    windows.push(
      window(`weekly-${id}`, `Weekly ${label}`, used, resetsAt, weekMinutes),
    );
  };
  for (const [key, name] of Object.entries(scopedKeys)) {
    const found = read(limits, key);
    if (Option.isSome(found)) {
      addScoped(name, found.value.used, found.value.resetsAt);
    }
  }
  for (const entry of Option.getOrElse(
    decodeScoped(limits.model_scoped),
    (): ReadonlyArray<unknown> => [],
  )) {
    const decoded = decodeScopedEntry(entry);
    if (Option.isNone(decoded) || decoded.value.utilization === null) continue;
    addScoped(
      decoded.value.display_name,
      decoded.value.utilization,
      resetTime(decoded.value.resets_at),
    );
  }
  const extra = extraPercent(limits);
  if (Option.isSome(extra)) {
    windows.push(window("extra", "Extra usage", extra.value, undefined));
  }
  return windows.slice(0, maxUsageWindows);
}

function planOf(value: string | null | undefined) {
  const plan = value?.trim().slice(0, 40);
  return plan ? { plan } : {};
}

export function usageFromResponse(body: unknown): UsageResult {
  const decoded = decodeBody(body);
  if (Option.isNone(decoded)) return { error: usageMessages.malformed };
  const value = decoded.value;
  if (!value.rate_limits_available) {
    return {
      usage: {
        available: false,
        ...planOf(value.subscription_type),
        windows: [],
      },
    };
  }
  if (!value.rate_limits) return { error: usageMessages.unloaded };
  return {
    usage: {
      available: true,
      ...planOf(value.subscription_type),
      windows: usageWindows(value.rate_limits),
    },
  };
}

function usageFromReply(reply: ControlReply): UsageResult {
  if (reply.ok) return usageFromResponse(reply.body);
  return {
    error: /unsupported|unknown|not supported/i.test(reply.error)
      ? usageMessages.outdated
      : usageMessages.failed,
  };
}

export function usageFromLine(
  line: string,
  requestId: string,
): Option.Option<UsageResult> {
  return Option.map(controlReply(line, requestId), usageFromReply);
}

export type ProbeOptions = ControlOptions;

export const probeUsage = (options: ProbeOptions = {}) =>
  askClaude({ subtype: "get_usage", skip_behaviors: true }, options).pipe(
    Effect.map((outcome): UsageResult => {
      switch (outcome.kind) {
        case "reply":
          return usageFromReply(outcome.reply);
        case "silent":
          return { error: usageMessages.silent };
        case "missing":
          return { error: usageMessages.missing };
        case "slow":
          return { error: usageMessages.slow };
      }
    }),
  );

export const makeClaudeUsage = Effect.fnUntraced(function* (options: {
  readonly outbox: Queue.Queue<RunnerMessage>;
  readonly probe?: ProbeOptions;
}) {
  const services =
    yield* Effect.context<ChildProcessSpawner.ChildProcessSpawner>();
  const cached = yield* Effect.cachedWithTTL(
    probeUsage(options.probe).pipe(Effect.provideContext(services)),
    "5 seconds",
  );
  const handle = (message: GetClaudeUsage) =>
    Effect.forkDetach(
      cached.pipe(
        Effect.flatMap((result) =>
          Queue.offer(options.outbox, {
            _tag: "ClaudeUsageRead",
            requestId: message.requestId,
            ...result,
          }),
        ),
      ),
    ).pipe(Effect.asVoid);
  return { handle };
});
