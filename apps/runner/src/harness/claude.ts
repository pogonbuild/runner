import {
  type BackgroundWork,
  capabilityList,
  claudeCatalog,
  type ClaudeModel,
  defaultClaudeModel,
  type HarnessCapabilities,
  type HarnessInfo,
  isClaudeModel,
  type TokenUsage,
} from "@pogon/protocol";
import {
  type Duration,
  Effect,
  type FileSystem,
  Fiber,
  Option,
  Ref,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import {
  type AttachmentBudget,
  attachedFiles,
  budgetFile,
  budgetUsed,
  inlineFiles,
  lessBudget,
  loadBudget,
  noBudgetUsed,
  saveBudget,
} from "../attachments";
import {
  claudeArgs,
  claudeEnv,
  claudeFiles,
  type ClaudeRun,
} from "../claude-args";
import { claudeFileCommands, probeClaudeCommands } from "../claude-commands";
import { noCommands } from "../commands";
import { claudePaths } from "../profile";
import {
  addUsage,
  advance,
  asWatcher,
  backgroundedRow,
  backgroundOf,
  claudeContent,
  type ClaudeContent,
  freshLifecycle,
  insideFolders,
  type LifecycleInput,
  makeSession,
  markServer,
  mentionedPorts,
  movedOf,
  onlyServers,
  outputEveryMs,
  outputPorts,
  outputTail,
  refusalLine,
  rowDone,
  runCost,
  runningCommands,
  sessionEvent,
  type SessionEvent,
  sessionTick,
  taskOutputOf,
  steerLine,
  steerOutcome,
  userLine,
  withoutExitTrailer,
  withOutput,
} from "../claude-session";
import { listening } from "../preview";
import { runFiles } from "../run-files";
import { portCwd, spawnedListeners, spawnedServer } from "../servers";
import { stopOnInterrupt } from "../claude-stop";
import { parseStreamLine, type ToolNames, toolResult } from "../claude-stream";
import { TaskError } from "../git";
import { commandOutput } from "../machine";
import { harnessOff, launchArgs, settingBinary, settingHome } from "./settings";
import { latestVersion, onPath, updaterFor } from "./updates";
import type {
  Harness,
  HarnessHandle,
  HarnessOutcome,
  HarnessSink,
  HarnessSpec,
} from "./harness";

const serverWords =
  /\b(dev|serve|server|start|watch|preview|storybook|vite|next dev)\b/i;
const testWords = /\b(test|tests|spec|e2e|playwright|vitest|jest|cypress)\b/i;

export function serverLike(text: string) {
  return serverWords.test(text) && !testWords.test(text);
}

export const claudeCapabilities: HarnessCapabilities = {
  steer: false,
  queue: true,
  backgroundWork: true,
  commandApproval: true,
  fileChangeApproval: true,
  structuredQuestions: true,
  planMode: true,
  sessionResume: true,
  sessionFork: true,
  budget: true,
  usage: true,
  cost: true,
};

export const claudeSignInHints = {
  machine:
    "Claude isn't signed in on your cloud machine. Sign in to Claude and Pogon runs this task again.",
  local:
    "Claude Code is not signed in on this computer. Run claude in a terminal to sign in, then retry.",
} satisfies Record<HarnessSpec["place"], string>;

export const claudeMissingHint =
  "Claude Code isn't installed on this computer. Install it and sign in, or run this task with Codex.";

export function claudeMissing(error: string) {
  return /ENOENT|NotFound/.test(error) && /claude/i.test(error);
}

function claudeModel(model: string | undefined): ClaudeModel | undefined {
  if (model === undefined) return undefined;
  return isClaudeModel(model) ? model : defaultClaudeModel;
}

export function claudeSessionId(spec: Pick<HarnessSpec, "resume" | "fork">) {
  return spec.resume && !spec.fork ? spec.resume : crypto.randomUUID();
}

export function claudeRunOf(spec: HarnessSpec, sessionId: string): ClaudeRun {
  const model = claudeModel(spec.model);
  return {
    prompt: spec.prompt,
    ...(spec.command ? { command: spec.command } : {}),
    sessionId,
    ...(spec.merges ? { merges: true } : {}),
    ...(spec.schedules ? { schedules: true } : {}),
    ...(spec.resume ? { resume: spec.resume } : {}),
    ...(spec.resume && spec.fork ? { fork: true } : {}),
    ...(spec.mode ? { mode: spec.mode } : {}),
    ...(spec.readOnly ? { readOnly: true } : {}),
    mcpUrl: spec.mcp.url,
    mcpSecret: spec.mcp.secret,
    ...(spec.mcp.hookUrl ? { hookUrl: spec.mcp.hookUrl } : {}),
    ownMcp: spec.mcp.own,
    ...(spec.mcp.files?.length ? { mcpFiles: spec.mcp.files } : {}),
    ...(spec.safer ? { safer: true } : {}),
    ...(spec.foreignCode ? { foreignCode: true } : {}),
    addDirs: spec.addDirs,
    ...(spec.attribution ? { attribution: spec.attribution } : {}),
    ...(spec.effort ? { effort: spec.effort } : {}),
    ...(model ? { model } : {}),
    ...(spec.budget ? { budget: spec.budget } : {}),
    ...(spec.memory ? { memory: spec.memory } : {}),
    ...(spec.browser ? { browser: spec.browser.server } : {}),
    ...(spec.mcp.workspace ? { workspace: spec.mcp.workspace } : {}),
    ...(spec.attachmentDir ? { attachmentDir: spec.attachmentDir } : {}),
  };
}

export type ClaudeInbox = {
  readonly content: (
    text: string,
    command?: string,
  ) => Effect.Effect<{
    readonly content: ClaudeContent;
    readonly cost: AttachmentBudget;
  }>;
  readonly refund: (cost: AttachmentBudget) => Effect.Effect<void>;
  readonly compacting: Effect.Effect<void>;
  readonly compacted: (full: boolean) => Effect.Effect<void>;
};

export const claudeInbox = (
  spec: Pick<HarnessSpec, "attachmentDir" | "resume">,
  sessionId: string,
): Effect.Effect<ClaudeInbox, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const context = yield* Effect.context<FileSystem.FileSystem>();
    const dir = spec.attachmentDir;
    const file = dir ? budgetFile(dir) : undefined;
    let used = file ? yield* loadBudget(file, spec.resume) : noBudgetUsed;
    let snapshot: AttachmentBudget | null = null;
    const save = Effect.suspend(() =>
      file ? saveBudget(file, sessionId, used) : Effect.void,
    );
    const content = (text: string, command?: string) =>
      Effect.gen(function* () {
        const paths = dir
          ? attachedFiles(command ? `${text}\n${command}` : text, dir)
          : [];
        if (paths.length === 0) {
          return {
            content: claudeContent(text, [], used, command).content,
            cost: noBudgetUsed,
          };
        }
        const built = claudeContent(
          text,
          yield* inlineFiles(paths),
          used,
          command,
        );
        const cost = lessBudget(built.used, used);
        used = built.used;
        if (budgetUsed(cost)) yield* save;
        return { content: built.content, cost };
      }).pipe(Effect.provideContext(context));
    const refund = (cost: AttachmentBudget) =>
      budgetUsed(cost)
        ? Effect.suspend(() => {
            used = lessBudget(used, cost);
            return save;
          }).pipe(Effect.provideContext(context))
        : Effect.void;
    const compacting = Effect.sync(() => {
      snapshot = used;
    });
    const compacted = (full: boolean) =>
      Effect.suspend(() => {
        const removed = full ? (snapshot ?? used) : noBudgetUsed;
        snapshot = null;
        if (!budgetUsed(removed)) return Effect.void;
        used = lessBudget(used, removed);
        return save;
      }).pipe(Effect.provideContext(context));
    return { content, refund, compacting, compacted };
  });

