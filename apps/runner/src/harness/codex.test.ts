import * as BunChildProcessSpawner from "@effect/platform-bun/BunChildProcessSpawner";
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import * as BunPath from "@effect/platform-bun/BunPath";
import {
  type AskedQuestion,
  type QuestionAnswer,
  type RunTask,
  shellContext,
} from "@pogon/protocol";
import { Deferred, Effect, Fiber, Layer } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { attachedFiles } from "../attachments";
import type { CodexModel } from "../codex/models";
import type { CodexProbe } from "../codex/probe";
import { browserState } from "../browser";
import { makeFakeAppServer } from "../codex/fake-app-server";
import type { ApproveAnswer } from "../mcp";
import { composePrompt, followUpPrompt, freshOnMissing } from "../tasks";
import {
  codexEnv,
  codexHarnessModel,
  codexImages,
  codexInfo,
  codexRunSpec,
  codexSignInHints,
  makeCodexHarness,
  planApproved,
  runCodexTurns,
} from "./codex";
import type {
  HarnessAsk,
  HarnessEvent,
  HarnessHandle,
  HarnessSink,
  HarnessSpec,
} from "./harness";
import { toolNames } from "./prompt";
import { runSpec } from "./spec";

const services = BunChildProcessSpawner.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
);

const thread = "019a7c3e-5d2b-7c41-9b8e-2f4c1d0a6e11";
const turnId = "019a7c3e-6a10-7f22-8c3d-1b2a3c4d5e6f";
const nextTurn = "019a7c3f-0b44-7d10-a1c2-3e4f5a6b7c8d";
const cwd = "/Users/test/Pogon/tasks/NW-12/web";
const at = 1_795_107_047_645;

const initResult = {
  userAgent: "pogon/0.155.0-alpha.9 (Mac OS 27.2.0; arm64)",
  codexHome: "/Users/test/.codex",
  platformFamily: "unix",
  platformOs: "macos",
};

const turn = (id: string, status: string, extra: object = {}) => ({
  id,
  items: [],
  status,
  error: null,
  durationMs: status === "inProgress" ? null : 9_000,
  ...extra,
});

const threadResult = (model = "gpt-6-sol") => ({
  thread: { id: thread, cwd, turns: [] },
  model,
  cwd,
});

const note = (item: object, completedAt = false, threadId = thread) => ({
  item,
  threadId,
  turnId,
  ...(completedAt ? { completedAtMs: at + 900 } : { startedAtMs: at }),
});

const message = (id: string, text: string) => ({
  type: "agentMessage",
  id,
  text,
  phase: "final_answer",
});

const command = (status: string, extra: object = {}) => ({
  type: "commandExecution",
  id: "exec-1",
  command: "/bin/zsh -lc 'bun run test'",
  cwd,
  status,
  commandActions: [{ type: "unknown", command: "bun run test" }],
  aggregatedOutput: null,
  exitCode: null,
  ...extra,
});

const diff =
  "@@ -1,3 +1,3 @@\n export function add(a: number, b: number) {\n-  return a - b;\n+  return a + b;\n }\n";

const fileChange = (status: string) => ({
  type: "fileChange",
  id: "exec-2",
  changes: [
    {
      path: `${cwd}/src/math.ts`,
      kind: { type: "update", move_path: null },
      diff,
    },
  ],
  status,
});

const breakdown = (input: number, cached: number, output: number) => ({
  totalTokens: input + output,
  inputTokens: input,
  cachedInputTokens: cached,
  cacheWriteInputTokens: 0,
  outputTokens: output,
  reasoningOutputTokens: 0,
});

function spec(overrides: Partial<HarnessSpec> = {}): HarnessSpec {
  return {
    taskId: "t1",
    prompt: "Fix the failing sum test",
    cwd,
    worktrees: [{ repo: "northwind/web", branch: "pogon/nw-12", path: cwd }],
    addDirs: ["/Users/test/Pogon/tasks/NW-12"],
    attachments: [],
    place: "local",
    mcp: {
      url: "http://127.0.0.1:4100/mcp/t1",
      secret: "run-secret",
      own: true,
    },
    env: { base: { PATH: "/usr/bin", OPENAI_API_KEY: "sk-test" } },
    ...overrides,
  };
}

