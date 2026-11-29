import { homedir } from "node:os";
import { join } from "node:path";
import {
  base64Bytes,
  browserToolPrefix,
  isBrowserTool,
  isScreenshotType,
  maxScreenshotBytes,
  type ScreenshotType,
} from "@pogon/protocol";
import { Effect, FileSystem, Path } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { browserUrl, type ChromeLaunch } from "./chrome";
import { safeSegment } from "./layout";

export const browserPackage = "chrome-devtools-mcp";
export const browserVersion = "1.13.0";
export const browserProfileFolder = "@browser";
export const maxScreenshotsSent = 40;

export type BrowserSetting =
  | { readonly kind: "auto" | "headed" | "off" }
  | { readonly kind: "path"; readonly path: string };

export function browserSetting(value: string | undefined): BrowserSetting {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) return { kind: "auto" };
  if (trimmed === "off" || trimmed === "headed") return { kind: trimmed };
  return { kind: "path", path: trimmed };
}

const macApps = [
  "Google Chrome",
  "Google Chrome for Testing",
  "Chromium",
  "Google Chrome Beta",
  "Google Chrome Dev",
  "Google Chrome Canary",
];

const linuxBrowsers = [
  "/usr/bin/chromium-headless-shell",
  "/usr/bin/chromium",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/google-chrome",
];

export function browserCandidates(
  platform: NodeJS.Platform,
  home: string,
  setting: BrowserSetting,
) {
  if (setting.kind === "off") return [];
  if (setting.kind === "path") return [setting.path];
  if (platform === "darwin") {
    return macApps.flatMap((app) =>
      ["/Applications", join(home, "Applications")].map((dir) =>
        join(dir, `${app}.app`, "Contents", "MacOS", app),
      ),
    );
  }
  return platform === "linux" ? linuxBrowsers : [];
}

export const findBrowser = (setting: BrowserSetting) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    for (const candidate of browserCandidates(
      process.platform,
      homedir(),
      setting,
    )) {
      if (yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false))) {
        return candidate;
      }
    }
    return null;
  });

export const findNpx = () =>
  typeof Bun === "undefined" ? null : Bun.which("npx");

export type McpStdioServer = {
  readonly type: "stdio";
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly env: Readonly<Record<string, string>>;
};

export type Launcher = Omit<McpStdioServer, "type">;

export function browserLauncher(npx: string | null, runner: string): Launcher {
  const spec = `${browserPackage}@${browserVersion}`;
  return npx
    ? {
        command: npx,
        args: ["--yes", "--prefer-offline", spec],
        env: { npm_config_update_notifier: "false" },
      }
    : { command: runner, args: ["x", "--bun", spec], env: { BUN_BE_BUN: "1" } };
}

export function browserServer(input: {
  launcher: Launcher;
  port: number;
}): McpStdioServer {
  return {
    type: "stdio",
    command: input.launcher.command,
    args: [
      ...input.launcher.args,
      "--browserUrl",
      browserUrl(input.port),
      "--screenshotFormat",
      "jpeg",
      "--screenshotQuality",
      "80",
      "--screenshotMaxWidth",
      "1600",
      "--screenshotMaxHeight",
      "3200",
      "--no-usage-statistics",
      "--no-performance-crux",
      "--no-category-memory",
    ],
    env: {
      ...input.launcher.env,
      CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS: "1",
      CHROME_DEVTOOLS_MCP_NO_USAGE_STATISTICS: "1",
    },
  };
}

export type BrowserPlan =
  | { readonly kind: "ready"; readonly launch: ChromeLaunch }
  | { readonly kind: "missing"; readonly note: string }
  | { readonly kind: "off" };

const noBrowser = "Claude has no browser for this task";

export const browserFailed =
  "Claude's browser didn't start, so this run goes on without it. Pogon tries again on the next run.";

export const browserNotStarted =
  "Claude's browser didn't start on this machine. Try again in a moment.";

export function browserPlan(input: {
  setting: BrowserSetting;
  local: boolean;
  executable: string | null;
  profile: string;
  sandbox: boolean;
}): BrowserPlan {
  const { setting } = input;
  if (setting.kind === "off") return { kind: "off" };
  if (!input.executable) {
    return {
      kind: "missing",
      note:
        setting.kind === "path"
          ? `${noBrowser}: POGON_BROWSER points to ${setting.path}, which isn't there.`
          : input.local
            ? `${noBrowser}: Pogon didn't find Google Chrome or Chromium on this computer. Install Chrome to let Claude open your app and check its work.`
            : `${noBrowser}: the cloud machine has no Chromium.`,
    };
  }
  return {
    kind: "ready",
    launch: {
      executable: input.executable,
      profile: input.profile,
      headless: setting.kind !== "headed",
      sandbox: input.sandbox,
    },
  };
}

export const browserLine = `A Chrome browser is yours through the ${browserToolPrefix} tools (navigate_page, take_snapshot, click, fill, press_key, list_console_messages, list_network_requests, take_screenshot). Use it to check UI work on the dev server: start the server, open the page you changed, click through it and read the console and network for errors. The person sees this same browser in Pogon's Browser tab and can click and type in it too, so the page may have changed since you last looked: take a fresh snapshot before you act on it. When you finish a UI change, call ${browserToolPrefix}take_screenshot without a filePath so the reviewer sees the result in Pogon. Its profile starts empty and is deleted when the browser closes, so it is signed in to nothing.`;

