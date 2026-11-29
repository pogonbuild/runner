import { createServer, type Server, Socket } from "node:net";
import {
  forwardCloseCodes,
  forwardPing,
  forwardReasons,
  maxForwardFrame,
} from "@pogon/protocol";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { type Connect, type ForwardSocket, makeForwards } from "./forward";

class FakeSocket implements ForwardSocket {
  binaryType = "blob";
  readyState = 0;
  bufferedAmount = 0;
  onopen: ForwardSocket["onopen"] = null;
  onmessage: ForwardSocket["onmessage"] = null;
  onclose: ForwardSocket["onclose"] = null;
  onerror: ForwardSocket["onerror"] = null;
  sent: Array<Uint8Array | string> = [];
  closed: { code?: number; reason?: string } | null = null;

  constructor(
    readonly url: string,
    readonly headers: Readonly<Record<string, string>>,
  ) {}

  open() {
    this.readyState = 1;
    this.onopen?.({});
  }

  deliver(text: string) {
    const bytes = new TextEncoder().encode(text);
    this.onmessage?.({ data: bytes.buffer });
  }

  send(data: Uint8Array | string) {
    this.sent.push(typeof data === "string" ? data : data.slice());
  }

  close(code?: number, reason?: string) {
    if (this.closed) return;
    this.closed = { code, reason };
    this.readyState = 3;
  }

  remoteClose(code = 1000) {
    this.readyState = 3;
    this.onclose?.({ code, reason: "" });
  }

  received() {
    return Buffer.concat(
      this.sent
        .filter((entry): entry is Uint8Array => typeof entry !== "string")
        .map((entry) => Buffer.from(entry)),
    ).toString();
  }
}

const servers: Server[] = [];
const open: Socket[] = [];
const made: Array<ReturnType<typeof makeForwards>> = [];

function listen(onSocket: (socket: Socket) => void) {
  return new Promise<{ port: number; server: Server }>((resolve) => {
    const server = createServer((socket) => {
      open.push(socket);
      onSocket(socket);
    });
    servers.push(server);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({
        port: typeof address === "object" && address ? address.port : 0,
        server,
      });
    });
  });
}

async function until(check: () => boolean) {
  while (!check()) await new Promise((resolve) => setTimeout(resolve, 5));
}

function refusing(tried: string[]): Connect {
  return (port, host) => {
    tried.push(host);
    const socket = new Socket();
    process.nextTick(() =>
      socket.emit("error", new Error(`connect ECONNREFUSED ${host}:${port}`)),
    );
    return socket;
  };
}

const neverConnects: Connect = () => new Socket();

function harness(options: Partial<Parameters<typeof makeForwards>[0]> = {}) {
  const dialed: FakeSocket[] = [];
  const forwards = makeForwards({
    server: "https://machine.pogon.build",
    token: "machine",
    dial: (url, headers) => {
      const socket = new FakeSocket(url, headers);
      dialed.push(socket);
      return socket;
    },
    ...options,
  });
  made.push(forwards);
  return { forwards, dialed };
}

afterEach(async () => {
  vi.useRealTimers();
  for (const forwards of made.splice(0)) forwards.closeAll();
  for (const socket of open.splice(0)) socket.destroy();
  await Promise.all(
    servers
      .splice(0)
      .map(
        (server) =>
          new Promise<void>((resolve) => server.close(() => resolve())),
      ),
  );
});