export function claudeEnvOf(spec: HarnessSpec) {
  return claudeEnv(
    spec.env.base,
    spec.attribution,
    spec.env.githubConfig,
    spec.env.variables,
    { safer: spec.safer === true, foreignCode: spec.foreignCode === true },
  );
}

type Finished = {
  ok: boolean;
  summary: string;
  usage?: TokenUsage;
  cost?: number;
  overBudget?: boolean;
};

export function claudeOutcome(
  finished: Finished | null,
  stderr: string,
  spec: Pick<HarnessSpec, "resume" | "place">,
  limitResetsAt: number | null = null,
): HarnessOutcome {
  const tail = stderr.trim();
  if (
    !finished?.ok &&
    spec.resume &&
    /no conversation found/i.test(`${finished?.summary ?? ""}\n${tail}`)
  ) {
    return { ok: false, summary: "", missingSession: true };
  }
  const signedOut =
    /not logged in|\/login|invalid api key|authenticat|oauth/i.test(
      `${finished?.summary ?? ""}\n${tail}`,
    );
  if (signedOut && !finished?.ok) {
    return {
      ok: false,
      summary: claudeSignInHints[spec.place],
      signedOut: true,
    };
  }
  if (finished?.overBudget) {
    return {
      ...finished,
      ok: false,
      summary: finished.summary || "Stopped at this step's budget.",
    };
  }
  if (finished?.ok) return finished;
  if (finished?.summary) {
    return limitResetsAt !== null ? { ...finished, limitResetsAt } : finished;
  }
  return {
    ok: false,
    summary: tail
      ? `Claude Code stopped: ${tail.split("\n").slice(-3).join(" ")}`
      : "Claude Code stopped without a result.",
  };
}

