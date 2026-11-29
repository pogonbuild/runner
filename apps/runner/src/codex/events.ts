import type {
  PlanStep,
  TaskQuestion,
  TokenUsage,
  ToolLine,
  ToolResult,
} from "@pogon/protocol";
import { Option, Schema } from "effect";

export type CodexWorktree = { readonly repo: string; readonly path: string };

export type CodexAsk = {
  readonly id: string;
  readonly tool: string;
  readonly detail: string;
  readonly description?: string;
};

export type CodexFailure = "usageLimit" | "auth" | "other";

export type CodexOutcome = "done" | "failed" | "stopped";

export type CodexFinished = {
  readonly kind: "finished";
  readonly turnId: string;
  readonly outcome: CodexOutcome;
  readonly summary: string;
  readonly failure?: CodexFailure;
  readonly signedOut?: boolean;
  readonly usage?: TokenUsage;
  readonly durationMs?: number;
};

export type CodexEvent =
  | {
      readonly kind: "session";
      readonly sessionId: string;
      readonly model?: string;
    }
  | { readonly kind: "turn"; readonly turnId: string }
  | {
      readonly kind: "text";
      readonly id: string;
      readonly text: string;
      readonly final: boolean;
    }
  | { readonly kind: "thought"; readonly id: string; readonly text: string }
  | { readonly kind: "tool"; readonly line: ToolLine; readonly edits: boolean }
  | { readonly kind: "output"; readonly result: ToolResult }
  | {
      readonly kind: "plan";
      readonly steps: ReadonlyArray<PlanStep>;
      readonly explanation?: string;
    }
  | {
      readonly kind: "proposedPlan";
      readonly id: string;
      readonly text: string;
    }
  | {
      readonly kind: "usage";
      readonly usage: TokenUsage;
      readonly contextWindow?: number;
      readonly contextUsed?: number;
    }
  | { readonly kind: "note"; readonly text: string; readonly retrying: boolean }
  | { readonly kind: "ask"; readonly ask: CodexAsk }
  | { readonly kind: "question"; readonly question: TaskQuestion }
  | { readonly kind: "settled"; readonly id: string }
  | CodexFinished;

export type CodexNotification = {
  readonly method: string;
  readonly params: unknown;
};

const textLimit = 8_000;
const targetLimit = 120;
const commandLimit = 4_000;
const outputLines = 40;
const outputChars = 3_000;
const bufferChars = 20_000;
const patchLines = 120;
const patchChars = 4_000;
export const outputEveryMs = 1_000;
export const pogonServer = "pogon";

