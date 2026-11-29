import {
  agentCommandsFeature,
  type Harness,
  type LeadingCommand,
  type RunnerMessage,
} from "@pogon/protocol";
import { Clock, Effect, Queue } from "effect";
import { codexHome } from "./codex/prompts";
import {
  type CommandHomes,
  type CommandList,
  type CommandMatch,
  matchCommand,
  sameCommands,
} from "./commands";
import { harnessRegistry, type HarnessRegistry, registered } from "./harness";
import type { HarnessServices } from "./harness/harness";
import { settingHome, settingsGeneration } from "./harness/settings";
import { claudePaths } from "./profile";

export const commandsEvery = 10 * 60_000;
const checkEvery = "15 seconds";

export type CommandBook = {
  readonly match: (
    harness: Harness,
    command: LeadingCommand,
    cwd: string,
  ) => Effect.Effect<CommandMatch | null>;
};

export function settingHomes(): CommandHomes {
  const claude = settingHome("claude");
  const codex = settingHome("codex");
  return {
    claude: claudePaths({
      ...process.env,
      ...(claude ? { CLAUDE_CONFIG_DIR: claude } : {}),
    }).claudeDir,
    codex: codexHome({
      ...process.env,
      ...(codex ? { CODEX_HOME: codex } : {}),
    }),
  };
}

export const makeCommandReport = Effect.fnUntraced(function* (
  outbox: Queue.Queue<RunnerMessage>,
  options: {
    readonly registry?: HarnessRegistry;
    readonly homes?: () => CommandHomes;
    readonly every?: number;
  } = {},
) {
  const services = yield* Effect.context<HarnessServices>();
  const registry = options.registry ?? harnessRegistry;
  const homes = options.homes ?? settingHomes;
  const every = options.every ?? commandsEvery;
  const lists = new Map<Harness, CommandList>();
  let accepted = false;

  const message = (harness: Harness, list: CommandList): RunnerMessage => ({
    _tag: "RunnerCommands",
    harness,
    commands: [...list.commands],
  });

  const refresh = Effect.forEach(
    registered(registry),
    (harness) =>
      Effect.gen(function* () {
        if (!harness.commands) return;
        const found = yield* harness.commands();
        if (!found) return;
        const changed = !sameCommands(
          lists.get(harness.id)?.commands,
          found.commands,
        );
        lists.set(harness.id, found);
        if (accepted && changed) {
          yield* Queue.offer(outbox, message(harness.id, found));
        }
      }),
    { concurrency: "unbounded", discard: true },
  ).pipe(Effect.provideContext(services));

  const welcomed = (features: ReadonlyArray<string> | undefined) =>
    Effect.suspend(() => {
      accepted = features?.includes(agentCommandsFeature) === true;
      if (!accepted) return Effect.void;
      return Effect.forEach(
        [...lists],
        ([harness, list]) => Queue.offer(outbox, message(harness, list)),
        { discard: true },
      );
    });

  const disconnected = Effect.sync(() => {
    accepted = false;
  });

  const watch = Effect.gen(function* () {
    let at = yield* Clock.currentTimeMillis;
    let generation = settingsGeneration();
    yield* refresh;
    while (true) {
      yield* Effect.sleep(checkEvery);
      const now = yield* Clock.currentTimeMillis;
      if (generation === settingsGeneration() && now - at < every) continue;
      at = now;
      generation = settingsGeneration();
      yield* refresh;
    }
  });

  const book: CommandBook = {
    match: (harness, command, cwd) =>
      Effect.tryPromise(() =>
        matchCommand({
          harness,
          command,
          list: lists.get(harness),
          cwd,
          homes: homes(),
        }),
      ).pipe(Effect.orElseSucceed(() => null)),
  };

  return {
    refresh,
    welcomed,
    disconnected,
    watch,
    book,
    current: (harness: Harness) => lists.get(harness),
  };
});
