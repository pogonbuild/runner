import {
  agentTools,
  isBrowserTool,
  isToolLink,
  type PlanStep,
  type TokenUsage,
  type ToolLine,
  type ToolResult,
} from "@pogon/protocol";

import {
  type BrowserState,
  finishBrowserCall,
  type ScreenshotData,
  screenshotOf,
  startBrowserCall,
} from "./browser";

export type Worktree = { repo: string; branch: string; path: string };

export type StreamEvent =
  | { kind: "text"; text: string }
  | { kind: "thought"; text: string }
  | { kind: "plan"; steps: PlanStep[] }
  | { kind: "tool"; line: ToolLine; edits: boolean }
  | { kind: "output"; result: ToolResult; screenshot?: ScreenshotData }
  | {
      kind: "result";
      ok: boolean;
      summary: string;
      usage?: TokenUsage;
      queued?: number;
      notice?: boolean;
      cost?: number;
      overBudget?: boolean;
    }
  | { kind: "limit"; resetsAt: number };

type ContentBlock = {
  type?: string;
  text?: string;
  thinking?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
};

type Hunk = {
  oldStart?: unknown;
  oldLines?: unknown;
  newStart?: unknown;
  newLines?: unknown;
  lines?: unknown;
};

type Line = {
  type?: string;
  parent_tool_use_id?: string | null;
  tool_use_result?: { structuredPatch?: unknown } | null;
  subtype?: string;
  is_error?: boolean;
  result?: string;
  errors?: unknown[];
  queued_turn_count?: unknown;
  origin?: { kind?: unknown } | null;
  total_cost_usd?: unknown;
  rate_limit_info?: { status?: unknown; resetsAt?: unknown } | null;
  usage?: {
    input_tokens?: unknown;
    output_tokens?: unknown;
    cache_read_input_tokens?: unknown;
    cache_creation_input_tokens?: unknown;
  };
  message?: { content?: ContentBlock[] | string };
};

function tokens(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.round(value)
    : 0;
}

export const budgetSubtype = "error_max_budget_usd";

function dollars(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.round(value * 10_000) / 10_000
    : undefined;
}

function resultUsage(usage: NonNullable<Line["usage"]>): TokenUsage {
  return {
    input: tokens(usage.input_tokens),
    output: tokens(usage.output_tokens),
    cacheRead: tokens(usage.cache_read_input_tokens),
    cacheWrite: tokens(usage.cache_creation_input_tokens),
  };
}

const editTools = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);
const hiddenTools = new Set(["ToolSearch"]);

export const artifactTool = "Artifact";

const knownTools = new Set([
  "Bash",
  "BashOutput",
  "KillShell",
  "KillBash",
  "Read",
  "NotebookRead",
  "LS",
  "Grep",
  "Glob",
  "WebFetch",
  "WebSearch",
  "Task",
  "Agent",
  "TodoWrite",
  "AskUserQuestion",
  "ExitPlanMode",
  "EnterPlanMode",
  ...editTools,
]);

const tailTools = new Set(["Bash", "BashOutput"]);
const quietTools = new Set([
  "Read",
  "NotebookRead",
  "LS",
  "TodoWrite",
  "AskUserQuestion",
  "ExitPlanMode",
  "EnterPlanMode",
  ...editTools,
]);
const shortTools = new Set(["Grep", "Glob"]);

export type ToolNames = Map<string, string>;

function countLines(value: unknown) {
  if (typeof value !== "string" || value.length === 0) return 0;
  return value.replace(/\n$/, "").split("\n").length;
}

function locate(path: string, worktrees: ReadonlyArray<Worktree>) {
  const tree = worktrees.find(
    (entry) => path === entry.path || path.startsWith(`${entry.path}/`),
  );
  if (!tree) return { target: path };
  const relative = path.slice(tree.path.length + 1) || ".";
  return worktrees.length > 1
    ? { target: relative, repo: tree.repo }
    : { target: relative };
}