type Answers = {
  readonly ask?: (ask: HarnessAsk) => ApproveAnswer;
  readonly question?: (
    questions: ReadonlyArray<AskedQuestion>,
  ) => ReadonlyArray<QuestionAnswer> | null;
};

function recorder(answers: Answers = {}) {
  const events: HarnessEvent[] = [];
  const asks: HarnessAsk[] = [];
  const questions: Array<ReadonlyArray<AskedQuestion>> = [];
  const sink: HarnessSink = {
    emit: (event) =>
      Effect.sync(() => {
        events.push(event);
      }),
    started: () => Effect.void,
    ask: (ask) =>
      Effect.sync(() => {
        asks.push(ask);
        return answers.ask?.(ask) ?? { allow: true };
      }),
    question: (asked) =>
      Effect.sync(() => {
        questions.push(asked);
        return answers.question?.(asked) ?? null;
      }),
  };
  return { sink, events, asks, questions };
}

const open = (
  harnessSpec: HarnessSpec,
  answers: Answers = {},
  models: ReadonlyArray<CodexModel> = [],
) =>
  Effect.gen(function* () {
    const server = yield* makeFakeAppServer();
    const record = recorder(answers);
    const running = yield* Effect.forkChild(
      runCodexTurns(
        codexRunSpec(harnessSpec, models),
        harnessSpec.place,
        record.sink,
        server.connect,
      ),
    );
    yield* server.reply(yield* server.next("initialize"), initResult);
    yield* server.next("initialized");
    const opened = yield* server.next(
      harnessSpec.resume ? "thread/resume" : "thread/start",
    );
    return { server, record, running, opened };
  });

const ready = (
  harnessSpec: HarnessSpec,
  answers: Answers = {},
  models: ReadonlyArray<CodexModel> = [],
) =>
  Effect.gen(function* () {
    const opened = yield* open(harnessSpec, answers, models);
    yield* opened.server.reply(opened.opened, threadResult());
    const begun = yield* begin(opened.server);
    return { ...opened, begun };
  });

const finish = (
  server: Effect.Success<ReturnType<typeof open>>["server"],
  id = turnId,
  status = "completed",
  extra: object = {},
) =>
  server.notify("turn/completed", {
    threadId: thread,
    turn: turn(id, status, extra),
  });

const begin = (server: Effect.Success<ReturnType<typeof open>>["server"]) =>
  Effect.gen(function* () {
    const begun = yield* server.next("turn/start");
    yield* server.reply(begun, { turn: turn(turnId, "inProgress") });
    yield* server.notify("turn/started", {
      threadId: thread,
      turn: turn(turnId, "inProgress"),
    });
    return begun;
  });

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);

const sol: CodexModel = {
  id: "gpt-6-sol",
  label: "GPT-6-Sol",
  efforts: [
    { id: "minimal", effort: null },
    { id: "low", effort: "low" },
    { id: "high", effort: "high" },
    { id: "ultra", effort: "ultracode" },
  ],
  defaultEffort: "low",
  isDefault: true,
};

const luna: CodexModel = {
  id: "gpt-6-luna",
  label: "GPT-6-Luna",
  efforts: [
    { id: "low", effort: "low" },
    { id: "medium", effort: "medium" },
    { id: "minimal", effort: null },
  ],
  defaultEffort: "minimal",
  isDefault: false,
};

