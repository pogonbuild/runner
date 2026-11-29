import { describe, expect, it } from "vite-plus/test";
import {
  changeCounts,
  type CodexEvent,
  displayCommand,
  failureOf,
  makeCodexStream,
  outputTail,
  shellScript,
} from "./events";

const thread = "019a7c3e-5d2b-7c41-9b8e-2f4c1d0a6e11";
const child = "019a7c3e-7f36-77f1-afa9-cc3dd93018dc";
const turnId = "019a7c3e-6a10-7f22-8c3d-1b2a3c4d5e6f";
const cwd = "/work/.pogon/tasks/t1/web";

const item = (
  phase: "started" | "completed",
  value: object,
  threadId = thread,
) => ({
  method: `item/${phase}`,
  params: {
    item: value,
    threadId,
    turnId,
    [`${phase}AtMs`]: 1_795_107_047_645,
  },
});

const command = (id: string, line: string, actions: object[], extra = {}) => ({
  type: "commandExecution",
  id,
  command: line,
  cwd,
  status: "inProgress",
  commandActions: actions,
  aggregatedOutput: null,
  exitCode: null,
  ...extra,
});

const fresh = () => {
  const stream = makeCodexStream({
    worktrees: [{ repo: "northwind/web", path: cwd }],
  });
  stream.setThread(thread);
  return stream;
};

const feed = (
  stream: ReturnType<typeof makeCodexStream>,
  messages: ReadonlyArray<{ method: string; params: unknown }>,
  now = 0,
) => messages.flatMap((message) => stream.read(message, now));

describe("shellScript", () => {
  it("unwraps the login shell Codex runs commands in", () => {
    expect(shellScript("/bin/zsh -lc 'bun run test'")).toBe("bun run test");
    expect(shellScript("/bin/bash -lc \"printf '%s' 'hi' > notes.txt\"")).toBe(
      "printf '%s' 'hi' > notes.txt",
    );
    expect(shellScript("bash -c 'echo it'\\''s'")).toBe("echo it's");
    expect(shellScript('sh -c "echo \\"quoted\\" \\$HOME"')).toBe(
      'echo "quoted" $HOME',
    );
    expect(shellScript("git status")).toBeNull();
    expect(
      shellScript("/bin/zsh -lc \"for i in 1 2; do printf '%s' \"'$i; done\""),
    ).toBeNull();
  });

  it("falls back to the parsed actions and then to the raw command", () => {
    expect(
      displayCommand('/bin/zsh -lc "echo "\'$i\'""', [{ command: "echo $i" }]),
    ).toBe("echo $i");
    expect(displayCommand("git status")).toBe("git status");
  });
});

describe("outputTail", () => {
  it("strips colours, keeps the last carriage return frame and the last lines", () => {
    expect(
      outputTail("\u001b[32mok\u001b[0m\r\nprogress 50%\rprogress 100%\n"),
    ).toBe("ok\nprogress 100%");
    const long = Array.from({ length: 50 }, (_, index) => `line ${index}`).join(
      "\n",
    );
    const tail = outputTail(long);
    expect(tail.startsWith("…\nline 10\n")).toBe(true);
    expect(tail.endsWith("line 49")).toBe(true);
  });
});

describe("changeCounts", () => {
  it("reads added files as content and updates as unified diffs", () => {
    expect(
      changeCounts({
        path: `${cwd}/notes.txt`,
        kind: { type: "add" },
        diff: "first\nsecond\n",
      }),
    ).toEqual({ added: 2, removed: 0, patch: "+first\n+second" });
    expect(
      changeCounts({
        path: `${cwd}/old.txt`,
        kind: { type: "delete" },
        diff: "gone\n",
      }),
    ).toEqual({ added: 0, removed: 1, patch: "-gone" });
    expect(
      changeCounts({
        path: `${cwd}/a.ts`,
        kind: { type: "update", move_path: null },
        diff: "--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-old\n+new\n--- not a header\n",
      }),
    ).toEqual({
      added: 1,
      removed: 2,
      patch: "@@ -1 +1 @@\n-old\n+new\n--- not a header",
    });
  });

  it("caps long patches with a count of the rest", () => {
    const diff = Array.from({ length: 130 }, (_, index) => `row ${index}`).join(
      "\n",
    );
    const { patch } = changeCounts({
      path: "big.txt",
      kind: { type: "add" },
      diff,
    });
    const rows = patch?.split("\n") ?? [];
    expect(rows).toHaveLength(121);
    expect(rows.at(-1)).toBe("@10 more lines");
  });
});