function editCounts(name: string, input: Record<string, unknown>) {
  if (name === "Write") return { added: countLines(input.content), removed: 0 };
  if (name === "MultiEdit" && Array.isArray(input.edits)) {
    return (input.edits as Array<Record<string, unknown>>).reduce<{
      added: number;
      removed: number;
    }>(
      (sum, edit) => ({
        added: sum.added + countLines(edit.new_string),
        removed: sum.removed + countLines(edit.old_string),
      }),
      { added: 0, removed: 0 },
    );
  }
  if (name === "Edit") {
    return {
      added: countLines(input.new_string),
      removed: countLines(input.old_string),
    };
  }
  return {};
}

const patchLines = 80;
const patchChars = 4_000;
const contextLines = 2;

function linesOf(value: unknown) {
  return typeof value === "string" && value.length > 0
    ? value.replace(/\n$/, "").split("\n")
    : [];
}

function hunk(before: string[], after: string[]) {
  let start = 0;
  while (
    start < before.length &&
    start < after.length &&
    before[start] === after[start]
  ) {
    start += 1;
  }
  let end = 0;
  while (
    end < before.length - start &&
    end < after.length - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  ) {
    end += 1;
  }
  return [
    ...before
      .slice(Math.max(0, start - contextLines), start)
      .map((line) => ` ${line}`),
    ...before.slice(start, before.length - end).map((line) => `-${line}`),
    ...after.slice(start, after.length - end).map((line) => `+${line}`),
    ...before
      .slice(before.length - end, before.length - end + contextLines)
      .map((line) => ` ${line}`),
  ];
}

export function editPatch(name: string, input: Record<string, unknown>) {
  const hunks =
    name === "Write"
      ? [linesOf(input.content).map((line) => `+${line}`)]
      : name === "Edit"
        ? [hunk(linesOf(input.old_string), linesOf(input.new_string))]
        : name === "MultiEdit" && Array.isArray(input.edits)
          ? (input.edits as Array<Record<string, unknown>>).map((edit) =>
              hunk(linesOf(edit.old_string), linesOf(edit.new_string)),
            )
          : [];
  const lines = hunks.flatMap((part, index) =>
    index === 0 ? part : ["@", ...part],
  );
  if (lines.length === 0) return undefined;
  const kept: string[] = [];
  let size = 0;
  for (const line of lines) {
    if (kept.length >= patchLines || size + line.length > patchChars) break;
    kept.push(line);
    size += line.length + 1;
  }
  const rest = lines.length - kept.length;
  if (rest > 0) kept.push(`@${rest} more ${rest === 1 ? "line" : "lines"}`);
  return kept.join("\n");
}

const summaryValue = 300;
const summaryChars = 1_200;
const targetChars = 120;

function oneLine(text: string) {
  return text.replace(/\s+/g, " ").trim();
}

