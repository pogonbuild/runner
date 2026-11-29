import { Deferred, Effect, Queue, Stream } from "effect";
import type { CodexEvent } from "./events";
import { type Connect, makeRpc, type Rpc } from "./rpc";

export type ClientMessage = {
  readonly id?: string | number;
  readonly method?: string;
  readonly params?: Record<string, unknown>;
  readonly result?: unknown;
  readonly error?: { readonly code: number; readonly message: string };
};

function waiting<A>(queue: Queue.Queue<A>) {
  const backlog: A[] = [];
  return (match: (value: A) => boolean) =>
    Effect.gen(function* () {
      const index = backlog.findIndex(match);
      if (index >= 0) return backlog.splice(index, 1)[0] as A;
      while (true) {
        const value = yield* Queue.take(queue);
        if (match(value)) return value;
        backlog.push(value);
      }
    });
}

export const makeFakeAppServer = Effect.fnUntraced(function* () {
  const inbox = yield* Queue.unbounded<ClientMessage>();
  const sent: ClientMessage[] = [];
  const ready = Deferred.makeUnsafe<Rpc>();
  const ended = Deferred.makeUnsafe<void>();
  const take = waiting(inbox);
  const connect: Connect<never> = (handlers) =>
    Effect.gen(function* () {
      const rpc = yield* makeRpc(handlers);
      yield* Stream.decodeText(rpc.stdin).pipe(
        Stream.splitLines,
        Stream.runForEach((line) => {
          const message = JSON.parse(line) as ClientMessage;
          sent.push(message);
          return Queue.offer(inbox, message);
        }),
        Effect.forkScoped,
      );
      yield* Deferred.succeed(ready, rpc);
      return { rpc, ended: Deferred.await(ended), stderr: () => "" };
    });
  const emit = (message: object) =>
    Deferred.await(ready).pipe(
      Effect.flatMap((rpc) => rpc.receive(JSON.stringify(message))),
    );
  return {
    connect,
    sent,
    next: (method: string) => take((message) => message.method === method),
    response: (id: string | number) =>
      take((message) => message.id === id && message.method === undefined),
    reply: (message: ClientMessage, result: unknown) =>
      emit({ id: message.id, result }),
    fail: (message: ClientMessage, code: number, text: string) =>
      emit({ id: message.id, error: { code, message: text } }),
    notify: (method: string, params: unknown) => emit({ method, params }),
    request: (id: string | number, method: string, params: unknown) =>
      emit({ id, method, params }),
    exit: Deferred.await(ready).pipe(
      Effect.flatMap((rpc) => rpc.shutdown("Codex app-server exited.")),
      Effect.andThen(Deferred.succeed(ended, undefined)),
    ),
  };
});

export const makeEventSink = Effect.fnUntraced(function* () {
  const queue = yield* Queue.unbounded<CodexEvent>();
  const events: CodexEvent[] = [];
  const take = waiting(queue);
  return {
    events,
    sink: (event: CodexEvent) =>
      Effect.suspend(() => {
        events.push(event);
        return Queue.offer(queue, event).pipe(Effect.asVoid);
      }),
    next: <K extends CodexEvent["kind"]>(kind: K) =>
      take((event) => event.kind === kind) as Effect.Effect<
        Extract<CodexEvent, { kind: K }>
      >,
  };
});
