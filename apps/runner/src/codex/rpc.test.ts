import { Effect, Fiber, Schema, Stream } from "effect";
import { describe, expect, it } from "vite-plus/test";
import {
  makeRpc,
  type RpcHandlers,
  type RpcNotification,
  unsupported,
  userAgentVersion,
} from "./rpc";

const decoder = new TextDecoder();

const ThreadShape = Schema.Struct({
  thread: Schema.Struct({ id: Schema.String }),
});

const quiet: RpcHandlers = {
  notification: () => Effect.void,
  request: (request) => Effect.succeed(unsupported(request.method)),
};

const written = (chunks: ReadonlyArray<Uint8Array>) =>
  chunks
    .map((chunk) => decoder.decode(chunk))
    .join("")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);

describe("makeRpc", () => {
  it("matches answers to requests by id, in any order, without a jsonrpc field", async () => {
    const result = await Effect.gen(function* () {
      const rpc = yield* makeRpc(quiet);
      const first = yield* Effect.forkChild(
        rpc.request("model/list", { includeHidden: false }),
      );
      const second = yield* Effect.forkChild(rpc.request("account/read", {}));
      yield* Effect.yieldNow;
      yield* rpc.receive(JSON.stringify({ id: 1, result: { account: null } }));
      yield* rpc.receive(JSON.stringify({ id: 0, result: { data: [] } }));
      const answers = [yield* Fiber.join(first), yield* Fiber.join(second)];
      yield* rpc.close;
      return { answers, sent: written(yield* Stream.runCollect(rpc.stdin)) };
    }).pipe(Effect.scoped, Effect.runPromise);
    expect(result.answers).toEqual([{ data: [] }, { account: null }]);
    expect(result.sent).toEqual([
      { id: 0, method: "model/list", params: { includeHidden: false } },
      { id: 1, method: "account/read", params: {} },
    ]);
  });

  it("fails a request with the error Codex sent and decodes results", async () => {
    const result = await Effect.gen(function* () {
      const rpc = yield* makeRpc(quiet);
      const failing = yield* Effect.forkChild(
        rpc.request("nope/nothing").pipe(Effect.flip),
      );
      yield* Effect.yieldNow;
      yield* rpc.receive(
        JSON.stringify({
          id: 0,
          error: {
            code: -32600,
            message: "Invalid request: unknown variant `nope/nothing`",
          },
        }),
      );
      const error = yield* Fiber.join(failing);
      const unreadable = yield* Effect.forkChild(
        rpc.call("thread/start", {}, ThreadShape).pipe(Effect.flip),
      );
      yield* Effect.yieldNow;
      yield* rpc.receive(JSON.stringify({ id: 1, result: { thread: 4 } }));
      return { error, unreadable: yield* Fiber.join(unreadable) };
    }).pipe(Effect.scoped, Effect.runPromise);
    expect(result.error).toMatchObject({
      _tag: "CodexRpcError",
      method: "nope/nothing",
      code: -32600,
      message: "Invalid request: unknown variant `nope/nothing`",
    });
    expect(result.unreadable.message).toBe(
      "Codex answered thread/start with something Pogon couldn't read.",
    );
  });

  it("hands notifications over in order and answers server requests", async () => {
    const result = await Effect.gen(function* () {
      const seen: RpcNotification[] = [];
      const rpc = yield* makeRpc({
        notification: (message) => Effect.sync(() => seen.push(message)),
        request: (request) =>
          Effect.succeed(
            request.method === "currentTime/read"
              ? { result: { currentTimeAt: 5 } }
              : unsupported(request.method),
          ),
      });
      yield* rpc.receive(
        JSON.stringify({ method: "turn/started", params: { n: 1 } }),
      );
      yield* rpc.receive("not json");
      yield* rpc.receive(
        JSON.stringify({ method: "turn/completed", params: { n: 2 } }),
      );
      yield* rpc.receive(
        JSON.stringify({
          id: 0,
          method: "currentTime/read",
          params: { threadId: "t" },
        }),
      );
      yield* rpc.receive(
        JSON.stringify({ id: "x", method: "attestation/generate" }),
      );
      yield* rpc.notify("initialized");
      yield* Effect.sleep("10 millis");
      yield* rpc.close;
      return { seen, sent: written(yield* Stream.runCollect(rpc.stdin)) };
    }).pipe(Effect.scoped, Effect.runPromise);
    expect(result.seen.map((message) => message.method)).toEqual([
      "turn/started",
      "turn/completed",
    ]);
    expect(result.sent).toEqual(
      expect.arrayContaining([
        { id: 0, result: { currentTimeAt: 5 } },
        {
          id: "x",
          error: {
            code: -32601,
            message: "Pogon doesn't handle attestation/generate.",
          },
        },
        { method: "initialized" },
      ]),
    );
  });

  it("fails what is still waiting when it shuts down", async () => {
    const error = await Effect.gen(function* () {
      const rpc = yield* makeRpc(quiet);
      const waiting = yield* Effect.forkChild(
        rpc.request("turn/start", {}).pipe(Effect.flip),
      );
      yield* Effect.yieldNow;
      yield* rpc.shutdown("Codex app-server exited.");
      expect(rpc.isOpen()).toBe(false);
      return yield* Fiber.join(waiting);
    }).pipe(Effect.scoped, Effect.runPromise);
    expect(error.message).toBe("Codex app-server exited.");
  });
});

describe("userAgentVersion", () => {
  it("reads the Codex version from the user agent", () => {
    expect(
      userAgentVersion("pogon/0.155.0-alpha.9 (Mac OS 27.2.0; arm64)"),
    ).toBe("0.155.0-alpha.9");
    expect(userAgentVersion("")).toBeNull();
  });
});