const runClaude = (spec: HarnessSpec, sink: HarnessSink) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const sessionId = claudeSessionId(spec);
    yield* sink.emit({ kind: "session", id: sessionId });
    if (harnessOff("claude")) {
      return {
        ok: false,
        summary: claudeTurnedOff,
      };
    }
    const claudeRun = claudeRunOf(spec, sessionId);
    const home = settingHome("claude");
    const env = {
      ...claudeEnvOf(spec),
      ...(home ? { CLAUDE_CONFIG_DIR: home } : {}),
    };
    const result = yield* Ref.make<Finished | null>(null);
    const limit = yield* Ref.make<number | null>(null);
    const stderr = yield* Ref.make("");
    yield* Effect.scoped(
      Effect.gen(function* () {
        const filesDir = yield* runFiles(claudeFiles(claudeRun));
        const args = [
          ...claudeArgs(claudeRun, filesDir),
          ...launchArgs("claude"),
        ];
        const session = yield* makeSession();
        const handle = yield* spawner.spawn(
          ChildProcess.make(claudeBin(), args, {
            cwd: spec.cwd,
            env,
            extendEnv: false,
            stdin: { stream: session.stdin, endOnDone: true },
          }),
        );
        let state = freshLifecycle;
        yield* stopOnInterrupt({
          session,
          handle,
          live: () => state.tracker.live,
        });
        const inbox = yield* claudeInbox(spec, sessionId);
        const first = yield* inbox.content(claudeRun.prompt, claudeRun.command);
        yield* session.write(userLine(first.content));
        const errors = yield* Stream.decodeText(handle.stderr).pipe(
          Stream.runForEach((chunk) =>
            Ref.update(stderr, (text) => (text + chunk).slice(-4000)),
          ),
          Effect.forkChild,
        );
        const names: ToolNames = new Map();
        const started = new Set<string>();
        const commands = new Set<string>();
        const edited = new Set<string>();
        const nested = new Set<string>();
        const parked = new Set<string>();
        const watchers = new Set<string>();
        const roots = [spec.cwd, ...spec.worktrees.map((tree) => tree.path)];
        const bashCommands = new Map<string, string>();
        const serverPorts = new Map<string, number>();
        const seenPorts = new Map<string, Set<number>>();
        let scannedAt = 0;
        const handed = new Set<string>();
        const polled = new Map<string, number>();
        let sentWork = "";
        const sendWork = Effect.suspend(() => {
          const work = backgroundOf(state.tracker);
          const key = JSON.stringify(work);
          if (key === sentWork) return Effect.void;
          sentWork = key;
          return sink.emit({ kind: "background", work });
        });
        const readOutput = (id: string, timeout?: Duration.Input) =>
          session
            .request({ subtype: "get_task_output", task_id: id }, timeout)
            .pipe(
              Effect.map(taskOutputOf),
              Effect.tap((output) =>
                Effect.sync(() => {
                  if (output === null) return;
                  state = {
                    ...state,
                    tracker: withOutput(state.tracker, id, outputTail(output)),
                  };
                }),
              ),
            );
        const settleRow = (work: BackgroundWork, output: string | null) =>
          Effect.suspend(() => {
            const id = work.toolUseId;
            if (!id || !parked.delete(id)) return Effect.void;
            started.delete(id);
            const failed = work.status === "failed";
            const shown = commands.delete(id)
              ? toolResult({
                  tool_use_id: id,
                  content:
                    output === null
                      ? (work.output ?? "")
                      : withoutExitTrailer(output),
                })
              : null;
            return sink.emit({
              kind: "toolResult",
              result: {
                ...(shown ?? { id }),
                ...(work.exit ? { exit: work.exit } : {}),
                ...(failed ? { failed: true } : {}),
                done: true,
              },
            });
          });
        const finishWork = (work: BackgroundWork) =>
          Effect.gen(function* () {
            const output =
              work.kind === "command" ? yield* readOutput(work.id) : null;
            const latest =
              state.tracker.work.find((entry) => entry.id === work.id) ?? work;
            yield* settleRow(latest, output);
            yield* sendWork;
          });
        const handOff = Effect.suspend(() => {
          if (!onlyServers(state.tracker)) return Effect.void;
          const fresh = state.tracker.live.filter((id) => !handed.has(id));
          if (fresh.length === 0) return Effect.void;
          for (const id of fresh) handed.add(id);
          const found = fresh.flatMap((id) => {
            const port = serverPorts.get(id);
            const work = state.tracker.work.find((entry) => entry.id === id);
            const command = work?.toolUseId
              ? bashCommands.get(work.toolUseId)
              : undefined;
            return port && command ? [{ port, command }] : [];
          });
          return Effect.forkScoped(
            Effect.gen(function* () {
              const servers = yield* Effect.forEach(found, (server) =>
                portCwd(server.port).pipe(
                  Effect.map((cwd) => ({ ...server, cwd })),
                ),
              );
              if (servers.length > 0) {
                yield* sink.emit({ kind: "handoff", servers });
              }
              yield* Effect.forEach(fresh, (id) =>
                session
                  .request({ subtype: "stop_task", task_id: id })
                  .pipe(Effect.asVoid),
              );
            }),
          ).pipe(Effect.asVoid);
        });
        const step = (input: LifecycleInput) =>
          Effect.gen(function* () {
            const next = advance(state, input, Date.now());
            state = next.state;
            for (const item of next.steps) {
              if (item.kind === "close") yield* session.close;
              else if (item.kind === "idle") {
                yield* sink.emit({ kind: "idle", idle: item.idle });
              } else yield* Effect.forkScoped(finishWork(item.work));
            }
            yield* handOff;
            yield* sendWork;
          });
        const steers = new Set<string>();
        const steerCosts = new Map<string, AttachmentBudget>();
        const settleSteer = (id: string, outcome: "read" | "dropped") =>
          Effect.suspend(() => {
            const cost = steerCosts.get(id);
            steerCosts.delete(id);
            return cost && outcome === "dropped"
              ? inbox.refund(cost)
              : Effect.void;
          });
        const onSession = (event: SessionEvent) => {
          if (event.kind === "lifecycle") {
            if (!steers.has(event.id)) return Effect.void;
            const state = steerOutcome(event.state);
            if (!state) return Effect.void;
            steers.delete(event.id);
            return settleSteer(event.id, state).pipe(
              Effect.andThen(sink.emit({ kind: "steer", id: event.id, state })),
            );
          }
          if (event.kind === "compacting") return inbox.compacting;
          if (event.kind === "compacted") return inbox.compacted(event.full);
          if (event.kind === "reset") return inbox.compacted(true);
          if (event.kind === "reply") {
            return session.answer(event.requestId, event.reply);
          }
          if (event.kind === "asked") {
            return session.write(refusalLine(event.requestId));
          }
          return step(asWatcher(event, watchers));
        };
        const control: HarnessHandle = {
          send: (text: string) =>
            Effect.suspend(() =>
              session.isOpen()
                ? inbox.content(text).pipe(
                    Effect.flatMap((built) =>
                      session.write(userLine(built.content)),
                    ),
                    Effect.as(true),
                  )
                : Effect.succeed(false),
            ),
          steer: (id: string, text: string) =>
            Effect.suspend(() => {
              if (!session.isOpen() || steers.has(id)) {
                return Effect.succeed(false);
              }
              steers.add(id);
              return inbox.content(text).pipe(
                Effect.tap((built) =>
                  Effect.sync(() => {
                    if (budgetUsed(built.cost)) steerCosts.set(id, built.cost);
                  }),
                ),
                Effect.flatMap((built) =>
                  session.write(steerLine(id, built.content)),
                ),
                Effect.as(true),
              );
            }),
          interrupt: session.send({ subtype: "interrupt" }),
          moveToBackground: (toolUseId: string | undefined) =>
            session
              .request({
                subtype: "background_tasks",
                ...(toolUseId ? { tool_use_id: toolUseId } : {}),
              })
              .pipe(
                Effect.map((reply) => ({
                  moved: movedOf(reply, toolUseId),
                  ...(reply.ok ? {} : { error: reply.error }),
                })),
              ),
          stopBackgroundWork: (workId: string) =>
            Effect.suspend(() =>
              state.tracker.work.some(
                (entry) => entry.id === workId && entry.status === "running",
              )
                ? session
                    .request({ subtype: "stop_task", task_id: workId })
                    .pipe(Effect.asVoid)
                : Effect.void,
            ),
        };
        yield* sink.started(control);
        yield* Effect.forkScoped(
          Effect.forever(
            Effect.gen(function* () {
              yield* Effect.sleep(sessionTick);
              yield* step({ kind: "tick" });
              const now = Date.now();
              for (const work of runningCommands(state.tracker)) {
                if (now - (polled.get(work.id) ?? 0) < outputEveryMs) continue;
                polled.set(work.id, now);
                const output = yield* readOutput(work.id, "3 seconds");
                if (
                  output === null ||
                  work.status !== "running" ||
                  state.tracker.servers.includes(work.id)
                ) {
                  continue;
                }
                const command = work.toolUseId
                  ? (bashCommands.get(work.toolUseId) ?? "")
                  : "";
                const seen = seenPorts.get(work.id) ?? new Set<number>();
                for (const port of [
                  ...outputPorts(output),
                  ...mentionedPorts(`${work.title}\n${command}\n${output}`),
                ]) {
                  seen.add(port);
                }
                seenPorts.set(work.id, seen);
                const ports = [...seen];
                for (const port of ports) {
                  if ([...serverPorts.values()].includes(port)) continue;
                  if (!(yield* listening(port))) continue;
                  const cwd = yield* spawnedServer(port, handle.pid);
                  if (!cwd || !insideFolders(cwd, roots)) continue;
                  state = {
                    ...state,
                    tracker: markServer(state.tracker, work.id),
                  };
                  serverPorts.set(work.id, port);
                  yield* settleRow(work, output);
                  break;
                }
              }
              const unclaimed = runningCommands(state.tracker).filter(
                (work) => !state.tracker.servers.includes(work.id),
              );
              const lone = unclaimed.length === 1 ? unclaimed[0] : undefined;
              const loneCommand = lone?.toolUseId
                ? (bashCommands.get(lone.toolUseId) ?? "")
                : "";
              if (
                lone &&
                !serverPorts.has(lone.id) &&
                now - scannedAt >= outputEveryMs &&
                serverLike(`${lone.title}\n${loneCommand}`)
              ) {
                scannedAt = now;
                const claimed = new Set(serverPorts.values());
                const candidates = (yield* spawnedListeners(handle.pid).pipe(
                  Effect.orElseSucceed(() => []),
                )).filter(
                  (entry) =>
                    !claimed.has(entry.port) && insideFolders(entry.cwd, roots),
                );
                const ports = [
                  ...new Set(candidates.map((entry) => entry.port)),
                ];
                if (ports.length === 1 && ports[0] !== undefined) {
                  state = {
                    ...state,
                    tracker: markServer(state.tracker, lone.id),
                  };
                  serverPorts.set(lone.id, ports[0]);
                  const output = yield* readOutput(lone.id, "3 seconds");
                  yield* settleRow(lone, output);
                }
              }
              yield* handOff;
              yield* sendWork;
            }),
          ),
        );
        yield* Stream.decodeText(handle.stdout).pipe(
          Stream.splitLines,
          Stream.runForEach((raw) =>
            Effect.gen(function* () {
              const sessionLine = sessionEvent(raw);
              if (sessionLine) {
                yield* onSession(sessionLine);
                return;
              }
              for (const event of parseStreamLine(
                raw,
                spec.worktrees,
                spec.browser?.pages,
                names,
              )) {
                switch (event.kind) {
                  case "text":
                  case "thought":
                    yield* sink.emit({ kind: event.kind, text: event.text });
                    break;
                  case "plan":
                    yield* sink.emit({ kind: "plan", steps: event.steps });
                    break;
                  case "tool": {
                    const id = event.line.id;
                    if (id) started.add(id);
                    if (id && event.line.tool === "Bash") commands.add(id);
                    if (id && event.line.tool === "Monitor") watchers.add(id);
                    if (id && event.line.tool === "Bash") {
                      bashCommands.set(
                        id,
                        event.line.command ?? event.line.target,
                      );
                    }
                    if (id && event.edits) edited.add(id);
                    if (id && event.line.agent) nested.add(id);
                    yield* sink.emit({
                      kind: "tool",
                      line: event.line,
                      edits: event.edits,
                    });
                    break;
                  }
                  case "output": {
                    const { patch, ...shown } = event.result;
                    const id = shown.id;
                    if (started.has(id) && backgroundedRow(state.tracker, id)) {
                      parked.add(id);
                      break;
                    }
                    if (!started.delete(id)) break;
                    state = { ...state, tracker: rowDone(state.tracker, id) };
                    yield* sendWork;
                    const isCommand = commands.delete(id);
                    const isEdit = edited.delete(id);
                    const isNested = nested.delete(id);
                    yield* sink.emit({
                      kind: "toolResult",
                      result: isCommand
                        ? { ...shown, done: true }
                        : isEdit
                          ? patch
                            ? { id, patch, done: true }
                            : { id, done: true }
                          : isNested
                            ? {
                                id,
                                ...(shown.failed ? { failed: true } : {}),
                                done: true,
                              }
                            : { ...shown, done: true },
                      ...(event.screenshot
                        ? { screenshot: event.screenshot }
                        : {}),
                    });
                    break;
                  }
                  case "limit":
                    yield* Ref.set(limit, event.resetsAt);
                    break;
                  case "result": {
                    yield* Ref.update(result, (previous) => {
                      const usage = addUsage(previous?.usage, event.usage);
                      const cost = runCost(previous?.cost, event.cost);
                      return {
                        ok: event.ok,
                        summary: event.summary,
                        ...(usage ? { usage } : {}),
                        ...(cost !== undefined ? { cost } : {}),
                        ...(previous?.overBudget || event.overBudget
                          ? { overBudget: true }
                          : {}),
                      };
                    });
                    yield* step({
                      kind: "result",
                      ...(event.queued ? { queued: event.queued } : {}),
                      ...(event.notice ? { notice: true } : {}),
                    });
                    break;
                  }
                }
              }
            }),
          ),
        );
        yield* handle.exitCode;
        yield* Fiber.join(errors).pipe(Effect.ignore);
        for (const work of state.tracker.work) {
          yield* settleRow(work, null);
        }
        for (const id of steers) {
          yield* settleSteer(id, "dropped");
          yield* sink.emit({ kind: "steer", id, state: "dropped" });
        }
        steers.clear();
      }),
    ).pipe(
      Effect.mapError((error) =>
        error instanceof TaskError
          ? error
          : new TaskError({
              message: claudeMissing(String(error))
                ? claudeMissingHint
                : String(error),
            }),
      ),
    );
    return claudeOutcome(
      yield* Ref.get(result),
      yield* Ref.get(stderr),
      spec,
      yield* Ref.get(limit),
    );
  });

