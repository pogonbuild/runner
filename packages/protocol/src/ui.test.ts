import { Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { BrowserMessageJson, RunnerMessageJson } from "./index";
import {
  applyTranscriptChange,
  type TranscriptItem,
  transcriptChange,
  withUiItem,
} from "./transcript";
import {
  maxUiHtml,
  maxUiRunHtml,
  type UiCard,
  uiPickMessage,
  uiSummary,
} from "./ui";

const decodeRunner = Schema.decodeUnknownSync(RunnerMessageJson);
const decodeBrowser = Schema.decodeUnknownSync(BrowserMessageJson);

const card: UiCard = {
  id: "u1",
  title: "Usage widget",
  options: [
    {
      label: "Usage card",
      note: "Quota and reset date",
      html: '<div style="color: var(--foreground)">72%</div>',
    },
    { label: "Ring tiles", html: "<svg></svg>" },
  ],
};

const item: TranscriptItem = { kind: "ui", ui: card, text: uiSummary(card) };

describe("inline UI messages", () => {
  it("decodes a card on TaskProgress", () => {
    const message = { _tag: "TaskProgress", taskId: "t", ui: card } as const;
    expect(decodeRunner(JSON.stringify(message))).toEqual(message);
  });

  it("decodes a single preview without a label", () => {
    const message = {
      _tag: "TaskProgress",
      taskId: "t",
      ui: { id: "u2", options: [{ html: "<p>Hi</p>" }] },
    } as const;
    expect(decodeRunner(JSON.stringify(message))).toEqual(message);
  });

  it("rejects empty, unlabelled, oversized and crowded cards", () => {
    const option = { label: "A card", html: "<p>x</p>" };
    for (const ui of [
      { id: "u", options: [] },
      { id: "u", options: [{ label: "A", html: "  " }] },
      { id: "u", options: [option, { html: "<p>y</p>" }] },
      { id: "u", options: Array.from({ length: 7 }, () => option) },
      {
        id: "u",
        options: [
          { label: "A", html: "x".repeat(maxUiHtml / 2 + 1) },
          { label: "B", html: "x".repeat(maxUiHtml / 2) },
        ],
      },
      { id: "not an id", options: [option] },
      { id: "u", title: "x".repeat(121), options: [option] },
    ]) {
      expect(() =>
        decodeRunner(JSON.stringify({ _tag: "TaskProgress", taskId: "t", ui })),
      ).toThrow();
    }
  });

  it("carries a ui item in live transcript changes", () => {
    const text: TranscriptItem = { kind: "text", text: "Three takes." };
    const before = [text];
    const after = [text, item];
    const keys = (items: ReadonlyArray<TranscriptItem>) =>
      items.map((entry) => JSON.stringify(entry));
    const change = transcriptChange(keys(before), keys(after), after);
    expect(change?.append).toEqual([item]);
    const message = {
      _tag: "TaskRunChanged",
      taskId: "t",
      run: { phase: "running", plan: [], log: [], changes: [] },
      seq: "e:2",
      transcript: { base: "e:1", ...change! },
    } as const;
    const decoded = decodeBrowser(JSON.stringify(message));
    expect(decoded).toEqual(message);
    if (decoded._tag !== "TaskRunChanged" || !decoded.transcript) {
      throw new Error("Expected a transcript change");
    }
    expect(applyTranscriptChange(before, decoded.transcript)).toEqual(after);
  });

  it("gives older clients a line of text to show instead", () => {
    expect(item.text).toBe(
      "Showed 2 UI options for Usage widget: A Usage card and B Ring tiles. Open the task in Pogon on the web to see them.",
    );
    expect(
      uiSummary({ title: "Settings page", options: [{ html: "<p/>" }] }),
    ).toBe(
      "Showed a UI preview: Settings page. Open the task in Pogon on the web to see it.",
    );
    expect(uiSummary({ options: [{ html: "<p/>" }] })).toBe(
      "Showed a UI preview. Open the task in Pogon on the web to see it.",
    );
  });

  it("appends a card with its summary and keeps a run under budget", () => {
    expect(withUiItem(undefined, card)).toEqual([item]);
    const big = (id: string): UiCard => ({
      id,
      options: [{ html: "x".repeat(maxUiRunHtml / 2) }],
    });
    const once = withUiItem([], big("u1"));
    const twice = once && withUiItem(once, big("u2"));
    expect(twice).toHaveLength(2);
    expect(twice && withUiItem(twice, big("u3"))).toBeNull();
  });

  it("words a pick as a follow-up", () => {
    expect(uiPickMessage(card.options[1]!, 1)).toBe(
      "Go with option B (Ring tiles).",
    );
    expect(uiPickMessage({ html: "<p/>" }, 0)).toBe("Go with option A.");
  });
});
