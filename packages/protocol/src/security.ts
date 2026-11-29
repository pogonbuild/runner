import { Schema } from "effect";

export const securityKinds = [
  "sign_in",
  "terminal",
  "wake",
  "restore",
  "claude_sign_in",
  "codex_sign_in",
  "egress",
  "secret_read",
  "loosened",
  "lockdown",
  "unlock",
] as const;
export type SecurityKind = (typeof securityKinds)[number];

export const wakeReasons = [
  "task",
  "schedule",
  "terminal",
  "setup",
  "owner",
  "other",
] as const;
export type WakeReason = (typeof wakeReasons)[number];

export const loosenedSettings = [
  "network_open",
  "prod_env",
  "task_trusted",
  "allow_everything",
] as const;
export type LoosenedSetting = (typeof loosenedSettings)[number];

export type SecurityDetail = {
  readonly session?: "new" | "reused" | "country";
  readonly where?: "cloud" | "mac";
  readonly hostname?: string;
  readonly reason?: WakeReason;
  readonly by?: string;
  readonly fresh?: boolean;
  readonly savedAt?: number;
  readonly method?: string | null;
  readonly plan?: string | null;
  readonly upload?: boolean;
  readonly setting?: LoosenedSetting;
  readonly repo?: string;
  readonly path?: string;
  readonly tool?: string;
  readonly via?: "session" | "email";
  readonly running?: ReadonlyArray<string>;
};

export type SecurityTask = {
  readonly id: string;
  readonly identifier: string;
  readonly title: string;
};

export type SecurityEventView = {
  readonly id: string;
  readonly kind: SecurityKind;
  readonly subject: string | null;
  readonly at: number;
  readonly lastAt: number;
  readonly endedAt: number | null;
  readonly count: number;
  readonly alerted: boolean;
  readonly device: string | null;
  readonly deviceId: string | null;
  readonly place: string | null;
  readonly task: SecurityTask | null;
  readonly detail: SecurityDetail;
};

export type KnownDeviceView = {
  readonly id: string;
  readonly label: string;
  readonly place: string | null;
  readonly firstSeenAt: number;
  readonly lastSeenAt: number;
  readonly terminalAt: number | null;
  readonly current: boolean;
};

export type SecurityOverview = {
  readonly events: ReadonlyArray<SecurityEventView>;
  readonly devices: ReadonlyArray<KnownDeviceView>;
  readonly lock: { readonly lockedAt: number } | null;
  readonly alerts: boolean;
  readonly freshSignIn: boolean;
};

export const securityFilters = [
  { id: "all", label: "All activity", kinds: [] },
  { id: "sign-ins", label: "Sign-ins", kinds: ["sign_in"] },
  { id: "terminal", label: "Terminal", kinds: ["terminal"] },
  {
    id: "machine",
    label: "Wake-ups and restores",
    kinds: ["wake", "restore", "claude_sign_in", "codex_sign_in"],
  },
  { id: "blocked", label: "Blocked sites", kinds: ["egress"] },
  { id: "secrets", label: "Secret reads", kinds: ["secret_read"] },
  { id: "settings", label: "Safety settings", kinds: ["loosened"] },
  { id: "lockdowns", label: "Lockdowns", kinds: ["lockdown", "unlock"] },
] as const satisfies ReadonlyArray<{
  id: string;
  label: string;
  kinds: ReadonlyArray<SecurityKind>;
}>;
export type SecurityFilter = (typeof securityFilters)[number]["id"];

export function securityFilter(value: unknown): SecurityFilter {
  return securityFilters.find((filter) => filter.id === value)?.id ?? "all";
}

export function filterKinds(filter: SecurityFilter) {
  return (securityFilters.find((entry) => entry.id === filter)?.kinds ??
    []) as ReadonlyArray<SecurityKind>;
}

export const SecurityAlert = Schema.TaggedStruct("SecurityAlert", {
  userId: Schema.String,
  eventId: Schema.String,
});
export type SecurityAlert = typeof SecurityAlert.Type;

export const otherSites = "*";

export const alertTitles = {
  signIn: "New sign-in to your Pogon account",
  sessionMoved: "Your Pogon session was used on another device",
  terminal: "Terminal opened from a new device",
  wake: "Your cloud machine woke up unexpectedly",
  egress: "A package or prompt may be trying to send data out",
  loosened: "A safety setting was loosened",
} as const;

export function countryAlertTitle(code: string) {
  return `Pogon was used from ${countryName(code) ?? code}`;
}

