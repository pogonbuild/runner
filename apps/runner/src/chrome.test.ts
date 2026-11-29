import { browserIdleMs } from "@pogon/protocol";
import { describe, expect, it } from "vite-plus/test";
import {
  afterRunGrace,
  type ChromeDeps,
  type ChromeLaunch,
  chromeArgs,
  chromeKeeper,
  headlessShell,
} from "./chrome";

const launch: ChromeLaunch = {
  executable: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  profile: "/Users/northwind/Pogon/tasks/t1/@browser",
  headless: true,
  sandbox: true,
};

describe("Chrome's command line", () => {
  it("runs headless on the task's profile with a fixed debugging port", () => {
    const args = chromeArgs({ ...launch, port: 51234 });
    expect(args).toContain(
      "--user-data-dir=/Users/northwind/Pogon/tasks/t1/@browser",
    );
    expect(args).toContain("--remote-debugging-port=51234");
    expect(args).toContain("--headless=new");
    expect(args).toContain("--use-mock-keychain");
    expect(args).toContain("--password-store=basic");
    expect(args).toContain("--disable-extensions");
    expect(args).not.toContain("--no-sandbox");
    expect(args.at(-1)).toBe("about:blank");
  });

  it("opens the page the person asked for, never a flag", () => {
    expect(
      chromeArgs({ ...launch, port: 1, url: "http://localhost:3000/" }).at(-1),
    ).toBe("http://localhost:3000/");
    for (const url of ["--remote-allow-origins=*", "file:///etc/passwd"]) {
      expect(chromeArgs({ ...launch, port: 1, url }).at(-1)).toBe(
        "about:blank",
      );
    }
  });

  it("uses the shell's own headless flag and drops the sandbox only when asked", () => {
    const shell = "/usr/bin/chromium-headless-shell";
    expect(headlessShell(shell)).toBe(true);
    expect(headlessShell(launch.executable)).toBe(false);
    const args = chromeArgs({
      ...launch,
      executable: shell,
      sandbox: false,
      port: 9,
    });
    expect(args).toContain("--headless");
    expect(args).not.toContain("--headless=new");
    expect(args).toContain("--no-sandbox");
    expect(
      chromeArgs({ ...launch, headless: false, port: 9 }).some((arg) =>
        arg.startsWith("--headless"),
      ),
    ).toBe(false);
  });
});

function fakes() {
  let now = 1_000;
  const timers: { at: number; run: () => void; id: number }[] = [];
  let ids = 0;
  const listening = new Set<number>();
  const spawned: {
    args: string[];
    signals: string[];
    exit: () => void;
  }[] = [];
  const removed: string[] = [];
  let nextPort = 51_000;
  const deps: ChromeDeps = {
    spawn: (_command, args) => {
      let exit = () => undefined as void;
      const exited = new Promise<void>((resolve) => {
        exit = resolve;
      });
      const entry = { args, signals: [] as string[], exit };
      spawned.push(entry);
      return {
        kill: (signal) => {
          entry.signals.push(signal);
          if (signal === "SIGTERM" || signal === "SIGKILL") exit();
        },
        exited,
      };
    },
    probe: async (port) =>
      listening.has(port) ? { port, path: "/devtools/browser/abc" } : null,
    fresh: async () => undefined,
    remove: async (path) => {
      removed.push(path);
    },
    freePort: async () => nextPort++,
    portFree: async () => true,
    size: async () => undefined,
    now: () => now,
    later: (run, ms) => {
      const id = ++ids;
      timers.push({ at: now + ms, run, id });
      return id;
    },
    cancel: (handle) => {
      const index = timers.findIndex((timer) => timer.id === handle);
      if (index >= 0) timers.splice(index, 1);
    },
    wait: async (ms) => {
      now += ms;
    },
  };
  const ready = (port: number) => listening.add(port);
  return {
    deps,
    spawned,
    removed,
    ready,
    advance(ms: number) {
      now += ms;
      for (const timer of timers.filter((entry) => entry.at <= now)) {
        timers.splice(timers.indexOf(timer), 1);
        timer.run();
      }
    },
  };
}

async function settle() {
  for (let index = 0; index < 20; index++) await Promise.resolve();
}

