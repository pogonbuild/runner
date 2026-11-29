import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vite-plus/test";
import {
  browserCandidates,
  browserDetail,
  browserLauncher,
  browserPackage,
  browserPlan,
  browserServer,
  browserSetting,
  browserState,
  browserVersion,
  finishBrowserCall,
  observeBrowser,
  pageLabel,
  screenshotOf,
  startBrowserCall,
} from "./browser";
import { claudeArgs, claudeMcpConfig } from "./claude-args";
import { parseStreamLine } from "./claude-stream";

const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const profile = "/Users/northwind/Pogon/tasks/t1/@browser";

const ready = (overrides: Partial<Parameters<typeof browserPlan>[0]> = {}) =>
  browserPlan({
    setting: { kind: "auto" },
    local: true,
    executable: chrome,
    profile,
    sandbox: true,
    ...overrides,
  });

const runnerBin = "/Applications/Pogon.app/Contents/Resources/bin/pogon";
const server = (npx: string | null = "/opt/homebrew/bin/npx", port = 51234) =>
  browserServer({ launcher: browserLauncher(npx, runnerBin), port });

const mcpServersOf = (run: Parameters<typeof claudeMcpConfig>[0]) =>
  claudeMcpConfig(run).mcpServers as Record<string, unknown>;

const snapshot = [
  "## Latest page snapshot",
  'uid=1_0 RootWebArea "Northwind" url="http://localhost:5173/settings"',
  "  uid=1_1 main",
  '    uid=1_2 heading "Billing" level="1"',
  '    uid=1_3 "Plan"',
  '    uid=1_11 button "Save changes"',
].join("\n");