export function alertTitle(
  event: Pick<SecurityEventView, "kind" | "subject" | "detail">,
) {
  switch (event.kind) {
    case "sign_in":
      if (event.detail.session === "country" && event.subject) {
        return countryAlertTitle(event.subject);
      }
      return event.detail.session === "reused"
        ? alertTitles.sessionMoved
        : alertTitles.signIn;
    case "terminal":
      return alertTitles.terminal;
    case "wake":
      return alertTitles.wake;
    case "egress":
      return alertTitles.egress;
    case "loosened":
      return alertTitles.loosened;
    default:
      return "Security alert";
  }
}

let regions: Intl.DisplayNames | null | undefined;

export function countryName(code: string | null | undefined) {
  if (!code || !/^[A-Z]{2}$/.test(code) || code === "XX" || code === "T1") {
    return null;
  }
  if (regions === undefined) {
    try {
      regions = new Intl.DisplayNames(["en"], { type: "region" });
    } catch {
      regions = null;
    }
  }
  try {
    return regions?.of(code) ?? code;
  } catch {
    return code;
  }
}

export function placeLine(
  city: string | null | undefined,
  country: string | null | undefined,
) {
  const name = countryName(country);
  const town = city?.trim();
  if (town && name) return `${town}, ${name}`;
  return name ?? (town || null);
}

function named(task: SecurityTask | null) {
  return task ? `${task.identifier} ${task.title}` : "a task";
}

function settingLine(event: SecurityEventView) {
  const { detail, task } = event;
  if (detail.setting === "network_open") {
    return "Switched the cloud machine to Open internet";
  }
  if (detail.setting === "prod_env") {
    const file = detail.path ?? "a production .env file";
    return detail.repo
      ? `Turned on ${file} for ${detail.repo}`
      : `Turned on ${file}`;
  }
  if (detail.setting === "task_trusted") {
    return `Trusted ${named(task)}, which ran in the safer mode`;
  }
  return `Chose Allow everything for ${named(task)} on the cloud`;
}

function wakeLine(event: SecurityEventView) {
  const { detail, task } = event;
  if (detail.by) {
    return `Woke for ${detail.by}'s task ${named(task)}`;
  }
  switch (detail.reason) {
    case "task":
      return `Woke for ${named(task)}`;
    case "schedule":
      return task
        ? `Woke for a scheduled run of ${named(task)}`
        : "Woke for a schedule";
    case "terminal":
      return "Woke to open the terminal";
    case "setup":
      return "Woke to set up";
    case "owner":
      return "Woke when you asked from Pogon";
    default:
      return "Woke, and Pogon couldn't tell why";
  }
}

export function eventLine(event: SecurityEventView) {
  const { detail, task } = event;
  switch (event.kind) {
    case "sign_in":
      if (detail.session === "reused") {
        return `Your session was used on ${event.device ?? "another device"}`;
      }
      if (detail.session === "country") {
        return `Used from ${countryName(event.subject) ?? "a new country"} for the first time`;
      }
      return `Signed in on ${event.device ?? "a device"}`;
    case "terminal":
      if (detail.where === "mac") {
        return `Opened the terminal for ${named(task)} on ${detail.hostname ?? "your Mac"}`;
      }
      return task
        ? `Opened the terminal for ${named(task)} on your cloud machine`
        : "Opened the terminal on your cloud machine";
    case "wake":
      return wakeLine(event);
    case "restore":
      return detail.fresh
        ? "Couldn't restore the saved disk, so the machine started fresh"
        : "Started from the saved disk";
    case "claude_sign_in":
      return detail.plan
        ? `Claude signed in on the machine, on a ${detail.plan} plan`
        : "Claude signed in on the machine";
    case "codex_sign_in":
      return "Codex signed in on the machine";
    case "egress": {
      const site =
        event.subject === otherSites
          ? "more sites"
          : (event.subject ?? "a site");
      const what = detail.upload ? "upload" : "request";
      return event.count > 1
        ? `Blocked ${event.count} ${what}s to ${site}`
        : `Blocked a${detail.upload ? "n" : ""} ${what} to ${site}`;
    }
    case "secret_read":
      return detail.tool === "Bash"
        ? `Allowed ${task?.identifier ?? "a task"} to run ${event.subject ?? "a command"}, which reads secrets`
        : `Allowed ${task?.identifier ?? "a task"} to read ${event.subject ?? "a secret file"}`;
    case "loosened":
      return settingLine(event);
    case "lockdown":
      return detail.via === "email"
        ? "Locked down from the email link"
        : "Locked down";
    case "unlock":
      return "Unlocked after signing in again";
  }
}
