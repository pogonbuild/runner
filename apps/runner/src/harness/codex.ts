import {
  type AgentCommand,
  browserServer,
  capabilityList,
  type Effort,
  type HarnessCapabilities,
  type HarnessInfo,
  type HarnessModel,
  isAgentImage,
  mcpServerName,
  mergeCommands,
  type PermissionMode,
  type TokenUsage,
} from "@pogon/protocol";
import { Deferred, Effect, Fiber, FileSystem, type Scope } from "effect";
import { attachedFiles } from "../attachments";
import {
  authorEnv,
  gitGuards,
  githubEnv,
  workspaceTimeoutMs,
} from "../claude-args";
import { type CodexBinary, codexVersion, findCodex } from "../codex/binary";
import {
  type CodexAsk,
  type CodexEvent,
  type CodexFinished,
  clip,
} from "../codex/events";
import { type CodexModel, codexEffort, pogonEffort } from "../codex/models";
import { codexHome, codexPrompts } from "../codex/prompts";
import { commandList, noCommands } from "../commands";
import { type CodexProbe, probeCodex } from "../codex/probe";
import { appServer, type CodexRpcError, type Connect } from "../codex/rpc";
import {
  type CodexMcpServer,
  type CodexRunSpec,
  type CodexSession,
  isMissingThread,
  pogonMcpServer,
  startCodexSession,
} from "../codex/session";
import { TaskError } from "../git";
import { harnessOff, launchArgs, settingBinary, settingHome } from "./settings";
import { latestVersion, updaterFor } from "./updates";
import type {
  Harness,
  HarnessServices,
  HarnessSink,
  HarnessSpec,
  HarnessOutcome,
} from "./harness";
import { houseRulesPrompt } from "../house-rules";

export const codexCapabilities: HarnessCapabilities = {
  steer: true,
  queue: false,
  backgroundWork: false,
  commandApproval: true,
  fileChangeApproval: true,
  structuredQuestions: true,
  planMode: true,
  sessionResume: true,
  sessionFork: true,
  budget: false,
  usage: true,
  cost: false,
};

export const codexSignInHints = {
  machine:
    "Codex isn't signed in on your cloud machine. Sign in to Codex again, then retry.",
  local:
    "Codex is not signed in on this computer. Run codex login in a terminal to sign in, then retry.",
} satisfies Record<HarnessSpec["place"], string>;

export const codexMissing = {
  machine:
    "Your cloud machine doesn't have Codex yet. Run this task on your Mac.",
  local:
    "Pogon couldn't find Codex on this computer. Install the Codex CLI or the ChatGPT app, sign in, then retry.",
} satisfies Record<HarnessSpec["place"], string>;

export const codexInstructions = `You are working on a Pogon task. The person follows your messages, plan, commands and file changes in Pogon and answers your approvals and questions there, not in a terminal. Keep your plan current with your plan tool. Pogon's own tools are its MCP tools, named mcp__pogon__<tool>.

${houseRulesPrompt}`;

export const planApproved =
  "The person approved this plan in Pogon. Implement it now, and keep your plan current as you go.";

export const planTool = "ExitPlanMode";

export const afterPlanMode: PermissionMode = "edits";

export function codexEnv(
  spec: Pick<HarnessSpec, "env" | "attribution" | "safer" | "foreignCode">,
): Record<string, string | undefined> {
  const merged = { ...spec.env.base, ...spec.env.variables };
  return {
    ...merged,
    ...gitGuards(merged, {
      safer: spec.safer === true,
      foreignCode: spec.foreignCode === true,
    }),
    ...authorEnv(spec.attribution),
    ...githubEnv(spec.env.githubConfig),
    OPENAI_API_KEY: undefined,
    CODEX_API_KEY: undefined,
  };
}

export function codexHarnessModel(model: CodexModel): HarnessModel {
  const efforts = [
    ...new Set(
      model.efforts.flatMap((option) => (option.effort ? [option.effort] : [])),
    ),
  ];
  const fallback =
    model.defaultEffort === null ? null : pogonEffort(model.defaultEffort);
  return {
    id: model.id,
    label: model.label,
    efforts,
    ...(fallback && efforts.includes(fallback)
      ? { defaultEffort: fallback }
      : {}),
    ...(model.isDefault ? { isDefault: true } : {}),
  };
}

