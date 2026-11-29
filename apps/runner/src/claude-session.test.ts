import { Effect, Fiber, Stream } from "effect";
import { describe, expect, it } from "vite-plus/test";
import {
  addUsage,
  advance,
  backgroundedRow,
  backgroundOf,
  claudeContent,
  controlLine,
  exitOf,
  steerLine,
  steerOutcome,
  freshLifecycle,
  freshTracker,
  type Lifecycle,
  type LifecycleInput,
  type LifecycleStep,
  makeSession,
  movedOf,
  markServer,
  mentionedPorts,
  insideFolders,
  onlyServers,
  outputPorts,
  serverCommand,
  asWatcher,
  watchTitle,
  outputTail,
  refusalLine,
  rowDone,
  sessionEvent,
  taskOutputOf,
  track,
  userLine,
} from "./claude-session";
import { budgetLimit, type InlineFile, noBudgetUsed } from "./attachments";

const line = (value: unknown) => JSON.stringify(value);

const tool = "toolu_01SC3bWKckYZEvmsYjw6FMGQ";
const agentTool = "toolu_01PC1ifiAwWy34pTc98jxcs9";

const cli = {
  init: line({
    type: "system",
    subtype: "init",
    cwd: "/work/.pogon/tasks/t1/web",
    session_id: "s1",
    tools: ["Bash", "Agent"],
  }),
  started: line({
    type: "system",
    subtype: "task_started",
    task_id: "b0bo159qa",
    run_id: "0mwnhfn5a-66bd32c2",
    tool_use_id: tool,
    description: "Run ten-tick loop with two-second sleeps",
    is_backgrounded: false,
    task_type: "local_bash",
    uuid: "u1",
    session_id: "s1",
  }),
  live: line({
    type: "system",
    subtype: "background_tasks_changed",
    tasks: [
      {
        task_id: "b0bo159qa",
        run_id: "0mwnhfn5a-66bd32c2",
        task_type: "local_bash",
        description: "Run ten-tick loop with two-second sleeps",
      },
    ],
    uuid: "u2",
    session_id: "s1",
  }),
  moved: line({
    type: "system",
    subtype: "task_updated",
    task_id: "b0bo159qa",
    run_id: "0mwnhfn5a-66bd32c2",
    patch: { is_backgrounded: true },
    uuid: "u3",
    session_id: "s1",
  }),
  completed: line({
    type: "system",
    subtype: "task_updated",
    task_id: "b0bo159qa",
    run_id: "0mwnhfn5a-66bd32c2",
    patch: { status: "completed", end_time: 1795088667315 },
    uuid: "u4",
    session_id: "s1",
  }),
  notified: line({
    type: "system",
    subtype: "task_notification",
    task_id: "b0bo159qa",
    run_id: "0mwnhfn5a-66bd32c2",
    tool_use_id: tool,
    status: "completed",
    output_file: "/tmp/claude/tasks/b0bo159qa.output",
    summary:
      'Background command "Run ten-tick loop with two-second sleeps" completed (exit code 0)',
    uuid: "u5",
    session_id: "s1",
  }),
  empty: line({
    type: "system",
    subtype: "background_tasks_changed",
    tasks: [],
    uuid: "u6",
    session_id: "s1",
  }),
  killed: line({
    type: "system",
    subtype: "task_updated",
    task_id: "b0bo159qa",
    run_id: "0mwnhfn5a-66bd32c2",
    patch: { status: "killed", end_time: 1795088903145 },
    uuid: "u7",
    session_id: "s1",
  }),
  stopped: line({
    type: "system",
    subtype: "task_notification",
    task_id: "b0bo159qa",
    tool_use_id: tool,
    status: "stopped",
    output_file: "/tmp/claude/tasks/b0bo159qa.output",
    summary: "Run ten-tick loop with two-second sleeps",
  }),
  agentStarted: line({
    type: "system",
    subtype: "task_started",
    task_id: "a02ed6ad388a8d894",
    run_id: "0mwnhnezp-77876173",
    tool_use_id: agentTool,
    description: "Tick loop",
    subagent_type: "general-purpose",
    is_backgrounded: false,
    spawn_depth: 1,
    task_type: "local_agent",
    prompt: "Run the Bash command and report the last line.",
  }),
  agentProgress: line({
    type: "system",
    subtype: "task_progress",
    task_id: "a02ed6ad388a8d894",
    tool_use_id: agentTool,
    description: "Running Run the 8-tick loop with 2-second sleeps",
    usage: { total_tokens: 20481, tool_uses: 1, duration_ms: 2243 },
    last_tool_name: "Bash",
  }),
  nested: line({
    type: "system",
    subtype: "task_started",
    task_id: "bpfppq9pr",
    owned_by_subagent: true,
    tool_use_id: "toolu_01ALQmmsjHAPx1vQnRzRihFj",
    description: "Run the 8-tick loop with 2-second sleeps",
    is_backgrounded: false,
    parent_task_id: "a02ed6ad388a8d894",
    task_type: "local_bash",
  }),
  claudeBackground: line({
    type: "system",
    subtype: "task_started",
    task_id: "b8ei7eqqw",
    tool_use_id: "toolu_01Rg9TakwAPkCxxQ3EbQz7HX",
    description: "Run sleep 25 then echo done in background",
    is_backgrounded: true,
    task_type: "local_bash",
  }),
  reply: line({
    type: "control_response",
    response: {
      subtype: "success",
      request_id: "r1",
      response: { backgrounded: true },
    },
  }),
  refused: line({
    type: "control_response",
    response: {
      subtype: "error",
      request_id: "r2",
      error:
        "get_task_output: no shell or Monitor task with that task_id in this session",
    },
  }),
  asked: line({
    type: "control_request",
    request_id: "c1",
    request: { subtype: "can_use_tool", tool_name: "Bash" },
  }),
  assistant: line({
    type: "assistant",
    message: { content: [{ type: "text", text: "WAITING" }] },
  }),
};

