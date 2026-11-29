import { Schema } from "effect";

export const schedulesFeature = "schedules";
export const scheduledPrefix = "Scheduled: ";
export const scheduleToolName = "mcp__pogon__schedule";
export const minScheduleGap = 60 * 60_000;
export const maxScheduleName = 80;
export const maxSchedulePrompt = 4_000;
export const maxSchedules = 50;

export const ScheduleRule = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("hourly"), minute: Schema.Int }),
  Schema.Struct({ kind: Schema.Literal("daily"), time: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("weekdays"), time: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("weekly"),
    day: Schema.Int,
    time: Schema.String,
  }),
  Schema.Struct({ kind: Schema.Literal("cron"), pattern: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("days"),
    days: Schema.Array(Schema.Int),
    time: Schema.String,
  }),
  Schema.Struct({ kind: Schema.Literal("once"), at: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("interval"),
    hours: Schema.Int,
    minute: Schema.Int,
  }),
]);
export type ScheduleRule = typeof ScheduleRule.Type;

export const ScheduleResult = Schema.Literals([
  "ran",
  "waited",
  "busy",
  "offline",
  "failed",
]);
export type ScheduleResult = typeof ScheduleResult.Type;

export const OfflinePolicy = Schema.Literals(["wait", "skip"]);
export type OfflinePolicy = typeof OfflinePolicy.Type;

export const ScheduleAction = Schema.Literals([
  "create",
  "list",
  "remove",
  "pause",
  "resume",
]);
export type ScheduleAction = typeof ScheduleAction.Type;

export const ScheduleRequest = Schema.TaggedStruct("ScheduleRequest", {
  taskId: Schema.String,
  requestId: Schema.String,
  action: ScheduleAction,
  id: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  prompt: Schema.optional(Schema.String),
  rule: Schema.optional(ScheduleRule),
  timeZone: Schema.optional(Schema.String),
  runnerZone: Schema.optional(Schema.String),
  newTask: Schema.optional(Schema.Boolean),
  offline: Schema.optional(OfflinePolicy),
});
export type ScheduleRequest = typeof ScheduleRequest.Type;

export const ScheduleReply = Schema.TaggedStruct("ScheduleReply", {
  taskId: Schema.String,
  requestId: Schema.String,
  ok: Schema.Boolean,
  text: Schema.String,
});
export type ScheduleReply = typeof ScheduleReply.Type;

export const weekdayNames = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

export const weekdayShort = [
  "Sun",
  "Mon",
  "Tue",
  "Wed",
  "Thu",
  "Fri",
  "Sat",
] as const;

export const maxIntervalHours = 24;

const timePattern = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const momentPattern = /^(\d{4})-(\d{2})-(\d{2})[T ]([01]?\d|2[0-3]):([0-5]\d)$/;

export type RuleRead =
  | { readonly ok: true; readonly rule: ScheduleRule }
  | { readonly ok: false; readonly message: string };

export function readTime(value: unknown) {
  if (typeof value !== "string") return null;
  const match = timePattern.exec(value.trim());
  if (!match) return null;
  return `${match[1]!.padStart(2, "0")}:${match[2]}`;
}