describe("runner port forwards", () => {
  it("dials the Worker for the stream and pipes bytes both ways", async () => {
    const { port } = await listen((socket) => {
      socket.on("data", (chunk) => socket.write(`echo:${chunk.toString()}`));
    });
    const { forwards, dialed } = harness();
    forwards.open({ _tag: "OpenForward", streamId: "stream-0001", port });
    const ws = dialed[0];
    if (!ws) throw new Error("No socket dialed");
    expect(ws.url).toBe(
      "wss://machine.pogon.build/api/runner/forward?stream=stream-0001",
    );
    expect(ws.headers).toEqual({ authorization: "Bearer machine" });
    expect(ws.binaryType).toBe("arraybuffer");
    ws.deliver("GET / HTTP/1.1\r\n\r\n");
    ws.open();
    await until(() => ws.received().length > 0);
    expect(ws.received()).toBe("echo:GET / HTTP/1.1\r\n\r\n");
    expect(forwards.size).toBe(1);
    ws.remoteClose();
    expect(forwards.size).toBe(0);
  });

  it("closes the stream with the port when nothing listens", async () => {
    const tried: string[] = [];
    const { forwards, dialed } = harness({ connect: refusing(tried) });
    forwards.open({ _tag: "OpenForward", streamId: "stream-0002", port: 5173 });
    const ws = dialed[0];
    if (!ws) throw new Error("No socket dialed");
    ws.open();
    await until(() => ws.closed !== null);
    expect(tried).toEqual(["127.0.0.1", "::1"]);
    expect(ws.closed).toEqual({
      code: forwardCloseCodes.refused,
      reason: "Nothing is listening on port 5173 on the cloud machine.",
    });
    expect(forwards.size).toBe(0);
  });

  it("ends the TCP side when the Worker closes and the other way round", async () => {
    let ended = false;
    let server: Socket | null = null;
    const { port } = await listen((socket) => {
      server = socket;
      socket.on("end", () => {
        ended = true;
      });
      socket.on("error", () => undefined);
    });
    const { forwards, dialed } = harness();
    forwards.open({ _tag: "OpenForward", streamId: "stream-0003", port });
    const first = dialed[0];
    if (!first) throw new Error("No socket dialed");
    first.open();
    await until(() => server !== null);
    first.remoteClose();
    await until(() => ended);

    forwards.open({ _tag: "OpenForward", streamId: "stream-0004", port });
    const second = dialed[1];
    if (!second) throw new Error("No socket dialed");
    server = null;
    second.open();
    await until(() => server !== null);
    (server as unknown as Socket).end();
    await until(() => second.closed !== null);
    expect(second.closed?.code).toBe(1000);
  });

  it("splits large reads into frames the Worker accepts", async () => {
    const big = Buffer.alloc(maxForwardFrame * 2 + 100, 7);
    const { port } = await listen((socket) => {
      socket.on("data", () => socket.write(big));
    });
    const { forwards, dialed } = harness();
    forwards.open({ _tag: "OpenForward", streamId: "stream-0005", port });
    const ws = dialed[0];
    if (!ws) throw new Error("No socket dialed");
    ws.open();
    ws.deliver("go");
    await until(
      () =>
        ws.sent
          .filter((entry) => typeof entry !== "string")
          .reduce((total, entry) => total + entry.length, 0) === big.length,
    );
    for (const entry of ws.sent) {
      expect(entry.length).toBeLessThanOrEqual(maxForwardFrame);
    }
  });

  it("refuses streams past the cap", async () => {
    const { port } = await listen(() => undefined);
    const { forwards, dialed } = harness({ maxStreams: 1 });
    forwards.open({ _tag: "OpenForward", streamId: "stream-0006", port });
    forwards.open({ _tag: "OpenForward", streamId: "stream-0007", port });
    const extra = dialed[1];
    if (!extra) throw new Error("No socket dialed");
    extra.open();
    expect(extra.closed?.code).toBe(forwardCloseCodes.busy);
    expect(forwards.size).toBe(1);
    forwards.closeAll();
    expect(forwards.size).toBe(0);
  });

  it("pings while open and closes an idle stream", () => {
    vi.useFakeTimers();
    const { forwards, dialed } = harness({
      connect: neverConnects,
      keepaliveMs: 10,
      idleMs: 60,
    });
    forwards.open({ _tag: "OpenForward", streamId: "stream-0008", port: 5173 });
    const ws = dialed[0];
    if (!ws) throw new Error("No socket dialed");
    ws.open();
    vi.advanceTimersByTime(10);
    expect(ws.sent).toEqual([forwardPing]);
    vi.advanceTimersByTime(50);
    expect(ws.closed).toBeNull();
    vi.advanceTimersByTime(10);
    expect(ws.closed).toEqual({
      code: 1000,
      reason: "The connection was idle.",
    });
    expect(forwards.size).toBe(0);
  });

  it("gives up when the Worker never answers", () => {
    vi.useFakeTimers();
    const { forwards, dialed } = harness({ openMs: 20 });
    forwards.open({ _tag: "OpenForward", streamId: "stream-0009", port: 5173 });
    const ws = dialed[0];
    if (!ws) throw new Error("No socket dialed");
    vi.advanceTimersByTime(19);
    expect(ws.closed).toBeNull();
    vi.advanceTimersByTime(1);
    expect(ws.closed).toEqual({ code: 1000, reason: forwardReasons.timeout });
    expect(forwards.size).toBe(0);
  });
});