function events(...raws: string[]) {
  return raws.map((raw) => {
    const event = sessionEvent(raw);
    if (!event) throw new Error(`${raw} is not a session line`);
    return event;
  });
}

function replay(
  inputs: ReadonlyArray<LifecycleInput | { kind: "wait"; ms: number }>,
  start: Lifecycle = freshLifecycle,
) {
  let state = start;
  let at = 1_000;
  const steps: Array<LifecycleStep & { at: number }> = [];
  for (const input of inputs) {
    if (input.kind === "wait") {
      at += input.ms;
      continue;
    }
    at += 10;
    const next = advance(state, input, at);
    state = next.state;
    steps.push(...next.steps.map((step) => ({ ...step, at })));
  }
  return { state, steps };
}

const kinds = (steps: ReadonlyArray<LifecycleStep>) =>
  steps.map((step) =>
    step.kind === "idle"
      ? `idle:${step.idle}`
      : step.kind === "ended"
        ? `ended:${step.work.status}`
        : step.kind,
  );

describe("stdin framing", () => {
  it("sends the prompt as one stream-json user message per line", () => {
    const sent = userLine('Fix "the build"\nthen push');
    expect(sent.endsWith("\n")).toBe(true);
    expect(sent.slice(0, -1)).not.toContain("\n");
    expect(JSON.parse(sent)).toEqual({
      type: "user",
      message: { role: "user", content: 'Fix "the build"\nthen push' },
      parent_tool_use_id: null,
      session_id: "",
    });
  });

  it("frames control requests with their request id", () => {
    expect(
      JSON.parse(
        controlLine("r1", { subtype: "background_tasks", tool_use_id: tool }),
      ),
    ).toEqual({
      type: "control_request",
      request_id: "r1",
      request: { subtype: "background_tasks", tool_use_id: tool },
    });
    expect(JSON.parse(controlLine("r2", { subtype: "interrupt" }))).toEqual({
      type: "control_request",
      request_id: "r2",
      request: { subtype: "interrupt" },
    });
  });

  it("refuses a request from Claude Code so it never waits on Pogon", () => {
    expect(JSON.parse(refusalLine("c1"))).toEqual({
      type: "control_response",
      response: {
        subtype: "error",
        request_id: "c1",
        error: "Pogon doesn't answer this request.",
      },
    });
  });
});

