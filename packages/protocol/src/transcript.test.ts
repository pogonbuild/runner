import { describe, expect, it } from "vite-plus/test";
import {
  applyTranscriptChange,
  type TranscriptItem,
  transcriptChange,
} from "./transcript";

const text = (value: string): TranscriptItem => ({ kind: "text", text: value });
const keys = (items: ReadonlyArray<TranscriptItem>) =>
  items.map((item) => JSON.stringify(item));

function roundTrip(
  before: ReadonlyArray<TranscriptItem>,
  after: ReadonlyArray<TranscriptItem>,
) {
  const change = transcriptChange(keys(before), keys(after), after);
  expect(change).not.toBeNull();
  return {
    change,
    result: applyTranscriptChange(before, { base: "s1", ...change! }),
  };
}

describe("transcript changes", () => {
  it("sends only appended items", () => {
    const before = [text("a"), text("b")];
    const { change, result } = roundTrip(before, [...before, text("c")]);
    expect(change).toEqual({ drop: 0, keep: 2, set: [], append: [text("c")] });
    expect(result).toEqual([text("a"), text("b"), text("c")]);
  });

  it("replaces a tool line that got its result", () => {
    const tool = (output?: string): TranscriptItem => ({
      kind: "tool",
      tool: {
        tool: "Bash",
        target: "ls",
        id: "t1",
        ...(output ? { output } : {}),
      },
    });
    const { change, result } = roundTrip(
      [text("a"), tool()],
      [text("a"), tool("README.md")],
    );
    expect(change?.set).toEqual([{ index: 1, item: tool("README.md") }]);
    expect(result).toEqual([text("a"), tool("README.md")]);
  });

  it("drops items that fell off the front of a capped transcript", () => {
    const { change, result } = roundTrip(
      [text("a"), text("b"), text("c")],
      [text("b"), text("c"), text("d")],
    );
    expect(change).toMatchObject({ drop: 1, keep: 2, append: [text("d")] });
    expect(result).toEqual([text("b"), text("c"), text("d")]);
  });

  it("keeps the identity of untouched items", () => {
    const first = text("a");
    const result = applyTranscriptChange([first], {
      base: "s1",
      drop: 0,
      keep: 1,
      set: [],
      append: [text("b")],
    });
    expect(result?.[0]).toBe(first);
  });

  it("asks for a full copy when nothing lines up", () => {
    expect(
      transcriptChange(keys([text("a")]), keys([text("z")]), [text("z")]),
    ).toBeNull();
    expect(
      applyTranscriptChange(undefined, {
        base: "s1",
        drop: 0,
        keep: 1,
        set: [],
        append: [],
      }),
    ).toBeNull();
  });

  it("starts from scratch without a base", () => {
    expect(
      applyTranscriptChange([text("old")], {
        drop: 0,
        keep: 0,
        set: [],
        append: [text("new")],
      }),
    ).toEqual([text("new")]);
  });
});
