import { Effect, Fiber, type Scope } from "effect";
import { describe, expect, it } from "vite-plus/test";
import {
  type ClientMessage,
  makeEventSink,
  makeFakeAppServer,
} from "./fake-app-server";
import {
  type CodexRunSpec,
  codexPolicy,
  mcpConfig,
  pogonMcpServer,
  startCodexSession,
  threadConfig,
} from "./session";

const thread = "019a7c3e-5d2b-7c41-9b8e-2f4c1d0a6e11";
const turnId = "019a7c3e-6a10-7f22-8c3d-1b2a3c4d5e6f";
const nextTurn = "019a7c3f-0b44-7d10-a1c2-3e4f5a6b7c8d";
const cwd = "/work/.pogon/tasks/t1/web";
const at = 1_795_107_047_645;

const initResult = {
  userAgent:
    "pogon/0.155.0-alpha.9 (Mac OS 27.2.0; arm64) unknown (pogon; 0.1.13)",
  codexHome: "/Users/test/.codex",
  platformFamily: "unix",
  platformOs: "macos",
};

const turn = (id: string, status: string, extra: object = {}) => ({
  id,
  items: [],
  itemsView: "notLoaded",
  status,
  error: null,
  startedAt: 1_795_107_047,
  completedAt: status === "inProgress" ? null : 1_795_107_059,
  durationMs: status === "inProgress" ? null : 12_000,
  ...extra,
});

const threadResult = (id: string, model: string) => ({
  thread: {
    id,
    sessionId: id,
    forkedFromId: null,
    parentThreadId: null,
    preview: "",
    ephemeral: false,
    modelProvider: "openai",
    model,
    reasoningEffort: null,
    status: { type: "idle" },
    cwd,
    cliVersion: "0.155.0-alpha.9",
    turns: [],
  },
  model,
  modelProvider: "openai",
  serviceTier: null,
  cwd,
  instructionSources: [`${cwd}/CLAUDE.md`],
  approvalPolicy: "on-request",
  approvalsReviewer: "user",
  sandbox: { type: "workspaceWrite", networkAccess: true, writableRoots: [] },
  reasoningEffort: null,
});

const started = (item: object, threadId = thread) => ({
  item,
  threadId,
  turnId,
  startedAtMs: at,
});

const completed = (item: object, threadId = thread) => ({
  item,
  threadId,
  turnId,
  completedAtMs: at + 900,
});

const agentMessage = (id: string, text: string, phase: string) => ({
  type: "agentMessage",
  id,
  text,
  phase,
  memoryCitation: null,
  delivery: null,
  questions: null,
});

const command = (
  id: string,
  line: string,
  script: string,
  status: string,
  extra: object = {},
) => ({
  type: "commandExecution",
  id,
  pluginId: null,
  scriptPath: null,
  command: line,
  cwd,
  processId: "44027",
  source: "agent",
  status,
  commandActions: [{ type: "unknown", command: script }],
  aggregatedOutput: null,
  exitCode: null,
  durationMs: null,
  ...extra,
});

const mathDiff =
  "@@ -1,3 +1,3 @@\n export function add(a: number, b: number) {\n-  return a - b;\n+  return a + b;\n }\n";

const fileChange = (status: string) => ({
  type: "fileChange",
  id: "exec-2",
  changes: [
    {
      path: `${cwd}/src/math.ts`,
      kind: { type: "update", move_path: null },
      diff: mathDiff,
    },
  ],
  status,
});

const mcpCall = (server: string, tool: string, status: string, extra = {}) => ({
  type: "mcpToolCall",
  id: `mcp-${server}`,
  server,
  tool,
  status,
  arguments: { id: "NOR-12" },
  appContext: null,
  mcpAppUi: null,
  pluginId: null,
  readOnlyHint: true,
  result: null,
  error: null,
  durationMs: null,
  ...extra,
});