describe("sessionEvent", () => {
  it("reads the task lines Claude Code writes", () => {
    expect(events(cli.started, cli.moved, cli.completed, cli.notified)).toEqual(
      [
        {
          kind: "started",
          id: "b0bo159qa",
          toolUseId: tool,
          title: "Run ten-tick loop with two-second sleeps",
          type: "command",
          backgrounded: false,
          nested: false,
        },
        { kind: "updated", id: "b0bo159qa", backgrounded: true },
        { kind: "updated", id: "b0bo159qa", status: "completed" },
        {
          kind: "notified",
          id: "b0bo159qa",
          status: "completed",
          summary:
            'Background command "Run ten-tick loop with two-second sleeps" completed (exit code 0)',
        },
      ],
    );
  });

  it("marks a subagent's own commands as nested", () => {
    expect(sessionEvent(cli.nested)).toMatchObject({
      kind: "started",
      nested: true,
    });
    expect(sessionEvent(cli.agentStarted)).toMatchObject({
      kind: "started",
      type: "agent",
      title: "Tick loop",
      nested: false,
    });
  });

  it("keeps only work that counts as activity in the live set", () => {
    const ambient = line({
      type: "system",
      subtype: "background_tasks_changed",
      tasks: [
        { task_id: "b1", task_type: "local_bash" },
        { task_id: "m1", task_type: "monitor", ambient: true },
      ],
    });
    expect(sessionEvent(ambient)).toEqual({ kind: "live", ids: ["b1"] });
    expect(sessionEvent(cli.empty)).toEqual({ kind: "live", ids: [] });
  });

  it("matches control replies by request id", () => {
    expect(sessionEvent(cli.reply)).toEqual({
      kind: "reply",
      requestId: "r1",
      reply: { ok: true, response: { backgrounded: true } },
    });
    expect(sessionEvent(cli.refused)).toEqual({
      kind: "reply",
      requestId: "r2",
      reply: {
        ok: false,
        error:
          "get_task_output: no shell or Monitor task with that task_id in this session",
      },
    });
    expect(sessionEvent(cli.asked)).toEqual({
      kind: "asked",
      requestId: "c1",
    });
  });

  it("leaves Claude's messages to the stream parser", () => {
    expect(sessionEvent(cli.assistant)).toBeNull();
    expect(sessionEvent("not json")).toBeNull();
    expect(sessionEvent(cli.init)).toEqual({ kind: "turn" });
  });
});

describe("track", () => {
  const at = 5_000;
  const run = (...raws: string[]) =>
    events(...raws).reduce(
      (tracker, event, index) => track(tracker, event, at + index),
      freshTracker,
    );

  it("offers a long command while it runs in the foreground", () => {
    const tracker = run(cli.started);
    expect(backgroundOf(tracker)).toEqual([
      {
        id: "b0bo159qa",
        toolUseId: tool,
        kind: "command",
        title: "Run ten-tick loop with two-second sleeps",
        status: "foreground",
        startedAt: at,
      },
    ]);
    expect(backgroundedRow(tracker, tool)).toBeUndefined();
  });

  it("forgets a command that finished in the foreground", () => {
    const foreground = line({
      type: "system",
      subtype: "task_notification",
      task_id: "b0bo159qa",
      tool_use_id: tool,
      status: "completed",
      output_file: "",
      summary: "Run ten-tick loop with two-second sleeps",
    });
    expect(backgroundOf(run(cli.started, foreground))).toEqual([]);
  });

  it("forgets the offer once the row's own result is in", () => {
    const tracker = run(cli.started);
    expect(backgroundOf(rowDone(tracker, tool))).toEqual([]);
    const moved = run(cli.started, cli.moved);
    expect(rowDone(moved, tool)).toBe(moved);
  });

  it("follows a command into the background and to its end", () => {
    const moved = run(cli.started, cli.live, cli.moved);
    expect(backgroundOf(moved)[0]).toMatchObject({
      status: "running",
      movedAt: at + 2,
    });
    expect(backgroundedRow(moved, tool)?.id).toBe("b0bo159qa");
    expect(moved.live).toEqual(["b0bo159qa"]);
    const ended = run(
      cli.started,
      cli.live,
      cli.moved,
      cli.completed,
      cli.notified,
      cli.empty,
    );
    expect(backgroundOf(ended)[0]).toMatchObject({
      status: "done",
      finishedAt: at + 3,
    });
    expect(backgroundOf(ended)[0]?.exit).toBeUndefined();
    expect(ended.live).toEqual([]);
  });

  it("records a failed command's exit code", () => {
    const failed = line({
      type: "system",
      subtype: "task_notification",
      task_id: "b0bo159qa",
      tool_use_id: tool,
      status: "failed",
      summary: 'Background command "npm test" failed with exit code 1',
    });
    expect(backgroundOf(run(cli.started, cli.moved, failed))[0]).toMatchObject({
      status: "failed",
      exit: 1,
    });
  });

  it("marks stopped work stopped", () => {
    expect(
      backgroundOf(run(cli.started, cli.moved, cli.killed, cli.stopped))[0]
        ?.status,
    ).toBe("stopped");
  });

  it("keeps a background subagent's latest activity and its report", () => {
    const report = line({
      type: "system",
      subtype: "task_notification",
      task_id: "a02ed6ad388a8d894",
      tool_use_id: agentTool,
      status: "completed",
      summary: "The last line was:\n\nend",
    });
    const tracker = run(
      cli.agentStarted,
      line({
        type: "system",
        subtype: "task_updated",
        task_id: "a02ed6ad388a8d894",
        patch: { is_backgrounded: true },
      }),
      cli.agentProgress,
      cli.nested,
    );
    expect(backgroundOf(tracker)).toEqual([
      expect.objectContaining({
        kind: "agent",
        status: "running",
        activity: "Running Run the 8-tick loop with 2-second sleeps",
      }),
    ]);
    const done = track(tracker, sessionEvent(report)!, at + 10);
    expect(backgroundOf(done)[0]).toMatchObject({
      status: "done",
      summary: "The last line was: end",
    });
  });

  it("counts work Claude started in the background as Claude's", () => {
    expect(backgroundOf(run(cli.claudeBackground))[0]).toMatchObject({
      status: "running",
      byClaude: true,
    });
  });
});

