import { Schema } from "effect";

export const terminalFeature = "terminal";
export const maxTaskTerminals = 4;
export const maxTerminalSize = 500;
export const maxTerminalChunk = 64 * 1024;
export const maxCloseReason = 123;

export const TerminalSize = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: maxTerminalSize }),
);

export const TerminalBytes = Schema.Uint8ArrayFromBase64.check(
  Schema.makeFilter((bytes: Uint8Array) =>
    bytes.length <= maxTerminalChunk
      ? undefined
      : `Terminal frames can be up to ${maxTerminalChunk} bytes.`,
  ),
);

export const OpenTerminal = Schema.TaggedStruct("OpenTerminal", {
  taskId: Schema.String,
  terminalId: Schema.String,
  cols: TerminalSize,
  rows: TerminalSize,
  repos: Schema.Array(Schema.String),
  checkout: Schema.optional(Schema.Boolean),
  env: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});
export type OpenTerminal = typeof OpenTerminal.Type;

export const TerminalInput = Schema.TaggedStruct("TerminalInput", {
  terminalId: Schema.String,
  data: TerminalBytes,
});
export type TerminalInput = typeof TerminalInput.Type;

export const ResizeTerminal = Schema.TaggedStruct("ResizeTerminal", {
  terminalId: Schema.String,
  cols: TerminalSize,
  rows: TerminalSize,
});
export type ResizeTerminal = typeof ResizeTerminal.Type;

export const CloseTerminal = Schema.TaggedStruct("CloseTerminal", {
  terminalId: Schema.String,
});
export type CloseTerminal = typeof CloseTerminal.Type;

export const TerminalOutput = Schema.TaggedStruct("TerminalOutput", {
  terminalId: Schema.String,
  data: TerminalBytes,
});
export type TerminalOutput = typeof TerminalOutput.Type;

export const TerminalExited = Schema.TaggedStruct("TerminalExited", {
  terminalId: Schema.String,
  exitCode: Schema.optional(Schema.Int),
  reason: Schema.optional(Schema.String),
});
export type TerminalExited = typeof TerminalExited.Type;

export type TerminalRequest =
  | OpenTerminal
  | TerminalInput
  | ResizeTerminal
  | CloseTerminal;

export const TerminalResize = Schema.Struct({
  cols: TerminalSize,
  rows: TerminalSize,
});
export type TerminalResize = typeof TerminalResize.Type;

export const TerminalResizeJson = Schema.fromJsonString(TerminalResize);

export function terminalSize(value: string | null, fallback: number) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.min(maxTerminalSize, Math.floor(parsed));
}

const encoder = new TextEncoder();

export function clipReason(text: string) {
  if (encoder.encode(text).length <= maxCloseReason) return text;
  let clipped = "";
  let size = 0;
  for (const char of text) {
    const next = encoder.encode(char).length;
    if (size + next > maxCloseReason - 3) break;
    clipped += char;
    size += next;
  }
  return `${clipped.trimEnd()}...`;
}

export function terminalClose(exited: TerminalExited) {
  if (exited.reason) {
    return { code: 1011, reason: clipReason(exited.reason) };
  }
  return {
    code: 1000,
    reason:
      exited.exitCode === undefined
        ? "Shell exited"
        : `Shell exited with code ${exited.exitCode}`,
  };
}

export function terminalChunks(bytes: Uint8Array, max = maxTerminalChunk) {
  const chunks: Uint8Array[] = [];
  for (let start = 0; start < bytes.length; start += max) {
    chunks.push(bytes.subarray(start, start + max));
  }
  return chunks;
}
