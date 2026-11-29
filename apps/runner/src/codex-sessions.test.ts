import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import {
  appServerItem,
  codexPrompt,
  codexSummarizer,
  codexTranscriber,
  listCodexSessions,
  readCodexSession,
  threadNames,
} from "./codex-sessions";

const threadId = "019a0b1c-2d3e-7f40-8a51-b2c3d4e5f607";
const checkout = {
  repo: "northwind/clicks",
  path: "/Users/northwind/projects/clicks",
};
const fixture = new URL("./fixtures/northwind-rollout.jsonl", import.meta.url);

async function fixtureLines() {
  return (await readFile(fixture, "utf8")).split("\n").filter(Boolean);
}

const at = (minute: number, second = 0) =>
  Date.UTC(2026, 10, 4, 10, minute, second);

function line(value: unknown) {
  return JSON.stringify(value);
}

describe("codexPrompt", () => {
  it("drops the context Codex adds ahead of the request", () => {
    expect(
      codexPrompt(
        "<environment_context>\n  <cwd>/Users/northwind</cwd>\n</environment_context>\nFix the totals",
      ),
    ).toBe("Fix the totals");
    expect(codexPrompt("# AGENTS.md instructions for /Users/northwind")).toBe(
      null,
    );
    expect(codexPrompt("Add a CSV export")).toBe("Add a CSV export");
  });
});

describe("codexSummarizer", () => {
  it("reads the thread id, folder, model, first prompt and message count", async () => {
    const summary = codexSummarizer();
    for (const entry of await fixtureLines()) summary.add(entry);
    expect(summary.done()).toEqual({
      id: threadId,
      cwd: checkout.path,
      subagent: false,
      ours: false,
      title: "Speed up the clicks report query",
      firstPrompt: "Speed up the clicks report query",
      messages: 4,
      firstAt: at(1),
      lastAt: at(12),
      sidechain: false,
      parent: null,
      model: "gpt-6-sol",
    });
  });

  it("marks subagent threads and Pogon's own runs", () => {
    const subagent = codexSummarizer();
    subagent.add(
      line({
        type: "session_meta",
        payload: {
          id: threadId,
          cwd: checkout.path,
          source: { subagent: { thread_spawn: {} } },
        },
      }),
    );
    expect(subagent.done().subagent).toBe(true);
    const ours = codexSummarizer();
    ours.add(
      line({
        type: "session_meta",
        payload: { id: threadId, cwd: checkout.path, originator: "pogon" },
      }),
    );
    expect(ours.done().ours).toBe(true);
  });

  it("falls back to plain messages in rollouts without items", () => {
    const summary = codexSummarizer();
    summary.add(
      line({
        type: "session_meta",
        payload: { id: threadId, cwd: checkout.path },
      }),
    );
    summary.add(
      line({
        timestamp: "2026-11-04T10:01:00.000Z",
        type: "response_item",
        payload: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "Rename the export" }],
        },
      }),
    );
    summary.add(
      line({
        timestamp: "2026-11-04T10:02:00.000Z",
        type: "response_item",
        payload: {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "Renamed it." }],
        },
      }),
    );
    expect(summary.done()).toMatchObject({
      firstPrompt: "Rename the export",
      messages: 2,
      firstAt: at(1),
      lastAt: at(2),
    });
  });
});

describe("codexTranscriber", () => {
  it("turns each prompt into a turn with Codex's replies and tool calls", async () => {
    const transcript = codexTranscriber(checkout, threadId);
    for (const entry of await fixtureLines()) transcript.add(entry);
    const [first, second] = transcript.done();
    expect(first).toMatchObject({
      prompt: "Speed up the clicks report query",
      startedAt: at(1),
      finishedAt: at(3, 30),
    });
    expect(first?.transcript).toEqual([
      { kind: "thought", text: "Looking at the report query" },
      { kind: "text", text: "I'll read the query first." },
      {
        kind: "tool",
        tool: expect.objectContaining({
          tool: "Read",
          target: "src/report.ts",
          id: "c1",
          output: "export function report() {}",
          exit: 0,
          done: true,
        }),
      },
      {
        kind: "tool",
        tool: expect.objectContaining({
          tool: "Bash",
          target: "pnpm test report",
          exit: 1,
          failed: true,
        }),
      },
      {
        kind: "tool",
        tool: expect.objectContaining({
          tool: "Edit",
          target: "src/report.ts",
          added: 2,
          removed: 1,
        }),
      },
      { kind: "text", text: "The report query now uses the index." },
    ]);
    expect(second?.prompt).toBe("Add a test for it");
    expect(second?.transcript.map((item) => item.kind)).toEqual([
      "tool",
      "text",
    ]);
    expect(second?.transcript[0]).toMatchObject({
      tool: { tool: "mcp__linear__get_issue" },
    });
  });

  it("leaves items it doesn't know out", () => {
    expect(appServerItem({ type: "ContextCompaction", id: "x" })).toBeNull();
    expect(appServerItem({ type: "AgentMessage" })).toBeNull();
  });
});

