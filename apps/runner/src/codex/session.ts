import {
  type PermissionMode,
  type QuestionAnswer,
  saferMode,
} from "@pogon/protocol";
import { Deferred, Effect, Option, Schema, type Scope } from "effect";
import type { ChildProcessSpawner } from "effect/process";
import pkg from "../../package.json" with { type: "json" };
import { mcpSecretHeaders } from "../mcp";
import {
  type AskAnswer,
  askEverything,
  type AutoApprove,
  routeRequest,
} from "./approvals";
import {
  type CodexEvent,
  type CodexFinished,
  type CodexWorktree,
  clip,
  makeCodexStream,
  pogonServer,
} from "./events";
import {
  appServer,
  CodexRpcError,
  type Connect,
  initialize,
  type Rpc,
  type RpcAnswer,
  type RpcHandlers,
  type RpcServerRequest,
} from "./rpc";

export type CodexSandboxMode =
  | "read-only"
  | "workspace-write"
  | "danger-full-access";

export type CodexApprovalPolicy =
  | "untrusted"
  | "on-request"
  | "never"
  | {
      readonly granular: {
        readonly sandbox_approval: boolean;
        readonly rules: boolean;
        readonly skill_approval: boolean;
        readonly request_permissions: boolean;
        readonly mcp_elicitations: boolean;
      };
    };

export type CodexSandboxPolicy =
  | { readonly type: "dangerFullAccess" }
  | { readonly type: "readOnly"; readonly networkAccess: boolean }
  | {
      readonly type: "workspaceWrite";
      readonly writableRoots: ReadonlyArray<string>;
      readonly networkAccess: boolean;
    };

export type CodexPolicy = {
  readonly mode: PermissionMode;
  readonly approvalPolicy: CodexApprovalPolicy;
  readonly sandbox: CodexSandboxMode;
  readonly sandboxPolicy: CodexSandboxPolicy;
  readonly network: boolean;
  readonly collaboration: "plan" | "default";
  readonly auto: AutoApprove;
  readonly reviewer?: "auto_review";
};

const fullAccess: CodexApprovalPolicy = {
  granular: {
    sandbox_approval: false,
    rules: false,
    skill_approval: false,
    request_permissions: false,
    mcp_elicitations: true,
  },
};

export function codexPolicy(
  requested: PermissionMode,
  options: {
    readonly safer?: boolean;
    readonly writableRoots?: ReadonlyArray<string>;
  } = {},
): CodexPolicy {
  const safer = options.safer === true;
  const mode = saferMode(requested, safer ? "untrusted" : "trusted");
  const network = !safer;
  const workspace: CodexSandboxPolicy = {
    type: "workspaceWrite",
    writableRoots: [...(options.writableRoots ?? [])],
    networkAccess: network,
  };
  switch (mode) {
    case "plan":
      return {
        mode,
        approvalPolicy: "never",
        sandbox: "read-only",
        sandboxPolicy: { type: "readOnly", networkAccess: network },
        network,
        collaboration: "plan",
        auto: askEverything,
      };
    case "ask":
      return {
        mode,
        approvalPolicy: "untrusted",
        sandbox: "workspace-write",
        sandboxPolicy: workspace,
        network,
        collaboration: "default",
        auto: askEverything,
      };
    case "review":
      return {
        mode,
        approvalPolicy: "on-request",
        sandbox: "workspace-write",
        sandboxPolicy: workspace,
        network,
        collaboration: "default",
        auto: { ...askEverything, fileChanges: true },
        reviewer: "auto_review",
      };
    case "edits":
      return {
        mode,
        approvalPolicy: safer ? "untrusted" : "on-request",
        sandbox: "workspace-write",
        sandboxPolicy: workspace,
        network,
        collaboration: "default",
        auto: { ...askEverything, fileChanges: true },
      };
    case "auto":
      return {
        mode,
        approvalPolicy: fullAccess,
        sandbox: "danger-full-access",
        sandboxPolicy: { type: "dangerFullAccess" },
        network: true,
        collaboration: "default",
        auto: {
          commands: true,
          fileChanges: true,
          permissions: true,
          elicitations: true,
        },
      };
  }
}

