import { describe, expect, it } from "vite-plus/test";
import { leadingMention, type TaskNote, withNote } from "./notes";

const note = (id: string): TaskNote => ({ id, text: "@globex hi", at: 1 });

describe("leadingMention", () => {
  it("reads a handle only at the start of the message", () => {
    expect(leadingMention("@Globex-Ops are you around?")).toBe("globex-ops");
    expect(leadingMention("  @globex hi")).toBe("globex");
    expect(leadingMention("fix it @globex")).toBeNull();
    expect(leadingMention("@src/app.ts looks off")).toBeNull();
    expect(leadingMention("@types/node is old")).toBeNull();
    expect(leadingMention("hello")).toBeNull();
  });
});

describe("withNote", () => {
  it("adds to the current run once", () => {
    const thread = { turns: [], run: { notes: [note("a")] } };
    const next = withNote(thread, note("b"));
    expect(next.run.notes.map((item) => item.id)).toEqual(["a", "b"]);
    expect(withNote(next, note("b"))).toBe(next);
  });

  it("falls back to the last turn and skips an empty thread", () => {
    const empty: { notes?: TaskNote[] } = {};
    const thread = { turns: [empty, { ...empty }], run: null };
    const next = withNote(thread, note("a"));
    expect(next.turns[1]?.notes?.[0]?.id).toBe("a");
    expect(next.turns[0]).toBe(thread.turns[0]);
    const none = { turns: [], run: null };
    expect(withNote(none, note("a"))).toBe(none);
  });
});