const usage = (total: number[], last: number[]) => {
  const breakdown = ([input, cached, output]: number[]) => ({
    totalTokens: (input ?? 0) + (output ?? 0),
    inputTokens: input,
    cachedInputTokens: cached,
    cacheWriteInputTokens: 0,
    outputTokens: output,
    reasoningOutputTokens: 0,
  });
  return {
    threadId: thread,
    turnId,
    tokenUsage: {
      total: breakdown(total),
      last: breakdown(last),
      modelContextWindow: 258_400,
    },
  };
};

const baseSpec: CodexRunSpec = {
  prompt: "Fix the failing sum test",
  cwd,
  worktrees: [{ repo: "northwind/web", path: cwd }],
};

const open = (
  spec: CodexRunSpec,
  options: { model?: string; threadId?: string; turnId?: string } = {},
) =>
  Effect.gen(function* () {
    const server = yield* makeFakeAppServer();
    const sink = yield* makeEventSink();
    const starting = yield* Effect.forkChild(
      startCodexSession(spec, sink.sink, server.connect),
    );
    const init = yield* server.next("initialize");
    yield* server.reply(init, initResult);
    yield* server.next("initialized");
    const opened = yield* server.next(
      spec.resume
        ? spec.fork
          ? "thread/fork"
          : "thread/resume"
        : "thread/start",
    );
    yield* server.reply(
      opened,
      threadResult(options.threadId ?? thread, options.model ?? "gpt-6-sol"),
    );
    const begun = yield* server.next("turn/start");
    yield* server.reply(begun, {
      turn: turn(options.turnId ?? turnId, "inProgress"),
    });
    const session = yield* Fiber.join(starting);
    yield* server.notify("turn/started", {
      threadId: options.threadId ?? thread,
      turn: turn(options.turnId ?? turnId, "inProgress"),
    });
    return { server, sink, session, init, opened, begun };
  });

const run = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(effect));

describe("codexPolicy", () => {
  it("maps Pogon modes to Codex approvals and sandboxes", () => {
    const roots = ["/work/.pogon/tasks/t1/api"];
    expect(codexPolicy("plan")).toMatchObject({
      approvalPolicy: "never",
      sandbox: "read-only",
      sandboxPolicy: { type: "readOnly", networkAccess: true },
      collaboration: "plan",
      auto: { commands: false, fileChanges: false },
    });
    expect(codexPolicy("ask", { writableRoots: roots })).toMatchObject({
      approvalPolicy: "untrusted",
      sandbox: "workspace-write",
      sandboxPolicy: {
        type: "workspaceWrite",
        writableRoots: roots,
        networkAccess: true,
      },
      auto: { fileChanges: false },
    });
    expect(codexPolicy("edits")).toMatchObject({
      approvalPolicy: "on-request",
      sandbox: "workspace-write",
      auto: { commands: false, fileChanges: true },
    });
    expect(codexPolicy("auto")).toMatchObject({
      approvalPolicy: {
        granular: {
          sandbox_approval: false,
          rules: false,
          skill_approval: false,
          request_permissions: false,
          mcp_elicitations: true,
        },
      },
      sandbox: "danger-full-access",
      sandboxPolicy: { type: "dangerFullAccess" },
      auto: { commands: true, fileChanges: true, permissions: true },
    });
  });

  it("lets Codex's own reviewer answer asks in Auto review, never when safer", () => {
    expect(codexPolicy("review")).toMatchObject({
      mode: "review",
      approvalPolicy: "on-request",
      sandbox: "workspace-write",
      reviewer: "auto_review",
    });
    expect(codexPolicy("edits").reviewer).toBeUndefined();
    const safer = codexPolicy("review", { safer: true });
    expect(safer.mode).toBe("edits");
    expect(safer.reviewer).toBeUndefined();
  });

  it("turns auto into edits, asks before commands and cuts the network when safer", () => {
    const policy = codexPolicy("auto", { safer: true });
    expect(policy).toMatchObject({
      mode: "edits",
      approvalPolicy: "untrusted",
      sandbox: "workspace-write",
      sandboxPolicy: { networkAccess: false },
      network: false,
      auto: { commands: false, fileChanges: true },
    });
    expect(codexPolicy("plan", { safer: true }).sandboxPolicy).toEqual({
      type: "readOnly",
      networkAccess: false,
    });
    expect(threadConfig(policy)["sandbox_workspace_write.network_access"]).toBe(
      false,
    );
  });
});