export type CodexMcpServer =
  | {
      readonly name: string;
      readonly url: string;
      readonly headers?: Readonly<Record<string, string>>;
      readonly toolTimeoutSec?: number;
      readonly approve?: boolean;
    }
  | {
      readonly name: string;
      readonly command: string;
      readonly args: ReadonlyArray<string>;
      readonly env: Readonly<Record<string, string>>;
      readonly startupTimeoutSec?: number;
      readonly toolTimeoutSec?: number;
      readonly approve?: boolean;
    };

export const pogonToolTimeoutSec = 86_400;

export function pogonMcpServer(url: string, secret: string): CodexMcpServer {
  return {
    name: pogonServer,
    url,
    headers: mcpSecretHeaders(secret),
    toolTimeoutSec: pogonToolTimeoutSec,
    approve: true,
  };
}

const serverName = /^[\w-]{1,64}$/;

export function mcpConfig(servers: ReadonlyArray<CodexMcpServer>) {
  return Object.fromEntries(
    servers
      .filter((server) => serverName.test(server.name))
      .map((server) => {
        const shared = {
          ...(server.toolTimeoutSec
            ? { tool_timeout_sec: server.toolTimeoutSec }
            : {}),
          ...((server.approve ?? server.name === pogonServer)
            ? { default_tools_approval_mode: "approve" }
            : {}),
        };
        const entry =
          "url" in server
            ? {
                url: server.url,
                ...(server.headers
                  ? { http_headers: { ...server.headers } }
                  : {}),
                ...shared,
              }
            : {
                command: server.command,
                args: [...server.args],
                env: { ...server.env },
                ...(server.startupTimeoutSec
                  ? { startup_timeout_sec: server.startupTimeoutSec }
                  : {}),
                ...shared,
              };
        return [`mcp_servers.${server.name}`, entry] as const;
      }),
  );
}

export const instructionFallbacks = ["CLAUDE.md"];

export function threadConfig(
  policy: CodexPolicy,
  options: {
    readonly mcpServers?: ReadonlyArray<CodexMcpServer>;
    readonly writableRoots?: ReadonlyArray<string>;
    readonly config?: Readonly<Record<string, unknown>>;
  } = {},
): Record<string, unknown> {
  return {
    project_doc_fallback_filenames: instructionFallbacks,
    "features.default_mode_request_user_input": true,
    "tools.update_plan.enabled": true,
    mcp_optional_startup_grace_ms: 10_000,
    ...(policy.sandbox === "workspace-write"
      ? {
          "sandbox_workspace_write.network_access": policy.network,
          "sandbox_workspace_write.writable_roots": [
            ...(options.writableRoots ?? []),
          ],
        }
      : {}),
    ...mcpConfig(options.mcpServers ?? []),
    ...options.config,
  };
}

export type CodexInput = {
  readonly text: string;
  readonly images?: ReadonlyArray<string>;
};

export function userInput(input: CodexInput) {
  return [
    ...(input.text
      ? [{ type: "text", text: input.text, text_elements: [] }]
      : []),
    ...(input.images ?? []).map((path) => ({ type: "localImage", path })),
  ];
}

export type CodexRunSpec = {
  readonly prompt: string;
  readonly cwd: string;
  readonly images?: ReadonlyArray<string>;
  readonly mode?: PermissionMode;
  readonly safer?: boolean;
  readonly model?: string;
  readonly effort?: string;
  readonly resume?: string;
  readonly fork?: boolean;
  readonly developerInstructions?: string;
  readonly mcpServers?: ReadonlyArray<CodexMcpServer>;
  readonly writableRoots?: ReadonlyArray<string>;
  readonly worktrees?: ReadonlyArray<CodexWorktree>;
  readonly hiddenServers?: ReadonlyArray<string>;
  readonly config?: Readonly<Record<string, unknown>>;
  readonly clientVersion?: string;
};

export type CodexSink = (event: CodexEvent) => Effect.Effect<void>;

export type CodexSession = {
  readonly threadId: string;
  readonly model: string | undefined;
  readonly policy: CodexPolicy;
  readonly send: (input: CodexInput) => Effect.Effect<void, CodexRpcError>;
  readonly setMode: (mode: PermissionMode) => void;
  readonly interrupt: Effect.Effect<void>;
  readonly answerAsk: (id: string, answer: AskAnswer) => Effect.Effect<boolean>;
  readonly answerQuestion: (
    id: string,
    answers: ReadonlyArray<QuestionAnswer> | null,
  ) => Effect.Effect<boolean>;
  readonly idle: Effect.Effect<CodexFinished | null>;
  readonly stop: Effect.Effect<void>;
  readonly busy: () => boolean;
};

