import { shownAttachmentName } from "./attachment-name";
import { reservedSlugs } from "./workspace-paths";

export const reportDescriptionMax = 4000;
export const reportStepsMax = 4000;
export const maxReportAttachments = 5;
export const reportErrorsMax = 10;
export const reportsPerHour = 5;
export const reportKinds = ["problem"] as const;
export type ReportKind = (typeof reportKinds)[number];

export const clientErrorText = {
  offline: "Couldn't reach Pogon. Check your connection and try again.",
  timeout: "Pogon took too long to answer. Try again.",
  unsent: "Couldn't send. Check your connection and try again.",
  signedOut: "You're signed out. Sign in again.",
  forbidden: "You don't have access to that.",
  gone: "That isn't there anymore.",
  tooLarge: "That's too large to send.",
  tooMany: "Too many requests. Try again in a minute.",
  server: "Pogon hit a problem. Try again in a moment.",
  unknown: "Something went wrong. Try again.",
} as const;

export function statusMessage(status: number) {
  if (status === 401) return clientErrorText.signedOut;
  if (status === 403) return clientErrorText.forbidden;
  if (status === 404) return clientErrorText.gone;
  if (status === 408 || status === 504 || status === 524) {
    return clientErrorText.timeout;
  }
  if (status === 413) return clientErrorText.tooLarge;
  if (status === 429) return clientErrorText.tooMany;
  if (status >= 500) return clientErrorText.server;
  return clientErrorText.unknown;
}

const knownMessages: ReadonlySet<string> = new Set(
  Object.values(clientErrorText),
);

export function isClientErrorMessage(message: string) {
  return knownMessages.has(message);
}

export const reportApps = ["web", "desktop", "ios"] as const;
export type ReportApp = (typeof reportApps)[number];

export type ReportError = { status: number; message: string; at: string };

export type ReportRunner = { kind: "local" | "cloud"; version: string };

export type ReportDiagnostics = {
  app: ReportApp;
  version: string;
  platform: string;
  os: string | null;
  browser: string | null;
  route: string;
  workspaceId: string | null;
  taskId: string | null;
  errors: ReportError[];
  at: string;
  runners?: ReportRunner[];
};

export type ProblemReportInput = {
  description: string;
  steps?: string;
  attachments?: string[];
  diagnostics?: ReportDiagnostics | null;
};

const versionPattern = /^[\w.+() -]{1,40}$/;
const labelPattern = /^[\w.() -]{1,40}$/;
const idPattern = /^[\w-]{1,80}$/;
const timePattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const paramSegment = /^(?:\$[a-zA-Z]\w*|\{-\$[a-zA-Z]\w*\})$/;
const routeWords: ReadonlySet<string> = new Set([
  ...reservedSlugs,
  "overview",
  "pull-requests",
  "new-task",
]);

export function isRoutePattern(route: string) {
  if (route === "/") return true;
  if (!route.startsWith("/") || route.length > 120) return false;
  const parts = route.slice(1).replace(/\/$/, "").split("/");
  return parts.every((part) => paramSegment.test(part) || routeWords.has(part));
}

function matching(value: unknown, pattern: RegExp) {
  return typeof value === "string" && pattern.test(value) ? value : null;
}

function cleanErrors(value: unknown): ReportError[] {
  if (!Array.isArray(value)) return [];
  return value.slice(-reportErrorsMax).flatMap((entry: unknown) => {
    if (!entry || typeof entry !== "object") return [];
    const { status, message, at } = entry as Record<string, unknown>;
    if (
      typeof status !== "number" ||
      !Number.isInteger(status) ||
      status < 0 ||
      status > 599 ||
      typeof message !== "string" ||
      !isClientErrorMessage(message)
    ) {
      return [];
    }
    const time = matching(at, timePattern);
    return time ? [{ status, message, at: time }] : [];
  });
}

export function cleanDiagnostics(value: unknown): ReportDiagnostics | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  const app = reportApps.find((entry) => entry === input.app);
  const version = matching(input.version, versionPattern);
  const at = matching(input.at, timePattern);
  if (!app || !version || !at) return null;
  const route =
    typeof input.route === "string" && isRoutePattern(input.route)
      ? input.route
      : "/";
  return {
    app,
    version,
    platform: matching(input.platform, labelPattern) ?? "Unknown",
    os: matching(input.os, labelPattern),
    browser: matching(input.browser, labelPattern),
    route,
    workspaceId: matching(input.workspaceId, idPattern),
    taskId: matching(input.taskId, idPattern),
    errors: cleanErrors(input.errors),
    at,
  };
}

const attachmentPattern =
  /^pogon:\/\/attachments\/([\w-]{8,64})\/([\w.-]{1,120})$/;

export function reportAttachment(path: string) {
  const match = attachmentPattern.exec(path);
  if (!match?.[1] || !match[2]) return null;
  return { key: match[1], name: match[2] };
}

export function reportAttachmentName(name: string) {
  return shownAttachmentName(name);
}

const appNames: Record<ReportApp, string> = {
  web: "Pogon web",
  desktop: "Pogon desktop app",
  ios: "Pogon for iOS",
};

function clock(at: string) {
  return `${at.slice(11, 19)} UTC`;
}

export function reportErrorText(error: ReportError) {
  const what = error.status === 0 ? "No connection" : `HTTP ${error.status}`;
  return `${what} at ${clock(error.at)}: ${error.message}`;
}

export type DiagnosticsFact = { label: string; value: string };

export function diagnosticsFacts(
  diagnostics: ReportDiagnostics,
): DiagnosticsFact[] {
  const runners = diagnostics.runners ?? [];
  return [
    {
      label: "App",
      value: `${appNames[diagnostics.app]} ${diagnostics.version}`,
    },
    ...(diagnostics.browser
      ? [{ label: "Browser", value: diagnostics.browser }]
      : []),
    {
      label: "Platform",
      value: diagnostics.os
        ? `${diagnostics.platform} ${diagnostics.os}`
        : diagnostics.platform,
    },
    { label: "Screen", value: diagnostics.route },
    ...(diagnostics.workspaceId
      ? [{ label: "Workspace ID", value: diagnostics.workspaceId }]
      : []),
    ...(diagnostics.taskId
      ? [{ label: "Task ID", value: diagnostics.taskId }]
      : []),
    ...(runners.length > 0
      ? [
          {
            label: "Runners",
            value: runners
              .map((runner) => `${runner.kind} ${runner.version}`)
              .join(", "),
          },
        ]
      : []),
    ...(diagnostics.errors.length === 0
      ? [{ label: "Recent errors", value: "None" }]
      : diagnostics.errors.map((error) => ({
          label: "Error",
          value: reportErrorText(error),
        }))),
    { label: "Time", value: diagnostics.at },
  ];
}