describe("advance", () => {
  it("closes Claude's input as soon as a turn ends with nothing in the background", () => {
    const { steps, state } = replay([...events(cli.init), { kind: "result" }]);
    expect(kinds(steps)).toEqual(["close"]);
    expect(state.closed).toBe(true);
  });

  it("keeps the run open while backgrounded work runs, then closes after Claude's next turn", () => {
    const { steps } = replay([
      ...events(cli.init, cli.started, cli.live, cli.moved),
      { kind: "result" },
      { kind: "tick" },
      { kind: "wait", ms: 10_000 },
      { kind: "tick" },
      ...events(cli.completed, cli.notified, cli.empty),
      ...events(cli.init),
      { kind: "tick" },
      { kind: "wait", ms: 5_000 },
      { kind: "tick" },
      { kind: "result" },
    ]);
    expect(kinds(steps)).toEqual([
      "idle:true",
      "ended:done",
      "idle:false",
      "close",
    ]);
  });

  it("closes after a grace period when stopped work brings no new turn", () => {
    const { steps } = replay([
      ...events(cli.init, cli.started, cli.live, cli.moved),
      { kind: "result" },
      ...events(cli.killed, cli.stopped, cli.empty),
      { kind: "tick" },
      { kind: "wait", ms: 1_000 },
      { kind: "tick" },
      { kind: "wait", ms: 3_000 },
      { kind: "tick" },
    ]);
    expect(kinds(steps)).toEqual([
      "idle:true",
      "ended:stopped",
      "idle:false",
      "close",
    ]);
  });

  it("waits for the next turn when work ends while Claude is still working", () => {
    const { steps } = replay([
      ...events(cli.init, cli.started, cli.live, cli.moved),
      ...events(cli.completed, cli.notified, cli.empty),
      { kind: "wait", ms: 10_000 },
      { kind: "tick" },
      { kind: "result" },
    ]);
    expect(kinds(steps)).toEqual(["ended:done", "close"]);
  });

  it("stays open while queued turns follow the result", () => {
    const { steps } = replay([
      ...events(cli.init),
      { kind: "result", queued: 1 },
      ...events(cli.init),
      { kind: "result" },
    ]);
    expect(kinds(steps)).toEqual(["close"]);
  });
});