describe("the Codex probe", () => {
  it("lists its models with only the efforts Pogon knows", () => {
    expect(codexHarnessModel(sol)).toEqual({
      id: "gpt-6-sol",
      label: "GPT-6-Sol",
      efforts: ["low", "high", "ultracode"],
      defaultEffort: "low",
      isDefault: true,
    });
    expect(codexHarnessModel(luna)).toEqual({
      id: "gpt-6-luna",
      label: "GPT-6-Luna",
      efforts: ["low", "medium"],
    });
    const probe: CodexProbe = {
      id: "codex",
      path: "/Applications/ChatGPT.app/Contents/Resources/codex",
      version: "0.155.0-alpha.9",
      signedIn: false,
      models: [sol],
    };
    expect(codexInfo(probe)).toEqual({
      id: "codex",
      version: "0.155.0-alpha.9",
      signedIn: false,
      models: [codexHarnessModel(sol)],
      features: [
        "steer",
        "commandApproval",
        "fileChangeApproval",
        "structuredQuestions",
        "planMode",
        "sessionResume",
        "sessionFork",
        "usage",
      ],
      path: "/Applications/ChatGPT.app/Contents/Resources/codex",
    });
  });

  it("keeps the binary it found and looks again only when it stops answering", async () => {
    const binary = { path: "/opt/codex/bin/codex", version: "0.155.0" };
    let finds = 0;
    let answers = true;
    const envs: Array<Readonly<Record<string, string | undefined>>> = [];
    const harness = makeCodexHarness({
      env: { PATH: "/usr/bin", OPENAI_API_KEY: "sk-test" },
      find: () =>
        Effect.sync(() => {
          finds += 1;
          return binary;
        }),
      version: () => Effect.succeed(answers ? "0.156.0" : null),
      probe: (found, env) =>
        Effect.sync(() => {
          envs.push(env);
          return {
            id: "codex",
            path: found.path,
            version: found.version,
            signedIn: true,
            models: [sol],
          };
        }),
    });
    const first = await run(harness.probe().pipe(Effect.provide(services)));
    expect(first).toMatchObject({ id: "codex", version: "0.155.0" });
    const second = await run(harness.probe().pipe(Effect.provide(services)));
    expect(second).toMatchObject({ version: "0.156.0", signedIn: true });
    expect(finds).toBe(1);
    answers = false;
    await run(harness.probe().pipe(Effect.provide(services)));
    expect(finds).toBe(2);
    expect(envs[0]).toMatchObject({ PATH: "/usr/bin" });
    expect(envs[0]?.OPENAI_API_KEY).toBeUndefined();
  });

  it("reports nothing when Codex isn't installed", async () => {
    const harness = makeCodexHarness({ find: () => Effect.succeed(null) });
    expect(
      await run(harness.probe().pipe(Effect.provide(services))),
    ).toBeNull();
  });
});

