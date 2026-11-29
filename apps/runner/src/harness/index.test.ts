import * as BunChildProcessSpawner from "@effect/platform-bun/BunChildProcessSpawner";
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import * as BunPath from "@effect/platform-bun/BunPath";
import { capabilityList, type HarnessInfo } from "@pogon/protocol";
import { Effect, Layer } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { claudeHarness } from "./claude";
import { codexHarness } from "./codex";
import { fakeHarness } from "./fake-harness";
import {
  type Harness,
  harnessFor,
  harnessRegistry,
  probeEvery,
  probeHarnesses,
  registered,
  reprobeAfter,
  reprobeEveryMs,
  reprobeSoonMs,
} from "./index";

function fake(id: Harness["id"], found: () => HarnessInfo | null): Harness {
  return fakeHarness(id, { probe: found });
}

const services = BunChildProcessSpawner.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
);
const run = <A>(effect: Effect.Effect<A, never, never>) =>
  Effect.runPromise(effect);

describe("the harness registry", () => {
  it("runs Claude when a task names no harness", () => {
    expect(harnessFor(harnessRegistry, undefined)).toBe(claudeHarness);
    expect(harnessFor(harnessRegistry, "claude")).toBe(claudeHarness);
  });

  it("registers Codex next to Claude, and only what is registered runs", () => {
    expect(harnessFor(harnessRegistry, "codex")).toBe(codexHarness);
    expect(registered(harnessRegistry).map((harness) => harness.id)).toEqual([
      "claude",
      "codex",
    ]);
    expect(harnessFor({ claude: claudeHarness }, "codex")).toBeNull();
    const codex = fake("codex", () => null);
    expect(harnessFor({ claude: claudeHarness, codex }, "codex")).toBe(codex);
  });

  it("lists only the harnesses that are installed", async () => {
    const registry = {
      claude: fake("claude", () => ({ id: "claude", version: "2.1.327" })),
      codex: fake("codex", () => null),
    };
    expect(
      await run(probeHarnesses(registry).pipe(Effect.provide(services))),
    ).toEqual([{ id: "claude", version: "2.1.327" }]);
  });

  it("probes again only once the interval passes", async () => {
    let probes = 0;
    const registry = {
      claude: fake("claude", () => {
        probes += 1;
        return { id: "claude", version: String(probes) };
      }),
    };
    const cached = await run(
      probeEvery(registry, 60_000).pipe(Effect.provide(services)),
    );
    await run(cached.pipe(Effect.provide(services)));
    expect(probes).toBe(1);
    const fresh = await run(
      probeEvery(registry, 0).pipe(Effect.provide(services)),
    );
    const found = await run(fresh.pipe(Effect.provide(services)));
    expect(found).toEqual([{ id: "claude", version: "3" }]);
  });

  it("probes again sooner while a harness waits for its sign-in", () => {
    expect(reprobeAfter([{ id: "claude", version: "1" }])).toBe(reprobeEveryMs);
    expect(
      reprobeAfter([
        { id: "claude", version: "1" },
        { id: "codex", signedIn: true },
      ]),
    ).toBe(reprobeEveryMs);
    expect(reprobeAfter([{ id: "codex", signedIn: false }])).toBe(
      reprobeSoonMs,
    );
    expect(
      reprobeAfter([{ id: "codex", signedIn: false, enabled: false }]),
    ).toBe(reprobeEveryMs);
    expect(reprobeAfter([{ id: "codex", signedIn: false }], 10_000)).toBe(
      10_000,
    );
  });

  it("picks up a fresh sign-in before the long interval passes", async () => {
    let probes = 0;
    let signedIn = false;
    const registry = {
      claude: fake("claude", () => ({ id: "claude", version: "1" })),
      codex: fake("codex", () => {
        probes += 1;
        return { id: "codex", version: "0.170.0", signedIn };
      }),
    };
    const probe = await run(
      probeEvery(registry, 60_000, 0).pipe(Effect.provide(services)),
    );
    signedIn = true;
    const found = await run(probe.pipe(Effect.provide(services)));
    expect(probes).toBe(2);
    expect(found.find((info) => info.id === "codex")?.signedIn).toBe(true);
    await run(probe.pipe(Effect.provide(services)));
    expect(probes).toBe(2);
  });

  it("advertises Claude's capabilities by name", () => {
    expect(capabilityList(claudeHarness.capabilities)).toEqual([
      "queue",
      "backgroundWork",
      "commandApproval",
      "fileChangeApproval",
      "structuredQuestions",
      "planMode",
      "sessionResume",
      "sessionFork",
      "budget",
      "usage",
      "cost",
    ]);
  });
});

describe("probing again after a settings change", () => {
  it("probes right away when the settings move on", async () => {
    const { requestReprobe } = await import("./settings");
    let probes = 0;
    const registry = {
      claude: fake("claude", () => {
        probes += 1;
        return { id: "claude", version: String(probes) };
      }),
    };
    const cached = await run(
      probeEvery(registry, 60_000).pipe(Effect.provide(services)),
    );
    await run(cached.pipe(Effect.provide(services)));
    expect(probes).toBe(1);
    requestReprobe();
    await run(cached.pipe(Effect.provide(services)));
    expect(probes).toBe(2);
  });
});
