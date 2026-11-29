import {
  defaultHarness,
  type Harness as HarnessId,
  type HarnessInfo,
  harnessOn,
} from "@pogon/protocol";
import { Clock, Effect, Ref } from "effect";
import { claudeHarness } from "./claude";
import { codexHarness } from "./codex";
import { settingsGeneration } from "./settings";
import type { Harness } from "./harness";

export type {
  Harness,
  HarnessAsk,
  HarnessEvent,
  HarnessHandle,
  HarnessOutcome,
  HarnessSink,
  HarnessSpec,
} from "./harness";

export type HarnessRegistry = { readonly claude: Harness } & {
  readonly [Id in Exclude<HarnessId, "claude">]?: Harness;
};

export const harnessRegistry: HarnessRegistry = {
  claude: claudeHarness,
  codex: codexHarness,
};

export function harnessFor(
  registry: HarnessRegistry,
  id: HarnessId | undefined,
): Harness | null {
  return registry[id ?? defaultHarness] ?? null;
}

export function registered(registry: HarnessRegistry): Harness[] {
  return Object.values(registry).filter(
    (harness): harness is Harness => harness !== undefined,
  );
}

export const probeHarnesses = (registry: HarnessRegistry = harnessRegistry) =>
  Effect.forEach(registered(registry), (harness) => harness.probe(), {
    concurrency: "unbounded",
  }).pipe(
    Effect.map((found) =>
      found.filter((info): info is HarnessInfo => info !== null),
    ),
  );

export const reprobeEveryMs = 5 * 60_000;
export const reprobeSoonMs = 30_000;

export function reprobeAfter(
  found: ReadonlyArray<HarnessInfo>,
  everyMs = reprobeEveryMs,
  soonMs = reprobeSoonMs,
) {
  const waiting = found.some(
    (info) => harnessOn(info) && info.signedIn === false,
  );
  return waiting ? Math.min(everyMs, soonMs) : everyMs;
}

export const probeEvery = (
  registry: HarnessRegistry = harnessRegistry,
  everyMs = reprobeEveryMs,
  soonMs = reprobeSoonMs,
) =>
  Effect.gen(function* () {
    const cache = yield* Ref.make({
      at: yield* Clock.currentTimeMillis,
      generation: settingsGeneration(),
      found: yield* probeHarnesses(registry),
    });
    return Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const cached = yield* Ref.get(cache);
      if (
        cached.generation === settingsGeneration() &&
        now - cached.at < reprobeAfter(cached.found, everyMs, soonMs)
      ) {
        return cached.found;
      }
      const generation = settingsGeneration();
      const found = yield* probeHarnesses(registry);
      yield* Ref.set(cache, { at: now, generation, found });
      return found;
    });
  });

export const harnessProbe = probeEvery();