describe("threadNames", () => {
  it("takes the newest name Codex saved for each thread", () => {
    const names = threadNames(
      [
        line({ id: threadId, thread_name: "Report query" }),
        line({ id: threadId, thread_name: "Faster clicks report" }),
        line({ id: "other", thread_name: "" }),
        "not json",
      ].join("\n"),
    );
    expect([...names]).toEqual([[threadId, "Faster clicks report"]]);
  });
});

describe("listCodexSessions and readCodexSession", () => {
  let home = "";
  const now = Date.UTC(2026, 10, 9);
  const subagentId = "019a0b1c-0000-7000-8000-000000000001";
  const ourId = "019a0b1c-0000-7000-8000-000000000002";
  const oldId = "019a0b1c-0000-7000-8000-000000000003";
  const git = async (cwd: string) =>
    cwd.startsWith(checkout.path)
      ? { checkout, dir: cwd.slice(checkout.path.length + 1) }
      : null;
  const meta = (id: string, extra: Record<string, unknown> = {}) =>
    line({
      timestamp: "2026-11-05T10:00:00.000Z",
      type: "session_meta",
      payload: { id, cwd: checkout.path, ...extra },
    });
  const prompt = (text: string) =>
    line({
      timestamp: "2026-11-05T10:01:00.000Z",
      type: "event_msg",
      payload: {
        type: "item_completed",
        item: {
          type: "UserMessage",
          id: "u",
          content: [{ type: "text", text }],
        },
      },
    });

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), "pogon-codex-"));
    const day = join(home, "sessions", "2026", "11", "04");
    await mkdir(day, { recursive: true });
    await writeFile(
      join(day, `rollout-2026-11-04T10-00-00-${threadId}.jsonl`),
      await readFile(fixture),
    );
    await writeFile(
      join(day, `rollout-2026-11-04T11-00-00-${subagentId}.jsonl`),
      `${meta(subagentId, { source: { subagent: {} } })}\n${prompt("Review it")}\n`,
    );
    await writeFile(
      join(day, `rollout-2026-11-04T12-00-00-${ourId}.jsonl`),
      `${meta(ourId, { originator: "pogon" })}\n${prompt("PGN-4")}\n`,
    );
    const old = join(day, `rollout-2026-08-01T12-00-00-${oldId}.jsonl`);
    await writeFile(old, `${meta(oldId)}\n${prompt("Old work")}\n`);
    await utimes(old, new Date("2026-08-01"), new Date("2026-08-01"));
    await writeFile(join(day, "notes.txt"), "not a rollout");
    await writeFile(
      join(home, "session_index.jsonl"),
      `${line({ id: threadId, thread_name: "Faster clicks report" })}\n`,
    );
  });

  afterAll(async () => {
    if (home) await rm(home, { recursive: true, force: true });
  });

  it("lists recent Codex threads in GitHub checkouts", async () => {
    const sessions = await listCodexSessions({
      home,
      links: [checkout],
      now,
      cache: new Map(),
      git,
    });
    expect(sessions).toEqual([
      {
        id: threadId,
        source: "codex",
        repo: "northwind/clicks",
        root: checkout.path,
        cwd: checkout.path,
        dir: "",
        title: "Faster clicks report",
        model: "gpt-6-sol",
        startedAt: at(1),
        lastActivity: at(12),
        messages: 4,
      },
    ]);
  });

  it("reads one thread as an import", async () => {
    const read = await readCodexSession({
      home,
      links: [checkout],
      sessionId: threadId,
      git,
    });
    expect(read?.checkout).toEqual(checkout);
    expect(read?.transcript.session).toMatchObject({
      id: threadId,
      source: "codex",
    });
    expect(read?.transcript.prompt).toBe("Speed up the clicks report query");
    expect(read?.transcript.turns).toHaveLength(2);
    expect(read?.transcript.truncated).toBe(false);
    expect(
      await readCodexSession({
        home,
        links: [checkout],
        sessionId: "019a0b1c-0000-7000-8000-00000000ffff",
        git,
      }),
    ).toBeNull();
  });
});
