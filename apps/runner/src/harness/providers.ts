import type {
  ConfigureHarness,
  HarnessReply,
  RunnerMessage,
  UpdateHarness,
} from "@pogon/protocol";
import { Effect, FileSystem, Queue } from "effect";
import { claudeBin } from "./claude";
import type { HarnessServices } from "./harness";
import { harnessFor, harnessRegistry, type HarnessRegistry } from "./index";
import { requestReprobe, saveHarnessSettings } from "./settings";
import { runUpdate, updateCommand } from "./updates";

const noUpdate: Readonly<Record<string, string>> = {
  app: "This Codex comes with the ChatGPT app. Update the app to update it.",
};

export const makeProviders = Effect.fnUntraced(function* (
  outbox: Queue.Queue<RunnerMessage>,
  options: {
    readonly registry?: HarnessRegistry;
    readonly refresh?: Effect.Effect<void>;
  } = {},
) {
  const services = yield* Effect.context<
    HarnessServices | FileSystem.FileSystem
  >();
  const registry = options.registry ?? harnessRegistry;
  const refresh = options.refresh ?? Effect.sync(requestReprobe);
  const reply = (message: HarnessReply) => Queue.offer(outbox, message);

  const configure = (message: ConfigureHarness) =>
    saveHarnessSettings(message.harness, message.settings).pipe(
      Effect.andThen(refresh),
      Effect.andThen(
        reply({ _tag: "HarnessReply", requestId: message.requestId, ok: true }),
      ),
      Effect.catch((error) =>
        reply({
          _tag: "HarnessReply",
          requestId: message.requestId,
          ok: false,
          message: `Saving the settings failed: ${String(error)}`.slice(0, 400),
        }),
      ),
    );

  const update = (message: UpdateHarness) =>
    Effect.gen(function* () {
      const harness = harnessFor(registry, message.harness);
      const info = harness ? yield* harness.probe() : null;
      if (!info) {
        return yield* reply({
          _tag: "HarnessReply",
          requestId: message.requestId,
          ok: false,
          message: "This CLI isn't installed on this machine.",
        });
      }
      const bin = message.harness === "claude" ? claudeBin() : info.path;
      const command = bin ? updateCommand(info.id, info.updater, bin) : null;
      if (!command) {
        return yield* reply({
          _tag: "HarnessReply",
          requestId: message.requestId,
          ok: false,
          message:
            noUpdate[info.updater ?? ""] ??
            "Pogon doesn't know how this CLI was installed, so update it the way you installed it.",
        });
      }
      const result = yield* runUpdate(command);
      yield* refresh;
      yield* reply({
        _tag: "HarnessReply",
        requestId: message.requestId,
        ok: result.ok,
        ...("message" in result && result.message
          ? { message: result.message }
          : {}),
      });
    });

  return {
    handle: (message: ConfigureHarness | UpdateHarness) =>
      message._tag === "ConfigureHarness"
        ? configure(message).pipe(Effect.provideContext(services))
        : Effect.forkDetach(
            update(message).pipe(Effect.provideContext(services)),
          ).pipe(Effect.asVoid),
  };
});
