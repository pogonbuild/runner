import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  type ClaudeSession,
  type ClaudeTranscript,
  claudeSessionDays,
  isClaudeSessionId,
  type ToolLine,
  type TranscriptItem,
} from "@pogon/protocol";
import {
  type Cached,
  type Checkout,
  capTurns,
  clip,
  codexTruncationNote,
  type Draft,
  entries,
  type Place,
  inPool,
  placedSession,
  type Placing,
  placerFor,
  readLines,
  type SessionSummary,
  timeOf,
  titleFrom,
} from "./claude-sessions";
import { type CodexEvent, makeCodexStream } from "./codex/events";

type Json = Record<string, unknown>;

const dayMs = 24 * 60 * 60_000;
const maxRollouts = 5_000;
const maxPromptChars = 8_000;
const maxIndexBytes = 1024 * 1024;
const reviewModel = "codex-auto-review";

const rolloutName =
  /^rollout-.+-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:_[0-9a-f-]{36})?\.jsonl$/i;

const preamble =
  /^(?:\s*(?:<(recommended_plugins|environment_context|user_instructions|INSTRUCTIONS|in-app-browser-context|external_codex_apps_open_page)(?:\s[^>]*)?>[\s\S]*?<\/\1>|# AGENTS\.md instructions\b[^\n]*|## My request for Codex:))+/;

export function codexHome(env: NodeJS.ProcessEnv = process.env) {
  return env.CODEX_HOME?.trim() || join(homedir(), ".codex");
}

function record(line: string): Json | null {
  if (line.charCodeAt(0) !== 123) return null;
  try {
    const parsed: unknown = JSON.parse(line);
    return parsed && typeof parsed === "object" ? (parsed as Json) : null;
  } catch {
    return null;
  }
}

function object(value: unknown): Json | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Json)
    : null;
}

