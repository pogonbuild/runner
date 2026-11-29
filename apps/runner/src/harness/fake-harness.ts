import type { HarnessInfo } from "@pogon/protocol";
import { Effect } from "effect";
import type { CommandList } from "../commands";
import { claudeCapabilities } from "./claude";
import type { Harness } from "./harness";

export function fakeHarness(
  id: Harness["id"],
  options: {
    readonly probe?: () => HarnessInfo | null;
    readonly commands?: () => CommandList | null;
  } = {},
): Harness {
  const { probe = () => null, commands } = options;
  return {
    id,
    capabilities: claudeCapabilities,
    probe: () => Effect.sync(probe),
    ...(commands ? { commands: () => Effect.sync(commands) } : {}),
    run: () => Effect.succeed({ ok: true, summary: "Done." }),
  };
}