describe("browser plan", () => {
  it("plans the installed Chrome headless with the task's own profile", () => {
    expect(ready()).toEqual({
      kind: "ready",
      launch: { executable: chrome, profile, headless: true, sandbox: true },
    });
  });

  it("points Claude's server at the task's own Chrome", () => {
    const { args, command, env } = server();
    expect(command).toBe("/opt/homebrew/bin/npx");
    expect(args.slice(0, 3)).toEqual([
      "--yes",
      "--prefer-offline",
      `${browserPackage}@${browserVersion}`,
    ]);
    expect(args[args.indexOf("--browserUrl") + 1]).toBe(
      "http://127.0.0.1:51234",
    );
    for (const launchOnly of [
      "--headless",
      "--executablePath",
      "--userDataDir",
      "--viewport",
      "--isolated",
      "--autoConnect",
    ]) {
      expect(args).not.toContain(launchOnly);
    }
    expect(args.some((arg) => arg.startsWith("--chromeArg"))).toBe(false);
    expect(args).toContain("--no-usage-statistics");
    expect(env.CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS).toBe("1");
  });

  it("pins an exact version", () => {
    expect(browserVersion).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("shows the window only when asked", () => {
    const plan = ready({ setting: { kind: "headed" } });
    expect(plan.kind === "ready" && plan.launch.headless).toBe(false);
  });

  it("turns Chrome's sandbox off only where the kernel can't run it", () => {
    const plan = ready({ local: false, sandbox: false });
    expect(plan.kind === "ready" && plan.launch.sandbox).toBe(false);
  });

  it("runs the package with the runner's own Bun when npx isn't on PATH", () => {
    const { command, args, env } = server(null);
    expect(command).toBe(runnerBin);
    expect(args.slice(0, 3)).toEqual([
      "x",
      "--bun",
      `${browserPackage}@${browserVersion}`,
    ]);
    expect(env.BUN_BE_BUN).toBe("1");
    expect(args[args.indexOf("--browserUrl") + 1]).toBe(
      "http://127.0.0.1:51234",
    );
  });

  it("explains a missing browser instead of downloading one", () => {
    expect(ready({ executable: null })).toEqual({
      kind: "missing",
      note: expect.stringContaining("didn't find Google Chrome or Chromium"),
    });
    expect(
      ready({
        setting: { kind: "path", path: "/opt/chrome" },
        executable: null,
      }),
    ).toEqual({
      kind: "missing",
      note: expect.stringContaining("POGON_BROWSER points to /opt/chrome"),
    });
  });

  it("stays quiet when the person turned it off", () => {
    expect(ready({ setting: { kind: "off" } })).toEqual({ kind: "off" });
  });

  it("reads POGON_BROWSER", () => {
    expect(browserSetting(undefined)).toEqual({ kind: "auto" });
    expect(browserSetting(" off ")).toEqual({ kind: "off" });
    expect(browserSetting("headed")).toEqual({ kind: "headed" });
    expect(browserSetting("/opt/chrome")).toEqual({
      kind: "path",
      path: "/opt/chrome",
    });
  });

  it("looks for Chrome and Chromium apps, never a profile", () => {
    const mac = browserCandidates("darwin", "/Users/northwind", {
      kind: "auto",
    });
    expect(mac[0]).toBe(chrome);
    expect(mac).toContain(
      "/Users/northwind/Applications/Chromium.app/Contents/MacOS/Chromium",
    );
    expect(mac.every((path) => path.includes(".app/Contents/MacOS/"))).toBe(
      true,
    );
    expect(browserCandidates("linux", "/home/node", { kind: "auto" })[0]).toBe(
      "/usr/bin/chromium-headless-shell",
    );
    expect(browserCandidates("darwin", "/", { kind: "off" })).toEqual([]);
  });

  const upgrades = new URL("../../app/machine/upgrades/", import.meta.url);

  it.skipIf(!existsSync(upgrades))(
    "matches the version the cloud machine upgrades cache",
    () => {
      const pins = readdirSync(upgrades)
        .filter((name) => name.endsWith(".sh"))
        .toSorted()
        .flatMap((name) =>
          [
            ...readFileSync(new URL(name, upgrades), "utf8").matchAll(
              new RegExp(`${browserPackage}@([\\w.-]+)`, "g"),
            ),
          ].map((match) => match[1]),
        );
      expect(pins.at(-1)).toBe(browserVersion);
    },
  );
});

describe("claudeArgs with a browser", () => {
  const run = {
    prompt: "Fix the settings page",
    sessionId: "session-1",
    mcpUrl: "http://127.0.0.1:4000/mcp/t1",
    mcpSecret: "run-secret",
    addDirs: [],
  };

  it("adds the browser next to Pogon's own server", () => {
    const browser = server();
    const servers = mcpServersOf({ ...run, browser });
    expect(Object.keys(servers)).toEqual(["pogon", "browser"]);
    expect(servers.browser).toEqual(browser);
  });

  it("leaves it out without a browser", () => {
    expect(Object.keys(mcpServersOf(run))).toEqual(["pogon"]);
  });

  it("never allows browser tools up front", () => {
    const args = claudeArgs({ ...run, browser: server() }, "/run");
    const allowed = args.slice(args.indexOf("--allowedTools") + 1);
    expect(allowed.some((tool) => tool.includes("browser"))).toBe(false);
  });
});

describe("browser lines", () => {
  it("names the page and the element Claude acts on", () => {
    const state = browserState();
    expect(
      startBrowserCall(state, {
        id: "t1",
        name: "mcp__browser__navigate_page",
        input: { pageId: 1, type: "url", url: "http://localhost:5173/" },
        top: true,
      }),
    ).toBe("localhost:5173");
    finishBrowserCall(
      state,
      "t1",
      "Successfully navigated to http://localhost:5173/.\n## Pages\n1: Northwind (http://localhost:5173/settings) [selected]",
    );
    expect(state.url).toBe("http://localhost:5173/settings");
    observeBrowser(state, snapshot);
    expect(
      startBrowserCall(state, {
        id: "t2",
        name: "mcp__browser__click",
        input: { pageId: 1, uid: "1_11" },
        top: true,
      }),
    ).toBe('button "Save changes"');
    expect(
      startBrowserCall(state, {
        id: "t3",
        name: "mcp__browser__take_screenshot",
        input: { pageId: 1 },
        top: true,
      }),
    ).toBe("localhost:5173/settings");
    expect(
      startBrowserCall(state, {
        id: "t4",
        name: "mcp__browser__navigate_page",
        input: { pageId: 1, type: "back" },
        top: true,
      }),
    ).toBe("back");
  });

  it("never shows what Claude types into a field", () => {
    const state = browserState();
    observeBrowser(state, 'uid=2_4 textbox "Card number"');
    expect(
      startBrowserCall(state, {
        id: "t1",
        name: "mcp__browser__fill",
        input: { uid: "2_4", value: "4242 4242 4242 4242" },
        top: true,
      }),
    ).toBe('textbox "Card number"');
  });

  it("reads a blank page from the page list", () => {
    const state = browserState();
    observeBrowser(state, "## Pages\n1: about:blank [selected]");
    expect(state.url).toBe("about:blank");
  });

  it("shortens page addresses", () => {
    expect(pageLabel("http://localhost:5173/")).toBe("localhost:5173");
    expect(pageLabel("https://northwind.dev/settings?tab=billing")).toBe(
      "northwind.dev/settings?tab=billing",
    );
  });

  it("describes an approval by its target", () => {
    const state = browserState();
    observeBrowser(state, snapshot);
    expect(browserDetail("mcp__browser__click", { uid: "1_11" }, state)).toBe(
      'button "Save changes"',
    );
    expect(browserDetail("mcp__browser__list_pages", {}, state)).toBeNull();
    expect(browserDetail("Bash", { command: "ls" }, state)).toBeNull();
  });
});

const jpeg = "/9j/4AAQSkZJRgABAQAAAQABAAD";

describe("screenshots from the stream", () => {
  const worktrees = [
    {
      repo: "northwind/web",
      branch: "pogon/eng-1-settings",
      path: "/work/.pogon/tasks/t1/web",
    },
  ];
  const toolUse = (id: string, name: string, parent?: string) =>
    JSON.stringify({
      type: "assistant",
      ...(parent ? { parent_tool_use_id: parent } : {}),
      message: {
        content: [{ type: "tool_use", id, name, input: { pageId: 1 } }],
      },
    });
  const imageResult = (id: string, data = jpeg, type = "image/jpeg") =>
    JSON.stringify({
      type: "user",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: id,
            content: [
              {
                type: "text",
                text: "Took a screenshot of the current page's viewport.",
              },
              {
                type: "image",
                source: { type: "base64", media_type: type, data },
              },
            ],
          },
        ],
      },
    });

  it("picks up the image Claude Code got back from the browser", () => {
    const state = browserState();
    const [tool] = parseStreamLine(
      toolUse("toolu_1", "mcp__browser__take_screenshot"),
      worktrees,
      state,
    );
    expect(tool).toEqual({
      kind: "tool",
      line: {
        tool: "mcp__browser__take_screenshot",
        target: "",
        id: "toolu_1",
      },
      edits: false,
    });
    expect(parseStreamLine(imageResult("toolu_1"), worktrees, state)).toEqual([
      {
        kind: "output",
        result: {
          id: "toolu_1",
          output: "Took a screenshot of the current page's viewport.",
        },
        screenshot: { type: "image/jpeg", data: jpeg },
      },
    ]);
  });

  it("ignores images from other tools and from subagents", () => {
    const state = browserState();
    parseStreamLine(
      toolUse("toolu_1", "mcp__paper__get_screenshot"),
      worktrees,
      state,
    );
    expect(
      parseStreamLine(imageResult("toolu_1"), worktrees, state)[0],
    ).not.toHaveProperty("screenshot");
    parseStreamLine(
      toolUse("toolu_2", "mcp__browser__take_screenshot", "toolu_agent"),
      worktrees,
      state,
    );
    expect(
      parseStreamLine(imageResult("toolu_2"), worktrees, state)[0],
    ).not.toHaveProperty("screenshot");
  });

  it("leaves images alone when the run has no browser", () => {
    parseStreamLine(
      toolUse("toolu_1", "mcp__browser__take_screenshot"),
      worktrees,
    );
    expect(
      parseStreamLine(imageResult("toolu_1"), worktrees)[0],
    ).not.toHaveProperty("screenshot");
  });

  it("skips images over 1 MB or of other types", () => {
    const big = "A".repeat(1_400_000);
    expect(
      screenshotOf([
        {
          type: "image",
          source: { type: "base64", media_type: "image/png", data: big },
        },
      ]),
    ).toBeNull();
    expect(
      screenshotOf([
        {
          type: "image",
          source: { type: "base64", media_type: "image/gif", data: jpeg },
        },
      ]),
    ).toBeNull();
    expect(
      screenshotOf([
        {
          type: "image",
          source: { type: "base64", media_type: "image/png", data: jpeg },
        },
      ]),
    ).toEqual({ type: "image/png", data: jpeg });
  });
});