describe("mcpConfig", () => {
  it("writes http and stdio servers as config overrides and auto approves Pogon", () => {
    expect(
      mcpConfig([
        pogonMcpServer("http://127.0.0.1:4100/mcp/t1", "run-secret"),
        {
          name: "workspace",
          url: "https://app.pogon.build/mcp",
          headers: { Authorization: "Bearer test" },
          toolTimeoutSec: 120,
        },
        {
          name: "browser",
          command: "npx",
          args: ["--yes", "chrome-devtools-mcp@0.9.0"],
          env: { npm_config_update_notifier: "false" },
          startupTimeoutSec: 60,
        },
        { name: "bad.name", url: "https://example.com/mcp" },
      ]),
    ).toEqual({
      "mcp_servers.pogon": {
        url: "http://127.0.0.1:4100/mcp/t1",
        http_headers: { Authorization: "Bearer run-secret" },
        tool_timeout_sec: 86_400,
        default_tools_approval_mode: "approve",
      },
      "mcp_servers.workspace": {
        url: "https://app.pogon.build/mcp",
        http_headers: { Authorization: "Bearer test" },
        tool_timeout_sec: 120,
      },
      "mcp_servers.browser": {
        command: "npx",
        args: ["--yes", "chrome-devtools-mcp@0.9.0"],
        env: { npm_config_update_notifier: "false" },
        startup_timeout_sec: 60,
      },
    });
  });
});

