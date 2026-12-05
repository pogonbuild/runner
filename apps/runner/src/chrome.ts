import { spawn } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { basename } from "node:path";
import {
  browserIdleMs,
  browserViewHeight,
  browserViewScale,
  browserViewWidth,
} from "@pogon/protocol";
import { browserEndpoint, type Endpoint } from "./browser-view";

export const afterRunGrace = 60_000;
export const startTimeout = 15_000;
export const stopTimeout = 5_000;
export const maxRestarts = 3;

export type ChromeLaunch = {
  readonly executable: string;
  readonly profile: string;
  readonly headless: boolean;
  readonly sandbox: boolean;
};

export function headlessShell(executable: string) {
  return /headless[-_]shell/i.test(basename(executable));
}

const disabledFeatures = [
  "Translate",
  "AcceptCHFrame",
  "MediaRouter",
  "OptimizationHints",
  "WebUIReloadButton",
  "WebUIOmniboxPopup",
  "WebUIOmniboxAimPopup",
  "ProcessPerSiteUpToMainFrameThreshold",
  "IsolateSandboxedIframes",
];

export function chromeArgs(
  launch: ChromeLaunch & { readonly port: number; readonly url?: string },
) {
  return [
    "--allow-pre-commit-input",
    "--disable-background-networking",
    "--disable-background-timer-throttling",
    "--disable-backgrounding-occluded-windows",
    "--disable-breakpad",
    "--disable-client-side-phishing-detection",
    "--disable-component-extensions-with-background-pages",
    "--disable-crash-reporter",
    "--disable-default-apps",
    "--disable-dev-shm-usage",
    "--disable-hang-monitor",
    "--disable-infobars",
    "--disable-ipc-flooding-protection",
    "--disable-popup-blocking",
    "--disable-prompt-on-repost",
    "--disable-renderer-backgrounding",
    "--disable-search-engine-choice-screen",
    "--disable-sync",
    "--enable-automation",
    "--export-tagged-pdf",
    "--force-color-profile=srgb",
    "--generate-pdf-document-outline",
    "--metrics-recording-only",
    "--no-first-run",
    "--password-store=basic",
    "--use-mock-keychain",
    `--disable-features=${disabledFeatures.join(",")}`,
    "--enable-features=PdfOopif",
    `--user-data-dir=${launch.profile}`,
    ...(launch.headless
      ? [
          headlessShell(launch.executable) ? "--headless" : "--headless=new",
          "--hide-scrollbars",
          "--mute-audio",
          "--screen-info={3840x2160}",
          `--force-device-scale-factor=${browserViewScale}`,
        ]
      : []),
    "--disable-extensions",
    "--hide-crash-restore-bubble",
    `--remote-debugging-port=${launch.port}`,
    `--window-size=${browserViewWidth},${browserViewHeight}`,
    ...(launch.sandbox ? [] : ["--no-sandbox"]),
    firstPage(launch.url),
  ];
}

function firstPage(url: string | undefined) {
  return url && /^https?:\/\//i.test(url) ? url : "about:blank";
}

export function browserUrl(port: number) {
  return `http://127.0.0.1:${port}`;
}

export type ChromeProcess = {
  readonly kill: (signal: NodeJS.Signals) => void;
  readonly exited: Promise<void>;
};

export type ChromeDeps = {
  readonly spawn: (command: string, args: string[]) => ChromeProcess;
  readonly probe: (port: number) => Promise<Endpoint | null>;
  readonly fresh: (path: string) => Promise<void>;
  readonly remove: (path: string) => Promise<void>;
  readonly freePort: () => Promise<number>;
  readonly portFree: (port: number) => Promise<boolean>;
  readonly size: (endpoint: Endpoint) => Promise<void>;
  readonly now: () => number;
  readonly later: (run: () => void, ms: number) => unknown;
  readonly cancel: (handle: unknown) => void;
  readonly wait: (ms: number) => Promise<void>;
};

type Chrome = {
  readonly launch: ChromeLaunch;
  port: number;
  endpoint: Endpoint | null;
  process: ChromeProcess | null;
  state: "starting" | "running" | "stopped";
  ready: Promise<number | null>;
  stopping: boolean;
  restarts: number;
};

export type ChromeHold = "run" | "viewer";

export type ChromeKeeper = {
  start(
    taskId: string,
    launch: ChromeLaunch,
    url?: string,
  ): Promise<number | null>;
  hold(taskId: string, reason: ChromeHold): void;
  release(taskId: string, reason: ChromeHold): void;
  check(taskId: string): void;
  running(taskId: string): boolean;
  starting(taskId: string): boolean;
  endpoint(taskId: string): Endpoint | null;
  stop(taskId: string): Promise<void>;
  stopAll(): Promise<void>;
};