function clipped(text: string, max: number) {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function summaryOf(value: unknown): string {
  if (typeof value === "string") return clipped(oneLine(value), summaryValue);
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (value === null || value === undefined) return "";
  try {
    return clipped(JSON.stringify(value), summaryValue);
  } catch {
    return "";
  }
}

export function inputSummary(input: Record<string, unknown>) {
  const lines: string[] = [];
  let size = 0;
  for (const [key, value] of Object.entries(input)) {
    const shown = summaryOf(value);
    if (!shown) continue;
    const line = `${key}: ${shown}`;
    if (size + line.length > summaryChars) {
      lines.push("…");
      break;
    }
    lines.push(line);
    size += line.length + 1;
  }
  return lines.join("\n");
}

function firstShortString(input: Record<string, unknown>) {
  for (const value of Object.values(input)) {
    if (typeof value !== "string") continue;
    const line = oneLine(value);
    if (line && line.length <= 200) return line;
  }
  return "";
}

function textField(input: Record<string, unknown>, key: string) {
  const value = input[key];
  return typeof value === "string" ? value : "";
}

function targetText(name: string, input: Record<string, unknown>) {
  const pick = (key: string) => {
    const value = textField(input, key);
    return value.trim() ? value : null;
  };
  const known =
    pick("command") ??
    pick("pattern") ??
    pick("query") ??
    pick("url") ??
    pick("skill") ??
    (name === "Skill" ? pick("name") : null) ??
    pick("description") ??
    pick("prompt");
  if (known !== null) return known;
  return knownTools.has(name) ? "" : firstShortString(input);
}

function withSummary(
  line: ToolLine,
  name: string,
  input: Record<string, unknown>,
): ToolLine {
  if (knownTools.has(name) || isBrowserTool(name)) return line;
  const summary = inputSummary(input);
  return summary && summary !== line.target
    ? { ...line, input: summary }
    : line;
}

function baseName(path: string) {
  return path.slice(path.lastIndexOf("/") + 1) || path;
}

function artifactLine(input: Record<string, unknown>): ToolLine {
  const text = (key: string) => oneLine(textField(input, key));
  const file = text("file_path");
  const target =
    text("title") || (file ? baseName(file) : "") || text("url") || "";
  const action = text("action") || "publish";
  return withSummary(
    {
      tool: artifactTool,
      target: clipped(target, targetChars),
      description: clipped(action, 40),
    },
    artifactTool,
    input,
  );
}

export function toolLine(
  name: string,
  input: Record<string, unknown>,
  worktrees: ReadonlyArray<Worktree>,
): ToolLine {
  if (name === artifactTool) return artifactLine(input);
  const path =
    typeof input.file_path === "string"
      ? input.file_path
      : typeof input.notebook_path === "string"
        ? input.notebook_path
        : typeof input.path === "string"
          ? input.path
          : null;
  if (path) {
    const patch = editPatch(name, input);
    return withSummary(
      {
        tool: name,
        ...locate(path, worktrees),
        ...editCounts(name, input),
        ...(patch ? { patch } : {}),
      },
      name,
      input,
    );
  }
  const text = targetText(name, input);
  const first = text.split("\n")[0] ?? "";
  const target = first.length > targetChars ? `${first.slice(0, 117)}…` : first;
  const command = typeof input.command === "string" ? input.command.trim() : "";
  const description =
    typeof input.command === "string" && typeof input.description === "string"
      ? input.description.trim().slice(0, 200)
      : "";
  return withSummary(
    {
      tool: name,
      target,
      ...(command && command !== target
        ? {
            command:
              command.length > 4_000 ? `${command.slice(0, 3_999)}…` : command,
          }
        : {}),
      ...(description ? { description } : {}),
    },
    name,
    input,
  );
}

const ansi = new RegExp(
  `${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`,
  "g",
);
const outputLines = 40;
const outputChars = 3_000;

function resultText(content: unknown) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part: { type?: string; text?: string } | null) =>
      part?.type === "text" && typeof part.text === "string" ? part.text : "",
    )
    .filter(Boolean)
    .join("\n");
}

type ResultPart = {
  type?: string;
  text?: string;
  uri?: string;
  resource?: { uri?: string; text?: string };
  source?: { media_type?: string };
  mimeType?: string;
};

