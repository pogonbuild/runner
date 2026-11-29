import { Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";
import {
  capabilityList,
  claudeCatalog,
  claudeModels,
  cloudBlock,
  defaultClaudeModel,
  harnessBlock,
  harnessLabel,
  harnessModel,
  isHarness,
  isToolLink,
  macBlock,
  RoomMessageJson,
  RunnerMessageJson,
  runsHarness,
  runsInCloud,
} from "./index";

describe("harnesses", () => {
  it("runs Codex in the cloud only once it is signed in there", () => {
    expect(runsInCloud(undefined, undefined)).toBe(true);
    expect(runsInCloud("claude", [])).toBe(true);
    expect(runsInCloud("codex", undefined)).toBe(false);
    expect(runsInCloud("codex", [{ id: "claude" }])).toBe(false);
    expect(runsInCloud("codex", [{ id: "codex" }])).toBe(false);
    expect(runsInCloud("codex", [{ id: "codex", signedIn: false }])).toBe(
      false,
    );
    expect(runsInCloud("codex", [{ id: "codex", signedIn: true }])).toBe(true);
    expect(
      runsInCloud("codex", [{ id: "codex", signedIn: true, enabled: false }]),
    ).toBe(false);
  });

  it("knows Claude and Codex", () => {
    expect(isHarness("claude")).toBe(true);
    expect(isHarness("codex")).toBe(true);
    expect(isHarness("gemini")).toBe(false);
    expect(harnessLabel(undefined)).toBe("Claude Code");
    expect(harnessLabel("codex")).toBe("Codex");
  });

  it("lists every Claude model once, with the default marked", () => {
    expect(claudeCatalog.map((model) => model.id)).toEqual([...claudeModels]);
    expect(
      claudeCatalog.filter((model) => model.isDefault).map((model) => model.id),
    ).toEqual([defaultClaudeModel]);
    expect(
      claudeCatalog.find((model) => model.id === "claude-sonnet-5-5")
        ?.defaultEffort,
    ).toBe("high");
  });

  it("runs Claude anywhere and other harnesses only where signed in", () => {
    expect(runsHarness(undefined, undefined)).toBe(true);
    expect(runsHarness(undefined, "claude")).toBe(true);
    expect(runsHarness(undefined, "codex")).toBe(false);
    expect(runsHarness([{ id: "claude" }], "codex")).toBe(false);
    expect(runsHarness([{ id: "codex", signedIn: false }], "codex")).toBe(
      false,
    );
    expect(runsHarness([{ id: "codex", signedIn: true }], "codex")).toBe(true);
    expect(runsHarness([{ id: "codex" }], "codex")).toBe(true);
  });

  it("checks models per harness", () => {
    expect(harnessModel(undefined, undefined)).toBeUndefined();
    expect(harnessModel("claude", "claude-haiku-5-5")).toBe("claude-haiku-5-5");
    expect(harnessModel("claude", "gpt-6-sol")).toBe(defaultClaudeModel);
    expect(harnessModel("codex", " gpt-6-sol ")).toBe("gpt-6-sol");
    expect(harnessModel("codex", " ")).toBeUndefined();
  });

  it("names the capabilities that are on", () => {
    expect(
      capabilityList({
        steer: false,
        queue: true,
        backgroundWork: true,
        commandApproval: false,
        fileChangeApproval: false,
        structuredQuestions: false,
        planMode: true,
        sessionResume: false,
        sessionFork: false,
        budget: false,
        usage: false,
        cost: false,
      }),
    ).toEqual(["queue", "backgroundWork", "planMode"]);
  });
});

describe("where a harness can run", () => {
  const codexIn = [{ id: "codex" as const, signedIn: true }];
  const signedOut = [{ id: "codex" as const, signedIn: false }];
  const cloudReason =
    "Codex isn't signed in on your cloud machine. Sign in under Settings, Agents.";

  it("always runs Claude in the cloud and on a Mac that has it on", () => {
    for (const target of ["local", "cloud", "fallback"] as const) {
      expect(harnessBlock("claude", target, {})).toBeNull();
      expect(
        harnessBlock(undefined, target, { mac: [], cloud: [] }),
      ).toBeNull();
    }
    expect(
      harnessBlock("claude", "cloud", {
        cloud: [{ id: "claude", enabled: false }],
      }),
    ).toBeNull();
    expect(
      harnessBlock("claude", "local", {
        mac: [{ id: "claude", enabled: false }],
      }),
    ).toBe("Turned off in Settings, Agents");
    expect(
      macBlock("claude", [{ id: "claude", enabled: false }, { id: "claude" }]),
    ).toBeNull();
  });

  it("runs Codex in the cloud only once it is signed in there", () => {
    expect(harnessBlock("codex", "cloud", { mac: codexIn })).toBe(cloudReason);
    expect(harnessBlock("codex", "cloud", { cloud: [{ id: "codex" }] })).toBe(
      cloudReason,
    );
    expect(harnessBlock("codex", "cloud", { cloud: signedOut })).toBe(
      cloudReason,
    );
    expect(harnessBlock("codex", "cloud", { cloud: codexIn })).toBeNull();
    expect(
      cloudBlock("codex", [{ id: "codex", signedIn: true, enabled: false }]),
    ).toBe(
      "Codex is turned off on your cloud machine. Turn it on under Settings, Agents.",
    );
  });

  it("says what a Mac needs before it can run Codex", () => {
    expect(harnessBlock("codex", "local", {})).toBe(
      "Install Codex on your Mac",
    );
    expect(harnessBlock("codex", "local", { mac: [{ id: "claude" }] })).toBe(
      "Install Codex on your Mac",
    );
    expect(harnessBlock("codex", "local", { mac: signedOut })).toBe(
      "Run codex login on your Mac",
    );
    expect(
      harnessBlock("codex", "local", {
        mac: [{ id: "codex", signedIn: true, enabled: false }],
      }),
    ).toBe("Turned off in Settings, Agents");
    expect(
      harnessBlock("codex", "local", { mac: [{ id: "codex" }] }),
    ).toBeNull();
    expect(
      harnessBlock("codex", "local", { mac: [...signedOut, ...codexIn] }),
    ).toBeNull();
    expect(macBlock("codex", signedOut, "computer")).toBe(
      "Run codex login on your computer",
    );
  });

  it("runs Mac, then cloud wherever either machine can take it", () => {
    expect(
      harnessBlock("codex", "fallback", { mac: codexIn, cloud: [] }),
    ).toBeNull();
    expect(
      harnessBlock("codex", "fallback", { mac: [], cloud: codexIn }),
    ).toBeNull();
    expect(
      harnessBlock("codex", "fallback", { mac: signedOut, cloud: [] }),
    ).toBe("Run codex login on your Mac");
    expect(harnessBlock("codex", "fallback", { cloud: signedOut })).toBe(
      cloudReason,
    );
  });
});

describe("harness messages", () => {
  it("round-trips a hello that lists its harnesses", () => {
    const hello = {
      _tag: "RunnerHello",
      protocol: 13,
      runnerVersion: "0.2.0",
      hostname: "northwind-mbp",
      os: "macOS 26",
      arch: "arm64",
      claudeVersion: "2.1.327",
      harnesses: [
        { id: "claude", version: "2.1.327", models: [...claudeCatalog] },
        {
          id: "codex",
          version: "0.155.0",
          signedIn: true,
          models: [
            {
              id: "gpt-6-sol",
              label: "GPT-6 Sol",
              efforts: ["low", "medium", "high"],
              defaultEffort: "medium",
              isDefault: true,
            },
          ],
          features: ["steer"],
        },
      ],
      slots: 2,
      repos: [],
    } as const;
    const json = Schema.encodeSync(RunnerMessageJson)(hello);
    expect(Schema.decodeUnknownSync(RunnerMessageJson)(json)).toEqual(hello);
  });

  it("takes a run for another harness with any model name", () => {
    const run = Schema.decodeUnknownSync(RoomMessageJson)(
      '{"_tag":"RunTask","taskId":"t","identifier":"NW-1","title":"a","brief":"b","repos":[],"harness":"codex","model":"gpt-6-sol"}',
    );
    expect(run._tag === "RunTask" && [run.harness, run.model]).toEqual([
      "codex",
      "gpt-6-sol",
    ]);
  });

  it("refuses an unknown harness", () => {
    expect(() =>
      Schema.decodeUnknownSync(RoomMessageJson)(
        '{"_tag":"RunTask","taskId":"t","identifier":"NW-1","title":"a","brief":"b","repos":[],"harness":"gemini"}',
      ),
    ).toThrow();
  });

  it("only carries https links on tool rows", () => {
    expect(isToolLink("https://claude.ai/code/artifact/abc")).toBe(true);
    expect(isToolLink("javascript:alert(1)")).toBe(false);
    expect(isToolLink("http://example.com")).toBe(false);
    expect(() =>
      Schema.decodeUnknownSync(RunnerMessageJson)(
        '{"_tag":"TaskProgress","taskId":"t","toolResult":{"id":"x","link":"javascript:alert(1)"}}',
      ),
    ).toThrow();
    const progress = Schema.decodeUnknownSync(RunnerMessageJson)(
      '{"_tag":"TaskProgress","taskId":"t","toolResult":{"id":"x","output":"Published","link":"https://claude.ai/code/artifact/abc"}}',
    );
    expect(progress._tag === "TaskProgress" && progress.toolResult?.link).toBe(
      "https://claude.ai/code/artifact/abc",
    );
  });
});