export function chromeKeeper(input: {
  readonly serving: (taskId: string) => boolean;
  readonly changed: (taskId: string, running: boolean) => void;
  readonly deps?: ChromeDeps;
}): ChromeKeeper {
  const deps = input.deps ?? chromeDeps;
  const chromes = new Map<string, Chrome>();
  const ports = new Map<string, number>();
  const holds = new Map<string, Set<ChromeHold>>();
  const released = new Map<string, number>();
  const timers = new Map<string, unknown>();

  const clearTimer = (taskId: string) => {
    const timer = timers.get(taskId);
    if (timer !== undefined) deps.cancel(timer);
    timers.delete(taskId);
  };

  const held = (taskId: string) => (holds.get(taskId)?.size ?? 0) > 0;

  const evaluate = (taskId: string) => {
    clearTimer(taskId);
    const chrome = chromes.get(taskId);
    if (!chrome || chrome.state === "stopped" || held(taskId)) return;
    const keep = input.serving(taskId) ? browserIdleMs : afterRunGrace;
    const due = (released.get(taskId) ?? deps.now()) + keep;
    const wait = due - deps.now();
    if (wait <= 0) {
      void stop(taskId);
      return;
    }
    timers.set(
      taskId,
      deps.later(() => evaluate(taskId), wait),
    );
  };

  const pickPort = async (taskId: string) => {
    const known = ports.get(taskId);
    if (known !== undefined && (await deps.portFree(known))) return known;
    const port = await deps.freePort();
    ports.set(taskId, port);
    return port;
  };

  const exited = (taskId: string, chrome: Chrome, child: ChromeProcess) => {
    if (chrome.process !== child) return;
    chrome.process = null;
    chrome.endpoint = null;
    const wasRunning = chrome.state === "running";
    chrome.state = "stopped";
    if (wasRunning) input.changed(taskId, false);
    const restart =
      chromes.get(taskId) === chrome &&
      !chrome.stopping &&
      wasRunning &&
      holds.get(taskId)?.has("run") === true &&
      chrome.restarts < maxRestarts;
    if (restart) {
      chrome.restarts += 1;
      chrome.ready = launch(taskId, chrome);
      return;
    }
    void deps.remove(chrome.launch.profile).catch(() => undefined);
    if (chromes.get(taskId) !== chrome) return;
    chromes.delete(taskId);
    clearTimer(taskId);
  };

  const launch = async (
    taskId: string,
    chrome: Chrome,
    url?: string,
  ): Promise<number | null> => {
    chrome.state = "starting";
    const prepared = await deps
      .fresh(chrome.launch.profile)
      .then(() => true)
      .catch(() => false);
    if (!prepared || chrome.stopping) return fail(taskId, chrome);
    const port = await pickPort(taskId).catch(() => null);
    if (port === null || chrome.stopping) return fail(taskId, chrome);
    chrome.port = port;
    let gone = false;
    const child = deps.spawn(
      chrome.launch.executable,
      chromeArgs({ ...chrome.launch, port, ...(url ? { url } : {}) }),
    );
    chrome.process = child;
    void child.exited.then(() => {
      gone = true;
      exited(taskId, chrome, child);
    });
    const deadline = deps.now() + startTimeout;
    while (!gone && !chrome.stopping && deps.now() < deadline) {
      const endpoint: Endpoint | null = await deps
        .probe(port)
        .catch(() => null);
      if (endpoint && endpoint.port === port) {
        await deps.size(endpoint).catch(() => undefined);
        if (gone || chrome.stopping || chrome.process !== child) break;
        chrome.endpoint = endpoint;
        chrome.state = "running";
        input.changed(taskId, true);
        evaluate(taskId);
        return port;
      }
      await deps.wait(100);
    }
    if (!gone) {
      child.kill("SIGKILL");
      ports.delete(taskId);
    }
    return fail(taskId, chrome);
  };

  const fail = (taskId: string, chrome: Chrome) => {
    if (chrome.process === null) {
      chrome.state = "stopped";
      if (chromes.get(taskId) === chrome) chromes.delete(taskId);
    }
    return null;
  };

  const stop = async (taskId: string) => {
    const chrome = chromes.get(taskId);
    clearTimer(taskId);
    if (!chrome) return;
    chrome.stopping = true;
    chromes.delete(taskId);
    const child = chrome.process;
    if (!child) return;
    child.kill("SIGTERM");
    const killer = deps.later(() => child.kill("SIGKILL"), stopTimeout);
    await child.exited;
    deps.cancel(killer);
  };

  return {
    start(taskId, launchSpec, url) {
      const current = chromes.get(taskId);
      if (current && current.state !== "stopped") {
        if (current.state === "running") return Promise.resolve(current.port);
        return current.ready;
      }
      const chrome: Chrome = {
        launch: launchSpec,
        port: 0,
        endpoint: null,
        process: null,
        state: "starting",
        ready: Promise.resolve(null),
        stopping: false,
        restarts: 0,
      };
      chromes.set(taskId, chrome);
      released.set(taskId, deps.now());
      chrome.ready = launch(taskId, chrome, url);
      return chrome.ready;
    },
    hold(taskId, reason) {
      const set = holds.get(taskId) ?? new Set<ChromeHold>();
      set.add(reason);
      holds.set(taskId, set);
      const chrome = chromes.get(taskId);
      if (chrome && reason === "run") chrome.restarts = 0;
      evaluate(taskId);
    },
    release(taskId, reason) {
      const set = holds.get(taskId);
      if (!set?.delete(reason)) return;
      if (set.size === 0) {
        holds.delete(taskId);
        released.set(taskId, deps.now());
      }
      evaluate(taskId);
    },
    check: evaluate,
    running: (taskId) => chromes.get(taskId)?.state === "running",
    starting: (taskId) => chromes.get(taskId)?.state === "starting",
    endpoint: (taskId) => {
      const chrome = chromes.get(taskId);
      return chrome?.state === "running" ? chrome.endpoint : null;
    },
    stop,
    async stopAll() {
      await Promise.all([...chromes.keys()].map((taskId) => stop(taskId)));
    },
  };
}