export function clip(text: string, max: number) {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function firstLine(text: string) {
  return clip(text.trim().split("\n")[0] ?? "", targetLimit);
}

export function locate(path: string, worktrees: ReadonlyArray<CodexWorktree>) {
  const tree = worktrees.find(
    (entry) => path === entry.path || path.startsWith(`${entry.path}/`),
  );
  if (!tree) return { target: path };
  const relative = path.slice(tree.path.length + 1) || ".";
  return worktrees.length > 1
    ? { target: relative, repo: tree.repo }
    : { target: relative };
}

const shellPattern = /^(?:\S*\/)?(?:ba|z|da|k)?sh\s+-l?c\s+([\s\S]+)$/;
const unescapedQuote = /(?:^|[^\\])(?:\\\\)*"/;

function unquote(argument: string): string | null {
  if (argument.length < 2) return null;
  if (argument.startsWith("'") && argument.endsWith("'")) {
    const inner = argument.slice(1, -1);
    return inner.replaceAll("'\\''", "").includes("'")
      ? null
      : inner.replaceAll("'\\''", "'");
  }
  if (argument.startsWith('"') && argument.endsWith('"')) {
    const inner = argument.slice(1, -1);
    return unescapedQuote.test(inner)
      ? null
      : inner.replace(/\\(["\\$`])/g, "$1");
  }
  return null;
}

export function shellScript(command: string) {
  const found = shellPattern.exec(command.trim());
  return found?.[1] ? unquote(found[1].trim()) : null;
}

export function displayCommand(
  command: string,
  actions: ReadonlyArray<{ readonly command: string }> = [],
) {
  const script = shellScript(command);
  if (script !== null) return script.trim();
  if (actions.length > 0) {
    return actions.map((action) => action.command).join(" && ");
  }
  return command.trim();
}

const ansi = new RegExp(
  `${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`,
  "g",
);

export function outputTail(text: string) {
  const clean = text
    .replace(ansi, "")
    .split("\n")
    .map((line) => {
      const row = line.replace(/\r+$/, "");
      return row.slice(row.lastIndexOf("\r") + 1);
    })
    .join("\n")
    .replace(/\s+$/, "");
  const tail = clean
    .split("\n")
    .slice(-outputLines)
    .join("\n")
    .slice(-outputChars);
  return tail.length < clean.length ? `…\n${tail}` : tail;
}

const OptionalText = Schema.optional(Schema.NullOr(Schema.String));
const OptionalNumber = Schema.optional(Schema.NullOr(Schema.Number));

const CommandAction = Schema.Struct({
  type: Schema.String,
  command: Schema.String,
  name: OptionalText,
  path: OptionalText,
  query: OptionalText,
});
type CommandAction = typeof CommandAction.Type;

export const FileUpdate = Schema.Struct({
  path: Schema.String,
  kind: Schema.Struct({ type: Schema.String, move_path: OptionalText }),
  diff: Schema.String,
});
export type FileUpdate = typeof FileUpdate.Type;

const AgentMessage = Schema.Struct({
  type: Schema.Literal("agentMessage"),
  id: Schema.String,
  text: Schema.String,
  phase: OptionalText,
});

const Reasoning = Schema.Struct({
  type: Schema.Literal("reasoning"),
  id: Schema.String,
  summary: Schema.optional(Schema.Array(Schema.String)),
  content: Schema.optional(Schema.Array(Schema.String)),
});

const Command = Schema.Struct({
  type: Schema.Literal("commandExecution"),
  id: Schema.String,
  command: Schema.String,
  status: Schema.String,
  commandActions: Schema.optional(Schema.NullOr(Schema.Array(CommandAction))),
  aggregatedOutput: OptionalText,
  exitCode: OptionalNumber,
});
type Command = typeof Command.Type;

const FileChange = Schema.Struct({
  type: Schema.Literal("fileChange"),
  id: Schema.String,
  changes: Schema.Array(FileUpdate),
  status: Schema.String,
});

const McpCall = Schema.Struct({
  type: Schema.Literal("mcpToolCall"),
  id: Schema.String,
  server: Schema.String,
  tool: Schema.String,
  status: Schema.String,
  arguments: Schema.optional(Schema.Unknown),
  result: Schema.optional(
    Schema.NullOr(Schema.Struct({ content: Schema.Array(Schema.Unknown) })),
  ),
  error: Schema.optional(
    Schema.NullOr(Schema.Struct({ message: Schema.String })),
  ),
});
type McpCall = typeof McpCall.Type;

const WebSearch = Schema.Struct({
  type: Schema.Literal("webSearch"),
  id: Schema.String,
  query: OptionalText,
  action: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        type: Schema.String,
        query: OptionalText,
        queries: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
        url: OptionalText,
      }),
    ),
  ),
});
type WebSearch = typeof WebSearch.Type;

const PlanItem = Schema.Struct({
  type: Schema.Literal("plan"),
  id: Schema.String,
  text: Schema.String,
});

const ImageView = Schema.Struct({
  type: Schema.Literal("imageView"),
  id: Schema.String,
  path: Schema.String,
});

const SubAgent = Schema.Struct({
  type: Schema.Literal("subAgentActivity"),
  id: Schema.String,
  kind: Schema.String,
  agentThreadId: Schema.String,
  agentPath: OptionalText,
});

const Collab = Schema.Struct({
  type: Schema.Literal("collabAgentToolCall"),
  id: Schema.String,
  tool: Schema.String,
  status: Schema.String,
  receiverThreadIds: Schema.optional(Schema.Array(Schema.String)),
  prompt: OptionalText,
});

const Compaction = Schema.Struct({
  type: Schema.Literal("contextCompaction"),
  id: Schema.String,
});

const Item = Schema.Union([
  AgentMessage,
  Reasoning,
  Command,
  FileChange,
  McpCall,
  WebSearch,
  PlanItem,
  ImageView,
  SubAgent,
  Collab,
  Compaction,
]);
type Item = typeof Item.Type;