describe("a Codex run", () => {
  it("uses the ChatGPT login and the task's git and gh settings", () => {
    const env = codexEnv({
      env: {
        base: {
          PATH: "/usr/bin",
          OPENAI_API_KEY: "sk-test",
          CODEX_API_KEY: "sk-codex",
          GH_TOKEN: "ghp_test",
        },
        variables: { NORTHWIND_REGION: "eu" },
        githubConfig: "/tmp/pogon-gh",
      },
      attribution: {
        author: {
          name: "Andrew Ackerman",
          email: "1+aa@users.noreply.github.com",
        },
      },
      foreignCode: true,
    });
    expect(env).toMatchObject({
      PATH: "/usr/bin",
      NORTHWIND_REGION: "eu",
      GH_CONFIG_DIR: "/tmp/pogon-gh",
      GIT_AUTHOR_NAME: "Andrew Ackerman",
      GIT_CONFIG_COUNT: "2",
      GIT_CONFIG_KEY_0: "safe.bareRepository",
      GIT_CONFIG_VALUE_0: "explicit",
      GIT_CONFIG_KEY_1: "core.hooksPath",
      GIT_CONFIG_VALUE_1: "/dev/null",
    });
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.CODEX_API_KEY).toBeUndefined();
    expect(env.GH_TOKEN).toBeUndefined();
  });

  it("sends only this message's images, including a cloud follow-up's", () => {
    const dir = "/work/.pogon/tasks/t1/attachments";
    const brief = `Fix the totals\n\nAttached files:\n- ${dir}/ab-brief.png`;
    const followUp = `Now match this\n\nAttached files:\n- ${dir}/cd-shot.PNG\n- ${dir}/ef-spec.pdf\n- ${dir}/gh-photo.jpeg`;
    const prompt = followUpPrompt(followUp, []);
    expect(prompt).not.toContain(brief);
    const codex = codexRunSpec(
      spec({
        prompt,
        attachments: attachedFiles(prompt, dir),
        attachmentDir: dir,
      }),
    );
    expect(codex.images).toEqual([
      `${dir}/cd-shot.PNG`,
      `${dir}/gh-photo.jpeg`,
    ]);
    expect(codexImages({ attachmentDir: dir }, followUp)).toEqual([
      `${dir}/cd-shot.PNG`,
      `${dir}/gh-photo.jpeg`,
    ]);
    expect(codexImages({}, followUp)).toEqual([]);
  });

  it("hands Codex the shell commands run since its last turn", () => {
    const shell = shellContext([
      {
        id: "s1",
        command: "pnpm test sum",
        startedAt: 1,
        finishedAt: 2,
        output: "1 failed\n",
        exitCode: 1,
      },
    ]);
    const trees = [{ repo: "northwind/web", branch: "pogon/nw-12", path: cwd }];
    const resumed = followUpPrompt(
      "Fix the failing test",
      trees,
      shell,
      false,
      undefined,
      false,
      undefined,
      undefined,
      false,
      false,
      "codex",
    );
    const fresh = composePrompt(
      {
        _tag: "RunTask",
        taskId: "t1",
        identifier: "NW-12",
        title: "Fix the sum",
        brief: "NW-12: Fix the sum",
        repos: [{ repo: "northwind/web", branch: "pogon/nw-12" }],
        followUp: "Fix the failing test",
        harness: "codex",
        shell,
      },
      trees,
    );
    for (const prompt of [resumed, fresh]) {
      const codex = codexRunSpec(spec({ prompt }));
      expect(codex.prompt).toContain(
        '<shell_command exit_code="1">\n$ pnpm test sum',
      );
      expect(codex.prompt).toContain("1 failed");
    }
  });

  it("steers the running turn with the steer's images", () =>
    run(
      Effect.gen(function* () {
        const server = yield* makeFakeAppServer();
        const record = recorder();
        const handle = yield* Deferred.make<HarnessHandle>();
        const sink: HarnessSink = {
          ...record.sink,
          started: (given) =>
            Deferred.succeed(handle, given).pipe(Effect.asVoid),
        };
        const dir = "/Users/test/Pogon/tasks/NW-12/attachments";
        const running = yield* Effect.forkChild(
          runCodexTurns(
            codexRunSpec(spec()),
            "local",
            sink,
            server.connect,
            (text) => Effect.succeed(codexImages({ attachmentDir: dir }, text)),
          ),
        );
        yield* server.reply(yield* server.next("initialize"), initResult);
        yield* server.reply(yield* server.next("thread/start"), threadResult());
        yield* begin(server);
        const steer = (yield* Deferred.await(handle)).steer;
        const text = `Use this one\n\nAttached files:\n- ${dir}/ab-shot.png`;
        const sent = yield* Effect.forkChild(
          steer?.("s1", text) ?? Effect.succeed(false),
        );
        const steered = yield* server.next("turn/steer");
        expect(steered.params).toMatchObject({
          threadId: thread,
          expectedTurnId: turnId,
          input: [
            { type: "text", text, text_elements: [] },
            { type: "localImage", path: `${dir}/ab-shot.png` },
          ],
        });
        yield* server.reply(steered, { turnId });
        expect(yield* Fiber.join(sent)).toBe(true);
        expect(record.events).toContainEqual({
          kind: "steer",
          id: "s1",
          state: "read",
        });
        yield* finish(server);
        yield* Fiber.join(running);
      }),
    ));

  it("sends images, Pogon's servers, the other worktrees and a known effort", () => {
    const codex = codexRunSpec(
      spec({
        attachments: ["/tmp/a/shot.png", "/tmp/a/notes.pdf"],
        mode: "ask",
        effort: "ultracode",
        model: " gpt-6-luna ",
        resume: thread,
        fork: true,
        mcp: {
          url: "http://127.0.0.1:4100/mcp/t1",
          secret: "run-secret",
          own: true,
          workspace: { url: "https://app.pogon.build/mcp", token: "pgm_test" },
        },
        browser: {
          server: {
            type: "stdio",
            command: "npx",
            args: ["--yes", "chrome-devtools-mcp@1.13.0"],
            env: { npm_config_update_notifier: "false" },
          },
          pages: browserState(),
        },
      }),
      [sol, luna],
    );
    expect(codex).toMatchObject({
      images: ["/tmp/a/shot.png"],
      mode: "ask",
      model: "gpt-6-luna",
      effort: "medium",
      resume: thread,
      fork: true,
      writableRoots: ["/Users/test/Pogon/tasks/NW-12"],
      worktrees: [{ repo: "northwind/web", path: cwd }],
    });
    expect(codex.mcpServers).toEqual([
      {
        name: "pogon",
        url: "http://127.0.0.1:4100/mcp/t1",
        headers: { Authorization: "Bearer run-secret" },
        toolTimeoutSec: 86_400,
        approve: true,
      },
      {
        name: "browser",
        command: "npx",
        args: ["--yes", "chrome-devtools-mcp@1.13.0"],
        env: { npm_config_update_notifier: "false" },
        startupTimeoutSec: 60,
      },
      {
        name: "pogon_workspace",
        url: "https://app.pogon.build/mcp",
        headers: { Authorization: "Bearer pgm_test" },
        toolTimeoutSec: 120,
      },
    ]);
    expect(codexRunSpec(spec({ effort: "ultracode" }), [sol]).effort).toBe(
      "ultra",
    );
  });

  it("turns text, a command and a file change into thread events", () =>
    run(
      Effect.gen(function* () {
        const { server, record, running, opened, begun } = yield* ready(
          spec({ mode: "edits" }),
        );
        expect(opened.params).toMatchObject({
          cwd,
          approvalPolicy: "on-request",
          sandbox: "workspace-write",
        });
        expect(begun.params).toMatchObject({
          input: [
            {
              type: "text",
              text: "Fix the failing sum test",
              text_elements: [],
            },
          ],
          model: "gpt-6-sol",
        });
        yield* server.notify("item/started", note(command("inProgress")));
        yield* server.notify(
          "item/completed",
          note(
            command("completed", {
              aggregatedOutput: "12 passed\n",
              exitCode: 0,
            }),
            true,
          ),
        );
        yield* server.notify("item/started", note(fileChange("inProgress")));
        yield* server.request(0, "item/fileChange/requestApproval", {
          threadId: thread,
          turnId,
          itemId: "exec-2",
          reason: null,
          grantRoot: null,
        });
        expect(yield* server.response(0)).toEqual({
          id: 0,
          result: { decision: "accept" },
        });
        yield* server.notify(
          "item/completed",
          note(fileChange("completed"), true),
        );
        yield* server.notify("thread/tokenUsage/updated", {
          threadId: thread,
          turnId,
          tokenUsage: {
            total: breakdown(1_200, 400, 300),
            last: breakdown(1_200, 400, 300),
            modelContextWindow: 258_400,
          },
        });
        yield* server.notify(
          "item/completed",
          note(message("msg_1", "Fixed the sum helper."), true),
        );
        yield* finish(server);
        const outcome = yield* Fiber.join(running);
        expect(outcome).toEqual({
          ok: true,
          summary: "Fixed the sum helper.",
          usage: { input: 800, output: 300, cacheRead: 400, cacheWrite: 0 },
        });
        expect(record.asks).toEqual([]);
        expect(record.events).toEqual([
          { kind: "session", id: thread },
          {
            kind: "tool",
            line: { tool: "Bash", target: "bun run test", id: "exec-1" },
            edits: false,
          },
          {
            kind: "toolResult",
            result: { id: "exec-1", output: "12 passed", exit: 0, done: true },
          },
          {
            kind: "tool",
            line: {
              tool: "Edit",
              target: "src/math.ts",
              added: 1,
              removed: 1,
              patch: expect.any(String),
              id: "exec-2",
            },
            edits: true,
          },
          { kind: "toolResult", result: { id: "exec-2", done: true } },
          { kind: "text", text: "Fixed the sum helper." },
        ]);
      }),
    ));

  it("asks the person through the sink and answers Codex with the decision", () =>
    run(
      Effect.gen(function* () {
        const { server, record, running } = yield* ready(
          spec({ mode: "ask" }),
          {
            ask: (ask) =>
              ask.detail === "rm -rf dist"
                ? { allow: false, message: "Rebuild dist instead." }
                : { allow: true },
            question: () => [{ selected: [1] }],
          },
        );
        yield* server.request(0, "item/commandExecution/requestApproval", {
          kind: "command",
          threadId: thread,
          turnId,
          itemId: "exec-3",
          reason: "May I install the dependencies?",
          command: "/bin/zsh -lc 'bun install'",
          cwd,
          commandActions: [{ type: "unknown", command: "bun install" }],
        });
        expect(yield* server.response(0)).toEqual({
          id: 0,
          result: { decision: "accept" },
        });
        yield* server.request(1, "item/commandExecution/requestApproval", {
          kind: "command",
          threadId: thread,
          turnId,
          itemId: "exec-4",
          reason: null,
          command: "/bin/zsh -lc 'rm -rf dist'",
          cwd,
          commandActions: [{ type: "unknown", command: "rm -rf dist" }],
        });
        expect(yield* server.response(1)).toEqual({
          id: 1,
          result: { decision: "decline" },
        });
        const steer = yield* server.next("turn/steer");
        expect(steer.params).toMatchObject({
          input: [{ type: "text", text: "Rebuild dist instead." }],
          expectedTurnId: turnId,
        });
        yield* server.reply(steer, { turnId });
        yield* server.request(2, "item/tool/requestUserInput", {
          threadId: thread,
          turnId,
          itemId: "call_1",
          questions: [
            {
              id: "export_format",
              header: "Format",
              question: "Which format should the export use?",
              isOther: false,
              isSecret: false,
              options: [
                { label: "CSV", description: "Opens in spreadsheets." },
                { label: "JSON", description: "Keeps nested fields." },
              ],
            },
          ],
        });
        expect(yield* server.response(2)).toEqual({
          id: 2,
          result: { answers: { export_format: { answers: ["JSON"] } } },
        });
        yield* server.notify(
          "item/completed",
          note(message("msg_2", "Exported as JSON."), true),
        );
        yield* finish(server);
        expect(yield* Fiber.join(running)).toMatchObject({
          ok: true,
          summary: "Exported as JSON.",
        });
        expect(record.asks).toEqual([
          {
            tool: "Bash",
            detail: "bun install",
            description: "May I install the dependencies?",
          },
          { tool: "Bash", detail: "rm -rf dist" },
        ]);
        expect(record.questions).toEqual([
          [
            {
              header: "Format",
              question: "Which format should the export use?",
              options: [
                { label: "CSV", description: "Opens in spreadsheets." },
                { label: "JSON", description: "Keeps nested fields." },
              ],
              multiSelect: false,
            },
          ],
        ]);
      }),
    ));

  it("withdraws the card when Codex drops an approval it asked for", () =>
    run(
      Effect.gen(function* () {
        const server = yield* makeFakeAppServer();
        const record = recorder();
        let withdrawn = false;
        const asked = yield* Deferred.make<void>();
        const sink: HarnessSink = {
          ...record.sink,
          ask: () =>
            Deferred.succeed(asked, undefined).pipe(
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() =>
                Effect.sync(() => {
                  withdrawn = true;
                }),
              ),
            ),
        };
        const running = yield* Effect.forkChild(
          runCodexTurns(codexRunSpec(spec()), "local", sink, server.connect),
        );
        yield* server.reply(yield* server.next("initialize"), initResult);
        yield* server.reply(yield* server.next("thread/start"), threadResult());
        yield* begin(server);
        yield* server.request(5, "item/commandExecution/requestApproval", {
          kind: "command",
          threadId: thread,
          turnId,
          itemId: "exec-5",
          reason: null,
          command: "/bin/zsh -lc 'git fetch'",
          cwd,
        });
        yield* Deferred.await(asked);
        yield* server.notify("serverRequest/resolved", {
          threadId: thread,
          requestId: 5,
        });
        expect(yield* server.response(5)).toEqual({
          id: 5,
          result: { decision: "decline" },
        });
        yield* finish(server, turnId, "interrupted");
        expect(yield* Fiber.join(running)).toEqual({
          ok: false,
          summary: "Codex stopped the turn.",
        });
        expect(withdrawn).toBe(true);
      }),
    ));

  it("shows a proposed plan for approval like ExitPlanMode, then builds it", () =>
    run(
      Effect.gen(function* () {
        const { server, record, running, begun } = yield* ready(
          spec({ mode: "plan" }),
        );
        expect(begun.params).toMatchObject({
          sandboxPolicy: { type: "readOnly" },
          collaborationMode: { mode: "plan" },
        });
        const planId = `${turnId}-plan`;
        yield* server.notify(
          "item/started",
          note({ type: "plan", id: planId, text: "" }),
        );
        yield* server.notify(
          "item/completed",
          note(
            {
              type: "plan",
              id: planId,
              text: "# Fix the sum\n\n1. Change add.\n2. Add a test.",
            },
            true,
          ),
        );
        yield* finish(server);
        const build = yield* server.next("turn/start");
        expect(build.params).toMatchObject({
          input: [{ type: "text", text: planApproved }],
          sandboxPolicy: { type: "workspaceWrite" },
          approvalPolicy: "on-request",
          collaborationMode: { mode: "default" },
        });
        yield* server.reply(build, { turn: turn(nextTurn, "inProgress") });
        yield* server.notify("turn/started", {
          threadId: thread,
          turn: turn(nextTurn, "inProgress"),
        });
        yield* server.notify("item/completed", {
          ...note(message("msg_3", "Changed add and added a test."), true),
          turnId: nextTurn,
        });
        yield* finish(server, nextTurn);
        expect(yield* Fiber.join(running)).toMatchObject({
          ok: true,
          summary: "Changed add and added a test.",
        });
        expect(record.asks).toEqual([
          {
            tool: "ExitPlanMode",
            detail: "# Fix the sum\n\n1. Change add.\n2. Add a test.",
          },
        ]);
        expect(record.events).toContainEqual({
          kind: "tool",
          line: { tool: "ExitPlanMode", target: "Fix the sum", id: planId },
          edits: false,
        });
        expect(record.events).toContainEqual({
          kind: "toolResult",
          result: { id: planId, done: true },
        });
      }),
    ));

  it("ends the run when the plan isn't approved", () =>
    run(
      Effect.gen(function* () {
        const { server, record, running } = yield* ready(
          spec({ mode: "plan" }),
          { ask: () => ({ allow: false, message: "Shown in Pogon." }) },
        );
        yield* server.notify(
          "item/completed",
          note({ type: "plan", id: "plan-1", text: "1. Change add." }, true),
        );
        yield* server.notify(
          "item/completed",
          note(message("msg_4", "Here is the plan."), true),
        );
        yield* finish(server);
        expect(yield* Fiber.join(running)).toMatchObject({
          ok: true,
          summary: "Here is the plan.",
        });
        expect(
          server.sent.filter((sent) => sent.method === "turn/start"),
        ).toHaveLength(1);
        expect(record.events).toContainEqual({
          kind: "toolResult",
          result: { id: "plan-1", done: true, failed: true },
        });
      }),
    ));

  it("fails with the usage limit like a Claude limit, and asks to sign in when signed out", () =>
    run(
      Effect.gen(function* () {
        const limit = {
          message:
            "You've hit your usage limit. Upgrade to Pro, or try again in 2 days 3 hours.",
          codexErrorInfo: "usageLimitExceeded",
          additionalDetails: null,
        };
        const limited = yield* ready(spec());
        yield* finish(limited.server, turnId, "failed", { error: limit });
        expect(yield* Fiber.join(limited.running)).toEqual({
          ok: false,
          summary: limit.message,
        });
        const signedOut = yield* ready(spec());
        yield* finish(signedOut.server, turnId, "failed", {
          error: {
            message: "Your access token could not be refreshed.",
            codexErrorInfo: "unauthorized",
            additionalDetails: null,
          },
        });
        expect(yield* Fiber.join(signedOut.running)).toEqual({
          ok: false,
          summary: codexSignInHints.local,
          signedOut: true,
        });
      }),
    ));

  it("starts a fresh thread when the one to resume is gone", () =>
    run(
      Effect.gen(function* () {
        const servers = [
          yield* makeFakeAppServer(),
          yield* makeFakeAppServer(),
        ];
        const [gone, fresh] = servers;
        if (!gone || !fresh) return;
        let connects = 0;
        const harness = makeCodexHarness({
          find: () =>
            Effect.succeed({
              path: "/opt/codex/bin/codex",
              version: "0.155.0",
            }),
          connect: () => {
            const server = servers[connects];
            connects += 1;
            if (!server) throw new Error("No more fake app-servers.");
            return server.connect;
          },
        });
        const task: RunTask = {
          _tag: "RunTask",
          taskId: "t1",
          identifier: "NW-12",
          title: "Fix the sum",
          brief: "Fix the failing sum test",
          repos: [],
          harness: "codex",
          resume: thread,
          followUp: "Also cover negatives",
        };
        const record = recorder();
        const prompts: string[] = [];
        const running = yield* Effect.forkChild(
          freshOnMissing(task, (sent) => {
            const prompt = sent.resume ? "follow-up" : "fresh";
            prompts.push(prompt);
            return harness.run(
              runSpec(sent, {
                prompt,
                cwd,
                worktrees: [],
                addDirs: [],
                attachments: [],
                place: "local",
                mcpUrl: "http://127.0.0.1:4100/mcp/t1",
                mcpSecret: "run-secret",
                hookUrl: "http://127.0.0.1:4100/hook/t1",
                ownMcp: true,
                foreignCode: false,
                env: { base: { PATH: "/usr/bin" } },
              }),
              record.sink,
            );
          }).pipe(Effect.provide(services)),
        );
        yield* gone.reply(yield* gone.next("initialize"), initResult);
        const resume = yield* gone.next("thread/resume");
        expect(resume.params).toMatchObject({ threadId: thread });
        yield* gone.fail(
          resume,
          -32600,
          `no rollout found for thread id ${thread}`,
        );
        yield* fresh.reply(yield* fresh.next("initialize"), initResult);
        yield* fresh.reply(yield* fresh.next("thread/start"), threadResult());
        yield* begin(fresh);
        yield* fresh.notify(
          "item/completed",
          note(message("msg_5", "Covered negatives."), true),
        );
        yield* finish(fresh);
        expect(yield* Fiber.join(running)).toMatchObject({
          ok: true,
          summary: "Covered negatives.",
        });
        expect(prompts).toEqual(["follow-up", "fresh"]);
        expect(connects).toBe(2);
      }),
    ));
});