export function resultSummary(content: unknown) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part: ResultPart | null) => {
      if (part?.type === "text" && typeof part.text === "string") {
        return part.text;
      }
      if (part?.type === "image") return "[Image]";
      if (part?.type === "resource_link" && typeof part.uri === "string") {
        return part.uri;
      }
      if (part?.type === "resource") {
        return typeof part.resource?.text === "string"
          ? part.resource.text
          : (part.resource?.uri ?? "");
      }
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

const headLimits = { lines: 60, chars: 3_000 };
const shortLimits = { lines: 20, chars: 1_000 };

function headOf(text: string, limits: { lines: number; chars: number }) {
  const kept = text.split("\n").slice(0, limits.lines).join("\n");
  const cut = kept.slice(0, limits.chars);
  return cut.length < text.length ? `${cut.replace(/\s+$/, "")}\n…` : cut;
}

const artifactUrl =
  /https:\/\/claude\.ai\/[^\s<>"'`)\]]*artifact[^\s<>"'`)\]]*/;

export function artifactLink(text: string) {
  const found = artifactUrl.exec(text)?.[0]?.replace(/[.,;:]+$/, "");
  return found && isToolLink(found) ? found : null;
}

export function forwardedResult(
  name: string,
  block: ContentBlock,
): ToolResult | null {
  if (!block.tool_use_id) return null;
  const base = {
    id: block.tool_use_id,
    ...(block.is_error ? { failed: true } : {}),
  };
  if (quietTools.has(name) || isBrowserTool(name)) return base;
  const text = resultSummary(block.content)
    .replace(ansi, "")
    .replace(/\s+$/, "")
    .replace(/^\s*\n/, "");
  const output = headOf(text, shortTools.has(name) ? shortLimits : headLimits);
  const link =
    name === artifactTool && !block.is_error ? artifactLink(text) : null;
  return {
    ...base,
    ...(output ? { output } : {}),
    ...(link ? { link } : {}),
  };
}

export function toolResult(block: ContentBlock): ToolResult | null {
  if (!block.tool_use_id) return null;
  let text = resultText(block.content).replace(ansi, "").replace(/\s+$/, "");
  const code = /^Exit code (\d+)\n?/.exec(text);
  if (code) text = text.slice(code[0].length);
  const tail = text
    .split("\n")
    .slice(-outputLines)
    .join("\n")
    .slice(-outputChars);
  const output = tail.length < text.length ? `…\n${tail}` : tail;
  return {
    id: block.tool_use_id,
    output,
    ...(block.is_error ? { failed: true } : {}),
    ...(code ? { exit: Number(code[1]) } : {}),
  };
}

const hunkLines = 120;

export function hunkPatch(hunks: unknown) {
  if (!Array.isArray(hunks)) return null;
  const out: string[] = [];
  for (const hunk of hunks as Hunk[]) {
    if (
      typeof hunk?.oldStart !== "number" ||
      typeof hunk.newStart !== "number" ||
      !Array.isArray(hunk.lines)
    ) {
      continue;
    }
    out.push(
      `@@ -${hunk.oldStart},${Number(hunk.oldLines) || 0} +${hunk.newStart},${Number(hunk.newLines) || 0} @@`,
      ...hunk.lines.filter((row): row is string => typeof row === "string"),
    );
  }
  if (out.length === 0) return null;
  const kept = out.slice(0, hunkLines);
  const rest = out.length - kept.length;
  if (rest > 0) kept.push(`@${rest} more ${rest === 1 ? "line" : "lines"}`);
  return kept.join("\n");
}

const askChars = 20_000;
const askSummaryChars = 4_000;

function artifactAsk(input: Record<string, unknown>) {
  const text = (key: string) => oneLine(textField(input, key));
  const action = text("action") || "publish";
  const title = text("title");
  const target = text("file_path") || text("url");
  return clipped(
    [action, title ? `"${title}"` : "", target].filter(Boolean).join(" "),
    askSummaryChars,
  );
}

export function askDetail(name: string, input: Record<string, unknown>) {
  if (name === artifactTool) return artifactAsk(input);
  const value =
    typeof input.plan === "string"
      ? input.plan
      : typeof input.command === "string"
        ? input.command
        : typeof input.file_path === "string"
          ? input.file_path
          : typeof input.url === "string"
            ? input.url
            : null;
  if (value !== null) {
    return value.length > askChars ? `${value.slice(0, askChars - 1)}…` : value;
  }
  return clipped(inputSummary(input) || JSON.stringify(input), askSummaryChars);
}

export function askDescription(input: Record<string, unknown>) {
  const value =
    typeof input.description === "string" ? input.description.trim() : "";
  return value ? value.slice(0, 200) : null;
}

function planFrom(input: Record<string, unknown>): PlanStep[] | null {
  if (!Array.isArray(input.todos)) return null;
  return (input.todos as Array<Record<string, unknown>>).map((todo) => {
    const status =
      todo.status === "completed"
        ? "done"
        : todo.status === "in_progress"
          ? "active"
          : "pending";
    const title =
      status === "active" && typeof todo.activeForm === "string"
        ? todo.activeForm
        : String(todo.content ?? "");
    return { title, status };
  });
}

export function parseStreamLine(
  raw: string,
  worktrees: ReadonlyArray<Worktree>,
  browser?: BrowserState,
  names?: ToolNames,
): StreamEvent[] {
  let line: Line;
  try {
    line = JSON.parse(raw) as Line;
  } catch {
    return [];
  }
  if (line.type === "rate_limit_event") {
    const info = line.rate_limit_info;
    const resetsAt = info?.resetsAt;
    return info?.status === "rejected" &&
      typeof resetsAt === "number" &&
      Number.isFinite(resetsAt) &&
      resetsAt > 0
      ? [{ kind: "limit", resetsAt: Math.round(resetsAt * 1000) }]
      : [];
  }
  if (line.type === "result") {
    return [
      {
        kind: "result",
        ok: line.subtype === "success" && line.is_error !== true,
        summary:
          typeof line.result === "string" && line.result.trim()
            ? line.result.trim()
            : (line.errors ?? [])
                .filter((error): error is string => typeof error === "string")
                .join("\n")
                .trim(),
        ...(line.usage ? { usage: resultUsage(line.usage) } : {}),
        ...(line.origin?.kind === "task-notification" ? { notice: true } : {}),
        ...(tokens(line.queued_turn_count) > 0
          ? { queued: tokens(line.queued_turn_count) }
          : {}),
        ...(dollars(line.total_cost_usd) !== undefined
          ? { cost: dollars(line.total_cost_usd) }
          : {}),
        ...(line.subtype === budgetSubtype ? { overBudget: true } : {}),
      },
    ];
  }
  if (line.type === "user" && Array.isArray(line.message?.content)) {
    return line.message.content.flatMap((block): StreamEvent[] => {
      if (block.type !== "tool_result") return [];
      const name = block.tool_use_id
        ? names?.get(block.tool_use_id)
        : undefined;
      if (name !== undefined && block.tool_use_id) {
        names?.delete(block.tool_use_id);
      }
      const result =
        name === undefined || tailTools.has(name)
          ? toolResult(block)
          : forwardedResult(name, block);
      if (!result) return [];
      const patch = hunkPatch(line.tool_use_result?.structuredPatch);
      const top = browser
        ? finishBrowserCall(browser, result.id, resultText(block.content))
        : null;
      const screenshot = top ? screenshotOf(block.content) : null;
      return [
        {
          kind: "output",
          result: patch ? { ...result, patch } : result,
          ...(screenshot ? { screenshot } : {}),
        },
      ];
    });
  }
  if (line.type !== "assistant" || !Array.isArray(line.message?.content)) {
    return [];
  }
  const parent =
    typeof line.parent_tool_use_id === "string"
      ? line.parent_tool_use_id
      : null;
  return line.message.content.flatMap((block): StreamEvent[] => {
    if (parent && block.type !== "tool_use") return [];
    if (block.type === "text" && block.text?.trim()) {
      return [{ kind: "text", text: block.text.trim().slice(0, 8_000) }];
    }
    if (block.type === "thinking" && block.thinking?.trim()) {
      return [{ kind: "thought", text: block.thinking.trim().slice(0, 8_000) }];
    }
    if (block.type !== "tool_use" || !block.name) return [];
    if (block.name.startsWith("mcp__pogon__") || hiddenTools.has(block.name)) {
      return [];
    }
    const input = block.input ?? {};
    if (block.id) names?.set(block.id, block.name);
    if (block.name === "TodoWrite") {
      const steps = parent ? null : planFrom(input);
      return steps ? [{ kind: "plan", steps }] : [];
    }
    const line =
      browser && isBrowserTool(block.name)
        ? {
            tool: block.name,
            target: startBrowserCall(browser, {
              id: block.id,
              name: block.name,
              input,
              top: !parent,
            }),
          }
        : toolLine(block.name, input, worktrees);
    return [
      {
        kind: "tool",
        line: {
          ...line,
          ...(block.id ? { id: block.id } : {}),
          ...(parent ? { agent: parent } : {}),
          ...(agentTools.has(block.name) &&
          typeof input.subagent_type === "string"
            ? { agentType: input.subagent_type.slice(0, 80) }
            : {}),
        },
        edits: editTools.has(block.name),
      },
    ];
  });
}
