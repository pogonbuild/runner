import { createConnection, type Socket } from "node:net";
import {
  forwardChunks,
  forwardCloseCodes,
  forwardIdleTimeout,
  forwardKeepalive,
  forwardPing,
  forwardReasons,
  maxForwardStreams,
  type OpenForward,
  refusedPort,
  runnerForwardUrl,
} from "@pogon/protocol";

export type ForwardSocket = {
  binaryType: string;
  readonly readyState: number;
  readonly bufferedAmount: number;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number; reason: string }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  send(data: Uint8Array | string): void;
  close(code?: number, reason?: string): void;
};

export type Dial = (
  url: string,
  headers: Readonly<Record<string, string>>,
) => ForwardSocket;

export type Connect = (port: number, host: string) => Socket;

export type ForwardOptions = {
  readonly server: string;
  readonly token: string;
  readonly dial?: Dial;
  readonly connect?: Connect;
  readonly maxStreams?: number;
  readonly idleMs?: number;
  readonly keepaliveMs?: number;
  readonly openMs?: number;
  readonly connectMs?: number;
  readonly highWater?: number;
};

const open = 1;
const localHosts = ["127.0.0.1", "::1"];

export const dialWebSocket: Dial = (url, headers) => {
  const Constructor = globalThis.WebSocket as unknown as new (
    url: string,
    options: { headers: Readonly<Record<string, string>> },
  ) => ForwardSocket;
  return new Constructor(url, { headers });
};

const connectTcp: Connect = (port, host) => createConnection({ port, host });

function bytesOf(data: unknown) {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return null;
}

function connectLocal(
  connect: Connect,
  port: number,
  timeout: number,
): Promise<Socket> {
  return new Promise((resolve, reject) => {
    let index = 0;
    const attempt = () => {
      const host = localHosts[index] ?? "127.0.0.1";
      const socket = connect(port, host);
      const timer = setTimeout(() => {
        socket.destroy();
        next(new Error("timeout"));
      }, timeout);
      const next = (error: Error) => {
        clearTimeout(timer);
        socket.removeAllListeners("connect");
        index += 1;
        if (index < localHosts.length) attempt();
        else reject(error);
      };
      socket.once("error", next);
      socket.once("connect", () => {
        clearTimeout(timer);
        socket.removeListener("error", next);
        resolve(socket);
      });
    };
    attempt();
  });
}

export function makeForwards(options: ForwardOptions) {
  const dial = options.dial ?? dialWebSocket;
  const connect = options.connect ?? connectTcp;
  const maxStreams = options.maxStreams ?? maxForwardStreams;
  const idleMs = options.idleMs ?? forwardIdleTimeout;
  const keepaliveMs = options.keepaliveMs ?? forwardKeepalive;
  const openMs = options.openMs ?? 10_000;
  const connectMs = options.connectMs ?? 5_000;
  const highWater = options.highWater ?? 1024 * 1024;
  const streams = new Map<string, (code: number, reason: string) => void>();

  const start = (message: OpenForward) => {
    const { streamId, port } = message;
    if (streams.has(streamId)) return;
    const ws = dial(runnerForwardUrl(options.server, streamId), {
      authorization: `Bearer ${options.token}`,
    });
    ws.binaryType = "arraybuffer";
    if (streams.size >= maxStreams) {
      ws.onopen = () => ws.close(forwardCloseCodes.busy, forwardReasons.busy);
      ws.onerror = () => undefined;
      return;
    }
    let tcp: Socket | null = null;
    let queued: Uint8Array[] = [];
    let closed = false;
    let lastData = Date.now();
    let drain: ReturnType<typeof setInterval> | null = null;
    const opening = setTimeout(
      () => finish(1000, forwardReasons.timeout),
      openMs,
    );
    const ticks = setInterval(() => {
      if (Date.now() - lastData > idleMs) {
        finish(1000, "The connection was idle.");
        return;
      }
      if (ws.readyState === open) {
        try {
          ws.send(forwardPing);
        } catch {}
      }
    }, keepaliveMs);
    const finish = (code: number, reason: string) => {
      if (closed) return;
      closed = true;
      streams.delete(streamId);
      clearTimeout(opening);
      clearInterval(ticks);
      if (drain) clearInterval(drain);
      queued = [];
      try {
        ws.close(code, reason);
      } catch {}
      if (tcp) {
        const socket = tcp;
        socket.end();
        setTimeout(() => socket.destroy(), 2_000).unref?.();
      }
    };
    streams.set(streamId, finish);
    const relayOut = (chunk: Buffer) => {
      lastData = Date.now();
      for (const frame of forwardChunks(new Uint8Array(chunk))) {
        try {
          ws.send(frame);
        } catch {
          finish(1011, "The forwarded connection broke.");
          return;
        }
      }
      if (ws.bufferedAmount > highWater && tcp && !drain) {
        const socket = tcp;
        socket.pause();
        drain = setInterval(() => {
          if (closed || ws.bufferedAmount <= highWater / 2) {
            if (drain) clearInterval(drain);
            drain = null;
            if (!closed) socket.resume();
          }
        }, 20);
      }
    };
    ws.onopen = () => {
      clearTimeout(opening);
      connectLocal(connect, port, connectMs).then(
        (socket) => {
          if (closed) {
            socket.destroy();
            return;
          }
          tcp = socket;
          socket.setNoDelay(true);
          for (const bytes of queued) socket.write(bytes);
          queued = [];
          socket.on("data", relayOut);
          socket.on("end", () => finish(1000, ""));
          socket.on("close", () => finish(1000, ""));
          socket.on("error", () =>
            finish(1011, "The dev server's connection broke."),
          );
        },
        () => finish(forwardCloseCodes.refused, refusedPort(port)),
      );
    };
    ws.onmessage = (event) => {
      const bytes = bytesOf(event.data);
      if (!bytes) return;
      lastData = Date.now();
      if (tcp) tcp.write(bytes);
      else queued.push(bytes.slice());
    };
    ws.onclose = () => finish(1000, "");
    ws.onerror = () => finish(1011, "");
  };

  return {
    get size() {
      return streams.size;
    },
    open: start,
    closeAll() {
      for (const finish of streams.values()) finish(1001, "");
    },
  };
}