function text(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function strings(value: unknown) {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

function contentText(content: unknown) {
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((block) => {
      const entry = object(block);
      const value = entry?.text;
      return typeof value === "string" && value.trim() ? [value.trim()] : [];
    })
    .join("\n\n");
}

export function codexPrompt(value: string) {
  const cleaned = value.replace(preamble, "").trim();
  return cleaned ? clip(cleaned, maxPromptChars) : null;
}

const itemMarker = '"type":"item_completed"';
const spoken = ['"type":"UserMessage"', '"type":"AgentMessage"'];

function itemOf(line: string) {
  if (!line.includes(itemMarker)) return null;
  const entry = record(line);
  const payload = object(entry?.payload);
  if (entry?.type !== "event_msg" || payload?.type !== "item_completed") {
    return null;
  }
  const item = object(payload.item);
  return item ? { entry, payload, item } : null;
}

function fallbackMessage(line: string) {
  if (!line.includes('"type":"response_item"')) return null;
  if (!line.includes('"type":"message"')) return null;
  const entry = record(line);
  const payload = object(entry?.payload);
  if (entry?.type !== "response_item" || payload?.type !== "message") {
    return null;
  }
  const role = payload.role;
  if (role !== "user" && role !== "assistant") return null;
  const body = contentText(payload.content);
  const value = role === "user" ? codexPrompt(body) : text(body);
  return value ? { role, text: value, at: timeOf(entry.timestamp) } : null;
}

export type CodexSummary = SessionSummary & {
  id: string | null;
  subagent: boolean;
  ours: boolean;
};

export function codexSummarizer() {
  let id: string | null = null;
  let cwd: string | null = null;
  let subagent = false;
  let ours = false;
  let model: string | null = null;
  let items = false;
  const counts = { messages: 0, fallback: 0 };
  const firsts: { prompt: string | null; fallback: string | null } = {
    prompt: null,
    fallback: null,
  };
  const times = {
    first: null as number | null,
    last: null as number | null,
    fallbackFirst: null as number | null,
    fallbackLast: null as number | null,
  };
  const add = (line: string) => {
    if (line.includes('"type":"session_meta"') && id === null) {
      const entry = record(line);
      const payload = object(entry?.payload);
      if (entry?.type !== "session_meta" || !payload) return;
      id = text(payload.id) ?? text(payload.session_id);
      cwd = text(payload.cwd);
      const source = object(payload.source);
      subagent = Boolean(
        source &&
        (Object.hasOwn(source, "subagent") ||
          Object.hasOwn(source, "subAgent")),
      );
      ours = payload.originator === "pogon";
      return;
    }
    if (line.includes('"type":"turn_context"')) {
      const entry = record(line);
      const payload = object(entry?.payload);
      if (entry?.type !== "turn_context" || !payload) return;
      const named = text(payload.model);
      if (named && !named.startsWith(reviewModel)) model = named;
      cwd ??= text(payload.cwd);
      return;
    }
    if (spoken.some((marker) => line.includes(marker))) {
      const found = itemOf(line);
      if (found) {
        items = true;
        const { item, entry } = found;
        const at = timeOf(entry.timestamp);
        if (item.type === "UserMessage") {
          const prompt = codexPrompt(contentText(item.content));
          if (!prompt) return;
          firsts.prompt ??= prompt;
        } else if (item.type === "AgentMessage") {
          if (item.phase === "commentary" || !contentText(item.content)) return;
        } else {
          return;
        }
        counts.messages += 1;
        times.first ??= at;
        times.last = at ?? times.last;
        return;
      }
    }
    if (items) return;
    const message = fallbackMessage(line);
    if (!message) return;
    if (message.role === "user") firsts.fallback ??= message.text;
    counts.fallback += 1;
    times.fallbackFirst ??= message.at;
    times.fallbackLast = message.at ?? times.fallbackLast;
  };
  const done = (): CodexSummary => {
    const firstPrompt = items ? firsts.prompt : firsts.fallback;
    return {
      id,
      cwd,
      subagent,
      ours,
      title: firstPrompt ? titleFrom(firstPrompt) : null,
      firstPrompt,
      messages: items ? counts.messages : counts.fallback,
      firstAt: items ? times.first : times.fallbackFirst,
      lastAt: items ? times.last : times.fallbackLast,
      sidechain: subagent,
      parent: null,
      ...(model ? { model } : {}),
    };
  };
  return { add, done };
}

function camel(value: string) {
  return value.replace(/_(\w)/g, (_, letter: string) => letter.toUpperCase());
}

function shellCommand(argv: ReadonlyArray<string>) {
  const [, flag, script] = argv;
  return argv.length === 3 && script && /^-l?c$/.test(flag ?? "")
    ? script
    : argv.join(" ");
}

export function appServerItem(item: Json): Json | null {
  const id = text(item.id);
  if (!id) return null;
  switch (item.type) {
    case "AgentMessage":
      return {
        type: "agentMessage",
        id,
        text: contentText(item.content),
        phase: typeof item.phase === "string" ? item.phase : null,
      };
    case "Reasoning":
      return {
        type: "reasoning",
        id,
        summary: strings(item.summary_text),
        content: strings(item.raw_content),
      };
    case "CommandExecution":
      return {
        type: "commandExecution",
        id,
        command: shellCommand(strings(item.command)),
        status: text(item.status) ?? "completed",
        commandActions: (Array.isArray(item.parsed_cmd)
          ? item.parsed_cmd
          : []
        ).flatMap((entry) => {
          const action = object(entry);
          const command = text(action?.cmd);
          if (!action || !command) return [];
          return [
            {
              type: camel(text(action.type) ?? "unknown"),
              command,
              name: text(action.name),
              path: text(action.path),
              query: text(action.query),
            },
          ];
        }),
        aggregatedOutput:
          typeof item.aggregated_output === "string"
            ? item.aggregated_output
            : null,
        exitCode: typeof item.exit_code === "number" ? item.exit_code : null,
      };
    case "FileChange": {
      const changes = Object.entries(object(item.changes) ?? {}).flatMap(
        ([path, value]) => {
          const change = object(value);
          const kind = text(change?.type);
          if (!change || !kind) return [];
          return [
            {
              path,
              kind: { type: kind, move_path: text(change.move_path) },
              diff:
                typeof change.unified_diff === "string"
                  ? change.unified_diff
                  : typeof change.content === "string"
                    ? change.content
                    : "",
            },
          ];
        },
      );
      return {
        type: "fileChange",
        id,
        changes,
        status: text(item.status) ?? "completed",
      };
    }
    case "McpToolCall": {
      const result = object(item.result);
      return {
        type: "mcpToolCall",
        id,
        server: text(item.server) ?? "",
        tool: text(item.tool) ?? "",
        status: text(item.status) ?? "completed",
        arguments: item.arguments,
        result:
          result && Array.isArray(result.content)
            ? { content: result.content }
            : null,
        error: null,
      };
    }
    case "WebSearch": {
      const action = object(item.action);
      return {
        type: "webSearch",
        id,
        query: text(item.query),
        action: action
          ? {
              type: camel(text(action.type) ?? "search"),
              query: text(action.query),
              queries: action.queries ? strings(action.queries) : null,
              url: text(action.url),
            }
          : null,
      };
    }
    case "Plan":
      return { type: "plan", id, text: text(item.text) ?? "" };
    default:
      return null;
  }
}

function withResult(
  transcript: TranscriptItem[],
  id: string,
  detail: Partial<ToolLine>,
) {
  const index = transcript.findLastIndex(
    (item) => item.kind === "tool" && item.tool.id === id,
  );
  const item = transcript[index];
  if (item?.kind !== "tool") return;
  transcript[index] = { kind: "tool", tool: { ...item.tool, ...detail } };
}

function apply(turn: Draft, events: ReadonlyArray<CodexEvent>) {
  for (const event of events) {
    if (event.kind === "text" || event.kind === "thought") {
      turn.transcript.push({ kind: event.kind, text: event.text });
    } else if (event.kind === "proposedPlan") {
      turn.transcript.push({ kind: "text", text: event.text });
    } else if (event.kind === "tool") {
      turn.transcript.push({ kind: "tool", tool: event.line });
    } else if (event.kind === "output") {
      const { id, ...detail } = event.result;
      withResult(turn.transcript, id, detail);
    }
  }
}

export function codexTranscriber(checkout: Checkout, threadId: string) {
  const stream = makeCodexStream({
    worktrees: [{ repo: checkout.repo, path: checkout.path }],
  });
  stream.setThread(threadId);
  const turns: Draft[] = [];
  const fallback: Draft[] = [];
  let items = false;
  let clock = 0;
  const open = (list: Draft[], prompt: string, at: number) => {
    const last = list.at(-1);
    if (last && last.transcript.length === 0) {
      last.prompt = clip(`${last.prompt}\n\n${prompt}`, maxPromptChars);
      last.finishedAt = at;
      return;
    }
    list.push({ prompt, startedAt: at, finishedAt: at, transcript: [] });
  };
  const add = (line: string) => {
    const found = itemOf(line);
    if (found) {
      items = true;
      const { entry, payload, item } = found;
      const at = timeOf(entry.timestamp) ?? clock;
      clock = Math.max(clock, at);
      if (item.type === "UserMessage") {
        const prompt = codexPrompt(contentText(item.content));
        if (prompt) open(turns, prompt, at);
        return;
      }
      const turn = turns.at(-1);
      const converted = appServerItem(item);
      if (!turn || !converted) return;
      apply(
        turn,
        stream.read(
          {
            method: "item/completed",
            params: {
              threadId: text(payload.thread_id) ?? threadId,
              turnId: text(payload.turn_id) ?? "",
              item: converted,
            },
          },
          at,
        ),
      );
      turn.finishedAt = Math.max(turn.finishedAt, at);
      return;
    }
    if (items) return;
    const message = fallbackMessage(line);
    if (!message) return;
    const at = message.at ?? clock;
    clock = Math.max(clock, at);
    if (message.role === "user") {
      open(fallback, message.text, at);
      return;
    }
    const turn = fallback.at(-1);
    if (!turn) return;
    turn.transcript.push({ kind: "text", text: message.text });
    turn.finishedAt = Math.max(turn.finishedAt, at);
  };
  const done = () => (items ? turns : fallback);
  return { add, done };
}

export function threadNames(contents: string) {
  const names = new Map<string, string>();
  for (const line of contents.split("\n")) {
    const entry = record(line.trim());
    const id = text(entry?.id);
    const name = text(entry?.thread_name);
    if (id && name) names.set(id, name);
  }
  return names;
}

async function readThreadNames(home: string) {
  const file = join(home, "session_index.jsonl");
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) return new Map<string, string>();
  const contents = await readFile(file, "utf8").catch(() => "");
  const tail =
    contents.length > maxIndexBytes
      ? contents.slice(
          contents.indexOf("\n", contents.length - maxIndexBytes) + 1,
        )
      : contents;
  return threadNames(tail);
}

export type Rollout = { id: string; file: string; size: number; mtime: number };

async function folders(dir: string) {
  return (await entries(dir))
    .filter((entry) => entry.isDirectory() && /^\d+$/.test(entry.name))
    .map((entry) => entry.name)
    .toSorted()
    .toReversed();
}

async function days(root: string) {
  const found: string[] = [];
  for (const year of await folders(root)) {
    for (const month of await folders(join(root, year))) {
      for (const day of await folders(join(root, year, month))) {
        found.push(join(root, year, month, day));
      }
    }
  }
  return found;
}

export async function rollouts(
  root: string,
  keep: (id: string, mtime: number) => boolean,
) {
  const found: Rollout[] = [];
  for (const dir of await days(root)) {
    for (const file of await entries(dir)) {
      const id = rolloutName.exec(file.name)?.[1];
      if (!file.isFile() || !id) continue;
      const path = join(dir, file.name);
      const info = await stat(path).catch(() => null);
      if (!info?.isFile() || !keep(id, info.mtimeMs)) continue;
      found.push({ id, file: path, size: info.size, mtime: info.mtimeMs });
    }
    if (found.length >= maxRollouts) break;
  }
  return found
    .sort((a, b) => b.mtime - a.mtime || a.file.localeCompare(b.file))
    .slice(0, maxRollouts);
}

async function summarize(rollout: Rollout, cache: Map<string, Cached>) {
  const cached = cache.get(rollout.file);
  if (cached?.size === rollout.size && cached.mtime === rollout.mtime) {
    return cached.summary as CodexSummary;
  }
  const summary = codexSummarizer();
  await readLines(rollout.file, summary.add);
  const result = summary.done();
  cache.set(rollout.file, {
    size: rollout.size,
    mtime: rollout.mtime,
    summary: result,
  });
  return result;
}

function usable(
  summary: CodexSummary | null | undefined,
): summary is CodexSummary & { id: string; cwd: string; firstPrompt: string } {
  return Boolean(
    summary &&
    !summary.subagent &&
    !summary.ours &&
    summary.id &&
    isClaudeSessionId(summary.id) &&
    summary.cwd &&
    summary.firstPrompt,
  );
}

function codexSession(
  rollout: Rollout,
  summary: CodexSummary & { id: string; cwd: string; firstPrompt: string },
  place: Place | null,
  names: ReadonlyMap<string, string>,
): ClaudeSession | null {
  if (!place) return null;
  const named = names.get(summary.id);
  return placedSession(place, {
    id: summary.id,
    source: "codex",
    cwd: summary.cwd,
    title: named
      ? titleFrom(named)
      : (summary.title ?? titleFrom(summary.firstPrompt)),
    ...(summary.model ? { model: summary.model } : {}),
    ...(summary.firstAt === null ? {} : { startedAt: summary.firstAt }),
    lastActivity: summary.lastAt ?? Math.round(rollout.mtime),
    messages: summary.messages,
  });
}

export async function listCodexSessions(
  options: Placing & {
    home: string;
    now: number;
    cache: Map<string, Cached>;
  },
) {
  const place = await placerFor(options, options.now);
  const cutoff = options.now - claudeSessionDays * dayMs;
  const found = await rollouts(
    join(options.home, "sessions"),
    (_, mtime) => mtime >= cutoff,
  );
  const summaries = await inPool(found, 4, (rollout) =>
    summarize(rollout, options.cache).catch(() => null),
  );
  const cwds = [
    ...new Set(summaries.filter(usable).map((summary) => summary.cwd)),
  ];
  const placed = new Map(
    await inPool(cwds, 8, async (cwd) => [cwd, await place(cwd)] as const),
  );
  const names = await readThreadNames(options.home);
  const sessions = new Map<string, ClaudeSession>();
  found.forEach((rollout, index) => {
    const summary = summaries[index];
    if (!usable(summary)) return;
    const session = codexSession(
      rollout,
      summary,
      placed.get(summary.cwd) ?? null,
      names,
    );
    if (!session || session.lastActivity < cutoff) return;
    const existing = sessions.get(session.id);
    if (!existing || existing.lastActivity < session.lastActivity) {
      sessions.set(session.id, session);
    }
  });
  return [...sessions.values()].sort((a, b) => b.lastActivity - a.lastActivity);
}

export async function readCodexSession(
  options: Placing & { home: string; sessionId: string },
): Promise<{ transcript: ClaudeTranscript; checkout: Checkout } | null> {
  const [rollout] = await rollouts(
    join(options.home, "sessions"),
    (id) => id === options.sessionId,
  );
  if (!rollout) return null;
  const summary = codexSummarizer();
  await readLines(rollout.file, summary.add);
  const result = summary.done();
  if (!usable(result) || result.id !== options.sessionId) {
    throw new Error("That Codex session has nothing to import.");
  }
  const place = await (await placerFor(options, Date.now()))(result.cwd);
  const names = await readThreadNames(options.home);
  const session = codexSession(rollout, result, place, names);
  if (!session || !place) {
    throw new Error(
      "Pogon couldn't find a GitHub checkout for the folder that session ran in.",
    );
  }
  const transcript = codexTranscriber(place.checkout, session.id);
  await readLines(rollout.file, transcript.add);
  const turns = transcript.done();
  const capped = capTurns(turns, undefined, codexTruncationNote);
  return {
    transcript: {
      session,
      prompt: turns[0]?.prompt ?? result.firstPrompt,
      ...capped,
    },
    checkout: place.checkout,
  };
}
