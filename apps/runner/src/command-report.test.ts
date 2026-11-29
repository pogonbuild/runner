import * as BunChildProcessSpawner from "@effect/platform-bun/BunChildProcessSpawner";
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import * as BunPath from "@effect/platform-bun/BunPath";
import {
  agentCommandsFeature,
  type AgentCommand,
  type RunnerMessage,
} from "@pogon/protocol";
import { Effect, Layer, Queue } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { makeCommandReport } from "./command-report";
import { commandList, type CommandList } from "./commands";
import { fakeHarness } from "./harness/fake-harness";

const services = BunChildProcessSpawner.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
);

const compact: AgentCommand = { name: "compact", source: "builtin" };
const lint: AgentCommand = { name: "lint", source: "user", skill: true };

function setup(found: {
  claude: CommandList | null;
  codex: CommandList | null;
}) {
  return Effect.gen(function* () {
    const outbox = yield* Queue.unbounded<RunnerMessage>();
    const report = yield* makeCommandReport(outbox, {
      registry: {
        claude: fakeHarness("claude", { commands: () => found.claude }),
        codex: fakeHarness("codex", { commands: () => found.codex }),
      },
      homes: () => ({ claude: "/nowhere", codex: "/nowhere" }),
    });
    const sent = () =>
      Queue.clear(outbox).pipe(Effect.map((messages) => [...messages]));
    return { report, sent };
  }).pipe(Effect.provide(services));
}

describe("makeCommandReport", () => {
  it("sends each harness's list once the server says it reads them", async () => {
    const found = {
      claude: commandList([compact]),
      codex: commandList([lint]),
    };
    const messages = await Effect.runPromise(
      Effect.gen(function* () {
        const { report, sent } = yield* setup(found);
        yield* report.refresh;
        const before = yield* sent();
        yield* report.welcomed([agentCommandsFeature]);
        return { before, after: yield* sent() };
      }),
    );
    expect(messages.before).toEqual([]);
    expect(messages.after).toEqual([
      { _tag: "RunnerCommands", harness: "claude", commands: [compact] },
      { _tag: "RunnerCommands", harness: "codex", commands: [lint] },
    ]);
  });

  it("stays quiet for an older server and after a disconnect", async () => {
    const found = { claude: commandList([compact]), codex: null };
    const messages = await Effect.runPromise(
      Effect.gen(function* () {
        const { report, sent } = yield* setup(found);
        yield* report.refresh;
        yield* report.welcomed(undefined);
        const old = yield* sent();
        yield* report.welcomed([agentCommandsFeature]);
        yield* sent();
        yield* report.disconnected;
        found.claude = commandList([
          compact,
          { name: "init", source: "builtin" },
        ]);
        yield* report.refresh;
        return { old, offline: yield* sent() };
      }),
    );
    expect(messages).toEqual({ old: [], offline: [] });
  });

  it("resends only a list that changed and keeps the last one when a probe fails", async () => {
    const found: { claude: CommandList | null; codex: CommandList | null } = {
      claude: commandList([compact]),
      codex: commandList([]),
    };
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const { report, sent } = yield* setup(found);
        yield* report.refresh;
        yield* report.welcomed([agentCommandsFeature]);
        yield* sent();
        yield* report.refresh;
        const same = yield* sent();
        found.claude = null;
        yield* report.refresh;
        const failed = yield* sent();
        found.codex = commandList([lint]);
        yield* report.refresh;
        return {
          same,
          failed,
          changed: yield* sent(),
          kept: report.current("claude")?.commands,
        };
      }),
    );
    expect(result.same).toEqual([]);
    expect(result.failed).toEqual([]);
    expect(result.changed).toEqual([
      { _tag: "RunnerCommands", harness: "codex", commands: [lint] },
    ]);
    expect(result.kept).toEqual([compact]);
  });

  it("matches a typed command against the last list", async () => {
    const matched = await Effect.runPromise(
      Effect.gen(function* () {
        const { report } = yield* setup({
          claude: commandList([compact]),
          codex: null,
        });
        yield* report.refresh;
        return yield* report.book.match(
          "claude",
          { name: "Compact", args: "" },
          "/nowhere",
        );
      }),
    );
    expect(matched).toEqual({ kind: "slash", builtin: true });
  });
});