export function claudeInfo(version: string): HarnessInfo {
  return {
    id: "claude",
    version,
    models: [...claudeCatalog],
    features: capabilityList(claudeCapabilities),
  };
}

export const claudeTurnedOff =
  "Claude Code is turned off on this machine in Settings, Providers.";

export function claudeBin() {
  return settingBinary("claude") ?? "claude";
}

export type ClaudeAuth = {
  readonly signedIn?: boolean;
  readonly method?: string;
  readonly plan?: string;
};

export function claudeAuth(output: string): ClaudeAuth {
  try {
    const parsed = JSON.parse(output) as {
      loggedIn?: unknown;
      authMethod?: unknown;
      subscriptionType?: unknown;
    };
    if (typeof parsed.loggedIn !== "boolean") return {};
    const method =
      typeof parsed.authMethod === "string" ? parsed.authMethod.trim() : "";
    const plan =
      typeof parsed.subscriptionType === "string"
        ? parsed.subscriptionType.trim()
        : "";
    return {
      signedIn: parsed.loggedIn,
      ...(method ? { method } : {}),
      ...(plan ? { plan } : {}),
    };
  } catch {
    return {};
  }
}

const claudeAuthStatus = (bin: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const home = settingHome("claude");
    const output = yield* spawner.string(
      ChildProcess.make(bin, ["auth", "status", "--json"], {
        env: { ...process.env, ...(home ? { CLAUDE_CONFIG_DIR: home } : {}) },
        extendEnv: false,
        stdin: "ignore",
        forceKillAfter: "1 second",
      }),
    );
    return claudeAuth(output);
  }).pipe(
    Effect.timeoutOption("10 seconds"),
    Effect.map(Option.getOrElse((): ClaudeAuth => ({}))),
    Effect.orElseSucceed((): ClaudeAuth => ({})),
  );