const ThreadResponse = Schema.Struct({
  thread: Schema.Struct({ id: Schema.String }),
  model: Schema.optional(Schema.NullOr(Schema.String)),
});
const TurnResponse = Schema.Struct({
  turn: Schema.Struct({ id: Schema.String }),
});
const SteerResponse = Schema.Struct({ turnId: Schema.String });
const Resolved = Schema.Struct({
  requestId: Schema.Union([Schema.String, Schema.Number]),
});
const decodeResolved = Schema.decodeUnknownOption(Resolved);

const missingThread =
  /no rollout found|thread not found|unknown thread|not found for thread/i;

export function isMissingThread(error: CodexRpcError) {
  return missingThread.test(error.message);
}

type Waiting =
  | {
      readonly kind: "ask";
      readonly rpcId: RpcServerRequest["id"];
      readonly turnId: string | null;
      readonly answer: Deferred.Deferred<AskAnswer>;
    }
  | {
      readonly kind: "question";
      readonly rpcId: RpcServerRequest["id"];
      readonly turnId: string | null;
      readonly answer: Deferred.Deferred<ReadonlyArray<QuestionAnswer> | null>;
    };

function exitSummary(stderr: string) {
  const line = stderr
    .split("\n")
    .map((row) => row.trim())
    .filter(Boolean)
    .at(-1);
  return line
    ? `Codex exited before the turn finished: ${clip(line, 500)}`
    : "Codex exited before the turn finished.";
}