function listenOn(port: number) {
  return new Promise<number | null>((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(null));
    server.listen(port, "127.0.0.1", () => {
      const address = server.address();
      const picked = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(picked || null));
    });
  });
}

type CdpReply = { id?: number; result?: Record<string, unknown> };

export function sizeContents(
  endpoint: Endpoint,
  size: { width: number; height: number } = {
    width: browserViewWidth,
    height: browserViewHeight,
  },
  timeout = 3_000,
) {
  return new Promise<void>((resolve) => {
    const socket = new WebSocket(
      `ws://127.0.0.1:${endpoint.port}${endpoint.path}`,
    );
    let nextId = 0;
    const replies = new Map<number, (reply: CdpReply) => void>();
    const done = () => {
      clearTimeout(timer);
      try {
        socket.close();
      } catch {}
      resolve();
    };
    const timer = setTimeout(done, timeout);
    const send = (method: string, params: Record<string, unknown> = {}) =>
      new Promise<CdpReply>((reply) => {
        const id = ++nextId;
        replies.set(id, reply);
        socket.send(JSON.stringify({ id, method, params }));
      });
    socket.onmessage = (event) => {
      try {
        const message = JSON.parse(String(event.data)) as CdpReply;
        if (typeof message.id !== "number") return;
        replies.get(message.id)?.(message);
        replies.delete(message.id);
      } catch {}
    };
    socket.onerror = done;
    socket.onclose = done;
    socket.onopen = () => {
      void (async () => {
        const targets = await send("Target.getTargets");
        const infos = targets.result?.targetInfos;
        const page = Array.isArray(infos)
          ? (infos as { type?: unknown; targetId?: unknown }[]).find(
              (info) => info.type === "page",
            )
          : undefined;
        if (typeof page?.targetId !== "string") return done();
        const window = await send("Browser.getWindowForTarget", {
          targetId: page.targetId,
        });
        const windowId = window.result?.windowId;
        if (typeof windowId === "number") {
          await send("Browser.setContentsSize", { windowId, ...size });
        }
        done();
      })().catch(done);
    };
  });
}

export const chromeDeps: ChromeDeps = {
  spawn: (command, args) => {
    const child = spawn(command, args, { stdio: "ignore" });
    const exited = new Promise<void>((resolve) => {
      child.once("exit", () => resolve());
      child.once("error", () => resolve());
    });
    return {
      kill: (signal) => {
        try {
          child.kill(signal);
        } catch {}
      },
      exited,
    };
  },
  probe: async (port) => {
    try {
      const response = await fetch(`${browserUrl(port)}/json/version`, {
        signal: AbortSignal.timeout(1_000),
      });
      if (!response.ok) return null;
      const body = (await response.json()) as {
        webSocketDebuggerUrl?: unknown;
      };
      return browserEndpoint(body.webSocketDebuggerUrl);
    } catch {
      return null;
    }
  },
  fresh: async (path) => {
    await rm(path, { recursive: true, force: true });
    await mkdir(path, { recursive: true });
  },
  remove: async (path) => {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        await rm(path, { recursive: true, force: true });
        return;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
  },
  freePort: async () => {
    const port = await listenOn(0);
    if (port === null) throw new Error("No free port");
    return port;
  },
  portFree: async (port) => (await listenOn(port)) === port,
  size: (endpoint) => sizeContents(endpoint),
  now: () => Date.now(),
  later: (run, ms) => setTimeout(run, ms),
  cancel: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};