describe("the task's Chrome", () => {
  it("starts once, answers with its port and tells the views", async () => {
    const fake = fakes();
    const changes: [string, boolean][] = [];
    const keeper = chromeKeeper({
      deps: fake.deps,
      serving: () => false,
      changed: (taskId, running) => changes.push([taskId, running]),
    });
    fake.ready(51_000);
    keeper.hold("t1", "run");
    const port = await keeper.start("t1", launch);
    expect(port).toBe(51_000);
    expect(await keeper.start("t1", launch)).toBe(51_000);
    expect(fake.spawned).toHaveLength(1);
    expect(fake.spawned[0]!.args).toContain("--remote-debugging-port=51000");
    expect(keeper.running("t1")).toBe(true);
    expect(keeper.endpoint("t1")).toEqual({
      port: 51_000,
      path: "/devtools/browser/abc",
    });
    expect(changes).toEqual([["t1", true]]);
  });

  it("closes a minute after the run without viewers or a dev server", async () => {
    const fake = fakes();
    const changes: boolean[] = [];
    const keeper = chromeKeeper({
      deps: fake.deps,
      serving: () => false,
      changed: (_taskId, running) => changes.push(running),
    });
    fake.ready(51_000);
    keeper.hold("t1", "run");
    await keeper.start("t1", launch);
    fake.advance(10 * 60_000);
    expect(keeper.running("t1")).toBe(true);
    keeper.release("t1", "run");
    fake.advance(afterRunGrace - 1);
    expect(keeper.running("t1")).toBe(true);
    fake.advance(1);
    await settle();
    expect(fake.spawned[0]!.signals).toEqual(["SIGTERM"]);
    expect(keeper.running("t1")).toBe(false);
    expect(changes).toEqual([true, false]);
    expect(fake.removed).toEqual([launch.profile]);
  });

  it("stays while someone watches, then for 15 minutes while a dev server runs", async () => {
    const fake = fakes();
    let serving = false;
    const keeper = chromeKeeper({
      deps: fake.deps,
      serving: () => serving,
      changed: () => undefined,
    });
    fake.ready(51_000);
    keeper.hold("t1", "run");
    await keeper.start("t1", launch);
    keeper.hold("t1", "viewer");
    keeper.release("t1", "run");
    fake.advance(60 * 60_000);
    expect(keeper.running("t1")).toBe(true);
    keeper.release("t1", "viewer");
    serving = true;
    fake.advance(afterRunGrace);
    expect(keeper.running("t1")).toBe(true);
    fake.advance(browserIdleMs - afterRunGrace);
    await settle();
    expect(keeper.running("t1")).toBe(false);
  });

  it("starts again on the same port when it dies during a run", async () => {
    const fake = fakes();
    const changes: boolean[] = [];
    const keeper = chromeKeeper({
      deps: fake.deps,
      serving: () => false,
      changed: (_taskId, running) => changes.push(running),
    });
    fake.ready(51_000);
    keeper.hold("t1", "run");
    await keeper.start("t1", launch);
    fake.spawned[0]!.exit();
    await settle();
    expect(fake.spawned).toHaveLength(2);
    expect(fake.spawned[1]!.args).toContain("--remote-debugging-port=51000");
    expect(changes).toEqual([true, false, true]);
    expect(fake.removed).toEqual([]);
  });

  it("gives up when Chrome never opens its debugging port", async () => {
    const fake = fakes();
    const keeper = chromeKeeper({
      deps: fake.deps,
      serving: () => false,
      changed: () => undefined,
    });
    expect(await keeper.start("t1", launch)).toBeNull();
    expect(fake.spawned[0]!.signals).toEqual(["SIGKILL"]);
    await settle();
    expect(keeper.running("t1")).toBe(false);
    expect(keeper.starting("t1")).toBe(false);
  });

  it("stops every Chrome when the runner stops", async () => {
    const fake = fakes();
    const keeper = chromeKeeper({
      deps: fake.deps,
      serving: () => false,
      changed: () => undefined,
    });
    fake.ready(51_000);
    keeper.hold("t1", "viewer");
    await keeper.start("t1", launch, "http://localhost:3000/");
    expect(fake.spawned[0]!.args.at(-1)).toBe("http://localhost:3000/");
    await keeper.stopAll();
    expect(fake.spawned[0]!.signals).toEqual(["SIGTERM"]);
    expect(keeper.running("t1")).toBe(false);
  });
});