const probeClaude = () =>
  Effect.gen(function* () {
    const bin = claudeBin();
    const version = (yield* commandOutput(bin, ["--version"])).pipe(
      Option.flatMap((output) =>
        Option.fromNullishOr(output.match(/\d+\.\d+\.\d+/)?.[0]),
      ),
    );
    if (Option.isNone(version)) return null;
    const auth = yield* claudeAuthStatus(bin);
    const path = onPath(bin);
    const updater = updaterFor("claude", path);
    const latest = yield* latestVersion("claude");
    const info: HarnessInfo = {
      ...claudeInfo(version.value),
      ...auth,
      ...(path ? { path } : {}),
      ...(updater ? { updater } : {}),
      ...(latest ? { latest } : {}),
    };
    return info;
  });

export const claudeCommands = (
  options: { readonly bin?: string; readonly timeout?: Duration.Input } = {},
) =>
  Effect.gen(function* () {
    if (harnessOff("claude")) return noCommands;
    const home = settingHome("claude");
    const env = {
      ...process.env,
      ...(home ? { CLAUDE_CONFIG_DIR: home } : {}),
    };
    const found = yield* probeClaudeCommands({
      bin: options.bin ?? claudeBin(),
      env,
      timeout: options.timeout ?? "20 seconds",
    });
    switch (found.kind) {
      case "listed":
        return found.list;
      case "missing":
        return noCommands;
      case "slow":
        return null;
      case "unlisted":
        return yield* Effect.promise(() =>
          claudeFileCommands(claudePaths(env)),
        );
    }
  });

export const claudeHarness: Harness = {
  id: "claude",
  capabilities: claudeCapabilities,
  probe: probeClaude,
  commands: () => claudeCommands(),
  run: runClaude,
};
