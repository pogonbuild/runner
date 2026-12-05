import type { NetworkInterfaceInfo } from "node:os";
import type { RunnerHello } from "@pogon/protocol";
import { Effect, Exit, Fiber, Layer, Option } from "effect";
import { HttpClient } from "effect/http";
import { Socket } from "effect/socket";
import { TestClock, TestConsole } from "effect/testing";
import { describe, expect, it } from "vite-plus/test";
import type { LoggedIn } from "./config";
import { ServerUnreachable } from "./errors";
import { networkSignature, runLink } from "./link";
import { whoami } from "./server";

type Listener = (event: never) => void;

class SilentSocket implements Socket.WebSocketLike {
  readyState = 0;
  private listeners = new Map<string, Set<Listener>>();

  constructor() {
    setTimeout(() => {
      this.readyState = 1;
      this.emit("open", {});
    }, 0);
  }

  addEventListener(type: string, listener: Listener) {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, listener: Listener) {
    this.listeners.get(type)?.delete(listener);
  }

  close(code = 1000, reason = "") {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit("close", { code, reason });
  }

  send() {}

  private emit(type: string, event: object) {
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      listener(event as never);
    }
  }
}

const config: LoggedIn = {
  server: "https://app.pogon.build",
  repos: [],
  auth: {
    token: "token",
    runnerId: "runner",
    hostname: "Pogi's Mac",
    workspace: { id: "workspace", name: "Sundial", slug: "sundial" },
  },
};

function address(
  address: string,
  family: "IPv4" | "IPv6" = "IPv4",
  internal = false,
): NetworkInterfaceInfo {
  return {
    address,
    netmask: family === "IPv4" ? "255.255.255.0" : "ffff:ffff:ffff:ffff::",
    family,
    mac: "00:00:00:00:00:00",
    internal,
    cidr: null,
    ...(family === "IPv6" ? { scopeid: 0 } : {}),
  } as NetworkInterfaceInfo;
}

describe("network signature", () => {
  it("names the outside IPv4 addresses and nothing else", () => {
    expect(
      networkSignature({
        lo0: [address("127.0.0.1", "IPv4", true)],
        en0: [
          address("192.168.1.103"),
          address("fe80::1", "IPv6"),
          address("2a02:2e0::5", "IPv6"),
        ],
      }),
    ).toBe("en0 192.168.1.103");
  });

  it("changes when the Mac moves from a hotspot to Wi-Fi", () => {
    const hotspot = networkSignature({ en0: [address("172.20.10.2")] });
    const home = networkSignature({ en0: [address("192.168.1.103")] });
    expect(hotspot).not.toBe(home);
  });

  it("stays the same when only the order or IPv6 addresses change", () => {
    const before = networkSignature({
      en0: [address("192.168.1.103"), address("2a02:2e0::5", "IPv6")],
      utun4: [address("10.8.0.2")],
    });
    const after = networkSignature({
      utun4: [address("10.8.0.2")],
      en0: [address("2a02:2e0::9", "IPv6"), address("192.168.1.103")],
    });
    expect(after).toBe(before);
  });
});

describe("runner link", () => {
  it("drops and retries a connection that opens but never answers", async () => {
    const lines = await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(
          runLink(config, {} as RunnerHello, Effect.never),
        );
        yield* Effect.promise(
          () => new Promise((done) => setTimeout(done, 50)),
        );
        yield* TestClock.adjust("46 seconds");
        const logged = yield* TestConsole.logLines;
        yield* Fiber.interrupt(fiber);
        return logged.map(String);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            TestClock.layer(),
            TestConsole.layer,
            Layer.succeed(
              Socket.WebSocketConstructor,
              () => new SilentSocket(),
            ),
            Layer.succeed(
              HttpClient.HttpClient,
              HttpClient.make(() => Effect.never),
            ),
          ),
        ),
      ),
    );
    expect(lines).toContain("Connecting to https://app.pogon.build");
    expect(
      lines.some((line) => line.startsWith("Disconnected (heartbeat lost)")),
    ).toBe(true);
  });
});

describe("server requests", () => {
  it("give up on a server that never answers instead of hanging", async () => {
    const silent = HttpClient.make(() => Effect.never);
    const exit = await Effect.runPromiseExit(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(
          whoami("https://app.pogon.build", "token"),
        );
        yield* TestClock.adjust("21 seconds");
        return yield* Fiber.join(fiber);
      }).pipe(
        Effect.provideService(HttpClient.HttpClient, silent),
        Effect.provide(TestClock.layer()),
      ),
    );
    const error = Exit.isFailure(exit)
      ? Option.getOrUndefined(Exit.findErrorOption(exit))
      : undefined;
    expect(error).toBeInstanceOf(ServerUnreachable);
  });
});
