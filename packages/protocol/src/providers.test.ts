import { describe, expect, it } from "vite-plus/test";
import type { HarnessModel } from "./harness";
import { offersHarness, runsHarness } from "./harness";
import { applyModelPrefs, cleanSettings } from "./providers";

const model = (id: string): HarnessModel => ({ id, label: id, efforts: [] });

describe("applyModelPrefs", () => {
  it("pins favorites, follows the saved order and flags hidden models", () => {
    const models = [model("a"), model("b"), model("c"), model("d")];
    const result = applyModelPrefs(models, {
      favorites: ["c"],
      hidden: ["b"],
      order: ["d", "a"],
    });
    expect(result.map((entry) => entry.id)).toEqual(["c", "d", "a", "b"]);
    expect(result[0]?.favorite).toBe(true);
    expect(result.find((entry) => entry.id === "b")?.hidden).toBe(true);
  });

  it("adds custom models once and never hides a favorite", () => {
    const result = applyModelPrefs([model("a")], {
      custom: [{ id: "a" }, { id: "proxy-1", label: "Proxy" }],
      favorites: ["a"],
      hidden: ["a"],
    });
    expect(result).toEqual([
      { id: "a", label: "a", efforts: [], favorite: true },
      { id: "proxy-1", label: "Proxy", efforts: [], custom: true },
    ]);
  });
});

describe("cleanSettings", () => {
  it("trims, dedupes and drops what is empty", () => {
    expect(
      cleanSettings({
        enabled: true,
        binary: "  ",
        home: " ~/.codex ",
        args: [" -c", "", "x=1 "],
        favorites: ["a", "a", " "],
        custom: [{ id: "bad id" }, { id: "ok", label: " " }, { id: "ok" }],
      }),
    ).toEqual({
      home: "~/.codex",
      args: ["-c", "x=1"],
      favorites: ["a"],
      custom: [{ id: "ok" }],
    });
  });
});

describe("turning a harness off", () => {
  it("stops routing to it, Claude included", () => {
    const off = [{ id: "claude" as const, enabled: false }];
    expect(runsHarness(off, "claude")).toBe(false);
    expect(offersHarness(off, "claude")).toBe(false);
    expect(runsHarness([{ id: "claude" as const }], "claude")).toBe(true);
    expect(
      offersHarness([{ id: "claude" as const, signedIn: false }], "claude"),
    ).toBe(true);
    expect(
      runsHarness([{ id: "codex" as const, enabled: false }], "codex"),
    ).toBe(false);
  });
});

describe("publicHarness", () => {
  it("drops what only the machine's owner should see", async () => {
    const { publicHarness } = await import("./providers");
    expect(
      publicHarness({
        id: "codex",
        version: "0.170.0",
        path: "/Users/me/bin/codex",
        settings: { args: ["-c", "secret=1"] },
      }),
    ).toEqual({ id: "codex", version: "0.170.0" });
  });
});