export function readMoment(value: unknown) {
  if (typeof value !== "string") return null;
  const match = momentPattern.exec(value.trim());
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
  ];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return `${match[1]}-${match[2]}-${match[3]}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

export function momentWall(at: string): WallTime | null {
  const read = readMoment(at);
  if (!read) return null;
  const [date = "", time = ""] = read.split("T");
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = time.split(":").map(Number);
  return {
    year: year ?? 1970,
    month: month ?? 1,
    day: day ?? 1,
    hour: hour ?? 0,
    minute: minute ?? 0,
  };
}

export function timeRule(time: string, days: ReadonlyArray<number>) {
  const set = [...new Set(days.map((day) => (day === 7 ? 0 : day)))]
    .filter((day) => Number.isInteger(day) && day >= 0 && day <= 6)
    .sort((a, b) => a - b);
  if (set.length === 0 || set.length === 7) {
    return { kind: "daily", time } as const;
  }
  if (set.join(",") === "1,2,3,4,5") return { kind: "weekdays", time } as const;
  if (set.length === 1) return { kind: "weekly", day: set[0]!, time } as const;
  return { kind: "days", days: set, time } as const;
}

export function intervalRule(hours: number, minute: number) {
  return hours === 1
    ? ({ kind: "hourly", minute } as const)
    : ({ kind: "interval", hours, minute } as const);
}

export function ruleDays(rule: ScheduleRule): number[] | null {
  switch (rule.kind) {
    case "daily":
      return [0, 1, 2, 3, 4, 5, 6];
    case "weekdays":
      return [1, 2, 3, 4, 5];
    case "weekly":
      return [rule.day];
    case "days":
      return [...rule.days];
    default:
      return null;
  }
}

export function readWeekday(value: unknown) {
  if (typeof value === "number" && Number.isInteger(value)) {
    return value >= 0 && value <= 6 ? value : value === 7 ? 0 : null;
  }
  if (typeof value !== "string") return null;
  const word = value.trim().toLowerCase();
  const index = weekdayNames.findIndex(
    (name) =>
      name.toLowerCase() === word || name.slice(0, 3).toLowerCase() === word,
  );
  return index === -1 ? null : index;
}

type CronField = {
  readonly any: boolean;
  readonly values: ReadonlySet<number>;
};

export type Cron = {
  readonly minute: number;
  readonly hours: ReadonlyArray<number>;
  readonly days: CronField;
  readonly months: CronField;
  readonly weekdays: CronField;
};

function cronField(text: string, min: number, max: number): CronField | null {
  if (text === "*") return { any: true, values: new Set() };
  const values = new Set<number>();
  for (const part of text.split(",")) {
    const match = /^(\*|\d{1,2})(?:-(\d{1,2}))?(?:\/(\d{1,2}))?$/.exec(part);
    if (!match) return null;
    const step = match[3] ? Number(match[3]) : 1;
    if (step < 1) return null;
    const start = match[1] === "*" ? min : Number(match[1]);
    const end =
      match[1] === "*"
        ? max
        : match[2]
          ? Number(match[2])
          : match[3]
            ? max
            : start;
    if (start < min || end > max || start > end) return null;
    for (let value = start; value <= end; value += step) values.add(value);
  }
  return { any: false, values };
}

export function parseCron(pattern: string): Cron | string {
  const fields = pattern.trim().split(/\s+/);
  if (fields.length !== 5) {
    return "Write a pattern with five fields: minute, hour, day of month, month and day of week, like 0 9 * * 1-5.";
  }
  const [minute, hour, day, month, weekday] = fields as [
    string,
    string,
    string,
    string,
    string,
  ];
  if (!/^\d{1,2}$/.test(minute) || Number(minute) > 59) {
    return "Pick one minute, like 0, so runs are at least an hour apart.";
  }
  const hours = cronField(hour, 0, 23);
  const days = cronField(day, 1, 31);
  const months = cronField(month, 1, 12);
  const weekdays = cronField(weekday, 0, 7);
  if (!hours || !days || !months || !weekdays) {
    return "Pogon can't read that pattern. Use numbers, *, ranges like 1-5, lists like 1,3 and steps like */2.";
  }
  const sunday = new Set(
    [...weekdays.values].map((value) => (value === 7 ? 0 : value)),
  );
  return {
    minute: Number(minute),
    hours: hours.any
      ? Array.from({ length: 24 }, (_, index) => index)
      : [...hours.values].sort((a, b) => a - b),
    days,
    months,
    weekdays: weekdays.any ? weekdays : { any: false, values: sunday },
  };
}

export function readRule(value: unknown): RuleRead {
  if (!value || typeof value !== "object") {
    return { ok: false, message: "Say when it runs." };
  }
  const input = value as Record<string, unknown>;
  switch (input.kind) {
    case "hourly": {
      const minute = input.minute ?? 0;
      if (
        typeof minute !== "number" ||
        !Number.isInteger(minute) ||
        minute < 0 ||
        minute > 59
      ) {
        return { ok: false, message: "Pick a minute from 0 to 59." };
      }
      return { ok: true, rule: { kind: "hourly", minute } };
    }
    case "daily":
    case "weekdays": {
      const time = readTime(input.time);
      if (!time) return { ok: false, message: "Pick a time like 09:00." };
      return { ok: true, rule: { kind: input.kind, time } };
    }
    case "weekly": {
      const time = readTime(input.time);
      const day = readWeekday(input.day);
      if (!time) return { ok: false, message: "Pick a time like 09:00." };
      if (day === null)
        return { ok: false, message: "Pick a day of the week." };
      return { ok: true, rule: { kind: "weekly", day, time } };
    }
    case "cron": {
      const pattern =
        typeof input.pattern === "string"
          ? input.pattern.trim().replace(/\s+/g, " ")
          : "";
      const parsed = parseCron(pattern);
      if (typeof parsed === "string") return { ok: false, message: parsed };
      return { ok: true, rule: { kind: "cron", pattern } };
    }
    case "days": {
      const time = readTime(input.time);
      if (!time) return { ok: false, message: "Pick a time like 09:00." };
      const days = Array.isArray(input.days) ? input.days.map(readWeekday) : [];
      if (days.length === 0 || days.some((day) => day === null)) {
        return { ok: false, message: "Pick at least one day of the week." };
      }
      return { ok: true, rule: timeRule(time, days as number[]) };
    }
    case "once": {
      const at = readMoment(input.at);
      if (!at) {
        return { ok: false, message: "Pick a date and a time to run it." };
      }
      return { ok: true, rule: { kind: "once", at } };
    }
    case "interval": {
      const hours = input.hours;
      const minute = input.minute ?? 0;
      if (
        typeof hours !== "number" ||
        !Number.isInteger(hours) ||
        hours < 1 ||
        hours > maxIntervalHours
      ) {
        return {
          ok: false,
          message: `Run it every 1 to ${maxIntervalHours} hours.`,
        };
      }
      if (
        typeof minute !== "number" ||
        !Number.isInteger(minute) ||
        minute < 0 ||
        minute > 59
      ) {
        return { ok: false, message: "Pick a minute from 0 to 59." };
      }
      return { ok: true, rule: intervalRule(hours, minute) };
    }
    default:
      return {
        ok: false,
        message:
          "Run it at a time on some days, once, every few hours or on a custom pattern.",
      };
  }
}

export function validZone(zone: unknown): zone is string {
  if (typeof zone !== "string" || !zone || zone.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

const formats = new Map<string, Intl.DateTimeFormat>();

function formatFor(zone: string) {
  let format = formats.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    formats.set(zone, format);
  }
  return format;
}

export type WallTime = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
};

export function wallTime(
  at: number,
  zone: string,
): WallTime & { second: number } {
  const parts: Record<string, number> = {};
  for (const part of formatFor(zone).formatToParts(new Date(at))) {
    if (part.type !== "literal") parts[part.type] = Number(part.value);
  }
  return {
    year: parts.year ?? 1970,
    month: parts.month ?? 1,
    day: parts.day ?? 1,
    hour: (parts.hour ?? 0) % 24,
    minute: parts.minute ?? 0,
    second: parts.second ?? 0,
  };
}

function offsetAt(at: number, zone: string) {
  const wall = wallTime(at, zone);
  const asUtc = Date.UTC(
    wall.year,
    wall.month - 1,
    wall.day,
    wall.hour,
    wall.minute,
    wall.second,
  );
  return asUtc - Math.floor(at / 1000) * 1000;
}

const halfDay = 12 * 60 * 60_000;

export function zonedTime(wall: WallTime, zone: string) {
  const local = Date.UTC(
    wall.year,
    wall.month - 1,
    wall.day,
    wall.hour,
    wall.minute,
  );
  const candidates = [
    local - offsetAt(local - halfDay, zone),
    local - offsetAt(local + halfDay, zone),
  ];
  const exact = candidates.filter((candidate) => {
    const back = wallTime(candidate, zone);
    return (
      back.year === wall.year &&
      back.month === wall.month &&
      back.day === wall.day &&
      back.hour === wall.hour &&
      back.minute === wall.minute
    );
  });
  return exact.length > 0 ? Math.min(...exact) : candidates[0]!;
}

function clock(time: string) {
  const [hour, minute] = time.split(":").map(Number);
  return [hour ?? 0, minute ?? 0] as const;
}

function timesOn(
  rule: ScheduleRule,
  cron: Cron | null,
  date: { month: number; day: number; weekday: number },
): Array<readonly [number, number]> {
  switch (rule.kind) {
    case "hourly":
      return Array.from(
        { length: 24 },
        (_, hour) => [hour, rule.minute] as const,
      );
    case "daily":
      return [clock(rule.time)];
    case "weekdays":
      return date.weekday >= 1 && date.weekday <= 5 ? [clock(rule.time)] : [];
    case "weekly":
      return date.weekday === rule.day ? [clock(rule.time)] : [];
    case "days":
      return rule.days.includes(date.weekday) ? [clock(rule.time)] : [];
    case "interval":
      return Array.from({ length: 24 }, (_, hour) => hour)
        .filter((hour) => hour % rule.hours === 0)
        .map((hour) => [hour, rule.minute] as const);
    case "once":
      return [];
    case "cron": {
      if (!cron) return [];
      if (!cron.months.any && !cron.months.values.has(date.month)) return [];
      const byDay = cron.days.any || cron.days.values.has(date.day);
      const byWeekday =
        cron.weekdays.any || cron.weekdays.values.has(date.weekday);
      const matches =
        !cron.days.any && !cron.weekdays.any
          ? byDay || byWeekday
          : byDay && byWeekday;
      return matches
        ? cron.hours.map((hour) => [hour, cron.minute] as const)
        : [];
    }
  }
}

export function nextRunAt(
  rule: ScheduleRule,
  zone: string,
  after: number,
  horizonDays = 400,
): number | null {
  if (!validZone(zone)) return null;
  if (rule.kind === "once") {
    const wall = momentWall(rule.at);
    if (!wall) return null;
    const at = zonedTime(wall, zone);
    return at > after ? at : null;
  }
  const cron = rule.kind === "cron" ? parseCron(rule.pattern) : null;
  if (typeof cron === "string") return null;
  const start = wallTime(after, zone);
  for (let offset = -1; offset <= horizonDays; offset += 1) {
    const date = new Date(
      Date.UTC(start.year, start.month - 1, start.day + offset),
    );
    const day = {
      year: date.getUTCFullYear(),
      month: date.getUTCMonth() + 1,
      day: date.getUTCDate(),
      weekday: date.getUTCDay(),
    };
    for (const [hour, minute] of timesOn(rule, cron, day)) {
      const at = zonedTime({ ...day, hour, minute }, zone);
      if (at > after) return at;
    }
  }
  return null;
}

export function ruleText(rule: ScheduleRule) {
  switch (rule.kind) {
    case "hourly":
      return rule.minute === 0
        ? "Every hour"
        : `Every hour at :${String(rule.minute).padStart(2, "0")}`;
    case "daily":
      return `Daily at ${rule.time}`;
    case "weekdays":
      return `Weekdays at ${rule.time}`;
    case "weekly":
      return `${weekdayNames[rule.day] ?? "Weekly"}s at ${rule.time}`;
    case "cron":
      return `Custom: ${rule.pattern}`;
    case "days":
      return `${listed(
        [1, 2, 3, 4, 5, 6, 0]
          .filter((day) => rule.days.includes(day))
          .map((day) => weekdayShort[day] ?? ""),
      )} at ${rule.time}`;
    case "once": {
      const wall = momentWall(rule.at);
      if (!wall) return "Once";
      const month = new Date(
        Date.UTC(wall.year, wall.month - 1, 1),
      ).toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });
      const time = `${String(wall.hour).padStart(2, "0")}:${String(wall.minute).padStart(2, "0")}`;
      return `Once, ${month} ${wall.day} at ${time}`;
    }
    case "interval":
      return rule.minute === 0
        ? `Every ${rule.hours} hours`
        : `Every ${rule.hours} hours at :${String(rule.minute).padStart(2, "0")}`;
  }
}

function listed(words: ReadonlyArray<string>) {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

export function zoneTime(at: number, zone: string) {
  const date = new Date(at);
  const day = date.toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: zone,
  });
  const time = date.toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: zone,
  });
  return `${day}, ${time}`;
}

export type ScheduleToolRead =
  | {
      readonly ok: true;
      readonly request: Omit<ScheduleRequest, "_tag" | "taskId" | "requestId">;
    }
  | { readonly ok: false; readonly message: string };

function text(value: unknown, max: number) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  return trimmed.length > max ? "" : trimmed;
}

export function readScheduleTool(
  input: Record<string, unknown>,
): ScheduleToolRead {
  const action = input.action ?? "create";
  if (action === "list") return { ok: true, request: { action: "list" } };
  if (action === "remove" || action === "pause" || action === "resume") {
    const id = typeof input.id === "string" ? input.id.trim() : "";
    if (!/^[\w-]{1,64}$/.test(id)) {
      return {
        ok: false,
        message: "Pass id, a schedule's id from action list.",
      };
    }
    return { ok: true, request: { action, id } };
  }
  if (action !== "create") {
    return {
      ok: false,
      message: "action is one of create, list, remove, pause or resume.",
    };
  }
  const name = text(input.name, maxScheduleName);
  const prompt = text(input.prompt, maxSchedulePrompt);
  if (!name) {
    return {
      ok: false,
      message: `Give the schedule a short name, up to ${maxScheduleName} characters.`,
    };
  }
  if (!prompt) {
    return {
      ok: false,
      message: `Pass prompt, what to do on each run, up to ${maxSchedulePrompt} characters.`,
    };
  }
  const every = input.every;
  const at = input.at;
  const rule = readRule(
    every === "hour"
      ? {
          kind: "hourly",
          minute:
            typeof at === "string" && /^:?\d{1,2}$/.test(at.trim())
              ? Number(at.trim().replace(":", ""))
              : typeof at === "string" && readTime(at)
                ? Number(readTime(at)?.slice(3))
                : typeof at === "number"
                  ? at
                  : 0,
        }
      : every === "day"
        ? { kind: "daily", time: at }
        : every === "weekday"
          ? { kind: "weekdays", time: at }
          : every === "week"
            ? { kind: "weekly", day: input.day, time: at }
            : every === "custom"
              ? { kind: "cron", pattern: input.cron }
              : null,
  );
  if (!rule.ok) {
    return {
      ok: false,
      message:
        every === undefined
          ? "Pass every: hour, day, weekday, week or custom."
          : rule.message,
    };
  }
  if (input.time_zone !== undefined && !validZone(input.time_zone)) {
    return {
      ok: false,
      message: "time_zone is an IANA time zone like Europe/Ljubljana.",
    };
  }
  const target = input.target ?? "this_task";
  if (target !== "this_task" && target !== "new_task") {
    return { ok: false, message: "target is this_task or new_task." };
  }
  const offline = input.when_offline ?? "wait";
  if (offline !== "wait" && offline !== "skip") {
    return { ok: false, message: "when_offline is wait or skip." };
  }
  return {
    ok: true,
    request: {
      action: "create",
      name,
      prompt,
      rule: rule.rule,
      ...(typeof input.time_zone === "string"
        ? { timeZone: input.time_zone }
        : {}),
      newTask: target === "new_task",
      offline,
    },
  };
}
