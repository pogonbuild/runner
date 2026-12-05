import { Schema } from "effect";
import { maxUiRunHtml, UiCard, uiHtmlLength, uiSummary } from "./ui";

export const browserServer = "browser";
export const browserToolPrefix = `mcp__${browserServer}__`;

export function isBrowserTool(tool: string) {
  return tool.startsWith(browserToolPrefix);
}

export const maxScreenshotBytes = 1_000_000;
export const maxRunScreenshots = 12;
export const screenshotTypes = [
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;
export const ScreenshotType = Schema.Literals(screenshotTypes);
export type ScreenshotType = typeof ScreenshotType.Type;

export function isScreenshotType(value: unknown): value is ScreenshotType {
  return screenshotTypes.some((type) => type === value);
}

export function base64Bytes(data: string) {
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return Math.floor((data.length * 3) / 4) - padding;
}

export const Screenshot = Schema.Struct({
  id: Schema.String,
  type: ScreenshotType,
  data: Schema.String.check(
    Schema.isMinLength(4),
    Schema.isMaxLength(Math.ceil(maxScreenshotBytes / 3) * 4),
    Schema.isPattern(/^[A-Za-z0-9+/]+={0,2}$/),
  ),
});
export type Screenshot = typeof Screenshot.Type;

export const maxToolLink = 2_000;
const linkPattern = /^https:\/\/[^\s<>"'`]+$/;

export function isToolLink(value: string) {
  return value.length <= maxToolLink && linkPattern.test(value);
}

const ToolLink = Schema.String.check(
  Schema.isMaxLength(maxToolLink),
  Schema.isPattern(linkPattern),
);

export const ToolImage = Schema.Struct({
  name: Schema.String.check(Schema.isPattern(/^[\w-][\w.-]{0,119}$/)),
});
export type ToolImage = typeof ToolImage.Type;

export const ToolLine = Schema.Struct({
  tool: Schema.String,
  target: Schema.String,
  repo: Schema.optional(Schema.String),
  added: Schema.optional(Schema.Int),
  removed: Schema.optional(Schema.Int),
  patch: Schema.optional(Schema.String),
  id: Schema.optional(Schema.String),
  command: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  input: Schema.optional(Schema.String),
  output: Schema.optional(Schema.String),
  link: Schema.optional(ToolLink),
  failed: Schema.optional(Schema.Boolean),
  exit: Schema.optional(Schema.Int),
  done: Schema.optional(Schema.Boolean),
  agent: Schema.optional(Schema.String),
  agentType: Schema.optional(Schema.String),
  image: Schema.optional(ToolImage),
});
export type ToolLine = typeof ToolLine.Type;

export const ToolResult = Schema.Struct({
  id: Schema.String,
  output: Schema.optional(Schema.String),
  link: Schema.optional(ToolLink),
  patch: Schema.optional(Schema.String),
  failed: Schema.optional(Schema.Boolean),
  exit: Schema.optional(Schema.Int),
  done: Schema.optional(Schema.Boolean),
});
export type ToolResult = typeof ToolResult.Type;

export const TranscriptItem = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("text"), text: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("thought"), text: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("tool"), tool: ToolLine }),
  Schema.Struct({
    kind: Schema.Literal("ui"),
    ui: UiCard,
    text: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("steer"),
    id: Schema.String,
    text: Schema.String,
    by: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("approval"),
    text: Schema.String,
    allow: Schema.Boolean,
    scope: Schema.Literals(["once", "task", "mode"]),
    rule: Schema.optional(Schema.String),
    by: Schema.optional(Schema.String),
    byId: Schema.optional(Schema.String),
    at: Schema.Number,
  }),
]);
export type TranscriptItem = typeof TranscriptItem.Type;

export type ApprovalItem = Extract<TranscriptItem, { kind: "approval" }>;

