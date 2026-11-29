import { describe, expect, it } from "vite-plus/test";
import { newerVersion, updateCommand, updaterFor } from "./updates";
import {
  decodeSettingsMap,
  decorateHarness,
  expandHome,
  useHarnessSettings,
} from "./settings";
import { claudeAuth } from "./claude";

describe("updaterFor", () => {
  it("knows the CLIs Pogon can update and the ones it can't", () => {
    expect(
      updaterFor("codex", "/Applications/ChatGPT.app/Contents/Resources/codex"),
    ).toBe("app");
    expect(
      updaterFor("codex", "/opt/homebrew/Cellar/codex/0.170.0/bin/codex"),
    ).toBe("brew");
    expect(
      updaterFor(
        "codex",
        "/usr/local/lib/node_modules/@openai/codex/bin/codex.js",
      ),
    ).toBe("npm");
    expect(updaterFor("codex", "/home/me/bin/codex")).toBeUndefined();
    expect(
      updaterFor("claude", "/Users/me/.local/share/claude/versions/2.1.327"),
    ).toBe("self");
    expect(updateCommand("claude", "self", "claude")).toEqual([
      "claude",
      "update",
    ]);
    expect(updateCommand("codex", "app", "codex")).toBeNull();
  });

  it("compares versions by their numbers", () => {
    expect(newerVersion("0.155.0-alpha.9", "0.170.0")).toBe(true);
    expect(newerVersion("2.1.327", "2.1.327")).toBe(false);
    expect(newerVersion("2.1.330", "2.1.327")).toBe(false);
    expect(newerVersion(undefined, "1.0.0")).toBe(false);
  });
});

describe("harness settings", () => {
  it("reads only known harnesses and valid settings from the file", () => {
    expect(
      decodeSettingsMap(
        JSON.stringify({
          codex: { enabled: false, home: " ~/.codex-work " },
          gemini: { enabled: false },
          claude: { args: "not a list" },
        }),
      ),
    ).toEqual({ codex: { enabled: false, home: "~/.codex-work" } });
    expect(decodeSettingsMap("not json")).toEqual({});
    expect(expandHome("~/.codex", "/Users/me")).toBe("/Users/me/.codex");
  });

  it("decorates what a harness reports with its settings", () => {
    useHarnessSettings({ codex: { enabled: false, favorites: ["b"] } });
    const decorated = decorateHarness({
      id: "codex",
      models: [
        { id: "a", label: "A", efforts: [] },
        { id: "b", label: "B", efforts: [] },
      ],
    });
    expect(decorated.enabled).toBe(false);
    expect(decorated.models?.map((model) => model.id)).toEqual(["b", "a"]);
    useHarnessSettings({});
    expect(decorateHarness({ id: "claude" }).enabled).toBe(true);
  });
});

describe("claudeAuth", () => {
  it("keeps the sign-in state, method and plan and nothing else", () => {
    expect(
      claudeAuth(
        JSON.stringify({
          loggedIn: true,
          authMethod: "claude.ai",
          subscriptionType: "max",
          email: "someone@northwind.dev",
        }),
      ),
    ).toEqual({ signedIn: true, method: "claude.ai", plan: "max" });
    expect(claudeAuth("nope")).toEqual({});
  });
});
