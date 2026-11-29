import { Option, Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";
import {
  clipReason,
  maxCloseReason,
  maxTerminalChunk,
  maxTerminalSize,
  RoomMessageJson,
  RunnerMessageJson,
  terminalChunks,
  terminalClose,
  TerminalResizeJson,
  terminalSize,
} from "./index";

const decodeRoom = Schema.decodeUnknownOption(RoomMessageJson);
const decodeRunner = Schema.decodeUnknownOption(RunnerMessageJson);
const encodeRoom = Schema.encodeSync(RoomMessageJson);
const encodeRunner = Schema.encodeSync(RunnerMessageJson);
const bytes = new TextEncoder().encode("ls -la\r");

describe("terminal protocol", () => {
  it("round-trips an open for the runner", () => {
    const message = {
      _tag: "OpenTerminal",
      taskId: "task-1",
      terminalId: "term-1",
      cols: 120,
      rows: 32,
      repos: ["northwind/api"],
      checkout: true,
      env: { API_URL: "https://api.northwind.test" },
    } as const;
    expect(decodeRoom(encodeRoom(message))).toEqual(Option.some(message));
  });

  it("carries input and output as base64 bytes", () => {
    const input = encodeRoom({
      _tag: "TerminalInput",
      terminalId: "term-1",
      data: bytes,
    });
    expect(JSON.parse(input).data).toBe(Buffer.from(bytes).toString("base64"));
    const decoded = decodeRoom(input);
    expect(Option.isSome(decoded) && decoded.value._tag).toBe("TerminalInput");
    if (Option.isSome(decoded) && decoded.value._tag === "TerminalInput") {
      expect([...decoded.value.data]).toEqual([...bytes]);
    }
    const output = decodeRunner(
      encodeRunner({
        _tag: "TerminalOutput",
        terminalId: "term-1",
        data: bytes,
      }),
    );
    if (Option.isNone(output) || output.value._tag !== "TerminalOutput") {
      throw new Error("The output did not decode.");
    }
    expect(new TextDecoder().decode(output.value.data)).toBe("ls -la\r");
  });

  it("round-trips resize, close and exit", () => {
    const resize = {
      _tag: "ResizeTerminal",
      terminalId: "term-1",
      cols: 80,
      rows: 24,
    } as const;
    const close = { _tag: "CloseTerminal", terminalId: "term-1" } as const;
    const exited = {
      _tag: "TerminalExited",
      terminalId: "term-1",
      exitCode: 130,
    } as const;
    expect(decodeRoom(encodeRoom(resize))).toEqual(Option.some(resize));
    expect(decodeRoom(encodeRoom(close))).toEqual(Option.some(close));
    expect(decodeRunner(encodeRunner(exited))).toEqual(Option.some(exited));
  });

  it("rejects bad sizes, bad base64 and oversized frames", () => {
    expect(
      Option.isNone(
        decodeRoom(
          '{"_tag":"ResizeTerminal","terminalId":"t","cols":0,"rows":24}',
        ),
      ),
    ).toBe(true);
    expect(
      Option.isNone(
        decodeRoom(
          `{"_tag":"OpenTerminal","taskId":"a","terminalId":"t","cols":${maxTerminalSize + 1},"rows":24,"repos":[]}`,
        ),
      ),
    ).toBe(true);
    expect(
      Option.isNone(
        decodeRoom('{"_tag":"TerminalInput","terminalId":"t","data":"%%%"}'),
      ),
    ).toBe(true);
    const big = Buffer.alloc(maxTerminalChunk + 1).toString("base64");
    expect(
      Option.isNone(
        decodeRunner(
          `{"_tag":"TerminalOutput","terminalId":"t","data":"${big}"}`,
        ),
      ),
    ).toBe(true);
  });

  it("decodes the browser's resize frame", () => {
    const decode = Schema.decodeUnknownOption(TerminalResizeJson);
    expect(decode('{"cols":100,"rows":30}')).toEqual(
      Option.some({ cols: 100, rows: 30 }),
    );
    expect(Option.isNone(decode('{"cols":"wide","rows":30}'))).toBe(true);
    expect(Option.isNone(decode("not json"))).toBe(true);
  });

  it("reads sizes from the query with a fallback", () => {
    expect(terminalSize("132", 80)).toBe(132);
    expect(terminalSize(null, 80)).toBe(80);
    expect(terminalSize("0", 24)).toBe(24);
    expect(terminalSize("wide", 24)).toBe(24);
    expect(terminalSize("9000", 80)).toBe(maxTerminalSize);
  });

  it("closes with the exit code or the runner's reason", () => {
    expect(
      terminalClose({ _tag: "TerminalExited", terminalId: "t", exitCode: 0 }),
    ).toEqual({ code: 1000, reason: "Shell exited with code 0" });
    expect(terminalClose({ _tag: "TerminalExited", terminalId: "t" })).toEqual({
      code: 1000,
      reason: "Shell exited",
    });
    const failed = terminalClose({
      _tag: "TerminalExited",
      terminalId: "t",
      reason: "The task's files are no longer on this computer.",
    });
    expect(failed.code).toBe(1011);
    expect(failed.reason.startsWith("Shell exited")).toBe(false);
  });

  it("clips close reasons to what a WebSocket allows", () => {
    expect(clipReason("Short")).toBe("Short");
    const long = "Pogon could not start the shell because ".repeat(10);
    const clipped = clipReason(long);
    expect(new TextEncoder().encode(clipped).length).toBeLessThanOrEqual(
      maxCloseReason,
    );
    expect(clipped.endsWith("...")).toBe(true);
    const wide = clipReason("é".repeat(100));
    expect(new TextEncoder().encode(wide).length).toBeLessThanOrEqual(
      maxCloseReason,
    );
  });

  it("splits large input into frames the runner accepts", () => {
    const data = new Uint8Array(maxTerminalChunk * 2 + 5).fill(97);
    const chunks = terminalChunks(data);
    expect(chunks.map((chunk) => chunk.length)).toEqual([
      maxTerminalChunk,
      maxTerminalChunk,
      5,
    ]);
    expect(terminalChunks(new Uint8Array())).toEqual([]);
  });
});