export type BrowserState = {
  url: string | null;
  readonly elements: Map<string, string>;
  readonly calls: Map<string, boolean>;
};

export const browserState = (): BrowserState => ({
  url: null,
  elements: new Map(),
  calls: new Map(),
});

const maxElements = 4_000;

function clip(value: string, max: number) {
  const line = value.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

export function pageLabel(url: string) {
  return clip(
    url.replace(/^https?:\/\//, "").replace(/^([^/?#]+)\/$/, "$1"),
    120,
  );
}

export function browserTarget(
  name: string,
  input: Record<string, unknown>,
  state: BrowserState,
) {
  const text = (key: string) =>
    typeof input[key] === "string" ? input[key] : "";
  const element = (key: string) => state.elements.get(text(key)) ?? "";
  switch (name.slice(browserToolPrefix.length)) {
    case "navigate_page": {
      const type = text("type");
      if (type === "back" || type === "forward" || type === "reload") {
        return type;
      }
      return text("url") ? pageLabel(text("url")) : "";
    }
    case "new_page":
      return text("url") ? pageLabel(text("url")) : "";
    case "take_screenshot":
    case "take_snapshot":
      return state.url ? pageLabel(state.url) : "";
    case "click":
    case "hover":
    case "fill":
    case "upload_file":
      return element("uid");
    case "drag":
      return element("from_uid");
    case "press_key":
      return clip(text("key"), 40);
    case "wait_for": {
      const first = Array.isArray(input.text)
        ? input.text.find((entry) => typeof entry === "string")
        : text("text");
      return first ? clip(first, 80) : "";
    }
    case "resize_page":
      return typeof input.width === "number" && typeof input.height === "number"
        ? `${input.width}x${input.height}`
        : "";
    default:
      return "";
  }
}

export function startBrowserCall(
  state: BrowserState,
  call: {
    id: string | undefined;
    name: string;
    input: Record<string, unknown>;
    top: boolean;
  },
) {
  const target = browserTarget(call.name, call.input, state);
  if (call.id) state.calls.set(call.id, call.top);
  const url = typeof call.input.url === "string" ? call.input.url : "";
  const action = call.name.slice(browserToolPrefix.length);
  if (
    url &&
    (action === "new_page" ||
      (action === "navigate_page" &&
        (call.input.type === undefined || call.input.type === "url")))
  ) {
    state.url = url;
  }
  return target;
}

const navigated = /^Successfully navigated (?:back |forward )?to (\S+)\.$/m;
const selectedPage = /^\d+: (?:.*?\(([^\s()]+)\)|([^\s()]+)) \[selected\]/m;
const elementLine = /uid=(\S+)(?: ([A-Za-z][\w-]*))?(?: "((?:[^"\\]|\\.)*)")?/g;

export function observeBrowser(state: BrowserState, text: string) {
  const page = selectedPage.exec(text);
  const url = page?.[1] ?? page?.[2] ?? navigated.exec(text)?.[1];
  if (url) state.url = url;
  for (const match of text.matchAll(elementLine)) {
    const [, uid = "", role, name] = match;
    const label =
      role && name !== undefined
        ? `${role} "${clip(name, 60)}"`
        : name !== undefined
          ? `"${clip(name, 60)}"`
          : (role ?? "");
    if (!label) continue;
    if (state.elements.size >= maxElements) state.elements.clear();
    state.elements.set(uid, label);
  }
}

export function finishBrowserCall(
  state: BrowserState,
  id: string,
  text: string,
) {
  const top = state.calls.get(id);
  if (top === undefined) return null;
  state.calls.delete(id);
  observeBrowser(state, text);
  return top;
}

export type ScreenshotData = { type: ScreenshotType; data: string };

type ImagePart = {
  type?: unknown;
  source?: { type?: unknown; media_type?: unknown; data?: unknown };
};

export function screenshotOf(content: unknown): ScreenshotData | null {
  if (!Array.isArray(content)) return null;
  for (const part of content as ImagePart[]) {
    const source = part?.source;
    if (
      part?.type !== "image" ||
      source?.type !== "base64" ||
      typeof source.data !== "string" ||
      !isScreenshotType(source.media_type)
    ) {
      continue;
    }
    const bytes = base64Bytes(source.data);
    if (bytes > 0 && bytes <= maxScreenshotBytes) {
      return { type: source.media_type, data: source.data };
    }
  }
  return null;
}

export function browserDetail(
  name: string,
  input: Record<string, unknown>,
  state: BrowserState | undefined,
) {
  if (!isBrowserTool(name)) return null;
  return browserTarget(name, input, state ?? browserState()) || null;
}

export const sandboxWorks = Effect.gen(function* () {
  if (process.platform !== "linux") return true;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const code = yield* spawner
    .exitCode(
      ChildProcess.make("unshare", [
        "--user",
        "--pid",
        "--net",
        "--fork",
        "true",
      ]),
    )
    .pipe(Effect.orElseSucceed(() => 1));
  return code === 0;
});

export const removeStaleProfiles = (tasks: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const entries = yield* fs.readDirectory(tasks);
    for (const entry of entries) {
      if (!safeSegment(entry)) continue;
      yield* fs
        .remove(path.join(tasks, entry, browserProfileFolder), {
          recursive: true,
          force: true,
        })
        .pipe(Effect.ignore);
    }
  }).pipe(Effect.ignore);
