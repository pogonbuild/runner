import { Option, Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";
import {
  forwardablePort,
  forwardChunks,
  forwardClose,
  forwardPortError,
  ForwardTokenRequest,
  forwardUrl,
  maxForwardFrame,
  parseForwardPort,
  RoomMessageJson,
  runnerForwardUrl,
  sendableClose,
} from "./index";

const decodeRoom = Schema.decodeUnknownOption(RoomMessageJson);
const encodeRoom = Schema.encodeSync(RoomMessageJson);
const decodeRequest = Schema.decodeUnknownOption(ForwardTokenRequest);

describe("port forward protocol", () => {
  it("round-trips an open for the cloud runner", () => {
    const message = {
      _tag: "OpenForward",
      streamId: "3f6c2a1e-8d4b-4c1a-9e2f-7b5d1c0a9e88",
      port: 3000,
    } as const;
    expect(decodeRoom(encodeRoom(message))).toEqual(Option.some(message));
  });

  it("refuses SSH, port zero, huge ports and odd stream ids", () => {
    for (const port of [0, 22, 65_536, 3000.5, -1]) {
      expect(
        decodeRoom(
          JSON.stringify({ _tag: "OpenForward", streamId: "stream-123", port }),
        ),
      ).toEqual(Option.none());
    }
    expect(
      decodeRoom(
        JSON.stringify({ _tag: "OpenForward", streamId: "a/b", port: 3000 }),
      ),
    ).toEqual(Option.none());
  });

  it("decodes a token request with a sane port", () => {
    expect(decodeRequest({ taskId: "task-1", port: 5173 })).toEqual(
      Option.some({ taskId: "task-1", port: 5173 }),
    );
    expect(decodeRequest({ taskId: "task-1", port: 22 })).toEqual(
      Option.none(),
    );
    expect(decodeRequest({ taskId: "../x", port: 3000 })).toEqual(
      Option.none(),
    );
  });

  it("explains a port it won't forward", () => {
    expect(forwardablePort(8080)).toBe(true);
    expect(forwardablePort(22)).toBe(false);
    expect(forwardPortError(22)).toContain("SSH");
    expect(forwardPortError(70_000)).toBe("Pick a port between 1 and 65535.");
    expect(forwardPortError(3000)).toBeNull();
  });

  it("reads a typed port", () => {
    expect(parseForwardPort(" 3000 ")).toBe(3000);
    expect(parseForwardPort(":5173")).toBe(5173);
    expect(parseForwardPort("22")).toBeNull();
    expect(parseForwardPort("localhost:3000")).toBeNull();
    expect(parseForwardPort("99999")).toBeNull();
  });

  it("builds the socket addresses", () => {
    expect(forwardUrl("https://app.pogon.build")).toBe(
      "wss://app.pogon.build/api/machine/forward",
    );
    expect(forwardUrl("http://localhost:5173")).toBe(
      "ws://localhost:5173/api/machine/forward",
    );
    expect(runnerForwardUrl("https://machine.pogon.build", "stream-1")).toBe(
      "wss://machine.pogon.build/api/runner/forward?stream=stream-1",
    );
    expect(runnerForwardUrl("http://pogon.internal", "stream-1")).toBe(
      "ws://pogon.internal/api/runner/forward?stream=stream-1",
    );
  });

  it("splits large reads into frames", () => {
    const bytes = new Uint8Array(maxForwardFrame * 2 + 5);
    const chunks = forwardChunks(bytes);
    expect(chunks.map((chunk) => chunk.length)).toEqual([
      maxForwardFrame,
      maxForwardFrame,
      5,
    ]);
    const small = new Uint8Array(10);
    expect(forwardChunks(small)[0]).toBe(small);
  });

  it("only sends close codes a socket accepts", () => {
    expect(sendableClose(undefined)).toBe(1000);
    expect(sendableClose(1006)).toBe(1011);
    expect(sendableClose(1005)).toBe(1011);
    expect(sendableClose(4502)).toBe(4502);
    expect(sendableClose(1001)).toBe(1001);
    expect(forwardClose(1006, "x".repeat(200)).reason.length).toBeLessThan(124);
  });
});