export function codexInfo(probe: CodexProbe): HarnessInfo {
  return {
    id: "codex",
    version: probe.version,
    signedIn: probe.signedIn,
    models: probe.models.map(codexHarnessModel),
    features: capabilityList(codexCapabilities),
    ...(probe.plan ? { plan: probe.plan } : {}),
    ...(probe.account ? { method: probe.account } : {}),
    path: probe.path,
  };
}

export const codexTurnedOff =
  "Codex is turned off on this machine in Settings, Providers.";

function withSettings(
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
  const binary = settingBinary("codex");
  const home = settingHome("codex");
  return {
    ...env,
    ...(binary ? { POGON_CODEX_PATH: binary } : {}),
    ...(home ? { CODEX_HOME: home } : {}),
  };
}

export function codexServers(spec: HarnessSpec): CodexMcpServer[] {
  return [
    pogonMcpServer(spec.mcp.url, spec.mcp.secret),
    ...(spec.browser
      ? [
          {
            name: browserServer,
            command: spec.browser.server.command,
            args: spec.browser.server.args,
            env: spec.browser.server.env,
            startupTimeoutSec: 60,
          },
        ]
      : []),
    ...(spec.mcp.workspace
      ? [
          {
            name: mcpServerName,
            url: spec.mcp.workspace.url,
            headers: {
              Authorization: `Bearer ${spec.mcp.workspace.token}`,
            },
            toolTimeoutSec: workspaceTimeoutMs / 1000,
          },
        ]
      : []),
  ];
}

function supportedEfforts(
  models: ReadonlyArray<CodexModel>,
  model: string | undefined,
) {
  const found = model
    ? models.find((entry) => entry.id === model)
    : models.find((entry) => entry.isDefault);
  return found?.efforts.map((option) => option.id) ?? [];
}

export function codexEffortFor(
  effort: Effort,
  models: ReadonlyArray<CodexModel>,
  model: string | undefined,
) {
  return codexEffort(effort, supportedEfforts(models, model));
}

export function codexRunSpec(
  spec: HarnessSpec,
  models: ReadonlyArray<CodexModel> = [],
): CodexRunSpec {
  const model = spec.model?.trim() || undefined;
  return {
    prompt: spec.prompt,
    cwd: spec.cwd,
    images: spec.attachments.filter((path) => isAgentImage(path)),
    mode: spec.mode ?? "edits",
    ...(spec.safer ? { safer: true } : {}),
    ...(model ? { model } : {}),
    ...(spec.effort
      ? { effort: codexEffortFor(spec.effort, models, model) }
      : {}),
    ...(spec.resume ? { resume: spec.resume } : {}),
    ...(spec.resume && spec.fork ? { fork: true } : {}),
    developerInstructions: codexInstructions,
    mcpServers: codexServers(spec),
    writableRoots: [...spec.addDirs],
    worktrees: spec.worktrees.map((tree) => ({
      repo: tree.repo,
      path: tree.path,
    })),
  };
}

export function codexOutcome(
  finished: CodexFinished | null,
  place: HarnessSpec["place"],
  usage?: TokenUsage,
): HarnessOutcome {
  if (!finished) {
    return { ok: false, summary: "Codex stopped without a result." };
  }
  const used = finished.usage ?? usage;
  const counted = used ? { usage: used } : {};
  if (finished.outcome === "done") {
    return { ok: true, summary: finished.summary, ...counted };
  }
  if (finished.signedOut || finished.failure === "auth") {
    return { ok: false, summary: codexSignInHints[place], signedOut: true };
  }
  return {
    ok: false,
    summary:
      finished.summary ||
      (finished.outcome === "stopped"
        ? "Codex stopped the turn."
        : "The Codex turn failed."),
    ...counted,
  };
}

function askOf(ask: CodexAsk) {
  return {
    tool: ask.tool,
    detail: ask.detail,
    ...(ask.description ? { description: ask.description } : {}),
  };
}

export function codexImages(
  spec: Pick<HarnessSpec, "attachmentDir">,
  text: string,
) {
  return spec.attachmentDir
    ? attachedFiles(text, spec.attachmentDir).filter((path) =>
        isAgentImage(path),
      )
    : [];
}

export type CodexImages = (
  text: string,
) => Effect.Effect<ReadonlyArray<string>>;

const noImages: CodexImages = () => Effect.succeed([]);