describe("control replies", () => {
  it("reads whether a tool went to the background", () => {
    expect(movedOf({ ok: true, response: { backgrounded: true } }, tool)).toBe(
      true,
    );
    expect(movedOf({ ok: true, response: { backgrounded: false } }, tool)).toBe(
      false,
    );
    expect(movedOf({ ok: true, response: {} }, undefined)).toBe(true);
    expect(movedOf({ ok: false, error: "nope" }, undefined)).toBe(false);
  });

  it("reads a task's output and trims it to a short tail", () => {
    expect(
      taskOutputOf({
        ok: true,
        response: {
          output: "tick 1\ntick 2\n",
          total_bytes: 14,
          truncated: false,
        },
      }),
    ).toBe("tick 1\ntick 2\n");
    expect(taskOutputOf({ ok: false, error: "no task" })).toBeNull();
    const long = Array.from({ length: 30 }, (_, at) => `line ${at}`).join("\n");
    const tail = outputTail(`${long}\n\u001b[32mgreen\u001b[0m\n`);
    expect(tail.startsWith("…\nline 11\n")).toBe(true);
    expect(tail.endsWith("green")).toBe(true);
    expect(outputTail("short\n")).toBe("short");
    expect(outputTail("tick 1\ntick 2\n\n[exited with code 0]\n")).toBe(
      "tick 1\ntick 2",
    );
  });

  it("reads the exit code from the notification", () => {
    expect(exitOf('Background command "x" completed (exit code 0)')).toBe(0);
    expect(exitOf("failed with exit code 2")).toBe(2);
    expect(exitOf("Tick loop")).toBeUndefined();
  });

  it("adds up the usage of every turn in the run", () => {
    expect(
      addUsage(
        { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
        { input: 10, output: 20, cacheRead: 30, cacheWrite: 40 },
      ),
    ).toEqual({ input: 11, output: 22, cacheRead: 33, cacheWrite: 44 });
    expect(addUsage(undefined, undefined)).toBeUndefined();
  });
});

describe("makeSession", () => {
  const decoder = new TextDecoder();

  it("writes lines in order and ends the input when closed", async () => {
    const written = await Effect.gen(function* () {
      const session = yield* makeSession();
      yield* session.write(userLine("hi"));
      yield* session.send({ subtype: "interrupt" });
      yield* session.close;
      yield* session.write(userLine("too late"));
      return yield* Stream.runCollect(session.stdin);
    }).pipe(Effect.runPromise);
    const lines = written
      .map((chunk) => decoder.decode(chunk))
      .join("")
      .trim()
      .split("\n")
      .map((raw) => JSON.parse(raw) as { type: string });
    expect(lines.map((entry) => entry.type)).toEqual([
      "user",
      "control_request",
    ]);
  });

  it("answers each request with the reply that carries its id", async () => {
    const replies = await Effect.gen(function* () {
      const session = yield* makeSession();
      const sent: Array<{ request_id: string; request: { subtype: string } }> =
        [];
      const reader = yield* Stream.runForEach(session.stdin, (chunk) =>
        Effect.sync(() => {
          for (const raw of decoder.decode(chunk).trim().split("\n")) {
            sent.push(JSON.parse(raw));
          }
        }),
      ).pipe(Effect.forkChild);
      const first = yield* session
        .request({ subtype: "background_tasks", tool_use_id: tool })
        .pipe(Effect.forkChild);
      const second = yield* session
        .request({ subtype: "get_task_output", task_id: "b1" })
        .pipe(Effect.forkChild);
      while (sent.length < 2) yield* Effect.sleep("5 millis");
      const [move, output] = sent;
      yield* session.answer(output!.request_id, {
        ok: true,
        response: { output: "tick" },
      });
      yield* session.answer("unknown", { ok: true, response: {} });
      yield* session.answer(move!.request_id, {
        ok: true,
        response: { backgrounded: true },
      });
      const result = [yield* Fiber.join(first), yield* Fiber.join(second)];
      yield* session.close;
      yield* Fiber.join(reader);
      return { result, subtypes: sent.map((entry) => entry.request.subtype) };
    }).pipe(Effect.runPromise);
    expect(replies.subtypes).toEqual(["background_tasks", "get_task_output"]);
    expect(replies.result).toEqual([
      { ok: true, response: { backgrounded: true } },
      { ok: true, response: { output: "tick" } },
    ]);
  });

  it("gives up on a request Claude Code never answers", async () => {
    const reply = await Effect.gen(function* () {
      const session = yield* makeSession();
      return yield* session.request({ subtype: "interrupt" }, "20 millis");
    }).pipe(Effect.runPromise);
    expect(reply).toEqual({
      ok: false,
      error: "Claude Code didn't answer in time.",
    });
  });

  it("refuses requests once Claude's input is closed", async () => {
    const reply = await Effect.gen(function* () {
      const session = yield* makeSession();
      yield* session.close;
      return {
        reply: yield* session.request({ subtype: "stop_task", task_id: "b1" }),
        open: session.isOpen(),
      };
    }).pipe(Effect.runPromise);
    expect(reply).toEqual({
      reply: { ok: false, error: "Claude Code's input is closed." },
      open: false,
    });
  });
});

describe("watchers", () => {
  it("titles a Monitor as watching what it watches", () => {
    expect(watchTitle("Deploy logs for errors")).toBe(
      "Watching deploy logs for errors",
    );
    expect(watchTitle("dev-data catch-up invocations")).toBe(
      "Watching dev-data catch-up invocations",
    );
    expect(watchTitle("CI status on main")).toBe("Watching CI status on main");
  });

  it("renames only tasks a Monitor call started", () => {
    const started = {
      kind: "started" as const,
      id: "b1",
      toolUseId: "toolu_watch",
      title: "Ping output",
      type: "command" as const,
      backgrounded: true,
      nested: false,
    };
    const watchers = new Set(["toolu_watch"]);
    expect(asWatcher(started, watchers)).toEqual({
      ...started,
      title: "Watching ping output",
    });
    expect(
      asWatcher({ ...started, toolUseId: "toolu_bash" }, watchers),
    ).toEqual({
      ...started,
      toolUseId: "toolu_bash",
    });
  });
});

describe("dev servers", () => {
  it("replays the command from the server's own folder", () => {
    expect(serverCommand("cd apps/portal && pnpm next dev -p 3010")).toBe(
      "pnpm next dev -p 3010",
    );
    expect(
      serverCommand('cd "apps/my portal" && cd web && PORT=3010 pnpm dev'),
    ).toBe("PORT=3010 pnpm dev");
    expect(serverCommand("pnpm --filter portal dev")).toBe(
      "pnpm --filter portal dev",
    );
  });

  it("reads the ports a server prints", () => {
    expect(
      outputPorts("  ▲ Next.js 16\n  - Local:   http://localhost:3010\n"),
    ).toEqual([3010]);
    expect(
      outputPorts("VITE ready\n  ➜  Local:   http://127.0.0.1:5173/\n"),
    ).toEqual([5173]);
    expect(outputPorts("Tests 15 passed")).toEqual([]);
  });

  it("reads ports a command or its title names", () => {
    expect(mentionedPorts("Start portal-api on port 3003 against dev")).toEqual(
      [3003],
    );
    expect(mentionedPorts("pnpm next dev -p 3010")).toEqual([3010]);
    expect(mentionedPorts("vite --port=5180 --host")).toEqual([5180]);
    expect(mentionedPorts("PORT=4000 node server.js")).toEqual([4000]);
    expect(mentionedPorts("curl -s http://localhost:3003/health")).toEqual([
      3003,
    ]);
    expect(mentionedPorts("pnpm test --run")).toEqual([]);
  });

  it("only counts servers running inside the task", () => {
    const roots = [
      "/Users/dev/Pogon/tasks/PGN-1-ab",
      "/Users/dev/Pogon/tasks/PGN-1-ab/api",
    ];
    expect(
      insideFolders("/Users/dev/Pogon/tasks/PGN-1-ab/api/apps/portal", roots),
    ).toBe(true);
    expect(insideFolders("/Users/dev/Pogon/tasks/PGN-1-abc", roots)).toBe(
      false,
    );
    expect(insideFolders("/Users/dev/projects/portal", roots)).toBe(false);
  });

  it("hides servers from the background list and lets the run end", () => {
    const tracker = {
      ...freshTracker,
      busy: false,
      live: ["b1"],
      work: [
        {
          id: "b1",
          toolUseId: "toolu_1",
          kind: "command" as const,
          title: "Start next dev on 3010",
          status: "running" as const,
          startedAt: 1,
        },
      ],
    };
    expect(onlyServers(tracker)).toBe(false);
    expect(backgroundOf(tracker)).toHaveLength(1);
    const served = markServer(tracker, "b1");
    expect(onlyServers(served)).toBe(true);
    expect(backgroundOf(served)).toEqual([]);
    expect(onlyServers({ ...served, busy: true })).toBe(false);
    expect(onlyServers({ ...served, live: ["b1", "b2"] })).toBe(false);
  });
});

describe("leftover notifications", () => {
  it("keeps the input open until the prompt's own turn ends", () => {
    const started = advance(freshLifecycle, { kind: "turn" }, 1).state;
    const notice = advance(started, { kind: "result", notice: true }, 2);
    expect(notice.steps).toEqual([]);
    expect(notice.state.closed).toBe(false);
    const quiet = advance(notice.state, { kind: "tick" }, 10_000);
    expect(quiet.steps).toEqual([]);
    const prompt = advance(quiet.state, { kind: "turn" }, 10_001).state;
    const done = advance(prompt, { kind: "result" }, 10_002);
    expect(done.steps).toEqual([{ kind: "close" }]);
  });
});

describe("steering", () => {
  it("writes a steer Claude reads at its next step", () => {
    expect(
      JSON.parse(
        steerLine("0f8e6b9c-1b2a-4c3d-8e9f-0a1b2c3d4e5f", "use staging"),
      ),
    ).toEqual({
      type: "user",
      message: { role: "user", content: "use staging" },
      parent_tool_use_id: null,
      session_id: "",
      priority: "next",
      uuid: "0f8e6b9c-1b2a-4c3d-8e9f-0a1b2c3d4e5f",
    });
  });

  it("reads Claude's command lifecycle for a steer", () => {
    expect(
      sessionEvent(
        JSON.stringify({
          type: "command_lifecycle",
          command_uuid: "a",
          state: "started",
        }),
      ),
    ).toEqual({ kind: "lifecycle", id: "a", state: "started" });
    expect(
      sessionEvent(
        JSON.stringify({
          type: "command_lifecycle",
          uuid: "b",
          state: "cancelled",
        }),
      ),
    ).toEqual({ kind: "lifecycle", id: "b", state: "cancelled" });
    expect(steerOutcome("started")).toBe("read");
    expect(steerOutcome("cancelled")).toBe("dropped");
    expect(steerOutcome("queued")).toBeNull();
    expect(steerOutcome("completed")).toBeNull();
  });
});

function png(width: number, height: number) {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

function gif(width: number, height: number) {
  const bytes = new Uint8Array(20);
  bytes.set(new TextEncoder().encode("GIF89a"));
  const view = new DataView(bytes.buffer);
  view.setUint16(6, width, true);
  view.setUint16(8, height, true);
  return bytes;
}

function pdf(pages: number) {
  const kids = Array.from({ length: pages }, (_, index) => `${index + 3} 0 R`);
  return new TextEncoder().encode(
    [
      "%PDF-1.4",
      "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
      `2 0 obj << /Type /Pages /Kids [${kids.join(" ")}] /Count ${pages} >> endobj`,
      ...kids.map(
        (_, index) =>
          `${index + 3} 0 obj << /Type /Page /Parent 2 0 R >> endobj`,
      ),
      "trailer << /Root 1 0 R >>",
      "%%EOF",
      "",
    ].join("\n"),
  );
}

const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

const dir = "/Users/dev/Pogon/tasks/NW-12/attachments";
const prompt = `Match this screen\n\nAttached files:\n- ${dir}/ab-shot.png\n- ${dir}/cd-spec.pdf\n- ${dir}/ef-notes.txt\n- ${dir}/gh-logo.gif`;

const files = (): InlineFile[] => [
  { path: `${dir}/ab-shot.png`, kind: "image", bytes: png(1280, 800) },
  { path: `${dir}/cd-spec.pdf`, kind: "pdf", bytes: pdf(2) },
  { path: `${dir}/gh-logo.gif`, kind: "image", bytes: gif(64, 64) },
];

describe("attachments for Claude", () => {
  it("sends images and PDFs as blocks in attachment order, then the text", () => {
    const shot = png(1280, 800);
    const spec = pdf(2);
    const logo = gif(64, 64);
    const built = claudeContent(prompt, files(), noBudgetUsed);
    expect(built.content).toEqual([
      {
        type: "image",
        source: { type: "base64", media_type: "image/png", data: base64(shot) },
      },
      {
        type: "document",
        source: {
          type: "base64",
          media_type: "application/pdf",
          data: base64(spec),
        },
      },
      {
        type: "image",
        source: { type: "base64", media_type: "image/gif", data: base64(logo) },
      },
      { type: "text", text: prompt },
    ]);
    expect(built.used).toEqual({
      pages: 2,
      images: 2,
      bytes:
        4 * Math.ceil(shot.length / 3) +
        128 +
        4 * Math.ceil(spec.length / 3) +
        128 +
        4 * Math.ceil(logo.length / 3) +
        128,
    });
  });

  it("frames the blocks as one stream-json user message", () => {
    const { content } = claudeContent(prompt, files(), noBudgetUsed);
    const sent = userLine(content);
    expect(sent.slice(0, -1)).not.toContain("\n");
    expect(JSON.parse(sent)).toEqual({
      type: "user",
      message: { role: "user", content },
      parent_tool_use_id: null,
      session_id: "",
    });
    expect(JSON.parse(steerLine("s1", content))).toMatchObject({
      message: { role: "user", content },
      priority: "next",
      uuid: "s1",
    });
  });

  it("puts a slash command in the last text block, after the request and files", () => {
    const command = "/invoice-audit INV-42";
    const built = claudeContent(
      "Repos for this task",
      files(),
      noBudgetUsed,
      command,
    );
    const blocks = built.content as ReadonlyArray<{
      type: string;
      text?: string;
    }>;
    expect(blocks[0]).toEqual({ type: "text", text: "Repos for this task" });
    expect(blocks.map((block) => block.type)).toEqual([
      "text",
      "image",
      "document",
      "image",
      "text",
    ]);
    expect(blocks.at(-1)).toEqual({ type: "text", text: command });
    expect(claudeContent("", [], noBudgetUsed, "/compact")).toEqual({
      content: "/compact",
      used: noBudgetUsed,
    });
    expect(claudeContent("Do the task", [], noBudgetUsed, command)).toEqual({
      content: [
        { type: "text", text: "Do the task" },
        { type: "text", text: command },
      ],
      used: noBudgetUsed,
    });
  });

  it("keeps the plain text when nothing can go inline", () => {
    expect(claudeContent("Fix the build", [], noBudgetUsed)).toEqual({
      content: "Fix the build",
      used: noBudgetUsed,
    });
    const wide = [
      {
        path: `${dir}/ab-wide.png`,
        kind: "image" as const,
        bytes: png(4000, 300),
      },
      {
        path: `${dir}/cd-fake.png`,
        kind: "image" as const,
        bytes: new TextEncoder().encode(
          "<svg xmlns='http://www.w3.org/2000/svg'/>",
        ),
      },
      {
        path: `${dir}/ef-scan.pdf`,
        kind: "pdf" as const,
        bytes: new TextEncoder().encode("%PDF-1.7 /ObjStm"),
      },
    ];
    expect(claudeContent(prompt, wide, noBudgetUsed)).toEqual({
      content: prompt,
      used: noBudgetUsed,
    });
  });

  it("keeps PDFs path-only once the task's page budget is spent", () => {
    const used = { ...noBudgetUsed, pages: budgetLimit.pages - 1 };
    const built = claudeContent(prompt, files(), used);
    expect(
      (built.content as ReadonlyArray<{ type: string }>).map(
        (block) => block.type,
      ),
    ).toEqual(["image", "image", "text"]);
    expect(built.used.pages).toBe(budgetLimit.pages - 1);
  });

  it("puts images first in line for the byte budget", () => {
    const shot = png(1280, 800);
    const used = {
      ...noBudgetUsed,
      bytes: budgetLimit.bytes - (4 * Math.ceil(shot.length / 3) + 128),
    };
    const built = claudeContent(prompt, files(), used);
    expect(
      (built.content as ReadonlyArray<{ type: string }>).map(
        (block) => block.type,
      ),
    ).toEqual(["image", "text"]);
    expect(built.used.bytes).toBe(budgetLimit.bytes);
  });

  it("stops inlining images after the task's image allowance", () => {
    const used = { ...noBudgetUsed, images: budgetLimit.images };
    const built = claudeContent(prompt, files(), used);
    expect(
      (built.content as ReadonlyArray<{ type: string }>).map(
        (block) => block.type,
      ),
    ).toEqual(["document", "text"]);
  });
});

describe("compaction", () => {
  it("reads when Claude starts and finishes compacting", () => {
    expect(
      sessionEvent(
        line({ type: "system", subtype: "status", status: "compacting" }),
      ),
    ).toEqual({ kind: "compacting" });
    expect(
      sessionEvent(
        line({
          type: "system",
          subtype: "compact_boundary",
          compact_metadata: { trigger: "auto", pre_tokens: 180_000 },
        }),
      ),
    ).toEqual({ kind: "compacted", full: true });
    expect(
      sessionEvent(
        line({
          type: "system",
          subtype: "compact_boundary",
          compact_metadata: {
            trigger: "manual",
            pre_tokens: 90_000,
            preserved_segment: {
              head_uuid: "a",
              anchor_uuid: "b",
              tail_uuid: "c",
            },
          },
        }),
      ),
    ).toEqual({ kind: "compacted", full: false });
    expect(
      sessionEvent(
        line({
          type: "system",
          subtype: "status",
          status: null,
          compact_result: "failed",
        }),
      ),
    ).toEqual({ kind: "compacted", full: false });
    expect(
      sessionEvent(
        line({ type: "system", subtype: "status", status: "requesting" }),
      ),
    ).toBeNull();
    expect(
      sessionEvent(
        line({
          type: "conversation_reset",
          new_conversation_id: "n",
          uuid: "u",
        }),
      ),
    ).toEqual({ kind: "reset" });
  });
});