const ItemNote = Schema.Struct({
  threadId: Schema.String,
  item: Schema.Unknown,
});
const Delta = Schema.Struct({
  threadId: Schema.String,
  itemId: Schema.String,
  delta: Schema.String,
});
const SummaryDelta = Schema.Struct({
  threadId: Schema.String,
  itemId: Schema.String,
  delta: Schema.String,
  summaryIndex: Schema.optional(Schema.Number),
});
const PatchUpdated = Schema.Struct({
  threadId: Schema.String,
  itemId: Schema.String,
  changes: Schema.Array(FileUpdate),
});
export const TurnError = Schema.Struct({
  message: Schema.String,
  codexErrorInfo: Schema.optional(Schema.Unknown),
  additionalDetails: OptionalText,
});
export type TurnError = typeof TurnError.Type;
const Turn = Schema.Struct({
  id: Schema.String,
  status: Schema.String,
  error: Schema.optional(Schema.NullOr(TurnError)),
  durationMs: OptionalNumber,
});
type Turn = typeof Turn.Type;
const TurnNote = Schema.Struct({ threadId: Schema.String, turn: Turn });
const ErrorNote = Schema.Struct({
  threadId: Schema.String,
  error: TurnError,
  willRetry: Schema.Boolean,
});
const PlanUpdate = Schema.Struct({
  threadId: Schema.String,
  explanation: OptionalText,
  plan: Schema.Array(
    Schema.Struct({ step: Schema.String, status: Schema.String }),
  ),
});
const Breakdown = Schema.Struct({
  inputTokens: Schema.Number,
  cachedInputTokens: Schema.Number,
  cacheWriteInputTokens: Schema.optional(Schema.Number),
  outputTokens: Schema.Number,
  totalTokens: Schema.optional(Schema.Number),
});
type Breakdown = typeof Breakdown.Type;
const UsageNote = Schema.Struct({
  threadId: Schema.String,
  tokenUsage: Schema.Struct({
    total: Breakdown,
    last: Breakdown,
    modelContextWindow: OptionalNumber,
  }),
});
const Rerouted = Schema.Struct({
  threadId: Schema.String,
  fromModel: Schema.String,
  toModel: Schema.String,
});
const McpStatus = Schema.Struct({
  name: Schema.String,
  status: Schema.String,
  error: OptionalText,
});

const decodeItem = Schema.decodeUnknownOption(Item);
const decodeItemNote = Schema.decodeUnknownOption(ItemNote);
const decodeDelta = Schema.decodeUnknownOption(Delta);
const decodeSummaryDelta = Schema.decodeUnknownOption(SummaryDelta);
const decodePatchUpdated = Schema.decodeUnknownOption(PatchUpdated);
const decodeTurnNote = Schema.decodeUnknownOption(TurnNote);
const decodeErrorNote = Schema.decodeUnknownOption(ErrorNote);
const decodePlanUpdate = Schema.decodeUnknownOption(PlanUpdate);
const decodeUsageNote = Schema.decodeUnknownOption(UsageNote);
const decodeRerouted = Schema.decodeUnknownOption(Rerouted);
const decodeMcpStatus = Schema.decodeUnknownOption(McpStatus);

function linesOf(text: string) {
  return text.length === 0 ? [] : text.replace(/\n$/, "").split("\n");
}

function capped(rows: ReadonlyArray<string>) {
  const kept: string[] = [];
  let size = 0;
  for (const row of rows) {
    if (kept.length >= patchLines || size + row.length > patchChars) break;
    kept.push(row);
    size += row.length + 1;
  }
  const rest = rows.length - kept.length;
  if (rest > 0) kept.push(`@${rest} more ${rest === 1 ? "line" : "lines"}`);
  return kept.join("\n");
}

const diffHeader =
  /^(?:diff --git |index |--- |\+\+\+ |new file mode|deleted file mode|similarity index|rename from |rename to )/;

export function changeCounts(change: FileUpdate) {
  const rows = linesOf(change.diff);
  const hunk = rows.findIndex((row) => row.startsWith("@@"));
  const kind = change.kind.type;
  if (hunk < 0 && (kind === "add" || kind === "delete")) {
    const sign = kind === "add" ? "+" : "-";
    return {
      added: kind === "add" ? rows.length : 0,
      removed: kind === "delete" ? rows.length : 0,
      ...(rows.length > 0
        ? { patch: capped(rows.map((row) => `${sign}${row}`)) }
        : {}),
    };
  }
  const body = rows.filter(
    (row, index) => (hunk >= 0 && index >= hunk) || !diffHeader.test(row),
  );
  return {
    added: body.filter((row) => row.startsWith("+")).length,
    removed: body.filter((row) => row.startsWith("-")).length,
    ...(body.length > 0 ? { patch: capped(body) } : {}),
  };
}

const errorCodes = (info: unknown) => {
  if (typeof info === "string") return { code: info, status: null };
  if (!info || typeof info !== "object") return { code: null, status: null };
  const [code, detail] = Object.entries(info)[0] ?? [];
  const status =
    detail && typeof detail === "object" && "httpStatusCode" in detail
      ? detail.httpStatusCode
      : null;
  return {
    code: code ?? null,
    status: typeof status === "number" ? status : null,
  };
};

const signedOutText =
  /\b401\b|unauthori[sz]ed|sign(?:ed)? in again|log(?:ged)? ?in again|not (?:signed|logged) in|codex login|refresh token/i;
const usageLimitText = /usage limit|rate limit|quota/i;