describe("Codex prompts", () => {
  const task: RunTask = {
    _tag: "RunTask",
    taskId: "t1",
    identifier: "NW-12",
    title: "Fix the sum",
    brief: "Fix the failing sum test",
    repos: [],
  };

  it("names MCP tools the same way as Claude Code", () => {
    expect(toolNames.codex("pogon", "plan")).toBe("mcp__pogon__plan");
    expect(toolNames.codex("pogon_workspace", "pogon_task_create")).toBe(
      toolNames.claude("pogon_workspace", "pogon_task_create"),
    );
  });

  it("keeps the plan with Codex's own plan tool", () => {
    const claude = composePrompt(
      task,
      [],
      false,
      false,
      undefined,
      "/tmp/t1",
      true,
    );
    expect(claude).toContain(
      "Share a short plan with the mcp__pogon__plan tool before you start",
    );
    expect(claude).toContain("MCP tools are deferred");
    const codex = composePrompt(
      { ...task, harness: "codex" },
      [],
      false,
      false,
      undefined,
      "/tmp/t1",
      true,
    );
    expect(codex).toContain(
      "Share a short plan with your update_plan tool before you start",
    );
    expect(codex).toContain("don't also call mcp__pogon__plan");
    expect(codex).not.toContain("MCP tools are deferred");
    expect(codex).not.toContain("Claude");
    const followUp = followUpPrompt(
      "Also cover negatives",
      [],
      undefined,
      false,
      undefined,
      false,
      undefined,
      "/tmp/t1",
      false,
      false,
      "codex",
    );
    expect(followUp).toContain(
      "Keep the plan updated with your update_plan tool.",
    );
  });
});