export const startCodexSession = <R>(
  spec: CodexRunSpec,
  sink: CodexSink,
  connect: Connect<R>,
) =>
  Effect.gen(function* () {
    const scope = yield* Effect.scope;
    const policyFor = (mode: PermissionMode) =>
      codexPolicy(mode, {
        safer: spec.safer,
        writableRoots: spec.writableRoots,
      });
    let policy = policyFor(spec.mode ?? "edits");
    let switched = false;
    const worktrees = spec.worktrees ?? [];
    const stream = makeCodexStream({
      worktrees,
      hiddenServers: spec.hiddenServers ?? [pogonServer],
    });
    const pending = new Map<string, Waiting>();
    const waiters = new Set<Deferred.Deferred<void>>();
    const finishedTurns = new Set<string>();
    let threadId = "";
    let model = spec.model;
    let active: string | null = null;
    let starting: Deferred.Deferred<void> | null = null;
    let stopped = false;
    let last: CodexFinished | null = null;
    const ready = Deferred.makeUnsafe<Rpc>();
    const withRpc = <A, E>(use: (rpc: Rpc) => Effect.Effect<A, E>) =>
      Deferred.await(ready).pipe(Effect.flatMap(use));

    const wake = Effect.suspend(() => {
      const all = [...waiters];
      waiters.clear();
      return Effect.forEach(
        all,
        (waiter) => Deferred.succeed(waiter, undefined),
        {
          discard: true,
        },
      );
    });

    const idle: Effect.Effect<CodexFinished | null> = Effect.suspend(() => {
      if (active === null && starting === null) return Effect.succeed(last);
      const waiter = Deferred.makeUnsafe<void>();
      waiters.add(waiter);
      return Deferred.await(waiter).pipe(Effect.andThen(idle));
    });

    const settle = (keep: (entry: Waiting) => boolean) =>
      Effect.suspend(() => {
        const dropped = [...pending.entries()].filter(
          ([, entry]) => !keep(entry),
        );
        for (const [id] of dropped) pending.delete(id);
        return Effect.forEach(
          dropped,
          ([id, entry]) =>
            (entry.kind === "ask"
              ? Deferred.succeed(entry.answer, { allow: false })
              : Deferred.succeed(entry.answer, null)
            ).pipe(Effect.andThen(sink({ kind: "settled", id }))),
          { discard: true },
        );
      });

    const onEvent = (event: CodexEvent) =>
      Effect.gen(function* () {
        if (event.kind === "turn") {
          if (!finishedTurns.has(event.turnId)) active = event.turnId;
        }
        if (event.kind === "finished") {
          finishedTurns.add(event.turnId);
          yield* settle(
            (entry) => entry.turnId !== null && entry.turnId !== event.turnId,
          );
          active = null;
          last = event;
        }
        yield* sink(event);
        if (event.kind === "finished") yield* wake;
      });

    const startTurn = (input: CodexInput) =>
      Effect.suspend(() => {
        const gate = Deferred.makeUnsafe<void>();
        starting = gate;
        return withRpc((rpc) =>
          rpc.call(
            "turn/start",
            {
              threadId,
              input: userInput(input),
              cwd: spec.cwd,
              approvalPolicy: policy.approvalPolicy,
              approvalsReviewer: policy.reviewer ?? "user",
              sandboxPolicy: policy.sandboxPolicy,
              ...(model ? { model } : {}),
              ...(spec.effort ? { effort: spec.effort } : {}),
              summary: "auto",
              ...(model &&
              (policy.collaboration === "plan" || spec.resume || switched)
                ? {
                    collaborationMode: {
                      mode: policy.collaboration,
                      settings: {
                        model,
                        ...(spec.effort
                          ? { reasoning_effort: spec.effort }
                          : {}),
                      },
                    },
                  }
                : {}),
            },
            TurnResponse,
          ),
        ).pipe(
          Effect.tap((response) =>
            Effect.sync(() => {
              if (active === null && !finishedTurns.has(response.turn.id)) {
                active = response.turn.id;
              }
            }),
          ),
          Effect.ensuring(
            Effect.suspend(() => {
              starting = null;
              return Deferred.succeed(gate, undefined).pipe(
                Effect.andThen(active === null ? wake : Effect.void),
              );
            }),
          ),
          Effect.asVoid,
        );
      });

    const steer = (input: CodexInput, turnId: string) =>
      withRpc((rpc) =>
        rpc.call(
          "turn/steer",
          { threadId, input: userInput(input), expectedTurnId: turnId },
          SteerResponse,
        ),
      ).pipe(
        Effect.asVoid,
        Effect.catch((error) =>
          active === null ? startTurn(input) : Effect.fail(error),
        ),
      );

    const send = (input: CodexInput): Effect.Effect<void, CodexRpcError> =>
      Effect.suspend(() => {
        if (stopped) {
          return Effect.fail(
            new CodexRpcError({
              method: "turn/start",
              message: "The Codex session was stopped.",
            }),
          );
        }
        if (starting) {
          return Deferred.await(starting).pipe(Effect.andThen(send(input)));
        }
        return active ? steer(input, active) : startTurn(input);
      });

    const note = (text: string) =>
      Effect.suspend(() =>
        active ? steer({ text }, active).pipe(Effect.ignore) : Effect.void,
      );

    const answer = (request: RpcServerRequest): Effect.Effect<RpcAnswer> =>
      Effect.gen(function* () {
        const route = routeRequest(request, {
          auto: policy.auto,
          worktrees,
          files: stream.files,
        });
        switch (route.kind) {
          case "reply":
            return { result: route.result };
          case "error":
            return { error: { code: route.code, message: route.message } };
          case "ask": {
            const id = pending.has(route.ask.id)
              ? `${route.ask.id}-${request.id}`
              : route.ask.id;
            const decided = Deferred.makeUnsafe<AskAnswer>();
            pending.set(id, {
              kind: "ask",
              rpcId: request.id,
              turnId: route.turnId,
              answer: decided,
            });
            yield* sink({ kind: "ask", ask: { ...route.ask, id } });
            const reply = route.reply(yield* Deferred.await(decided));
            pending.delete(id);
            return {
              result: reply.result,
              ...(reply.note ? { after: note(reply.note) } : {}),
            };
          }
          case "question": {
            const id = pending.has(route.question.id)
              ? `${route.question.id}-${request.id}`
              : route.question.id;
            const decided =
              Deferred.makeUnsafe<ReadonlyArray<QuestionAnswer> | null>();
            pending.set(id, {
              kind: "question",
              rpcId: request.id,
              turnId: route.turnId,
              answer: decided,
            });
            yield* sink({
              kind: "question",
              question: { ...route.question, id },
            });
            const reply = route.reply(yield* Deferred.await(decided));
            pending.delete(id);
            return { result: reply.result };
          }
        }
      });

    const resolved = (params: unknown) =>
      Option.match(decodeResolved(params), {
        onNone: () => Effect.void,
        onSome: ({ requestId }) => settle((entry) => entry.rpcId !== requestId),
      });

    const handlers: RpcHandlers = {
      notification: (message) =>
        message.method === "serverRequest/resolved"
          ? resolved(message.params)
          : Effect.forEach(stream.read(message, Date.now()), onEvent, {
              discard: true,
            }),
      request: answer,
    };

    const opened = yield* connect(handlers);
    yield* Deferred.succeed(ready, opened.rpc);

    yield* opened.ended.pipe(
      Effect.andThen(
        Effect.suspend(() => {
          const running = active;
          const events = running
            ? stream.end(
                stopped ? "stopped" : "failed",
                stopped ? "" : exitSummary(opened.stderr()),
                running,
              )
            : [];
          return Effect.forEach(events, onEvent, { discard: true }).pipe(
            Effect.andThen(settle(() => false)),
            Effect.andThen(
              Effect.sync(() => {
                active = null;
              }),
            ),
            Effect.andThen(wake),
          );
        }),
      ),
      Effect.forkIn(scope),
    );

    yield* initialize(opened.rpc, spec.clientVersion ?? pkg.version);

    const thread = {
      cwd: spec.cwd,
      ...(spec.model ? { model: spec.model } : {}),
      approvalPolicy: policy.approvalPolicy,
      approvalsReviewer: policy.reviewer ?? "user",
      sandbox: policy.sandbox,
      config: threadConfig(policy, {
        mcpServers: spec.mcpServers,
        writableRoots: spec.writableRoots,
        config: spec.config,
      }),
      ...(spec.developerInstructions
        ? { developerInstructions: spec.developerInstructions }
        : {}),
    };
    const response = spec.resume
      ? yield* opened.rpc.call(
          spec.fork ? "thread/fork" : "thread/resume",
          { ...thread, threadId: spec.resume, excludeTurns: true },
          ThreadResponse,
        )
      : yield* opened.rpc.call("thread/start", thread, ThreadResponse);
    threadId = response.thread.id;
    model = response.model ?? model;
    stream.setThread(threadId);
    yield* sink({
      kind: "session",
      sessionId: threadId,
      ...(model ? { model } : {}),
    });
    yield* startTurn({ text: spec.prompt, images: spec.images });

    const interrupt: Effect.Effect<void> = Effect.suspend(() =>
      starting
        ? Deferred.await(starting).pipe(Effect.andThen(interrupt))
        : active
          ? opened.rpc
              .request("turn/interrupt", { threadId, turnId: active })
              .pipe(Effect.ignore)
          : Effect.void,
    );

    const stop = Effect.suspend(() => {
      if (stopped) return Effect.void;
      stopped = true;
      return interrupt.pipe(
        Effect.andThen(idle.pipe(Effect.timeoutOption("5 seconds"))),
        Effect.andThen(settle(() => false)),
        Effect.andThen(opened.rpc.close),
      );
    });

    const session: CodexSession = {
      threadId,
      model,
      get policy() {
        return policy;
      },
      send,
      setMode: (mode) => {
        if (mode === policy.mode) return;
        policy = policyFor(mode);
        switched = true;
      },
      interrupt,
      answerAsk: (id, value) =>
        Effect.suspend(() => {
          const entry = pending.get(id);
          return entry?.kind === "ask"
            ? Deferred.succeed(entry.answer, value)
            : Effect.succeed(false);
        }),
      answerQuestion: (id, answers) =>
        Effect.suspend(() => {
          const entry = pending.get(id);
          return entry?.kind === "question"
            ? Deferred.succeed(entry.answer, answers)
            : Effect.succeed(false);
        }),
      idle,
      stop,
      busy: () => active !== null || starting !== null,
    };
    return session;
  });

export type CodexProcess = {
  readonly binary: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly args?: ReadonlyArray<string>;
};

export const runCodex = (
  spec: CodexRunSpec & CodexProcess,
  sink: CodexSink,
): Effect.Effect<
  CodexSession,
  CodexRpcError,
  ChildProcessSpawner.ChildProcessSpawner | Scope.Scope
> =>
  startCodexSession(
    spec,
    sink,
    appServer({
      path: spec.binary,
      cwd: spec.cwd,
      env: { ...process.env, ...spec.env },
      ...(spec.args ? { args: spec.args } : {}),
    }),
  );
