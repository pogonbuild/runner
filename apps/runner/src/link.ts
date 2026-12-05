import { networkInterfaces } from "node:os";
import {
  closeCodes,
  type RoomMessage,
  RoomMessageJson,
  type RunnerHello,
  type RunnerMessage,
  RunnerMessageJson,
} from "@pogon/protocol";
import {
  Clock,
  Console,
  Effect,
  Exit,
  Option,
  Queue,
  Random,
  Ref,
  Schema,
} from "effect";
import { Socket } from "effect/socket";
import type { LoggedIn } from "./config";
import { CliFailure, RunnerRevoked } from "./errors";
import { loadSampler } from "./load";
import { whoami } from "./server";

const decodeRoomMessage = Schema.decodeUnknownOption(RoomMessageJson);
const encodeRunnerMessage = Schema.encodeSync(RunnerMessageJson);

const pingEvery = "15 seconds";
const watchEvery = "5 seconds";
const pongTimeout = 40_000;
const maxBackoffSeconds = 30;

class HeartbeatLost extends Schema.TaggedError<HeartbeatLost>()(
  "HeartbeatLost",
  {},
) {}

class NetworkChanged extends Schema.TaggedError<NetworkChanged>()(
  "NetworkChanged",
  {},
) {}

type Interfaces = ReturnType<typeof networkInterfaces>;

export function networkSignature(list: Interfaces = networkInterfaces()) {
  return Object.entries(list)
    .flatMap(([name, entries]) =>
      (entries ?? [])
        .filter((entry) => !entry.internal && entry.family === "IPv4")
        .map((entry) => `${name} ${entry.address}`),
    )
    .toSorted()
    .join(",");
}

export function socketUrl(server: string) {
  const url = new URL("/api/runner/connect", server);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

function fatalClose(code: number) {
  switch (code) {
    case closeCodes.revoked:
      return Option.some<Error>(new RunnerRevoked());
    case closeCodes.replaced:
      return Option.some<Error>(
        new CliFailure({
          message:
            "Another pogon start took over this runner. Stopping this one.",
        }),
      );
    case closeCodes.outdated:
      return Option.some<Error>(
        new CliFailure({
          message:
            "This pogon is too old for the server. Update it and run pogon start again.",
        }),
      );
    default:
      return Option.none<Error>();
  }
}

const refreshEvery = "15 seconds";

const sameList = (
  a: ReadonlyArray<string> | undefined,
  b: ReadonlyArray<string> | undefined,
) =>
  (a?.length ?? 0) === (b?.length ?? 0) &&
  (a ?? []).every((value, index) => value === b?.[index]);

const sameHello = (a: RunnerHello, b: RunnerHello) =>
  a.slots === b.slots &&
  a.claudeVersion === b.claudeVersion &&
  JSON.stringify(a.harnesses ?? null) === JSON.stringify(b.harnesses ?? null) &&
  sameList(a.repos, b.repos) &&
  sameList(a.running, b.running);

export type RoomRequest = Exclude<
  RoomMessage,
  { readonly _tag: "Welcome" | "Pong" }
>;

export type LinkHandlers = {
  outbox: Queue.Queue<RunnerMessage>;
  onRoom: (message: RoomRequest) => Effect.Effect<void>;
  onDisconnect?: Effect.Effect<void>;
  replay?: Effect.Effect<ReadonlyArray<RunnerMessage>>;
  welcomed?: (
    features: ReadonlyArray<string> | undefined,
  ) => Effect.Effect<void>;
};

const session = <R>(
  config: LoggedIn,
  hello: Ref.Ref<RunnerHello>,
  refreshHello: Effect.Effect<RunnerHello, never, R>,
  onWelcome: Effect.Effect<void>,
  handlers: LinkHandlers | undefined,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const network = networkSignature();
      const socket = yield* Socket.makeWebSocket(socketUrl(config.server), {
        headers: { authorization: `Bearer ${config.auth.token}` },
        openTimeout: "10 seconds",
      });
      const pull = yield* Socket.readerString(socket);
      const { write } = yield* socket.writer;
      const send = (message: RunnerMessage) =>
        write(encodeRunnerMessage(message));
      const lastPong = yield* Ref.make(yield* Clock.currentTimeMillis);
      const welcomed = yield* Ref.make(false);

      const watchdog = Effect.gen(function* () {
        while (true) {
          yield* Effect.sleep(watchEvery);
          const now = yield* Clock.currentTimeMillis;
          if (now - (yield* Ref.get(lastPong)) > pongTimeout) {
            return yield* new HeartbeatLost();
          }
          if (networkSignature() !== network) {
            return yield* new NetworkChanged();
          }
        }
      });

      const refresh = Effect.gen(function* () {
        while (true) {
          yield* Effect.sleep(refreshEvery);
          const next = yield* refreshHello;
          if (sameHello(next, yield* Ref.get(hello))) continue;
          yield* Ref.set(hello, next);
          yield* send(next);
          yield* Console.log(
            `Now watching ${next.repos.length} repos with ${next.slots} slots.`,
          );
        }
      });

      const sampleLoad = loadSampler();
      const ping = Effect.gen(function* () {
        while (true) {
          yield* Effect.sleep(pingEvery);
          const now = yield* Clock.currentTimeMillis;
          const load = yield* Effect.promise(() =>
            sampleLoad().catch(() => null),
          );
          yield* send({ _tag: "Ping", at: now, ...(load ? { load } : {}) });
        }
      });

      const read = Effect.gen(function* () {
        while (true) {
          for (const frame of yield* pull) {
            const message = decodeRoomMessage(frame);
            if (Option.isNone(message)) continue;
            switch (message.value._tag) {
              case "Welcome":
                if (!(yield* Ref.getAndSet(welcomed, true))) {
                  yield* onWelcome;
                  if (handlers?.welcomed) {
                    yield* handlers.welcomed(message.value.features);
                  }
                }
                break;
              case "Pong":
                yield* Ref.set(lastPong, yield* Clock.currentTimeMillis);
                break;
              default:
                if (handlers) yield* handlers.onRoom(message.value);
            }
          }
        }
      });

      const drain = handlers
        ? Effect.forever(Queue.take(handlers.outbox).pipe(Effect.flatMap(send)))
        : Effect.never;
      const run = Effect.gen(function* () {
        const first = yield* refreshHello;
        yield* Ref.set(hello, first);
        yield* send(first);
        for (const message of handlers?.replay ? yield* handlers.replay : []) {
          yield* send(message);
        }
        return yield* Effect.raceFirst(
          read,
          Effect.raceFirst(ping, Effect.raceFirst(refresh, drain)),
        );
      });
      return yield* Effect.raceFirst(watchdog, run);
    }),
  );