describe("startCodexSession", () => {
  it("starts a thread, runs a turn and normalizes what Codex reports", () =>
    run(
      Effect.gen(function* () {
        const { server, sink, session, init, opened, begun } = yield* open({
          ...baseSpec,
          mode: "edits",
          effort: "high",
          images: ["/tmp/pogon/shot.png"],
          developerInstructions: "You are working on a Pogon task.",
          writableRoots: ["/work/.pogon/tasks/t1/api"],
          mcpServers: [
            pogonMcpServer("http://127.0.0.1:4100/mcp/t1", "run-secret"),
            {
              name: "browser",
              command: "npx",
              args: ["--yes", "chrome-devtools-mcp@0.9.0"],
              env: { npm_config_update_notifier: "false" },
            },
          ],
        });
        expect(init.params).toEqual({
          clientInfo: {
            name: "pogon",
            title: "Pogon",
            version: expect.any(String),
          },
          capabilities: {
            experimentalApi: true,
            optOutNotificationMethods: ["turn/diff/updated"],
          },
        });
        expect(
          server.sent.map((message) => message.method).slice(0, 4),
        ).toEqual(["initialize", "initialized", "thread/start", "turn/start"]);
        expect(opened.params).toEqual({
          cwd,
          approvalPolicy: "on-request",
          approvalsReviewer: "user",
          sandbox: "workspace-write",
          config: {
            project_doc_fallback_filenames: ["CLAUDE.md"],
            "features.default_mode_request_user_input": true,
            "tools.update_plan.enabled": true,
            mcp_optional_startup_grace_ms: 10_000,
            "sandbox_workspace_write.network_access": true,
            "sandbox_workspace_write.writable_roots": [
              "/work/.pogon/tasks/t1/api",
            ],
            "mcp_servers.pogon": {
              url: "http://127.0.0.1:4100/mcp/t1",
              http_headers: { Authorization: "Bearer run-secret" },
              tool_timeout_sec: 86_400,
              default_tools_approval_mode: "approve",
            },
            "mcp_servers.browser": {
              command: "npx",
              args: ["--yes", "chrome-devtools-mcp@0.9.0"],
              env: { npm_config_update_notifier: "false" },
            },
          },
          developerInstructions: "You are working on a Pogon task.",
        });
        expect(begun.params).toEqual({
          threadId: thread,
          input: [
            {
              type: "text",
              text: "Fix the failing sum test",
              text_elements: [],
            },
            { type: "localImage", path: "/tmp/pogon/shot.png" },
          ],
          cwd,
          approvalPolicy: "on-request",
          approvalsReviewer: "user",
          sandboxPolicy: {
            type: "workspaceWrite",
            writableRoots: ["/work/.pogon/tasks/t1/api"],
            networkAccess: true,
          },
          model: "gpt-6-sol",
          effort: "high",
          summary: "auto",
        });
        expect(session.threadId).toBe(thread);

        yield* server.notify(
          "item/started",
          started(agentMessage("msg_1", "", "commentary")),
        );
        for (const delta of ["I'll run", " the tests first."]) {
          yield* server.notify("item/agentMessage/delta", {
            threadId: thread,
            turnId,
            itemId: "msg_1",
            delta,
          });
        }
        yield* server.notify(
          "item/completed",
          completed(
            agentMessage("msg_1", "I'll run the tests first.", "commentary"),
          ),
        );
        yield* server.notify(
          "item/started",
          started({ type: "reasoning", id: "rs_1", summary: [], content: [] }),
        );
        yield* server.notify("item/reasoning/summaryPartAdded", {
          threadId: thread,
          turnId,
          itemId: "rs_1",
          summaryIndex: 0,
        });
        yield* server.notify("item/reasoning/summaryTextDelta", {
          threadId: thread,
          turnId,
          itemId: "rs_1",
          delta: "**Checking the test runner**",
          summaryIndex: 0,
        });
        yield* server.notify(
          "item/completed",
          completed({
            type: "reasoning",
            id: "rs_1",
            summary: ["**Checking the test runner**\n\nThe repo uses Vitest."],
            content: [],
          }),
        );
        yield* server.notify(
          "item/started",
          started(
            command(
              "exec-1",
              "/bin/zsh -lc 'bun run test'",
              "bun run test",
              "inProgress",
            ),
          ),
        );
        yield* server.notify("item/commandExecution/outputDelta", {
          threadId: thread,
          turnId,
          itemId: "exec-1",
          delta: "\u001b[32m✓\u001b[0m 12 passed\n",
        });
        yield* server.notify(
          "item/completed",
          completed(
            command(
              "exec-1",
              "/bin/zsh -lc 'bun run test'",
              "bun run test",
              "failed",
              {
                aggregatedOutput: "\u001b[32m✓\u001b[0m 12 passed\n1 failed\n",
                exitCode: 1,
                durationMs: 2_300,
              },
            ),
          ),
        );
        yield* server.notify("item/started", started(fileChange("inProgress")));
        yield* server.request(0, "item/fileChange/requestApproval", {
          threadId: thread,
          turnId,
          itemId: "exec-2",
          startedAtMs: at,
          reason: null,
          grantRoot: null,
        });
        expect(yield* server.response(0)).toEqual({
          id: 0,
          result: { decision: "accept" },
        });
        yield* server.notify(
          "item/completed",
          completed(fileChange("completed")),
        );
        yield* server.notify(
          "item/started",
          started(mcpCall("linear", "get_issue", "inProgress")),
        );
        yield* server.notify(
          "item/completed",
          completed(
            mcpCall("linear", "get_issue", "completed", {
              result: {
                content: [{ type: "text", text: "NOR-12: Fix the sum helper" }],
                structuredContent: null,
                _meta: null,
              },
              durationMs: 420,
            }),
          ),
        );
        yield* server.notify(
          "item/started",
          started(mcpCall("pogon", "plan", "inProgress")),
        );
        yield* server.notify(
          "item/completed",
          completed(mcpCall("pogon", "plan", "completed")),
        );
        yield* server.notify(
          "item/started",
          started({
            type: "webSearch",
            id: "ws-1",
            query: "",
            action: null,
            results: null,
          }),
        );
        yield* server.notify(
          "item/completed",
          completed({
            type: "webSearch",
            id: "ws-1",
            query: "vitest workspace config",
            action: {
              type: "search",
              query: "vitest workspace config",
              queries: null,
            },
            results: [],
          }),
        );
        yield* server.notify("turn/plan/updated", {
          threadId: thread,
          turnId,
          explanation: null,
          plan: [
            { step: "Run the tests", status: "completed" },
            { step: "Fix the sum helper", status: "inProgress" },
            { step: "Rerun the tests", status: "pending" },
          ],
        });
        yield* server.notify(
          "thread/tokenUsage/updated",
          usage([22_730, 6_912, 7], [22_730, 6_912, 7]),
        );
        yield* server.notify(
          "thread/tokenUsage/updated",
          usage([46_244, 24_064, 153], [23_356, 22_272, 61]),
        );
        yield* server.notify(
          "item/started",
          started(agentMessage("msg_2", "", "final_answer")),
        );
        yield* server.notify("item/agentMessage/delta", {
          threadId: thread,
          turnId,
          itemId: "msg_2",
          delta: "Fixed `add` in src/math.ts.",
        });
        yield* server.notify(
          "item/completed",
          completed(
            agentMessage(
              "msg_2",
              "Fixed `add` in src/math.ts. All 13 tests pass.",
              "final_answer",
            ),
          ),
        );
        yield* server.notify("turn/completed", {
          threadId: thread,
          turn: turn(turnId, "completed"),
        });
        const finished = yield* session.idle;
        expect(sink.events).toEqual([
          { kind: "session", sessionId: thread, model: "gpt-6-sol" },
          { kind: "turn", turnId },
          {
            kind: "text",
            id: "msg_1",
            text: "I'll run the tests first.",
            final: false,
          },
          {
            kind: "thought",
            id: "rs_1",
            text: "**Checking the test runner**\n\nThe repo uses Vitest.",
          },
          {
            kind: "tool",
            line: { tool: "Bash", target: "bun run test", id: "exec-1" },
            edits: false,
          },
          { kind: "output", result: { id: "exec-1", output: "✓ 12 passed" } },
          {
            kind: "output",
            result: {
              id: "exec-1",
              output: "✓ 12 passed\n1 failed",
              exit: 1,
              failed: true,
              done: true,
            },
          },
          {
            kind: "tool",
            line: {
              tool: "Edit",
              target: "src/math.ts",
              added: 1,
              removed: 1,
              patch:
                "@@ -1,3 +1,3 @@\n export function add(a: number, b: number) {\n-  return a - b;\n+  return a + b;\n }",
              id: "exec-2",
            },
            edits: true,
          },
          { kind: "output", result: { id: "exec-2", done: true } },
          {
            kind: "tool",
            line: {
              tool: "mcp__linear__get_issue",
              target: "NOR-12",
              id: "mcp-linear",
            },
            edits: false,
          },
          {
            kind: "output",
            result: {
              id: "mcp-linear",
              output: "NOR-12: Fix the sum helper",
              done: true,
            },
          },
          {
            kind: "tool",
            line: {
              tool: "WebSearch",
              target: "vitest workspace config",
              id: "ws-1",
            },
            edits: false,
          },
          { kind: "output", result: { id: "ws-1", done: true } },
          {
            kind: "plan",
            steps: [
              { title: "Run the tests", status: "done" },
              { title: "Fix the sum helper", status: "active" },
              { title: "Rerun the tests", status: "pending" },
            ],
          },
          {
            kind: "usage",
            usage: {
              input: 15_818,
              output: 7,
              cacheRead: 6_912,
              cacheWrite: 0,
            },
            contextWindow: 258_400,
            contextUsed: 22_737,
          },
          {
            kind: "usage",
            usage: {
              input: 22_180,
              output: 153,
              cacheRead: 24_064,
              cacheWrite: 0,
            },
            contextWindow: 258_400,
            contextUsed: 23_417,
          },
          {
            kind: "text",
            id: "msg_2",
            text: "Fixed `add` in src/math.ts. All 13 tests pass.",
            final: true,
          },
          {
            kind: "finished",
            turnId,
            outcome: "done",
            summary: "Fixed `add` in src/math.ts. All 13 tests pass.",
            usage: {
              input: 22_180,
              output: 153,
              cacheRead: 24_064,
              cacheWrite: 0,
            },
            durationMs: 12_000,
          },
        ]);
        expect(finished).toEqual(sink.events.at(-1));
        expect(session.busy()).toBe(false);
      }),
    ));

  it("asks before commands and answers each approval with the decision", () =>
    run(
      Effect.gen(function* () {
        const { server, sink, session, opened } = yield* open({
          ...baseSpec,
          mode: "ask",
        });
        expect(opened.params).toMatchObject({
          approvalPolicy: "untrusted",
          sandbox: "workspace-write",
        });
        yield* server.request(0, "item/commandExecution/requestApproval", {
          kind: "command",
          threadId: thread,
          turnId,
          itemId: "exec-3",
          startedAtMs: at,
          environmentId: "local",
          reason: "May I create or overwrite notes.txt?",
          command: "/bin/bash -lc \"printf '%s' 'hello' > notes.txt\"",
          cwd,
          commandActions: [
            { type: "unknown", command: "printf '%s' 'hello' > notes.txt" },
          ],
          proposedExecpolicyAmendment: [
            "/bin/bash",
            "-lc",
            "printf '%s' 'hello' > notes.txt",
          ],
          availableDecisions: [
            "accept",
            "acceptForSession",
            "decline",
            "cancel",
          ],
        });
        expect(yield* sink.next("ask")).toEqual({
          kind: "ask",
          ask: {
            id: "exec-3",
            tool: "Bash",
            detail: "printf '%s' 'hello' > notes.txt",
            description: "May I create or overwrite notes.txt?",
          },
        });
        expect(yield* session.answerAsk("missing", { allow: true })).toBe(
          false,
        );
        expect(
          yield* session.answerAsk("exec-3", { allow: true, always: true }),
        ).toBe(true);
        expect(yield* server.response(0)).toEqual({
          id: 0,
          result: { decision: "acceptForSession" },
        });

        yield* server.request(1, "item/commandExecution/requestApproval", {
          kind: "command",
          threadId: thread,
          turnId,
          itemId: "exec-4",
          startedAtMs: at,
          environmentId: "local",
          reason: null,
          command: "/bin/zsh -lc 'rm -rf dist'",
          cwd,
          commandActions: [{ type: "unknown", command: "rm -rf dist" }],
        });
        const ask = yield* sink.next("ask");
        expect(ask.ask).toEqual({
          id: "exec-4",
          tool: "Bash",
          detail: "rm -rf dist",
        });
        yield* session.answerAsk("exec-4", {
          allow: false,
          message: "Don't delete dist, rebuild it instead.",
        });
        expect(yield* server.response(1)).toEqual({
          id: 1,
          result: { decision: "decline" },
        });
        const steer = yield* server.next("turn/steer");
        expect(steer.params).toEqual({
          threadId: thread,
          input: [
            {
              type: "text",
              text: "Don't delete dist, rebuild it instead.",
              text_elements: [],
            },
          ],
          expectedTurnId: turnId,
        });
        yield* server.reply(steer, { turnId });
      }),
    ));

  it("resumes a plan, asks the person a question and steers the running turn", () =>
    run(
      Effect.gen(function* () {
        const { server, sink, session, opened, begun } = yield* open(
          { ...baseSpec, mode: "plan", resume: thread },
          { model: "gpt-6-luna" },
        );
        expect(opened.params).toMatchObject({
          threadId: thread,
          excludeTurns: true,
          approvalPolicy: "never",
          sandbox: "read-only",
        });
        expect(begun.params).toMatchObject({
          sandboxPolicy: { type: "readOnly", networkAccess: true },
          collaborationMode: {
            mode: "plan",
            settings: { model: "gpt-6-luna" },
          },
        });
        yield* server.request(0, "item/tool/requestUserInput", {
          threadId: thread,
          turnId,
          itemId: "call_wGA02D7XQQj0vzorvK4ZrwKN",
          questions: [
            {
              id: "schema_preference",
              header: "Fixture",
              question:
                "Should this fixture prefer strict schemas or UI flexibility?",
              isOther: true,
              isSecret: false,
              options: [
                {
                  label: "Strict schemas (Recommended)",
                  description: "Keep fixture data tightly validated.",
                },
                {
                  label: "UI flexibility",
                  description: "Allow looser fixture shapes.",
                },
              ],
            },
          ],
          isBlocking: true,
          autoResolutionMs: null,
        });
        expect(yield* sink.next("question")).toEqual({
          kind: "question",
          question: {
            id: "call_wGA02D7XQQj0vzorvK4ZrwKN",
            questions: [
              {
                header: "Fixture",
                question:
                  "Should this fixture prefer strict schemas or UI flexibility?",
                options: [
                  {
                    label: "Strict schemas (Recommended)",
                    description: "Keep fixture data tightly validated.",
                  },
                  {
                    label: "UI flexibility",
                    description: "Allow looser fixture shapes.",
                  },
                ],
                multiSelect: false,
              },
            ],
          },
        });
        yield* session.answerQuestion("call_wGA02D7XQQj0vzorvK4ZrwKN", [
          { selected: [1], other: "Keep the error states" },
        ]);
        expect(yield* server.response(0)).toEqual({
          id: 0,
          result: {
            answers: {
              schema_preference: {
                answers: ["UI flexibility", "Keep the error states"],
              },
            },
          },
        });
        yield* server.notify("serverRequest/resolved", {
          threadId: thread,
          requestId: 0,
        });

        const sent = session.send({ text: "Also cover the empty state." });
        const steering = yield* Effect.forkChild(sent);
        const steer = yield* server.next("turn/steer");
        expect(steer.params).toMatchObject({ expectedTurnId: turnId });
        yield* server.reply(steer, { turnId });
        yield* Fiber.join(steering);

        const planId = `${turnId}-plan`;
        yield* server.notify(
          "item/started",
          started({ type: "plan", id: planId, text: "" }),
        );
        yield* server.notify("item/plan/delta", {
          threadId: thread,
          turnId,
          itemId: planId,
          delta: "# Plan\n",
        });
        yield* server.notify(
          "item/completed",
          completed({
            type: "plan",
            id: planId,
            text: "# Plan\n\n1. Tighten the schema.",
          }),
        );
        yield* server.notify("turn/completed", {
          threadId: thread,
          turn: turn(turnId, "completed"),
        });
        expect(yield* sink.next("proposedPlan")).toEqual({
          kind: "proposedPlan",
          id: planId,
          text: "# Plan\n\n1. Tighten the schema.",
        });
        expect(sink.events.some((event) => event.kind === "settled")).toBe(
          false,
        );

        const again = yield* Effect.forkChild(
          session.send({ text: "Go ahead." }),
        );
        const restart = yield* server.next("turn/start");
        expect(restart.params).toMatchObject({
          input: [{ type: "text", text: "Go ahead.", text_elements: [] }],
          collaborationMode: { mode: "plan" },
        });
        const queued = yield* Effect.forkChild(
          session.send({ text: "And keep the tests." }),
        );
        yield* Effect.yieldNow;
        expect(
          server.sent.filter((message) => message.method === "turn/start"),
        ).toHaveLength(2);
        yield* server.reply(restart, { turn: turn(nextTurn, "inProgress") });
        yield* Fiber.join(again);
        const follow = yield* server.next("turn/steer");
        expect(follow.params).toMatchObject({
          expectedTurnId: nextTurn,
          input: [
            { type: "text", text: "And keep the tests.", text_elements: [] },
          ],
        });
        yield* server.reply(follow, { turnId: nextTurn });
        yield* Fiber.join(queued);
        expect(session.busy()).toBe(true);
      }),
    ));

  it("interrupts the turn and settles the approval Codex dropped", () =>
    run(
      Effect.gen(function* () {
        const { server, sink, session } = yield* open({
          ...baseSpec,
          mode: "edits",
        });
        yield* server.notify(
          "item/started",
          started(
            command(
              "exec-5",
              "/bin/zsh -lc 'git push'",
              "git push",
              "inProgress",
            ),
          ),
        );
        yield* server.request(7, "item/commandExecution/requestApproval", {
          kind: "command",
          threadId: thread,
          turnId,
          itemId: "exec-5",
          startedAtMs: at,
          environmentId: "local",
          reason: "Needs network access to push",
          command: "/bin/zsh -lc 'git push'",
          cwd,
          networkApprovalContext: { host: "github.com", protocol: "https" },
        });
        expect((yield* sink.next("ask")).ask).toEqual({
          id: "exec-5",
          tool: "Bash",
          detail: "git push",
          description: "Network access to github.com",
        });
        const interrupting = yield* Effect.forkChild(session.interrupt);
        const interrupt = yield* server.next("turn/interrupt");
        expect(interrupt.params).toEqual({ threadId: thread, turnId });
        yield* server.reply(interrupt, {});
        yield* Fiber.join(interrupting);
        yield* server.notify("serverRequest/resolved", {
          threadId: thread,
          requestId: 7,
        });
        expect(yield* sink.next("settled")).toEqual({
          kind: "settled",
          id: "exec-5",
        });
        expect(yield* server.response(7)).toEqual({
          id: 7,
          result: { decision: "decline" },
        });
        yield* server.notify("turn/completed", {
          threadId: thread,
          turn: turn(turnId, "interrupted", { durationMs: 1_544 }),
        });
        expect(yield* session.idle).toEqual({
          kind: "finished",
          turnId,
          outcome: "stopped",
          summary: "",
          durationMs: 1_544,
        });
        expect(sink.events).toContainEqual({
          kind: "output",
          result: { id: "exec-5", done: true, failed: true },
        });
      }),
    ));

  it("fails the turn with a usage-limit error after a retry note", () =>
    run(
      Effect.gen(function* () {
        const { server, sink, session } = yield* open(baseSpec);
        yield* server.notify("error", {
          threadId: thread,
          turnId,
          willRetry: true,
          error: {
            message: "Reconnecting... 1/5",
            codexErrorInfo: {
              responseStreamDisconnected: { httpStatusCode: null },
            },
            additionalDetails: null,
          },
        });
        const limit = {
          message:
            "You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), or try again in 2 days 3 hours.",
          codexErrorInfo: "usageLimitExceeded",
          additionalDetails: null,
        };
        yield* server.notify("error", {
          threadId: thread,
          turnId,
          willRetry: false,
          error: limit,
        });
        yield* server.notify("turn/completed", {
          threadId: thread,
          turn: turn(turnId, "failed", { error: limit }),
        });
        expect(yield* session.idle).toEqual({
          kind: "finished",
          turnId,
          outcome: "failed",
          summary: limit.message,
          failure: "usageLimit",
          durationMs: 12_000,
        });
        expect(sink.events).toContainEqual({
          kind: "note",
          text: "Reconnecting... 1/5",
          retrying: true,
        });
      }),
    ));

  it("fails the running turn when the app-server exits", () =>
    run(
      Effect.gen(function* () {
        const { server, session } = yield* open(baseSpec);
        yield* server.exit;
        expect(yield* session.idle).toEqual({
          kind: "finished",
          turnId,
          outcome: "failed",
          summary: "Codex exited before the turn finished.",
          failure: "other",
        });
        const error = yield* session
          .send({ text: "Still there?" })
          .pipe(Effect.flip);
        expect(error.message).toBe("Codex app-server is closed.");
      }),
    ));

  it("stops by interrupting the turn and closing the app-server", () =>
    run(
      Effect.gen(function* () {
        const { server, session } = yield* open(baseSpec);
        const stopping = yield* Effect.forkChild(session.stop);
        const interrupt = yield* server.next("turn/interrupt");
        yield* server.reply(interrupt, {});
        yield* server.notify("turn/completed", {
          threadId: thread,
          turn: turn(turnId, "interrupted"),
        });
        yield* Fiber.join(stopping);
        const error = yield* session.send({ text: "More" }).pipe(Effect.flip);
        expect(error.message).toBe("The Codex session was stopped.");
        expect(
          server.sent.filter(
            (message: ClientMessage) => message.method === "turn/start",
          ),
        ).toHaveLength(1);
      }),
    ));
});