export function approvalSentence(
  item: Pick<ApprovalItem, "allow" | "scope" | "rule" | "by">,
) {
  const by = item.by ? ` by ${item.by}` : "";
  if (!item.allow) return `Declined${by}`;
  if (item.scope === "mode") {
    return `Approved when the task switched to Allow everything${by}`;
  }
  if (item.scope === "task") {
    return item.rule
      ? `Approved ${item.rule} for this task${by}`
      : `Approved for this task${by}`;
  }
  return `Approved once${by}`;
}

export function withUiItem(
  items: ReadonlyArray<TranscriptItem> | undefined,
  card: UiCard,
): TranscriptItem[] | null {
  const shown = (items ?? []).reduce(
    (sum, item) =>
      item.kind === "ui" ? sum + uiHtmlLength(item.ui.options) : sum,
    0,
  );
  if (shown + uiHtmlLength(card.options) > maxUiRunHtml) return null;
  return [...(items ?? []), { kind: "ui", ui: card, text: uiSummary(card) }];
}

export function withScreenshot(
  items: ReadonlyArray<TranscriptItem> | undefined,
  id: string,
  image: ToolImage,
  max = maxRunScreenshots,
): { items: TranscriptItem[]; dropped: string[] } | null {
  const next = [...(items ?? [])];
  const index = next.findLastIndex(
    (item) => item.kind === "tool" && item.tool.id === id && !item.tool.agent,
  );
  const target = next[index];
  if (target?.kind !== "tool") return null;
  const dropped = target.tool.image ? [target.tool.image.name] : [];
  next[index] = { kind: "tool", tool: { ...target.tool, image } };
  const shown = next.flatMap((item, at) =>
    item.kind === "tool" && item.tool.image ? [at] : [],
  );
  for (const at of shown.slice(0, Math.max(0, shown.length - max))) {
    const item = next[at];
    if (item?.kind !== "tool" || !item.tool.image) continue;
    const { image: old, ...tool } = item.tool;
    dropped.push(old.name);
    next[at] = { kind: "tool", tool };
  }
  return { items: next, dropped };
}

export const AgentRun = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  type: Schema.optional(Schema.String),
  startedAt: Schema.Number,
  finishedAt: Schema.optional(Schema.Number),
  failed: Schema.optional(Schema.Boolean),
  tools: Schema.Array(ToolLine),
  count: Schema.Int,
});
export type AgentRun = typeof AgentRun.Type;

export const agentTools = new Set(["Agent", "Task"]);

export const TranscriptChange = Schema.Struct({
  base: Schema.optional(Schema.String),
  drop: Schema.Int,
  keep: Schema.Int,
  set: Schema.Array(Schema.Struct({ index: Schema.Int, item: TranscriptItem })),
  append: Schema.Array(TranscriptItem),
});
export type TranscriptChange = typeof TranscriptChange.Type;

export function transcriptChange(
  previous: ReadonlyArray<string>,
  next: ReadonlyArray<string>,
  items: ReadonlyArray<TranscriptItem>,
): Omit<TranscriptChange, "base"> | null {
  const first = next[0];
  const drop = first === undefined ? previous.length : previous.indexOf(first);
  if (drop < 0) return null;
  const keep = Math.min(previous.length - drop, next.length);
  const set: Array<{ index: number; item: TranscriptItem }> = [];
  for (let index = 0; index < keep; index++) {
    const item = items[index];
    if (item && previous[drop + index] !== next[index])
      set.push({ index, item });
  }
  if (set.length > 8 && set.length * 2 > keep) return null;
  return { drop, keep, set, append: items.slice(keep) };
}

export function applyTranscriptChange(
  base: ReadonlyArray<TranscriptItem> | undefined,
  change: TranscriptChange,
): TranscriptItem[] | null {
  if (change.base === undefined) return [...change.append];
  if (!base || base.length < change.drop + change.keep) return null;
  const kept = base.slice(change.drop, change.drop + change.keep);
  for (const { index, item } of change.set) kept[index] = item;
  return [...kept, ...change.append];
}