function describeDrop(error: unknown) {
  if (error instanceof HeartbeatLost) return "heartbeat lost";
  if (error instanceof NetworkChanged) return "network changed";
  if (Socket.isSocketError(error)) {
    const reason = error.reason;
    if (reason._tag === "SocketCloseError") return `closed ${reason.code}`;
    if (reason._tag === "SocketOpenError") return "could not connect";
  }
  return "connection lost";
}

export const runLink = Effect.fn("runLink")(function* <R>(
  config: LoggedIn,
  initial: RunnerHello,
  refreshHello: Effect.Effect<RunnerHello, never, R>,
  handlers?: LinkHandlers,
) {
  const attempts = yield* Ref.make(0);
  const hello = yield* Ref.make(initial);
  const workspace = config.auth.workspace.name;
  const onWelcome = Effect.gen(function* () {
    const reconnected = (yield* Ref.get(attempts)) > 0;
    const current = yield* Ref.get(hello);
    yield* Ref.set(attempts, 0);
    yield* Console.log(
      reconnected
        ? `Reconnected to ${workspace}.`
        : `Connected to ${workspace}. ${current.slots} slots, ${current.repos.length} repos. Waiting for tasks.`,
    );
  });

  yield* Console.log(`Connecting to ${config.server}`);
  while (true) {
    const exit = yield* Effect.exit(
      session(config, hello, refreshHello, onWelcome, handlers),
    );
    if (handlers?.onDisconnect) yield* handlers.onDisconnect;
    if (Exit.isSuccess(exit)) continue;
    const error = Option.getOrUndefined(Exit.findErrorOption(exit));
    if (error === undefined) return yield* Effect.failCause(exit.cause);
    if (
      Socket.isSocketError(error) &&
      error.reason._tag === "SocketCloseError"
    ) {
      const fatal = fatalClose(error.reason.code);
      if (Option.isSome(fatal)) return yield* Effect.fail(fatal.value);
    }
    if (
      Socket.isSocketError(error) &&
      error.reason._tag === "SocketOpenError"
    ) {
      const check = yield* Effect.exit(
        whoami(config.server, config.auth.token),
      );
      const checkError = Exit.isFailure(check)
        ? Option.getOrUndefined(Exit.findErrorOption(check))
        : undefined;
      if (checkError instanceof RunnerRevoked) {
        return yield* new RunnerRevoked();
      }
    }
    if (error instanceof NetworkChanged) yield* Ref.set(attempts, 0);
    const attempt = yield* Ref.updateAndGet(attempts, (count) => count + 1);
    const jitter = yield* Random.nextBetween(0.8, 1.2);
    const seconds = Math.min(maxBackoffSeconds, 2 ** (attempt - 1)) * jitter;
    yield* Console.log(
      `Disconnected (${describeDrop(error)}). Retrying in ${Math.round(seconds)}s.`,
    );
    yield* Effect.sleep(`${Math.round(seconds * 1000)} millis`);
  }
});