export function failureOf(error: TurnError | null | undefined): CodexFailure {
  if (!error) return "other";
  const { code, status } = errorCodes(error.codexErrorInfo);
  const text = `${error.message}\n${error.additionalDetails ?? ""}`;
  if (
    code === "usageLimitExceeded" ||
    code === "rateLimitExceeded" ||
    status === 429
  ) {
    return "usageLimit";
  }
  if (code === "unauthorized" || status === 401 || signedOutText.test(text)) {
    return "auth";
  }
  if (code === "other" && usageLimitText.test(text)) return "usageLimit";
  return "other";
}

export function errorText(error: TurnError) {
  return clip(error.additionalDetails?.trim() || error.message.trim(), 2_000);
}

function tokens(value: number) {
  return Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

export function usageOf(breakdown: Breakdown): TokenUsage {
  return {
    input: tokens(breakdown.inputTokens - breakdown.cachedInputTokens),
    output: tokens(breakdown.outputTokens),
    cacheRead: tokens(breakdown.cachedInputTokens),
    cacheWrite: tokens(breakdown.cacheWriteInputTokens ?? 0),
  };
}

function since(current: Breakdown, previous: Breakdown | undefined) {
  if (!previous) return null;
  const delta = {
    inputTokens: current.inputTokens - previous.inputTokens,
    cachedInputTokens: current.cachedInputTokens - previous.cachedInputTokens,
    cacheWriteInputTokens:
      (current.cacheWriteInputTokens ?? 0) -
      (previous.cacheWriteInputTokens ?? 0),
    outputTokens: current.outputTokens - previous.outputTokens,
  };
  return Object.values(delta).some((value) => value < 0) ? null : delta;
}

function addUsage(total: TokenUsage | undefined, next: TokenUsage) {
  return total
    ? {
        input: total.input + next.input,
        output: total.output + next.output,
        cacheRead: total.cacheRead + next.cacheRead,
        cacheWrite: total.cacheWrite + next.cacheWrite,
      }
    : next;
}

const stepStatus = (status: string): PlanStep["status"] =>
  status === "completed"
    ? "done"
    : status === "inProgress" || status === "in_progress"
      ? "active"
      : "pending";

function argumentTarget(value: unknown): string {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return "";
  const record = value as Record<string, unknown>;
  for (const key of [
    "query",
    "url",
    "path",
    "file_path",
    "command",
    "pattern",
    "name",
    "title",
    "id",
    "description",
  ]) {
    const entry = record[key];
    if (typeof entry === "string" && entry.trim()) return entry;
  }
  const first = Object.values(record).find(
    (entry): entry is string => typeof entry === "string" && !!entry.trim(),
  );
  return first ?? "";
}

function mcpText(item: McpCall) {
  if (item.error?.message) return item.error.message;
  return (item.result?.content ?? [])
    .flatMap((part) =>
      part &&
      typeof part === "object" &&
      "type" in part &&
      part.type === "text" &&
      "text" in part &&
      typeof part.text === "string"
        ? [part.text]
        : [],
    )
    .join("\n");
}

function webTarget(item: WebSearch) {
  const action = item.action;
  return (
    item.query?.trim() ||
    action?.query?.trim() ||
    action?.queries?.find((query) => query.trim())?.trim() ||
    action?.url?.trim() ||
    ""
  );
}

function agentName(path: string | null | undefined) {
  const name = (path ?? "").split("/").filter(Boolean).at(-1) ?? "";
  return name.replace(/[_-]+/g, " ").trim() || "Subagent";
}

export type CodexStreamOptions = {
  readonly worktrees?: ReadonlyArray<CodexWorktree>;
  readonly hiddenServers?: ReadonlyArray<string>;
  readonly outputEveryMs?: number;
};

export type CodexStream = {
  readonly setThread: (threadId: string) => void;
  readonly read: (message: CodexNotification, now: number) => CodexEvent[];
  readonly end: (
    outcome: CodexOutcome,
    summary: string,
    turnId?: string,
  ) => CodexEvent[];
  readonly files: (itemId: string) => ReadonlyArray<FileUpdate>;
  readonly usage: () => TokenUsage | undefined;
  readonly turn: () => string | null;
};

type Output = { text: string; sentAt: number };

export function makeCodexStream(options: CodexStreamOptions = {}): CodexStream {
  const worktrees = options.worktrees ?? [];
  const hiddenServers = new Set(options.hiddenServers ?? [pogonServer]);
  const every = options.outputEveryMs ?? outputEveryMs;
  let thread: string | null = null;
  let turn: string | null = null;
  let lastFinal = "";
  let lastText = "";
  let failure: TurnError | null = null;
  let usage: TokenUsage | undefined;
  const failedServers = new Set<string>();
  const texts = new Map<string, string>();
  const finals = new Map<string, boolean>();
  const summaries = new Map<string, string[]>();
  const reasoning = new Map<string, string>();
  const plans = new Map<string, string>();
  const outputs = new Map<string, Output>();
  const open = new Set<string>();
  const shown = new Set<string>();
  const hidden = new Set<string>();
  const changes = new Map<string, ReadonlyArray<FileUpdate>>();
  const fileLines = new Map<string, ReadonlyArray<string>>();
  const agents = new Map<string, string>();
  const agentsDone = new Set<string>();
  const totals = new Map<string, Breakdown>();

  const isMain = (threadId: string) => thread === null || threadId === thread;
  const parentOf = (threadId: string): string | null | undefined =>
    isMain(threadId) ? null : agents.get(threadId);
  const withAgent = (agent: string | null) => (agent ? { agent } : {});

  const showTool = (line: ToolLine, edits = false): CodexEvent[] => {
    const id = line.id;
    if (!id || shown.has(id)) return [];
    shown.add(id);
    open.add(id);
    return [{ kind: "tool", line, edits }];
  };

  const settle = (id: string, result: Omit<ToolResult, "id">): CodexEvent[] => {
    if (!open.delete(id)) return [];
    return [{ kind: "output", result: { id, ...result, done: true } }];
  };

  const commandLine = (item: Command, agent: string | null): ToolLine => {
    const actions: ReadonlyArray<CommandAction> = item.commandActions ?? [];
    const text = displayCommand(item.command, actions);
    const command = clip(text, commandLimit);
    const base = { id: item.id, ...withAgent(agent) };
    const kinds = new Set(actions.map((action) => action.type));
    const only = kinds.size === 1 ? actions[0] : undefined;
    const listing = /^ls(\s+-[\w-]+)*(\s+(?<path>[^\s|;&]+))?\s*$/.exec(
      text.trim(),
    );
    if (listing) {
      const path = listing.groups?.path;
      return {
        tool: "LS",
        target: path ? locate(path, worktrees).target : ".",
        command,
        ...base,
      };
    }
    if (only?.type === "read") {
      const paths = actions.flatMap((action) => {
        const path = action.path ?? action.name;
        return path ? [path] : [];
      });
      const first = locate(paths[0] ?? "", worktrees);
      return {
        tool: "Read",
        ...first,
        target:
          paths.length > 1
            ? `${first.target} and ${paths.length - 1} more`
            : first.target,
        command,
        ...base,
      };
    }
    if (only?.type === "search" && actions.length === 1 && only.query) {
      return { tool: "Grep", target: firstLine(only.query), command, ...base };
    }
    if (only?.type === "listFiles" && actions.length === 1) {
      return {
        tool: "LS",
        target: only.path ? locate(only.path, worktrees).target : ".",
        command,
        ...base,
      };
    }
    const target = firstLine(text);
    return {
      tool: "Bash",
      target,
      ...(command !== target ? { command } : {}),
      ...base,
    };
  };

  const fileLine = (
    itemId: string,
    index: number,
    change: FileUpdate,
    agent: string | null,
  ): ToolLine => {
    const moved =
      change.kind.type === "update" && change.kind.move_path
        ? change.kind.move_path
        : null;
    return {
      tool: change.kind.type === "add" ? "Write" : "Edit",
      ...locate(moved ?? change.path, worktrees),
      ...changeCounts(change),
      id: index === 0 ? itemId : `${itemId}#${index}`,
      ...(moved
        ? { description: `Moved from ${locate(change.path, worktrees).target}` }
        : {}),
      ...withAgent(agent),
    };
  };

  const showFiles = (
    itemId: string,
    list: ReadonlyArray<FileUpdate>,
    agent: string | null,
  ): CodexEvent[] => {
    changes.set(itemId, list);
    if (fileLines.has(itemId) || list.length === 0) return [];
    const lines = list.map((change, index) =>
      fileLine(itemId, index, change, agent),
    );
    fileLines.set(
      itemId,
      lines.flatMap((line) => (line.id ? [line.id] : [])),
    );
    return lines.flatMap((line) => showTool(line, true));
  };

  const webLine = (item: WebSearch, agent: string | null): ToolLine => ({
    tool:
      item.action?.type === "openPage" || item.action?.type === "findInPage"
        ? "WebFetch"
        : "WebSearch",
    target: firstLine(webTarget(item)),
    id: item.id,
    ...withAgent(agent),
  });

  const mcpLine = (item: McpCall, agent: string | null): ToolLine => ({
    tool: `mcp__${item.server}__${item.tool}`,
    target: firstLine(argumentTarget(item.arguments)),
    id: item.id,
    ...withAgent(agent),
  });

  const started = (item: Item, agent: string | null): CodexEvent[] => {
    switch (item.type) {
      case "agentMessage":
        if (agent === null) {
          finals.set(item.id, item.phase !== "commentary");
          texts.set(item.id, item.text);
        }
        return [];
      case "commandExecution":
        return showTool(commandLine(item, agent));
      case "fileChange":
        return showFiles(item.id, item.changes, agent);
      case "mcpToolCall":
        if (hiddenServers.has(item.server)) {
          hidden.add(item.id);
          return [];
        }
        return showTool(mcpLine(item, agent));
      case "webSearch":
        return webTarget(item) ? showTool(webLine(item, agent)) : [];
      case "plan":
        if (agent === null) plans.set(item.id, item.text);
        return [];
      case "imageView":
        return showTool({
          tool: "Read",
          ...locate(item.path, worktrees),
          id: item.id,
          ...withAgent(agent),
        });
      case "subAgentActivity":
        if (agent === null) return subAgent(item);
        agents.set(item.agentThreadId, agent);
        return [];
      case "collabAgentToolCall":
        if (agent !== null || item.tool !== "spawnAgent") return [];
        return showTool({
          tool: "Agent",
          target: firstLine(item.prompt ?? "") || "Subagent",
          id: item.id,
        });
      case "reasoning":
      case "contextCompaction":
        return [];
    }
  };

  const subAgent = (item: typeof SubAgent.Type): CodexEvent[] => {
    if (item.kind === "started") {
      if (agents.has(item.agentThreadId)) return [];
      agents.set(item.agentThreadId, item.id);
      return showTool({
        tool: "Agent",
        target: agentName(item.agentPath),
        id: item.id,
      });
    }
    if (item.kind !== "completed" && item.kind !== "interrupted") return [];
    const id = agents.get(item.agentThreadId);
    if (!id || agentsDone.has(id)) return [];
    agentsDone.add(id);
    return settle(id, item.kind === "interrupted" ? { failed: true } : {});
  };

  const completed = (item: Item, agent: string | null): CodexEvent[] => {
    switch (item.type) {
      case "agentMessage": {
        if (agent !== null) return [];
        const text = (item.text.trim() || texts.get(item.id)?.trim()) ?? "";
        const final =
          item.phase === "commentary"
            ? false
            : item.phase === "final_answer"
              ? true
              : (finals.get(item.id) ?? true);
        texts.delete(item.id);
        finals.delete(item.id);
        return say(item.id, text, final);
      }
      case "reasoning": {
        if (agent !== null) return [];
        const text =
          (item.summary ?? []).join("\n\n").trim() ||
          (summaries.get(item.id) ?? []).join("\n\n").trim() ||
          (item.content ?? []).join("\n").trim() ||
          reasoning.get(item.id)?.trim() ||
          "";
        summaries.delete(item.id);
        reasoning.delete(item.id);
        return text
          ? [{ kind: "thought", id: item.id, text: clip(text, textLimit) }]
          : [];
      }
      case "commandExecution": {
        const buffered = outputs.get(item.id)?.text ?? "";
        outputs.delete(item.id);
        const output = outputTail(item.aggregatedOutput ?? buffered);
        const exit =
          typeof item.exitCode === "number" && Number.isInteger(item.exitCode)
            ? item.exitCode
            : undefined;
        const failed =
          item.status === "failed" ||
          item.status === "declined" ||
          (exit !== undefined && exit !== 0);
        return [
          ...showTool(commandLine(item, agent)),
          ...settle(item.id, {
            output,
            ...(exit !== undefined ? { exit } : {}),
            ...(failed ? { failed: true } : {}),
          }),
        ];
      }
      case "fileChange": {
        const failed = item.status === "failed" || item.status === "declined";
        return [
          ...showFiles(item.id, item.changes, agent),
          ...(fileLines.get(item.id) ?? []).flatMap((id) =>
            settle(id, failed ? { failed: true } : {}),
          ),
        ];
      }
      case "mcpToolCall": {
        if (hidden.delete(item.id) || hiddenServers.has(item.server)) return [];
        const failed = item.status === "failed" || !!item.error;
        const text = mcpText(item);
        return [
          ...showTool(mcpLine(item, agent)),
          ...settle(item.id, {
            ...(text ? { output: outputTail(text) } : {}),
            ...(failed ? { failed: true } : {}),
          }),
        ];
      }
      case "webSearch":
        return [...showTool(webLine(item, agent)), ...settle(item.id, {})];
      case "plan": {
        if (agent !== null) return [];
        const text = (item.text.trim() || plans.get(item.id)?.trim()) ?? "";
        plans.delete(item.id);
        return text ? [{ kind: "proposedPlan", id: item.id, text }] : [];
      }
      case "imageView":
        return settle(item.id, {});
      case "subAgentActivity":
        return agent === null ? subAgent(item) : [];
      case "collabAgentToolCall":
        if (agent === null && item.tool === "spawnAgent") {
          for (const receiver of item.receiverThreadIds ?? []) {
            agents.set(receiver, item.id);
          }
        }
        return [];
      case "contextCompaction":
        return agent === null
          ? [
              {
                kind: "note",
                text: "Codex compacted the conversation to fit its context window.",
                retrying: false,
              },
            ]
          : [];
    }
  };

  const say = (id: string, text: string, final: boolean): CodexEvent[] => {
    if (!text) return [];
    lastText = text;
    if (final) lastFinal = text;
    return [{ kind: "text", id, text: clip(text, textLimit), final }];
  };

  const flush = (failed: boolean): CodexEvent[] => {
    const events: CodexEvent[] = [];
    for (const [id, text] of texts) {
      events.push(...say(id, text.trim(), finals.get(id) ?? true));
    }
    for (const [id, parts] of summaries) {
      const text = parts.join("\n\n").trim() || reasoning.get(id)?.trim() || "";
      if (text)
        events.push({ kind: "thought", id, text: clip(text, textLimit) });
    }
    for (const [id, text] of plans) {
      if (text.trim())
        events.push({ kind: "proposedPlan", id, text: text.trim() });
    }
    for (const id of open) {
      const buffered = outputs.get(id)?.text;
      events.push(
        ...settle(id, {
          ...(buffered ? { output: outputTail(buffered) } : {}),
          ...(failed ? { failed: true } : {}),
        }),
      );
    }
    texts.clear();
    finals.clear();
    summaries.clear();
    reasoning.clear();
    plans.clear();
    outputs.clear();
    hidden.clear();
    return events;
  };

  const finish = (
    turnId: string,
    outcome: CodexOutcome,
    error: TurnError | null,
    durationMs: number | null | undefined,
    fallback: string,
  ): CodexEvent[] => {
    const events = flush(outcome !== "done");
    const failed = outcome === "failed";
    const kind = failed ? failureOf(error) : undefined;
    const summary = failed
      ? error
        ? errorText(error)
        : fallback || lastFinal || lastText
      : lastFinal || lastText || fallback;
    events.push({
      kind: "finished",
      turnId,
      outcome,
      summary,
      ...(kind ? { failure: kind } : {}),
      ...(kind === "auth" ? { signedOut: true } : {}),
      ...(usage ? { usage } : {}),
      ...(typeof durationMs === "number" ? { durationMs } : {}),
    });
    turn = null;
    failure = null;
    lastFinal = "";
    lastText = "";
    return events;
  };

  const turnEnded = (value: Turn): CodexEvent[] => {
    if (value.status === "inProgress") return [];
    const outcome: CodexOutcome =
      value.status === "completed"
        ? "done"
        : value.status === "interrupted"
          ? "stopped"
          : "failed";
    const error = value.error ?? (outcome === "failed" ? failure : null);
    return finish(
      value.id,
      outcome,
      error,
      value.durationMs,
      outcome === "failed" ? "The Codex turn failed." : "",
    );
  };

  const onItem = (
    params: unknown,
    step: (item: Item, agent: string | null) => CodexEvent[],
  ): CodexEvent[] => {
    const note = Option.getOrNull(decodeItemNote(params));
    if (!note) return [];
    const agent = parentOf(note.threadId);
    if (agent === undefined) return [];
    const item = Option.getOrNull(decodeItem(note.item));
    return item ? step(item, agent) : [];
  };

  const read = (message: CodexNotification, now: number): CodexEvent[] => {
    const { params } = message;
    switch (message.method) {
      case "turn/started": {
        const note = Option.getOrNull(decodeTurnNote(params));
        if (!note || !isMain(note.threadId)) return [];
        turn = note.turn.id;
        failure = null;
        lastFinal = "";
        lastText = "";
        return [{ kind: "turn", turnId: note.turn.id }];
      }
      case "turn/completed": {
        const note = Option.getOrNull(decodeTurnNote(params));
        if (!note || !isMain(note.threadId)) return [];
        return turnEnded(note.turn);
      }
      case "item/started":
        return onItem(params, started);
      case "item/completed":
        return onItem(params, completed);
      case "item/agentMessage/delta": {
        const delta = Option.getOrNull(decodeDelta(params));
        if (!delta || !isMain(delta.threadId)) return [];
        texts.set(delta.itemId, (texts.get(delta.itemId) ?? "") + delta.delta);
        return [];
      }
      case "item/reasoning/summaryTextDelta": {
        const delta = Option.getOrNull(decodeSummaryDelta(params));
        if (!delta || !isMain(delta.threadId)) return [];
        const parts = [...(summaries.get(delta.itemId) ?? [])];
        const index = delta.summaryIndex ?? Math.max(0, parts.length - 1);
        parts[index] = (parts[index] ?? "") + delta.delta;
        summaries.set(
          delta.itemId,
          Array.from(parts, (part) => part ?? ""),
        );
        return [];
      }
      case "item/reasoning/textDelta": {
        const delta = Option.getOrNull(decodeDelta(params));
        if (!delta || !isMain(delta.threadId)) return [];
        reasoning.set(
          delta.itemId,
          (reasoning.get(delta.itemId) ?? "") + delta.delta,
        );
        return [];
      }
      case "item/plan/delta": {
        const delta = Option.getOrNull(decodeDelta(params));
        if (!delta || !isMain(delta.threadId)) return [];
        plans.set(delta.itemId, (plans.get(delta.itemId) ?? "") + delta.delta);
        return [];
      }
      case "item/commandExecution/outputDelta": {
        const delta = Option.getOrNull(decodeDelta(params));
        if (!delta || parentOf(delta.threadId) === undefined) return [];
        const previous = outputs.get(delta.itemId);
        const text = ((previous?.text ?? "") + delta.delta).slice(-bufferChars);
        const due = !previous || now - previous.sentAt >= every;
        outputs.set(delta.itemId, {
          text,
          sentAt: due ? now : (previous?.sentAt ?? now),
        });
        if (!due || !open.has(delta.itemId)) return [];
        return [
          {
            kind: "output",
            result: { id: delta.itemId, output: outputTail(text) },
          },
        ];
      }
      case "item/fileChange/patchUpdated": {
        const update = Option.getOrNull(decodePatchUpdated(params));
        if (!update) return [];
        const agent = parentOf(update.threadId);
        if (agent === undefined) return [];
        const lines = fileLines.get(update.itemId);
        if (!lines) return showFiles(update.itemId, update.changes, agent);
        changes.set(update.itemId, update.changes);
        return update.changes.flatMap((change, index): CodexEvent[] => {
          const id = lines[index];
          const patch = changeCounts(change).patch;
          return id && patch && open.has(id)
            ? [{ kind: "output", result: { id, patch } }]
            : [];
        });
      }
      case "turn/plan/updated": {
        const update = Option.getOrNull(decodePlanUpdate(params));
        if (!update || !isMain(update.threadId)) return [];
        const explanation = update.explanation?.trim();
        return [
          {
            kind: "plan",
            steps: update.plan.map((step) => ({
              title: step.step,
              status: stepStatus(step.status),
            })),
            ...(explanation ? { explanation } : {}),
          },
        ];
      }
      case "thread/tokenUsage/updated": {
        const update = Option.getOrNull(decodeUsageNote(params));
        if (!update || parentOf(update.threadId) === undefined) return [];
        const { total, last, modelContextWindow } = update.tokenUsage;
        const delta = since(total, totals.get(update.threadId)) ?? last;
        totals.set(update.threadId, total);
        usage = addUsage(usage, usageOf(delta));
        const main = isMain(update.threadId);
        return [
          {
            kind: "usage",
            usage,
            ...(main && typeof modelContextWindow === "number"
              ? { contextWindow: modelContextWindow }
              : {}),
            ...(main && typeof last.totalTokens === "number"
              ? { contextUsed: last.totalTokens }
              : {}),
          },
        ];
      }
      case "error": {
        const note = Option.getOrNull(decodeErrorNote(params));
        if (!note || !isMain(note.threadId)) return [];
        if (note.willRetry) {
          return [
            { kind: "note", text: errorText(note.error), retrying: true },
          ];
        }
        failure = note.error;
        return [];
      }
      case "model/rerouted": {
        const note = Option.getOrNull(decodeRerouted(params));
        if (!note || !isMain(note.threadId)) return [];
        return [
          {
            kind: "note",
            text: `Codex switched this turn from ${note.fromModel} to ${note.toModel}.`,
            retrying: false,
          },
        ];
      }
      case "mcpServer/startupStatus/updated": {
        const note = Option.getOrNull(decodeMcpStatus(params));
        if (!note || note.status !== "failed") return [];
        if (!hiddenServers.has(note.name) || failedServers.has(note.name))
          return [];
        failedServers.add(note.name);
        const reason = note.error?.trim();
        return [
          {
            kind: "note",
            text: `Pogon's tools didn't load for this run${reason ? `: ${clip(reason, 300)}` : "."}`,
            retrying: false,
          },
        ];
      }
      default:
        return [];
    }
  };

  return {
    setThread: (threadId) => {
      thread = threadId;
    },
    read,
    end: (outcome, summary, turnId) => {
      const id = turn ?? turnId;
      return id ? finish(id, outcome, null, null, summary) : [];
    },
    files: (itemId) => changes.get(itemId) ?? [],
    usage: () => usage,
    turn: () => turn,
  };
}
