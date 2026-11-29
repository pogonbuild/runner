import { Schema } from "effect";
import { clipReason } from "./terminal";

export const portForwardFeature = "port-forward";
export const forwardPath = "/api/machine/forward";
export const forwardTokenPath = "/api/machine/forward/token";
export const runnerForwardPath = "/api/runner/forward";
export const maxForwardFrame = 64 * 1024;
export const maxForwardPending = 1024 * 1024;
export const maxForwardStreams = 48;
export const forwardTokenTtl = 10 * 60_000;
export const forwardTokenRefresh = 4 * 60_000;
export const forwardPairTimeout = 15_000;
export const forwardIdleTimeout = 15 * 60_000;
export const forwardKeepalive = 25_000;
export const forwardPing = "ping";
export const blockedForwardPorts: ReadonlySet<number> = new Set([22]);

export const forwardCloseCodes = {
  unauthorized: 4401,
  forbidden: 4403,
  asleep: 4409,
  outdated: 4426,
  busy: 4429,
  refused: 4502,
  timeout: 4504,
} as const;

export type ForwardCloseCode =
  (typeof forwardCloseCodes)[keyof typeof forwardCloseCodes];

export function forwardablePort(port: unknown): port is number {
  return (
    typeof port === "number" &&
    Number.isInteger(port) &&
    port >= 1 &&
    port <= 65_535 &&
    !blockedForwardPorts.has(port)
  );
}

export function forwardPortError(port: unknown) {
  if (typeof port === "number" && blockedForwardPorts.has(port)) {
    return `Port ${port} can't be forwarded. Use the terminal for SSH.`;
  }
  return forwardablePort(port) ? null : "Pick a port between 1 and 65535.";
}

export function parseForwardPort(text: string) {
  const trimmed = text.trim().replace(/^:/, "");
  if (!/^\d{1,5}$/.test(trimmed)) return null;
  const port = Number(trimmed);
  return forwardablePort(port) ? port : null;
}

export const ForwardPort = Schema.Int.check(
  Schema.makeFilter((port: number) =>
    forwardablePort(port) ? undefined : "Pick a port between 1 and 65535.",
  ),
);

export const ForwardStreamId = Schema.String.check(
  Schema.isPattern(/^[\w-]{8,64}$/),
);

export const OpenForward = Schema.TaggedStruct("OpenForward", {
  streamId: ForwardStreamId,
  port: ForwardPort,
});
export type OpenForward = typeof OpenForward.Type;

export const ForwardTokenRequest = Schema.Struct({
  taskId: Schema.String.check(Schema.isPattern(/^[\w-]{1,128}$/)),
  port: ForwardPort,
});
export type ForwardTokenRequest = typeof ForwardTokenRequest.Type;

export function forwardUrl(origin: string) {
  const url = new URL(forwardPath, origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

export function runnerForwardUrl(server: string, streamId: string) {
  const url = new URL(runnerForwardPath, server);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set("stream", streamId);
  return url.toString();
}

export function forwardChunks(bytes: Uint8Array, max = maxForwardFrame) {
  if (bytes.length <= max) return [bytes];
  const chunks: Uint8Array[] = [];
  for (let start = 0; start < bytes.length; start += max) {
    chunks.push(bytes.subarray(start, start + max));
  }
  return chunks;
}

export function sendableClose(code: number | undefined) {
  if (code === undefined) return 1000;
  if (code === 1000 || (code >= 3000 && code <= 4999)) return code;
  if (code >= 1001 && code <= 1014 && ![1004, 1005, 1006].includes(code)) {
    return code;
  }
  return 1011;
}

export function forwardClose(code: number | undefined, reason?: string) {
  return {
    code: sendableClose(code),
    reason: reason ? clipReason(reason) : "",
  };
}

export const forwardReasons = {
  unauthorized: "This preview's access ran out. Reopen the task in Pogon.",
  forbidden: "Only the owner of this cloud machine can forward its ports.",
  asleep: "Your cloud machine is asleep. Wake it from the task in Pogon.",
  starting: "Your cloud machine is still starting. Try again in a moment.",
  outdated:
    "Your cloud machine runs an older Pogon. Wake it again to update it.",
  busy: "Too many connections to your cloud machine at once. Close a few and try again.",
  timeout: "Your cloud machine didn't answer in time. Try again.",
  ended: "Your cloud machine went to sleep.",
  tooBig: "A message was too large to forward.",
} as const;

export function refusedPort(port: number) {
  return `Nothing is listening on port ${port} on the cloud machine.`;
}