export const runCodexTurns = <R>(
  codex: CodexRunSpec,
  place: HarnessSpec["place"],
  sink: HarnessSink,
  connect: Connect<R>,
  imagesOf: CodexImages = noImages,
): Effect.Effect<HarnessOutcome, TaskError, Exclude<R, Scope.Scope>> =>
  Effect.scoped(
    Effect.gen(function* () {
      const scope = yield* Effect.scope;
      const ready = Deferred.makeUnsafe<CodexSession>();
      const waiting = new Map<string, Fiber.Fiber<void>>();
      const state: {
        proposed: { readonly id: string; readonly text: string } | null;
        usage: TokenUsage | undefined;
      } = { proposed: null, usage: undefined };

      const answerAsk = (ask: CodexAsk) =>
        sink.ask(askOf(ask)).pipe(
          Effect.flatMap((answer) =>
            Deferred.await(ready).pipe(
              Effect.flatMap((session) =>
                session.answerAsk(ask.id, {
                  allow: answer.allow,
                  ...(answer.message ? { message: answer.message } : {}),
                }),
              ),
            ),
          ),
          Effect.asVoid,
        );

      const answerQuestion = (
        question: Extract<CodexEvent, { kind: "question" }>["question"],
      ) =>
        sink.question(question.questions).pipe(
          Effect.flatMap((answers) =>
            Deferred.await(ready).pipe(
              Effect.flatMap((session) =>
                session.answerQuestion(question.id, answers),
              ),
            ),
          ),
          Effect.asVoid,
        );

      const wait = (id: string, work: Effect.Effect<void>) =>
        work.pipe(
          Effect.ensuring(Effect.sync(() => waiting.delete(id))),
          Effect.forkIn(scope),
          Effect.tap((fiber) => Effect.sync(() => waiting.set(id, fiber))),
          Effect.asVoid,
        );

      const onEvent = (event: CodexEvent): Effect.Effect<void> => {
        switch (event.kind) {
          case "session":
            return sink.emit({ kind: "session", id: event.sessionId });
          case "text":
          case "thought":
            return sink.emit({ kind: event.kind, text: event.text });
          case "tool":
            return sink.emit({
              kind: "tool",
              line: event.line,
              edits: event.edits,
            });
          case "output":
            return sink.emit({ kind: "toolResult", result: event.result });
          case "plan":
            return sink.emit({ kind: "plan", steps: event.steps });
          case "proposedPlan":
            return Effect.sync(() => {
              state.proposed = { id: event.id, text: event.text };
            });
          case "usage":
            return Effect.sync(() => {
              state.usage = event.usage;
            });
          case "note":
            return event.retrying
              ? Effect.void
              : sink.emit({ kind: "text", text: event.text });
          case "ask":
            return wait(event.ask.id, answerAsk(event.ask));
          case "question":
            return wait(event.question.id, answerQuestion(event.question));
          case "settled": {
            const fiber = waiting.get(event.id);
            waiting.delete(event.id);
            return fiber ? Fiber.interrupt(fiber) : Effect.void;
          }
          case "turn":
          case "finished":
            return Effect.void;
        }
      };

      const session = yield* startCodexSession(codex, onEvent, connect);
      yield* Deferred.succeed(ready, session);
      yield* Effect.addFinalizer(() => session.stop);
      yield* sink.started({
        send: (text) =>
          imagesOf(text).pipe(
            Effect.flatMap((images) => session.send({ text, images })),
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          ),
        steer: (id, text) =>
          imagesOf(text).pipe(
            Effect.flatMap((images) => session.send({ text, images })),
            Effect.andThen(sink.emit({ kind: "steer", id, state: "read" })),
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          ),
        interrupt: session.interrupt,
      });

      let finished = yield* session.idle;
      while (finished?.outcome === "done" && state.proposed) {
        const plan = state.proposed;
        state.proposed = null;
        yield* sink.emit({
          kind: "tool",
          line: {
            tool: planTool,
            target: clip(
              (plan.text.trim().split("\n")[0] ?? "").replace(/^#+\s*/, ""),
              120,
            ),
            id: plan.id,
          },
          edits: false,
        });
        const answer = yield* sink.ask({ tool: planTool, detail: plan.text });
        yield* sink.emit({
          kind: "toolResult",
          result: {
            id: plan.id,
            done: true,
            ...(answer.allow ? {} : { failed: true }),
          },
        });
        if (!answer.allow) break;
        session.setMode(afterPlanMode);
        const sent = yield* session.send({ text: planApproved }).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
        if (!sent) break;
        finished = yield* session.idle;
      }
      return codexOutcome(finished, place, state.usage);
    }),
  ).pipe(
    Effect.catchTag("CodexRpcError", (error: CodexRpcError) =>
      codex.resume && isMissingThread(error)
        ? Effect.succeed<HarnessOutcome>({
            ok: false,
            summary: "",
            missingSession: true,
          })
        : Effect.fail(new TaskError({ message: error.message })),
    ),
  );

export type CodexHarnessOptions = {
  readonly find?: () => Effect.Effect<
    CodexBinary | null,
    never,
    HarnessServices
  >;
  readonly version?: (
    path: string,
  ) => Effect.Effect<string | null, never, HarnessServices>;
  readonly probe?: (
    binary: CodexBinary,
    env: Readonly<Record<string, string | undefined>>,
  ) => Effect.Effect<CodexProbe | null, never, HarnessServices>;
  readonly connect?: (
    binary: CodexBinary,
    spec: HarnessSpec,
    env: Readonly<Record<string, string | undefined>>,
  ) => Connect<HarnessServices>;
  readonly env?: Readonly<Record<string, string | undefined>>;
};

export function makeCodexHarness(options: CodexHarnessOptions = {}): Harness {
  let binary: CodexBinary | null = null;
  let models: ReadonlyArray<CodexModel> = [];
  let skills: ReadonlyArray<AgentCommand> = [];
  const baseEnv = () => withSettings(options.env ?? process.env);
  const probeEnv = () => codexEnv({ env: { base: baseEnv() } });
  const find = options.find ?? (() => findCodex({ env: baseEnv() }));
  let foundWith: string | undefined;
  const version = options.version ?? ((path: string) => codexVersion(path));
  const probeWith =
    options.probe ??
    ((found: CodexBinary, env: Readonly<Record<string, string | undefined>>) =>
      probeCodex({ binary: found, env }));

  const locate = Effect.gen(function* () {
    const wanted = settingBinary("codex") ?? undefined;
    if (wanted !== foundWith) {
      binary = null;
      foundWith = wanted;
    }
    if (binary) {
      const current = yield* version(binary.path);
      if (current) {
        binary = { path: binary.path, version: current };
        return binary;
      }
    }
    binary = yield* find();
    return binary;
  });

  const probe = () =>
    Effect.gen(function* () {
      const found = yield* locate;
      if (!found) {
        models = [];
        skills = [];
        return null;
      }
      const probed = yield* probeWith(found, probeEnv());
      if (!probed) return null;
      models = probed.models;
      if (probed.skills) skills = probed.skills;
      const updater = updaterFor("codex", probed.path);
      const latest =
        updater === "npm" || updater === "brew"
          ? yield* latestVersion("codex")
          : null;
      return {
        ...codexInfo(probed),
        ...(updater ? { updater } : {}),
        ...(latest ? { latest } : {}),
      };
    });

  const run = (spec: HarnessSpec, sink: HarnessSink) =>
    Effect.gen(function* () {
      if (harnessOff("codex")) return { ok: false, summary: codexTurnedOff };
      const found = binary ?? (yield* locate);
      if (!found) {
        return { ok: false, summary: codexMissing[spec.place] };
      }
      const home = settingHome("codex");
      const env = {
        ...codexEnv(spec),
        ...(home ? { CODEX_HOME: home } : {}),
      };
      const connect: Connect<HarnessServices> =
        options.connect?.(found, spec, env) ??
        appServer({
          path: found.path,
          cwd: spec.cwd,
          env,
          args: launchArgs("codex"),
        });
      const fs = yield* FileSystem.FileSystem;
      const imagesOf: CodexImages = (text) =>
        Effect.filter(codexImages(spec, text), (path) =>
          fs.exists(path).pipe(Effect.orElseSucceed(() => false)),
        );
      return yield* runCodexTurns(
        codexRunSpec(spec, models),
        spec.place,
        sink,
        connect,
        imagesOf,
      );
    });

  const commands = () =>
    Effect.gen(function* () {
      if (harnessOff("codex") || !(binary ?? (yield* locate))) {
        return noCommands;
      }
      const prompts = yield* Effect.promise(() =>
        codexPrompts(codexHome(baseEnv())),
      );
      return commandList(mergeCommands(skills, prompts));
    });

  return {
    id: "codex",
    capabilities: codexCapabilities,
    probe,
    commands,
    run,
  };
}

export const codexHarness = makeCodexHarness();