describe("failureOf", () => {
  it("classifies usage limits, sign-in problems and everything else", () => {
    expect(
      failureOf({ message: "Limit", codexErrorInfo: "usageLimitExceeded" }),
    ).toBe("usageLimit");
    expect(
      failureOf({
        message: "exceeded retry limit, last status: 429 Too Many Requests",
        codexErrorInfo: {
          responseTooManyFailedAttempts: { httpStatusCode: 429 },
        },
      }),
    ).toBe("usageLimit");
    expect(failureOf({ message: "nope", codexErrorInfo: "unauthorized" })).toBe(
      "auth",
    );
    expect(
      failureOf({
        message:
          "Your access token could not be refreshed because your refresh token was already used. Please log out and sign in again.",
        codexErrorInfo: "other",
      }),
    ).toBe("auth");
    expect(
      failureOf({ message: "Sandbox denied", codexErrorInfo: "sandboxError" }),
    ).toBe("other");
    expect(failureOf(null)).toBe("other");
  });
});

describe("makeCodexStream", () => {
  it("shows read, search and list commands like Claude's own tools", () => {
    const events = feed(fresh(), [
      item(
        "started",
        command(
          "exec-1",
          "/bin/bash -lc 'cat package.json && cat tsconfig.json'",
          [
            {
              type: "read",
              command: "cat package.json",
              name: "package.json",
              path: `${cwd}/package.json`,
            },
            {
              type: "read",
              command: "cat tsconfig.json",
              name: "tsconfig.json",
              path: `${cwd}/tsconfig.json`,
            },
          ],
        ),
      ),
      item(
        "started",
        command("exec-2", "/bin/zsh -lc 'rg -n \"sum\" src'", [
          {
            type: "search",
            command: 'rg -n "sum" src',
            query: "sum",
            path: "src",
          },
        ]),
      ),
      item(
        "started",
        command("exec-3", "/bin/zsh -lc 'ls src'", [
          { type: "listFiles", command: "ls src", path: `${cwd}/src` },
        ]),
      ),
    ]);
    expect(events.map((event) => event.kind === "tool" && event.line)).toEqual([
      {
        tool: "Read",
        target: "package.json and 1 more",
        command: "cat package.json && cat tsconfig.json",
        id: "exec-1",
      },
      { tool: "Grep", target: "sum", command: 'rg -n "sum" src', id: "exec-2" },
      { tool: "LS", target: "src", command: "ls src", id: "exec-3" },
    ]);
  });

  it("sends live command output at most once a second", () => {
    const stream = fresh();
    feed(stream, [
      item("started", command("exec-1", "/bin/zsh -lc 'bun test'", [])),
    ]);
    const delta = (text: string) => ({
      method: "item/commandExecution/outputDelta",
      params: { threadId: thread, turnId, itemId: "exec-1", delta: text },
    });
    expect(stream.read(delta("one\n"), 1_000)).toEqual([
      { kind: "output", result: { id: "exec-1", output: "one" } },
    ]);
    expect(stream.read(delta("two\n"), 1_400)).toEqual([]);
    expect(stream.read(delta("three\n"), 2_100)).toEqual([
      { kind: "output", result: { id: "exec-1", output: "one\ntwo\nthree" } },
    ]);
  });

  it("updates the patch of an edit that is already shown", () => {
    const change = (diff: string) => ({
      path: `${cwd}/src/a.ts`,
      kind: { type: "update", move_path: `${cwd}/src/b.ts` },
      diff,
    });
    const stream = fresh();
    const events = feed(stream, [
      item("started", {
        type: "fileChange",
        id: "exec-9",
        changes: [change("@@ -1 +1 @@\n-a\n+b\n")],
        status: "inProgress",
      }),
      {
        method: "item/fileChange/patchUpdated",
        params: {
          threadId: thread,
          turnId,
          itemId: "exec-9",
          changes: [change("@@ -1 +1 @@\n-a\n+c\n")],
        },
      },
      item("completed", {
        type: "fileChange",
        id: "exec-9",
        changes: [change("@@ -1 +1 @@\n-a\n+c\n")],
        status: "declined",
      }),
    ]);
    expect(events).toEqual([
      {
        kind: "tool",
        line: {
          tool: "Edit",
          target: "src/b.ts",
          added: 1,
          removed: 1,
          patch: "@@ -1 +1 @@\n-a\n+b",
          id: "exec-9",
          description: "Moved from src/a.ts",
        },
        edits: true,
      },
      {
        kind: "output",
        result: { id: "exec-9", patch: "@@ -1 +1 @@\n-a\n+c" },
      },
      { kind: "output", result: { id: "exec-9", failed: true, done: true } },
    ]);
    expect(stream.files("exec-9")).toHaveLength(1);
  });

  it("tags subagent tools with the agent line and ignores the subagent's own turns", () => {
    const stream = fresh();
    const events = feed(stream, [
      item("started", {
        type: "subAgentActivity",
        id: "call_opQacJbIfXWqOZb5gT9hd9Mv",
        kind: "started",
        agentThreadId: child,
        agentPath: "/root/say_hello",
      }),
      item(
        "started",
        command("exec-c1", "/bin/zsh -lc 'echo hello'", []),
        child,
      ),
      item(
        "completed",
        {
          type: "agentMessage",
          id: "msg_c1",
          text: "hello",
          phase: "final_answer",
        },
        child,
      ),
      {
        method: "turn/completed",
        params: {
          threadId: child,
          turn: { id: "child-turn", status: "completed" },
        },
      },
      item("started", {
        type: "subAgentActivity",
        id: "subagent-completed-1",
        kind: "completed",
        agentThreadId: child,
        agentPath: "/root/say_hello",
      }),
      item(
        "started",
        command("exec-x", "/bin/zsh -lc 'echo lost'", []),
        "unknown-thread",
      ),
    ]);
    expect(events).toEqual([
      {
        kind: "tool",
        line: {
          tool: "Agent",
          target: "say hello",
          id: "call_opQacJbIfXWqOZb5gT9hd9Mv",
        },
        edits: false,
      },
      {
        kind: "tool",
        line: {
          tool: "Bash",
          target: "echo hello",
          id: "exec-c1",
          agent: "call_opQacJbIfXWqOZb5gT9hd9Mv",
        },
        edits: false,
      },
      {
        kind: "output",
        result: { id: "call_opQacJbIfXWqOZb5gT9hd9Mv", done: true },
      },
    ]);
  });

  it("adds token usage across threads and counts a resumed thread from its last response", () => {
    const stream = fresh();
    const breakdown = (input: number, cached: number, output: number) => ({
      totalTokens: input + output,
      inputTokens: input,
      cachedInputTokens: cached,
      cacheWriteInputTokens: 0,
      outputTokens: output,
      reasoningOutputTokens: 0,
    });
    const usage = (threadId: string, total: object, last: object) => ({
      method: "thread/tokenUsage/updated",
      params: {
        threadId,
        turnId,
        tokenUsage: { total, last, modelContextWindow: 258_400 },
      },
    });
    feed(stream, [
      item("started", {
        type: "subAgentActivity",
        id: "agent-1",
        kind: "started",
        agentThreadId: child,
        agentPath: "/root/helper",
      }),
      usage(
        thread,
        breakdown(500_000, 400_000, 9_000),
        breakdown(20_000, 18_000, 100),
      ),
      usage(child, breakdown(3_000, 1_000, 50), breakdown(3_000, 1_000, 50)),
      usage(
        thread,
        breakdown(521_000, 419_000, 9_200),
        breakdown(21_000, 19_000, 200),
      ),
    ]);
    expect(stream.usage()).toEqual({
      input: 2_000 + 2_000 + 2_000,
      output: 100 + 50 + 200,
      cacheRead: 18_000 + 1_000 + 19_000,
      cacheWrite: 0,
    });
  });

  it("flushes unfinished text and tools when a turn is interrupted", () => {
    const stream = fresh();
    const events = feed(stream, [
      {
        method: "turn/started",
        params: {
          threadId: thread,
          turn: { id: turnId, status: "inProgress" },
        },
      },
      item("started", {
        type: "agentMessage",
        id: "msg_1",
        text: "",
        phase: "commentary",
      }),
      {
        method: "item/agentMessage/delta",
        params: {
          threadId: thread,
          turnId,
          itemId: "msg_1",
          delta: "Running the slow suite",
        },
      },
      item("started", command("exec-1", "/bin/zsh -lc 'sleep 30'", [])),
      {
        method: "turn/completed",
        params: {
          threadId: thread,
          turn: {
            id: turnId,
            status: "interrupted",
            error: null,
            durationMs: 900,
          },
        },
      },
    ]);
    expect(events.slice(-3)).toEqual([
      {
        kind: "text",
        id: "msg_1",
        text: "Running the slow suite",
        final: false,
      },
      { kind: "output", result: { id: "exec-1", failed: true, done: true } },
      {
        kind: "finished",
        turnId,
        outcome: "stopped",
        summary: "Running the slow suite",
        durationMs: 900,
      },
    ]);
    expect(stream.turn()).toBeNull();
  });

  it("marks a sign-in failure as signed out", () => {
    const stream = fresh();
    const error = {
      message: "unexpected status 401 Unauthorized",
      codexErrorInfo: {
        responseStreamConnectionFailed: { httpStatusCode: 401 },
      },
      additionalDetails: "Sign in to Codex again with codex login.",
    };
    const events: CodexEvent[] = feed(stream, [
      {
        method: "turn/started",
        params: {
          threadId: thread,
          turn: { id: turnId, status: "inProgress" },
        },
      },
      {
        method: "error",
        params: { threadId: thread, turnId, willRetry: false, error },
      },
      {
        method: "turn/completed",
        params: {
          threadId: thread,
          turn: { id: turnId, status: "failed", error: null },
        },
      },
    ]);
    expect(events.at(-1)).toEqual({
      kind: "finished",
      turnId,
      outcome: "failed",
      summary: "Sign in to Codex again with codex login.",
      failure: "auth",
      signedOut: true,
    });
  });

  it("turns reroutes, failed MCP servers and compaction into notes", () => {
    const events = feed(fresh(), [
      {
        method: "model/rerouted",
        params: {
          threadId: thread,
          turnId,
          fromModel: "gpt-6-luna",
          toModel: "gpt-6-astra",
          reason: "highRiskCyberActivity",
        },
      },
      {
        method: "mcpServer/startupStatus/updated",
        params: {
          threadId: thread,
          name: "pogon",
          status: "failed",
          error: "connection refused",
          failureReason: null,
        },
      },
      {
        method: "mcpServer/startupStatus/updated",
        params: {
          threadId: thread,
          name: "linear",
          status: "ready",
          error: null,
          failureReason: null,
        },
      },
      item("completed", { type: "contextCompaction", id: "compact-1" }),
    ]);
    expect(events).toEqual([
      {
        kind: "note",
        text: "Codex switched this turn from gpt-6-luna to gpt-6-astra.",
        retrying: false,
      },
      {
        kind: "note",
        text: "Pogon's tools didn't load for this run: connection refused",
        retrying: false,
      },
      {
        kind: "note",
        text: "Codex compacted the conversation to fit its context window.",
        retrying: false,
      },
    ]);
  });
});

describe("makeCodexStream, small things a live run showed", () => {
  it("shows ls as a listing, whatever Codex parsed it as", () => {
    const events = feed(fresh(), [
      item(
        "started",
        command("cmd-ls", "/bin/zsh -lc ls", [
          { type: "read", command: "ls", name: ".", path: "." },
        ]),
      ),
    ]);
    expect(events).toMatchObject([
      { kind: "tool", line: { tool: "LS", target: "." } },
    ]);
  });

  it("keeps the person's own MCP servers out of the thread", () => {
    const failed = {
      method: "mcpServer/startupStatus/updated",
      params: {
        threadId: thread,
        name: "linear",
        status: "failed",
        error: "needs a login",
        failureReason: null,
      },
    };
    const pogon = { ...failed, params: { ...failed.params, name: "pogon" } };
    const events = feed(fresh(), [failed, failed, pogon, pogon]);
    expect(events).toEqual([
      {
        kind: "note",
        text: "Pogon's tools didn't load for this run: needs a login",
        retrying: false,
      },
    ]);
  });
});
