import {
  type Cause,
  Deferred,
  type Duration,
  Effect,
  Option,
  Queue,
  Schema,
  type Scope,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

export class CodexRpcError extends Schema.TaggedError<CodexRpcError>()(
  "CodexRpcError",
  {
    method: Schema.String,
    message: Schema.String,
    code: Schema.optional(Schema.Number),
  },
) {}

export type RpcId = string | number;

export type RpcNotification = {
  readonly method: string;
  readonly params: unknown;
};

export type RpcServerRequest = {
  readonly id: RpcId;
  readonly method: string;
  readonly params: unknown;
};

export type RpcReply =
  | { readonly result: unknown }
  | { readonly error: { readonly code: number; readonly message: string } };

export type RpcAnswer = RpcReply & { readonly after?: Effect.Effect<void> };

export type RpcHandlers = {
  readonly notification: (message: RpcNotification) => Effect.Effect<void>;
  readonly request: (message: RpcServerRequest) => Effect.Effect<RpcAnswer>;
};

export function unsupported(method: string): RpcReply {
  return {
    error: { code: -32601, message: `Pogon doesn't handle ${method}.` },
  };
}

const Id = Schema.Union([Schema.String, Schema.Number]);

const Incoming = Schema.Union([
  Schema.Struct({
    id: Id,
    method: Schema.String,
    params: Schema.optional(Schema.Unknown),
  }),
  Schema.Struct({
    id: Id,
    error: Schema.Struct({ code: Schema.Number, message: Schema.String }),
  }),
  Schema.Struct({ id: Id, result: Schema.Unknown }),
  Schema.Struct({
    method: Schema.String,
    params: Schema.optional(Schema.Unknown),
  }),
]);
const decodeIncoming = Schema.decodeUnknownOption(
  Schema.fromJsonString(Incoming),
);

export const requestTimeout: Duration.Input = "60 seconds";

const encoder = new TextEncoder();

type Waiting = {
  readonly method: string;
  readonly reply: Deferred.Deferred<unknown, CodexRpcError>;
};

export type Rpc = {
  readonly stdin: Stream.Stream<Uint8Array>;
  readonly receive: (line: string) => Effect.Effect<void>;
  readonly request: (
    method: string,
    params?: unknown,
    timeout?: Duration.Input,
  ) => Effect.Effect<unknown, CodexRpcError>;
  readonly call: <A>(
    method: string,
    params: unknown,
    schema: Schema.Decoder<A>,
    timeout?: Duration.Input,
  ) => Effect.Effect<A, CodexRpcError>;
  readonly notify: (method: string, params?: unknown) => Effect.Effect<void>;
  readonly shutdown: (reason: string) => Effect.Effect<void>;
  readonly close: Effect.Effect<void>;
  readonly isOpen: () => boolean;
};

export const makeRpc = Effect.fnUntraced(function* (handlers: RpcHandlers) {
  const scope = yield* Effect.scope;
  const input = yield* Queue.unbounded<Uint8Array, Cause.Done>();
  const pending = new Map<RpcId, Waiting>();
  let open = true;
  let next = 0;
  const write = (message: object) =>
    Effect.suspend(() =>
      open
        ? Queue.offer(
            input,
            encoder.encode(`${JSON.stringify(message)}\n`),
          ).pipe(Effect.asVoid)
        : Effect.void,
    );
  const shutdown = (reason: string) =>
    Effect.suspend(() => {
      if (!open) return Effect.void;
      open = false;
      const waiting = [...pending.values()];
      pending.clear();
      return Effect.forEach(
        waiting,
        (entry) =>
          Deferred.fail(
            entry.reply,
            new CodexRpcError({ method: entry.method, message: reason }),
          ),
        { discard: true },
      ).pipe(Effect.andThen(Queue.end(input)), Effect.asVoid);
    });
  const request = (
    method: string,
    params?: unknown,
    timeout: Duration.Input = requestTimeout,
  ): Effect.Effect<unknown, CodexRpcError> =>
    Effect.suspend(() => {
      if (!open) {
        return Effect.fail(
          new CodexRpcError({
            method,
            message: "Codex app-server is closed.",
          }),
        );
      }
      const id = next;
      next += 1;
      const reply = Deferred.makeUnsafe<unknown, CodexRpcError>();
      pending.set(id, { method, reply });
      return write({ id, method, params }).pipe(
        Effect.andThen(Deferred.await(reply)),
        Effect.timeoutOption(timeout),
        Effect.flatMap(
          Option.match({
            onNone: () =>
              Effect.fail(
                new CodexRpcError({
                  method,
                  message: `Codex didn't answer ${method} in time.`,
                }),
              ),
            onSome: (value) => Effect.succeed(value),
          }),
        ),
        Effect.ensuring(Effect.sync(() => pending.delete(id))),
      );
    });
  const call = <A>(
    method: string,
    params: unknown,
    schema: Schema.Decoder<A>,
    timeout?: Duration.Input,
  ) => {
    const decode = Schema.decodeUnknownOption(schema);
    return request(method, params, timeout).pipe(
      Effect.flatMap((value) =>
        Option.match(decode(value), {
          onNone: () =>
            Effect.fail(
              new CodexRpcError({
                method,
                message: `Codex answered ${method} with something Pogon couldn't read.`,
              }),
            ),
          onSome: (decoded) => Effect.succeed(decoded),
        }),
      ),
    );
  };
  const notify = (method: string, params?: unknown) =>
    write(params === undefined ? { method } : { method, params });
  const answer = (message: RpcServerRequest) =>
    handlers.request(message).pipe(
      Effect.catchCause(() =>
        Effect.succeed<RpcAnswer>({
          error: {
            code: -32603,
            message: `Pogon couldn't handle ${message.method}.`,
          },
        }),
      ),
      Effect.flatMap((reply) =>
        write(
          "result" in reply
            ? { id: message.id, result: reply.result }
            : { id: message.id, error: reply.error },
        ).pipe(Effect.andThen(reply.after ?? Effect.void)),
      ),
    );
  const receive = (line: string) =>
    Effect.suspend(() => {
      const decoded = decodeIncoming(line.trim());
      if (Option.isNone(decoded)) return Effect.void;
      const message = decoded.value;
      if ("method" in message) {
        if ("id" in message) {
          return answer({
            id: message.id,
            method: message.method,
            params: message.params,
          }).pipe(Effect.forkIn(scope), Effect.asVoid);
        }
        return handlers.notification({
          method: message.method,
          params: message.params,
        });
      }
      const waiting = pending.get(message.id);
      if (!waiting) return Effect.void;
      pending.delete(message.id);
      if ("error" in message) {
        return Deferred.fail(
          waiting.reply,
          new CodexRpcError({
            method: waiting.method,
            message: message.error.message,
            code: message.error.code,
          }),
        ).pipe(Effect.asVoid);
      }
      return Deferred.succeed(waiting.reply, message.result).pipe(
        Effect.asVoid,
      );
    });
  const rpc: Rpc = {
    stdin: Stream.fromQueue(input),
    receive,
    request,
    call,
    notify,
    shutdown,
    close: shutdown("Codex app-server was closed."),
    isOpen: () => open,
  };
  return rpc;
});

export type Connection = {
  readonly rpc: Rpc;
  readonly ended: Effect.Effect<void>;
  readonly stderr: () => string;
};

export type Connect<R> = (
  handlers: RpcHandlers,
) => Effect.Effect<Connection, CodexRpcError, R | Scope.Scope>;

export type AppServerOptions = {
  readonly path: string;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly args?: ReadonlyArray<string>;
};

export const appServer =
  (
    options: AppServerOptions,
  ): Connect<ChildProcessSpawner.ChildProcessSpawner> =>
  (handlers) =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const rpc = yield* makeRpc(handlers);
      const handle = yield* spawner
        .spawn(
          ChildProcess.make(
            options.path,
            ["app-server", ...(options.args ?? [])],
            {
              cwd: options.cwd,
              env: { ...options.env },
              extendEnv: false,
              stdin: { stream: rpc.stdin, endOnDone: true },
              forceKillAfter: "3 seconds",
            },
          ),
        )
        .pipe(
          Effect.mapError(
            (error) =>
              new CodexRpcError({
                method: "app-server",
                message: `Pogon couldn't start Codex: ${error.message}`,
              }),
          ),
        );
      let tail = "";
      yield* Stream.decodeText(handle.stderr).pipe(
        Stream.runForEach((chunk) =>
          Effect.sync(() => {
            tail = (tail + chunk).slice(-4_000);
          }),
        ),
        Effect.ignore,
        Effect.forkScoped,
      );
      const ended = Deferred.makeUnsafe<void>();
      yield* Stream.decodeText(handle.stdout).pipe(
        Stream.splitLines,
        Stream.runForEach(rpc.receive),
        Effect.ignore,
        Effect.ensuring(
          rpc
            .shutdown("Codex app-server exited.")
            .pipe(Effect.andThen(Deferred.succeed(ended, undefined))),
        ),
        Effect.forkScoped,
      );
      return { rpc, ended: Deferred.await(ended), stderr: () => tail };
    });

const InitializeResponse = Schema.Struct({
  userAgent: Schema.String,
  platformOs: Schema.optional(Schema.String),
});

export function userAgentVersion(userAgent: string) {
  return /^[^/\s]+\/(\S+)/.exec(userAgent)?.[1] ?? null;
}

export const clientName = "pogon";

export const initialize = (rpc: Rpc, version: string) =>
  rpc
    .call(
      "initialize",
      {
        clientInfo: { name: clientName, title: "Pogon", version },
        capabilities: {
          experimentalApi: true,
          optOutNotificationMethods: ["turn/diff/updated"],
        },
      },
      InitializeResponse,
      "30 seconds",
    )
    .pipe(
      Effect.tap(() => rpc.notify("initialized")),
      Effect.map((response) => ({
        userAgent: response.userAgent,
        version: userAgentVersion(response.userAgent),
      })),
    );
