import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { BunRuntime, BunServices, BunSocket } from "@effect/platform-bun";
import {
  addRepoFeature,
  agentCommandsFeature,
  backgroundMovesFeature,
  backgroundTasksFeature,
  openPullFeature,
  publishCommitFeature,
  publishAnyFeature,
  retargetFeature,
  mergeFeature,
  steerFeature,
  pullRequestFeature,
  claudeSessionsFeature,
  codexSessionsFeature,
  claudeUsageFeature,
  providersFeature,
  mcpFeature,
  cliPlatformFor,
  fable52Feature,
  previewFeature,
  portForwardFeature,
  browserControlFeature,
  browserPickFeature,
  browserViewFeature,
  profileSyncFeature,
  autoReviewFeature,
  saferModeFeature,
  protocolVersion,
  harnessLabel,
  type HarnessInfo,
  type RunnerHello,
  type RunnerMessage,
  terminalFeature,
  ultracodeFeature,
  waitingOnFeature,
  schedulesFeature,
  flowsFeature,
  stepBudgetFeature,
  localProjectsFeature,
  isLocalRepo,
} from "@pogon/protocol";
import {
  Clock,
  Config,
  Console,
  Effect,
  FileSystem,
  Layer,
  Option,
  type Path,
  Queue,
  Ref,
  Schema,
} from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { FetchHttpClient } from "effect/http";
import pkg from "../package.json" with { type: "json" };
import { browserSetting, findBrowser, findNpx } from "./browser";
import {
  configFile,
  defaultServer,
  type LoggedIn,
  loadConfig,
  normalizeServer,
  type RepoLink,
  requireLogin,
  saveConfig,
} from "./config";
import {
  claudeJsonPath,
  discoverRepos,
  discoveryFile,
  homeSkips,
  makeDiscovery,
  mergeRepos,
} from "./discover";
import { CliFailure } from "./errors";
import {
  findCheckout,
  loadTaskFolders,
  localLayout,
  localRoot,
  machineLayout,
} from "./layout";
import { runLink } from "./link";
import {
  approvedEvent,
  codeEvent,
  type LoginEvent,
  loginLine,
} from "./login-events";
import {
  commandOutput,
  gitRoot,
  machine,
  machineBasics,
  openInBrowser,
  runsCompiled,
} from "./machine";
import { pollDevice, signOut, startDevice, whoami } from "./server";
import { makeAgentSessions, refuseAgentSessions } from "./agent-sessions";
import { makeClaudeUsage } from "./claude-usage";
import { makeCommandReport } from "./command-report";
import { profileClient, startProfileSync } from "./profile";
import { spawnPty, supportsPty } from "./pty";
import {
  machineIdleAfter,
  machineSweepEvery,
  statesClient,
  type StatesClient,
  type SweepResult,
  sweepEvery,
  sweepTasks,
} from "./cleanup";
import { makeTaskManager } from "./tasks";
import { linkFolder, makeFolders } from "./folders";
import { harnessProbe, probeHarnesses } from "./harness";
import { makeProviders } from "./harness/providers";
import { decorateHarness, loadHarnessSettings } from "./harness/settings";
import { makeForwards } from "./forward";
import { makeTerminals, refuseTerminals } from "./terminal";
import {
  installService,
  lingerHint,
  serviceStatus,
  supportsService,
  uninstallService,
} from "./service";
import { bundledWithApp, downloadBase, upgrade } from "./upgrade";

class DoctorFailed extends Schema.TaggedError<DoctorFailed>()("DoctorFailed", {
  problems: Schema.Array(Schema.String),
}) {
  override get message() {
    return this.problems.join("\n");
  }
}

const exitWith = (error: { readonly message: string }) =>
  Console.error(`\n${error.message}`).pipe(
    Effect.andThen(
      Effect.sync(() => {
        process.exitCode = 1;
      }),
    ),
  );

const forgetLogin = Effect.gen(function* () {
  const config = yield* loadConfig;
  if (Option.isSome(config) && config.value.auth) {
    yield* saveConfig({ ...config.value, auth: undefined });
  }
});

const required = [{ bin: "git", label: "git" }] as const;

const noHarness =
  "Pogon found neither Claude Code nor Codex on this machine, so it can't run tasks yet. Install one and sign in; Pogon picks it up within 5 minutes.";

function harnessLine(harnesses: ReadonlyArray<HarnessInfo>) {
  if (harnesses.length === 0) return noHarness;
  const names = harnesses.map((harness) =>
    harness.id === "codex" && harness.signedIn === false
      ? `${harnessLabel(harness.id)} (not signed in)`
      : harnessLabel(harness.id),
  );
  return `Runs tasks with ${names.join(" and ")}.`;
}

const defaultSlots = 16;
const maxSlots = 32;

const rediscoverEvery = 5 * 60 * 1000;
const rememberMiss = 3 * 60 * 1000;

const row = (status: "ok" | "miss", label: string, detail: string) =>
  Console.log(`${status.padEnd(4)} ${label.padEnd(12)} ${detail}`);

const noLinks =
  "No GitHub checkouts found yet, so Pogon clones the repos it needs. Pogon finds checkouts in the folders you use Claude Code in and anywhere in your home folder; run pogon repo add <path> to add one somewhere else.";

const homeScanCheck = "10 minutes";
const firstSweep = "5 minutes";

type SweptManager = {
  readonly running: () => ReadonlyArray<string>;
  readonly finishing: () => ReadonlyArray<string>;
  readonly previews: () => ReadonlyArray<{ readonly taskId: string }>;
};

const keepSwept = <R>(input: {
  readonly root: string;
  readonly states: Effect.Effect<StatesClient, never, R>;
  readonly manager: SweptManager;
  readonly every: number;
  readonly idleAfter?: number;
}) =>
  Effect.gen(function* () {
    yield* Effect.sleep(firstSweep);
    while (true) {
      yield* sweepTasks({
        root: input.root,
        states: yield* input.states,
        busy: (taskId) =>
          input.manager.running().includes(taskId) ||
          input.manager.finishing().includes(taskId) ||
          input.manager.previews().some((preview) => preview.taskId === taskId),
        now: yield* Clock.currentTimeMillis,
        ...(input.idleAfter === undefined
          ? {}
          : { idleAfter: input.idleAfter }),
      }).pipe(
        Effect.flatMap((result) =>
          result.removed.length === 0
            ? Effect.void
            : Console.log(
                `Cleaned up ${result.removed.length} finished task worktrees.`,
              ),
        ),
        Effect.catch((error) =>
          Console.error(`Cleaning up task worktrees failed: ${error.message}`),
        ),
      );
      yield* Effect.sleep(input.every);
    }
  });

function sweepLines(root: string, result: SweepResult, dryRun: boolean) {
  const name = (tree: string) => relative(root, tree);
  return [
    ...result.removed.map(
      (entry) => `${dryRun ? "Would remove" : "Removed"} ${name(entry.tree)}`,
    ),
    ...result.kept.map((entry) => `Kept ${name(entry.tree)}: ${entry.reason}`),
  ];
}
const missScanTimeout = "30 seconds";

const pogonHome = Effect.gen(function* () {
  return localRoot(
    Option.getOrUndefined(
      yield* Config.String("POGON_HOME").pipe(Config.option),
    ),
  );
});

const discoveryOf = (
  roots: Effect.Effect<
    ReadonlyArray<string> | undefined,
    never,
    FileSystem.FileSystem | Path.Path
  >,
) =>
  Effect.gen(function* () {
    const home = homedir();
    return yield* makeDiscovery({
      home,
      claudeJson: claudeJsonPath(),
      cacheFile: discoveryFile(yield* configFile),
      skip: homeSkips(home, yield* pogonHome),
      roots,
    });
  });

const discoverFor = (config: { roots?: ReadonlyArray<string> }) =>
  Effect.gen(function* () {
    const discovery = yield* discoveryOf(Effect.succeed(config.roots));
    return yield* (yield* discovery.scannedAt) === 0
      ? discovery.full
      : discovery.quick;
  });

const rootsOf = (config: { roots?: ReadonlyArray<string> }) =>
  Effect.succeed([...(config.roots ?? [])]);

function preview(repos: ReadonlyArray<{ repo: string }>) {
  const names = repos.slice(0, 3).map((entry) => entry.repo);
  return repos.length > 3
    ? `${names.join(", ")} and ${repos.length - 3} more`
    : names.join(", ");
}

const doctor = Command.make(
  "doctor",
  {},
  Effect.fn(function* () {
    const problems: Array<string> = [];
    for (const tool of required) {
      const version = yield* commandOutput(tool.bin, ["--version"]);
      if (Option.isSome(version)) {
        yield* row("ok", tool.label, version.value);
      } else {
        problems.push(`Install ${tool.label} and run pogon doctor again.`);
        yield* row("miss", tool.label, "not found on PATH");
      }
    }
    const harnesses = yield* probeHarnesses();
    const claude = harnesses.find((harness) => harness.id === "claude");
    const codex = harnesses.find((harness) => harness.id === "codex");
    yield* row(
      claude ? "ok" : "miss",
      "Claude Code",
      claude?.version ?? "not found on PATH",
    );
    yield* row(
      codex?.signedIn === false ? "miss" : codex ? "ok" : "miss",
      "Codex",
      codex
        ? `${codex.version ?? "found"}${codex.signedIn === false ? ", not signed in: run codex login" : ""}`
        : "not found",
    );
    if (!claude && !codex) {
      problems.push(
        "Install Claude Code or Codex, sign in, and run pogon doctor again.",
      );
    }
    const browser = browserSetting(process.env.POGON_BROWSER);
    const chrome = browser.kind === "off" ? null : yield* findBrowser(browser);
    const npx = findNpx();
    yield* row(
      browser.kind === "off" || chrome ? "ok" : "miss",
      "Browser",
      browser.kind === "off"
        ? "off, POGON_BROWSER is off"
        : chrome
          ? `${chrome}, run with ${npx ? "npx" : "Pogon's own Bun"}`
          : "no Google Chrome or Chromium, so Claude can't open your app",
    );
    const config = yield* loadConfig;
    const auth = Option.flatMap(config, (value) =>
      Option.fromUndefinedOr(value.auth),
    );
    if (Option.isNone(config) || Option.isNone(auth)) {
      problems.push("Run pogon login to connect this machine.");
      yield* row("miss", "Pogon", "not logged in");
    } else {
      const identity = yield* whoami(
        config.value.server,
        auth.value.token,
      ).pipe(
        Effect.map((value) =>
          Option.some(`${value.hostname} in ${value.workspace.name}`),
        ),
        Effect.catch((error) =>
          Effect.sync(() => {
            problems.push(error.message);
            return Option.none<string>();
          }),
        ),
      );
      if (Option.isSome(identity)) {
        yield* row(
          "ok",
          "Pogon",
          `${identity.value} on ${config.value.server}`,
        );
      } else {
        yield* row("miss", "Pogon", "could not confirm the login");
      }
      const repos = mergeRepos(
        config.value.repos,
        yield* discoverFor(config.value),
      );
      if (repos.length === 0) {
        yield* row("ok", "Repos", "none linked, Pogon clones what it needs");
      } else {
        yield* row("ok", "Repos", `${repos.length} found: ${preview(repos)}`);
      }
      if (supportsService) {
        const service = yield* serviceStatus;
        yield* row(
          service.running ? "ok" : "miss",
          "Background",
          service.running
            ? `running, logs in ${service.logFile.replace(homedir(), "~")}`
            : "off, run pogon service install or pogon start",
        );
      }
    }
    if (problems.length > 0) return yield* new DoctorFailed({ problems });
    yield* Console.log("\nThis machine is ready to run Pogon tasks.");
  }),
).pipe(
  Command.withDescription(
    "Check Claude Code, Codex, git, the login and linked repos",
  ),
);

type LoginOptions = {
  readonly server: Option.Option<string>;
  readonly noOpen: boolean;
  readonly noService: boolean;
  readonly json: boolean;
};

const printEvent = (event: LoginEvent) => Console.log(loginLine(event));

const failJson = (message: string) =>
  printEvent({ event: "error", message }).pipe(
    Effect.andThen(
      Effect.sync(() => {
        process.exitCode = 1;
      }),
    ),
  );

const connect = Effect.fn(function* ({
  server,
  noOpen,
  noService,
  json,
}: LoginOptions) {
  const human = (line: string) => (json ? Effect.void : Console.log(line));
  const existing = yield* loadConfig;
  const fromEnv = yield* Config.String("POGON_SERVER").pipe(Config.option);
  const requested = Option.firstSomeOf([
    server,
    fromEnv,
    Option.map(existing, (config) => config.server),
  ]).pipe(Option.getOrElse(() => defaultServer));
  const origin = normalizeServer(requested);
  if (Option.isNone(origin)) {
    return yield* new CliFailure({
      message: `${requested} is not a valid server. Use https, or http only for localhost.`,
    });
  }
  const target = origin.value;
  const info = yield* machine;
  const device = yield* startDevice(target, {
    ...info,
    runnerVersion: pkg.version,
  });

  if (json) yield* printEvent(codeEvent(device));
  yield* human(`\nYour code is ${device.userCode}\n`);
  if (noOpen) {
    yield* human(`Approve it at ${device.verificationUrl}`);
  } else {
    yield* human(`Opening ${device.verificationUrl}`);
    yield* openInBrowser(device.verificationUrl);
  }
  yield* human("Waiting for you to approve it in the browser.");

  const deadline = (yield* Clock.currentTimeMillis) + device.expiresIn * 1000;
  while ((yield* Clock.currentTimeMillis) < deadline) {
    yield* Effect.sleep(`${device.interval} seconds`);
    const result = yield* pollDevice(target, device.deviceCode).pipe(
      Effect.catchTag("ServerUnreachable", () =>
        Effect.succeed({ _tag: "DevicePending" } as const),
      ),
    );
    switch (result._tag) {
      case "DevicePending":
        continue;
      case "DeviceDenied":
        return yield* new CliFailure({
          message: "The request was denied in the browser.",
        });
      case "DeviceExpired":
        return yield* new CliFailure({
          message: "The code expired. Run pogon login again.",
        });
      case "DeviceApproved": {
        const previous = Option.flatMap(existing, (config) =>
          config.server === target
            ? Option.fromUndefinedOr(config.auth)
            : Option.none(),
        );
        if (Option.isSome(previous)) {
          yield* signOut(target, previous.value.token).pipe(Effect.ignore);
        }
        yield* saveConfig({
          server: target,
          slots: Option.getOrUndefined(
            Option.flatMap(existing, (config) =>
              Option.fromUndefinedOr(config.slots),
            ),
          ),
          repos: Option.match(existing, {
            onNone: () => [],
            onSome: (config) => (config.server === target ? config.repos : []),
          }),
          auth: {
            token: result.token,
            runnerId: result.runnerId,
            hostname: info.hostname,
            workspace: result.workspace,
          },
        });
        if (json) {
          yield* printEvent(
            approvedEvent({
              runnerId: result.runnerId,
              hostname: info.hostname,
              workspace: result.workspace,
            }),
          );
        }
        yield* human(
          `\nConnected ${info.hostname} to ${result.workspace.name}.`,
        );
        const installed =
          supportsService && !noService
            ? yield* installService.pipe(
                Effect.catchTag("CliFailure", (failure) =>
                  human(failure.message).pipe(Effect.as(null)),
                ),
              )
            : null;
        if (installed) {
          if (json) {
            yield* printEvent({ event: "service", logFile: installed.logFile });
          }
          yield* human(
            `Pogon now runs in the background and finds your checkouts on its own. Logs go to ${installed.logFile}. Turn it off with pogon service uninstall.`,
          );
          if (installed.linger === false) yield* human(lingerHint);
        } else {
          yield* human("Next: run pogon start.");
        }
        return;
      }
    }
  }
  return yield* new CliFailure({
    message: "The code expired. Run pogon login again.",
  });
});

const login = Command.make(
  "login",
  {
    server: Flag.String("server").pipe(
      Flag.withDescription("Pogon server URL"),
      Flag.optional,
    ),
    noOpen: Flag.Boolean("no-open").pipe(
      Flag.withDescription("Print the approval link without opening a browser"),
      Flag.withDefault(false),
    ),
    noService: Flag.Boolean("no-service").pipe(
      Flag.withDescription("Don't keep the runner running in the background"),
      Flag.withDefault(false),
    ),
    json: Flag.Boolean("json").pipe(
      Flag.withDescription("Print one JSON event per line instead of text"),
      Flag.withDefault(false),
    ),
  },
  (options) =>
    options.json
      ? connect(options).pipe(
          Effect.catch((error) => failJson(error.message)),
          Effect.catchDefect((defect) => failJson(String(defect))),
        )
      : connect(options),
).pipe(Command.withDescription("Connect this machine to a Pogon workspace"));

const logout = Command.make(
  "logout",
  {},
  Effect.fn(function* () {
    const config = yield* requireLogin;
    yield* signOut(config.server, config.auth.token).pipe(
      Effect.catchTag("RunnerRevoked", () => Effect.void),
    );
    yield* saveConfig({ ...config, auth: undefined });
    yield* Console.log(
      `Disconnected ${config.auth.hostname} from ${config.auth.workspace.name}.`,
    );
  }),
).pipe(Command.withDescription("Sign this machine out and revoke its token"));

const clean = Command.make(
  "clean",
  {
    dryRun: Flag.Boolean("dry-run").pipe(
      Flag.withDescription("List what would be removed and remove nothing"),
      Flag.withDefault(false),
    ),
  },
  Effect.fn(function* ({ dryRun }) {
    const config = yield* requireLogin;
    const layout = localLayout(yield* pogonHome);
    const result = yield* sweepTasks({
      root: layout.tasks,
      states: statesClient(config.server, config.auth.token),
      busy: () => false,
      now: yield* Clock.currentTimeMillis,
      dryRun,
    }).pipe(
      Effect.mapError((error) => new CliFailure({ message: error.message })),
    );
    for (const line of sweepLines(layout.tasks, result, dryRun)) {
      yield* Console.log(line);
    }
    yield* Console.log(
      result.removed.length === 0
        ? "Nothing to clean up."
        : `${dryRun ? "Would remove" : "Removed"} ${result.removed.length} worktrees of archived tasks and tasks idle for two weeks. A follow-up sets its worktree up again.`,
    );
  }),
).pipe(
  Command.withDescription(
    "Remove worktrees of archived tasks and tasks idle for two weeks",
  ),
);

const repoAdd = Command.make(
  "add",
  {
    path: Argument.String("path").pipe(
      Argument.withDescription("A project folder, or a folder of checkouts"),
      Argument.withDefault("."),
    ),
  },
  Effect.fn(function* ({ path }) {
    const config = yield* requireLogin;
    const target = resolve(path);
    const root = yield* gitRoot(target);
    if (Option.isNone(root)) {
      const found = yield* discoverRepos([{ path: target, depth: 3 }]);
      if (found.length > 0) {
        const current = yield* rootsOf(config);
        yield* saveConfig({
          ...config,
          roots: [...current.filter((entry) => entry !== target), target],
        });
        yield* Console.log(
          `Pogon will look in ${target} from now on. Found ${found.length} ${found.length === 1 ? "repo" : "repos"}: ${preview(found)}.`,
        );
        return;
      }
    }
    const outcome = yield* linkFolder({
      path: target,
      local: false,
      runnerId: config.auth.runnerId,
      links: config.repos,
      skip: [yield* pogonHome],
    });
    if ("error" in outcome) {
      return yield* new CliFailure({ message: outcome.error });
    }
    yield* saveConfig({ ...config, repos: outcome.links });
    const { folder } = outcome;
    yield* Console.log(
      folder.github && folder.repo === folder.github
        ? `Linked ${folder.repo} to ${folder.path}.`
        : `Linked ${folder.path} as a local folder named ${folder.name}. Add it in Pogon with Add project, Local folder.`,
    );
  }),
).pipe(
  Command.withDescription(
    "Link a project folder, or add a folder Pogon should look in",
  ),
);

const repoList = Command.make(
  "list",
  {},
  Effect.fn(function* () {
    const config = yield* requireLogin;
    const repos = mergeRepos(config.repos, yield* discoverFor(config));
    if (repos.length === 0) {
      yield* Console.log(noLinks);
      return;
    }
    const width = Math.max(...repos.map((entry) => entry.repo.length));
    for (const entry of repos) {
      yield* Console.log(
        `${entry.repo.padEnd(width)}  ${entry.source.padEnd(6)}  ${entry.path}`,
      );
    }
  }),
).pipe(
  Command.withDescription("List the repos this machine can work on"),
  Command.withAlias("ls"),
);

const repoRemove = Command.make(
  "remove",
  {
    repo: Argument.String("repo").pipe(
      Argument.withDescription(
        "An owner/name you linked, or a folder you added",
      ),
    ),
  },
  Effect.fn(function* ({ repo }) {
    const config = yield* requireLogin;
    const folder = resolve(repo);
    const roots = yield* rootsOf(config);
    if (roots.includes(folder)) {
      const remaining = roots.filter((entry) => entry !== folder);
      yield* saveConfig({ ...config, roots: remaining });
      yield* Console.log(`Pogon stopped looking in ${folder} first.`);
      return;
    }
    const remaining = config.repos.filter(
      (entry) => entry.repo.toLowerCase() !== repo.toLowerCase(),
    );
    if (remaining.length === config.repos.length) {
      return yield* new CliFailure({
        message: `${repo} is not a linked repo or an added folder.`,
      });
    }
    yield* saveConfig({ ...config, repos: remaining });
    yield* Console.log(`Unlinked ${repo}.`);
  }),
).pipe(Command.withDescription("Unlink a repo"), Command.withAlias("rm"));

const repo = Command.make("repo").pipe(
  Command.withDescription(
    "See and add the repos this machine works on. Checkouts are found on their own",
  ),
  Command.withSubcommands([repoAdd, repoList, repoRemove]),
);

function helloFor(
  config: LoggedIn,
  slots: number,
  info: { hostname: string; os: string; arch: string },
  discovered: ReadonlyArray<RepoLink>,
  harnesses: ReadonlyArray<HarnessInfo>,
): RunnerHello {
  return {
    _tag: "RunnerHello",
    protocol: protocolVersion,
    runnerVersion: pkg.version,
    hostname: info.hostname,
    os: info.os,
    arch: info.arch,
    claudeVersion: harnesses.find((harness) => harness.id === "claude")
      ?.version,
    harnesses: harnesses.map(decorateHarness),
    slots,
    repos: mergeRepos(config.repos, discovered).map((entry) => entry.repo),
  };
}

const start = Command.make(
  "start",
  {
    slots: Flag.Int("slots").pipe(
      Flag.withDescription(`Tasks to run at once, 1 to ${maxSlots}`),
      Flag.optional,
    ),
    service: Flag.Boolean("service").pipe(
      Flag.withDescription("Run as the background service"),
      Flag.withDefault(false),
    ),
  },
  Effect.fn(function* ({ slots, service }) {
    const stored = yield* requireLogin;
    const identity = yield* whoami(stored.server, stored.auth.token).pipe(
      Effect.option,
    );
    const config: LoggedIn = Option.match(identity, {
      onNone: () => stored,
      onSome: (value) => ({
        ...stored,
        auth: {
          ...stored.auth,
          hostname: value.hostname,
          workspace: value.workspace,
        },
      }),
    });
    if (config.auth.workspace.name !== stored.auth.workspace.name) {
      yield* saveConfig(config);
    }
    const slotsFor = (current: LoggedIn) =>
      Option.firstSomeOf([slots, Option.fromUndefinedOr(current.slots)]).pipe(
        Option.getOrElse(() => defaultSlots),
      );
    const chosen = slotsFor(config);
    if (!Number.isInteger(chosen) || chosen < 1 || chosen > maxSlots) {
      return yield* new CliFailure({
        message: `Use between 1 and ${maxSlots} slots.`,
      });
    }
    if (Option.isSome(slots) && slots.value !== config.slots) {
      yield* saveConfig({ ...config, slots: slots.value });
    }
    const info = yield* machineBasics;
    yield* loadHarnessSettings;
    const harnesses = yield* harnessProbe;
    const layout = localLayout(yield* pogonHome);
    loadTaskFolders(layout);
    const currentConfig = requireLogin.pipe(Effect.orElseSucceed(() => config));
    const scanClones = discoverRepos([{ path: layout.clones, depth: 2 }]);
    const discovery = yield* discoveryOf(
      currentConfig.pipe(Effect.map((current) => current.roots)),
    );
    const cache = yield* Ref.make({
      at: yield* Clock.currentTimeMillis,
      found: yield* discovery.quick,
      clones: yield* scanClones,
    });
    const rescan = (current: LoggedIn, home = false) =>
      Effect.gen(function* () {
        const cached = yield* Ref.get(cache);
        const next = {
          at: yield* Clock.currentTimeMillis,
          found: yield* (
            home
              ? discovery.full.pipe(
                  Effect.timeoutOption(missScanTimeout),
                  Effect.flatMap(
                    Option.match({
                      onNone: () => discovery.ranked,
                      onSome: Effect.succeed,
                    }),
                  ),
                )
              : discovery.quick
          ).pipe(Effect.orElseSucceed(() => cached.found)),
          clones: yield* scanClones.pipe(
            Effect.orElseSucceed(() => cached.clones),
          ),
        };
        yield* Ref.set(cache, next);
        return next;
      });
    const scanHomeNow = Effect.gen(function* () {
      const found = yield* discovery.full;
      yield* Ref.update(cache, (cached) => ({ ...cached, found }));
    }).pipe(Effect.ignore);
    const misses = yield* Ref.make(new Map<string, number>());
    const checkout = (name: string, fresh = false) =>
      Effect.gen(function* () {
        const current = yield* currentConfig;
        const cached = findCheckout(
          mergeRepos(current.repos, (yield* Ref.get(cache)).found),
          name,
        );
        if (Option.isSome(cached) || isLocalRepo(name)) return cached;
        const key = name.toLowerCase();
        const now = yield* Clock.currentTimeMillis;
        const missedAt = (yield* Ref.get(misses)).get(key);
        if (!fresh && missedAt !== undefined && now - missedAt < rememberMiss) {
          return cached;
        }
        const rescanned = yield* rescan(current, true);
        const found = findCheckout(
          mergeRepos(current.repos, rescanned.found),
          name,
        );
        yield* Ref.update(misses, (known) => {
          const next = new Map(known);
          if (Option.isNone(found)) next.set(key, now);
          else next.delete(key);
          return next;
        });
        return found;
      });

    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* Effect.forkScoped(
          Effect.gen(function* () {
            yield* scanHomeNow;
            while (true) {
              yield* Effect.sleep(homeScanCheck);
              if (yield* discovery.due) yield* scanHomeNow;
            }
          }),
        );
        const outbox = yield* Queue.unbounded<RunnerMessage>();
        const commands = yield* makeCommandReport(outbox);
        yield* Effect.forkScoped(commands.watch);
        const manager = yield* makeTaskManager(outbox, {
          layout,
          attachments: { url: config.server, token: config.auth.token },
          checkout,
          reposChanged: Ref.update(cache, (cached) => ({ ...cached, at: 0 })),
          commands: commands.book,
        });
        const sessions = yield* makeAgentSessions({
          outbox,
          links: Effect.gen(function* () {
            const current = yield* currentConfig;
            return mergeRepos(current.repos, (yield* Ref.get(cache)).found);
          }),
        });
        const terminals = yield* makeTerminals(outbox, {
          layout,
          spawn: spawnPty,
          checkout: (name) => checkout(name),
        });
        yield* Effect.forkScoped(
          keepSwept({
            root: layout.tasks,
            states: currentConfig.pipe(
              Effect.map((current) =>
                statesClient(current.server, current.auth.token),
              ),
            ),
            manager,
            every: sweepEvery,
          }),
        );
        const usage = yield* makeClaudeUsage({ outbox });
        const providers = yield* makeProviders(outbox);
        const folders = yield* makeFolders({
          outbox,
          runnerId: config.auth.runnerId,
          links: currentConfig.pipe(Effect.map((current) => current.repos)),
          saveLinks: (links) =>
            Effect.gen(function* () {
              const current = yield* currentConfig;
              yield* saveConfig({ ...current, repos: [...links] });
            }),
          checkout: (name) => checkout(name, true),
          claudeJson: claudeJsonPath(),
          skip: [dirname(layout.tasks)],
          scratchGit: join(dirname(layout.tasks), ".folder-files"),
          linked: Ref.update(cache, (cached) => ({ ...cached, at: 0 })),
        });
        const profile = yield* startProfileSync({
          client: profileClient(config.server, config.auth.token),
          hostname: info.hostname,
          stateFile: join(dirname(yield* configFile), "profile-sync.json"),
          stateKey: `${config.server} ${config.auth.workspace.id}`,
          links: Effect.gen(function* () {
            const current = yield* currentConfig;
            return mergeRepos(current.repos, (yield* Ref.get(cache)).found);
          }),
        });
        const features = [
          providersFeature,
          claudeSessionsFeature,
          codexSessionsFeature,
          claudeUsageFeature,
          ultracodeFeature,
          fable52Feature,
          previewFeature,
          browserViewFeature,
          browserControlFeature,
          browserPickFeature,
          mcpFeature,
          addRepoFeature,
          pullRequestFeature,
          openPullFeature,
          publishCommitFeature,
          publishAnyFeature,
          retargetFeature,
          mergeFeature,
          profileSyncFeature,
          saferModeFeature,
          autoReviewFeature,
          waitingOnFeature,
          schedulesFeature,
          flowsFeature,
          stepBudgetFeature,
          backgroundTasksFeature,
          backgroundMovesFeature,
          steerFeature,
          agentCommandsFeature,
          localProjectsFeature,
          ...(supportsPty ? [terminalFeature] : []),
        ];
        const refreshHello = Effect.gen(function* () {
          const current = yield* currentConfig;
          const now = yield* Clock.currentTimeMillis;
          const cached = yield* Ref.get(cache);
          const repos =
            now - cached.at > rediscoverEvery ? yield* rescan(current) : cached;
          return {
            ...helloFor(
              current,
              slotsFor(current),
              info,
              [...repos.found, ...repos.clones],
              yield* harnesses,
            ),
            running: manager.running(),
            finishing: manager.finishing(),
            features,
            previews: manager.previews(),
          };
        });
        const initial = yield* refreshHello;
        yield* Console.log(
          `pogon ${pkg.version} on ${info.hostname} for ${config.auth.workspace.name}`,
        );
        yield* Console.log(
          initial.repos.length > 0
            ? `Found ${initial.repos.length} repos: ${preview(initial.repos.map((repo) => ({ repo })))}.`
            : noLinks,
        );
        yield* Console.log(`Task worktrees go in ${layout.tasks}.`);
        const found = initial.harnesses ?? [];
        yield* found.length === 0
          ? Console.error(noHarness)
          : Console.log(harnessLine(found));

        yield* runLink(config, initial, refreshHello, {
          outbox,
          replay: Effect.sync(() => manager.replay()),
          onRoom: (message) => {
            switch (message._tag) {
              case "ListClaudeSessions":
              case "ReadClaudeSession":
                return sessions.handle(message);
              case "GetClaudeUsage":
                return usage.handle(message);
              case "ConfigureHarness":
              case "UpdateHarness":
                return providers.handle(message);
              case "ProfileSync":
                return profile.handle(message);
              case "OpenTerminal":
              case "TerminalInput":
              case "ResizeTerminal":
              case "CloseTerminal":
                return terminals.handle(message);
              case "OpenForward":
                return Effect.void;
              case "LinkFolder":
              case "ListFolders":
              case "ListBranches":
              case "ListFiles":
              case "InitGit":
              case "ReadFile":
                return folders.handle(message);
              default:
                return manager.handle(message);
            }
          },
          onDisconnect: Effect.andThen(
            terminals.closeAll,
            commands.disconnected,
          ),
          welcomed: commands.welcomed,
        }).pipe(
          Effect.onInterrupt(() => Console.log("\nStopped.")),
          Effect.catch((error) =>
            service ? Console.error(error.message) : Effect.fail(error),
          ),
        );
      }),
    );
  }),
).pipe(Command.withDescription("Connect and wait for tasks"));

const machineServer = "http://pogon.internal";
const machineRoots = [{ path: "/work", depth: 2 }];
const machineSlots = 3;

const cloud = Command.make(
  "machine",
  {},
  Effect.fn(function* () {
    const server = yield* Config.String("POGON_SERVER").pipe(
      Config.withDefault(machineServer),
    );
    const slots = yield* Config.Int("POGON_SLOTS").pipe(
      Config.withDefault(machineSlots),
    );
    const identity = yield* whoami(server, "machine");
    const config: LoggedIn = {
      server,
      slots,
      repos: [],
      auth: {
        token: "machine",
        runnerId: identity.runnerId,
        hostname: identity.hostname,
        workspace: identity.workspace,
      },
    };
    const info = yield* machineBasics;
    yield* loadHarnessSettings;
    const harnesses = yield* harnessProbe;
    const scan = discoverRepos(machineRoots).pipe(
      Effect.orElseSucceed((): RepoLink[] => []),
    );
    const cache = yield* Ref.make({
      at: yield* Clock.currentTimeMillis,
      repos: yield* scan,
    });
    yield* Effect.scoped(
      Effect.gen(function* () {
        const outbox = yield* Queue.unbounded<RunnerMessage>();
        const commands = yield* makeCommandReport(outbox);
        yield* Effect.forkScoped(commands.watch);
        const manager = yield* makeTaskManager(outbox, {
          layout: machineLayout,
          attachments: { url: config.server, token: config.auth.token },
          reposChanged: Ref.update(cache, (cached) => ({ ...cached, at: 0 })),
          commands: commands.book,
        });
        yield* Effect.forkScoped(
          keepSwept({
            root: machineLayout.tasks,
            states: Effect.succeed(
              statesClient(config.server, config.auth.token),
            ),
            manager,
            every: machineSweepEvery,
            idleAfter: machineIdleAfter,
          }),
        );
        const usage = yield* makeClaudeUsage({ outbox });
        const providers = yield* makeProviders(outbox);
        const forwards = makeForwards({
          server: config.server,
          token: config.auth.token,
        });
        yield* Effect.addFinalizer(() => Effect.sync(forwards.closeAll));
        const refreshHello = Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          const cached = yield* Ref.get(cache);
          const repos = now - cached.at > 60_000 ? yield* scan : cached.repos;
          if (repos !== cached.repos) yield* Ref.set(cache, { at: now, repos });
          return {
            ...helloFor(config, slots, info, repos, yield* harnesses),
            running: manager.running(),
            finishing: manager.finishing(),
            features: [
              providersFeature,
              claudeUsageFeature,
              ultracodeFeature,
              fable52Feature,
              mcpFeature,
              addRepoFeature,
              pullRequestFeature,
              openPullFeature,
              publishCommitFeature,
              publishAnyFeature,
              retargetFeature,
              mergeFeature,
              saferModeFeature,
              autoReviewFeature,
              waitingOnFeature,
              schedulesFeature,
              flowsFeature,
              stepBudgetFeature,
              backgroundTasksFeature,
              backgroundMovesFeature,
              steerFeature,
              browserViewFeature,
              browserControlFeature,
              browserPickFeature,
              portForwardFeature,
              agentCommandsFeature,
            ],
            previews: manager.previews(),
          };
        });
        yield* Console.log(
          `pogon ${pkg.version} machine for ${config.auth.workspace.name}`,
        );
        const refuse = refuseAgentSessions(outbox);
        const refuseTerminal = refuseTerminals(outbox);
        yield* runLink(config, yield* refreshHello, refreshHello, {
          outbox,
          replay: Effect.sync(() => manager.replay()),
          onRoom: (message) => {
            switch (message._tag) {
              case "ListClaudeSessions":
              case "ReadClaudeSession":
                return refuse(message);
              case "GetClaudeUsage":
                return usage.handle(message);
              case "ConfigureHarness":
              case "UpdateHarness":
                return providers.handle(message);
              case "ProfileSync":
                return Effect.void;
              case "OpenTerminal":
              case "TerminalInput":
              case "ResizeTerminal":
              case "CloseTerminal":
                return refuseTerminal(message);
              case "OpenForward":
                return Effect.sync(() => forwards.open(message));
              case "LinkFolder":
              case "ListFolders":
              case "ListBranches":
              case "ListFiles":
              case "InitGit":
              case "ReadFile":
                return Effect.void;
              default:
                return manager.handle(message);
            }
          },
          onDisconnect: commands.disconnected,
          welcomed: commands.welcomed,
        });
      }),
    );
  }),
).pipe(Command.withDescription("Run as a Pogon cloud machine"));

const serviceInstall = Command.make(
  "install",
  {},
  Effect.fn(function* () {
    yield* requireLogin;
    const installed = yield* installService;
    yield* Console.log(
      `Pogon runs in the background now and starts when you log in. Logs go to ${installed.logFile}.`,
    );
    if (installed.linger === false) yield* Console.log(lingerHint);
  }),
).pipe(Command.withDescription("Keep the runner running in the background"));

const serviceUninstall = Command.make(
  "uninstall",
  {},
  Effect.fn(function* () {
    yield* uninstallService;
    yield* Console.log("Stopped the background runner and removed it.");
  }),
).pipe(Command.withDescription("Stop and remove the background runner"));

const serviceShow = Command.make(
  "status",
  {},
  Effect.fn(function* () {
    const status = yield* serviceStatus;
    yield* Console.log(
      status.running
        ? `Running in the background. Logs: ${status.logFile}`
        : status.installed
          ? `Installed but not running. Check ${status.logFile}.`
          : "Not installed. Run pogon service install.",
    );
  }),
).pipe(Command.withDescription("Show whether the background runner is on"));

const serviceCommand = Command.make("service").pipe(
  Command.withDescription("Run Pogon in the background on macOS and Linux"),
  Command.withSubcommands([serviceInstall, serviceUninstall, serviceShow]),
);

const upgradeCommand = Command.make(
  "upgrade",
  {},
  Effect.fn(function* () {
    if (!runsCompiled()) {
      return yield* new CliFailure({
        message:
          "This pogon runs from source. Pull and rebuild it instead of upgrading.",
      });
    }
    const fs = yield* FileSystem.FileSystem;
    const target = yield* fs
      .realPath(process.execPath)
      .pipe(Effect.orElseSucceed(() => process.execPath));
    if (bundledWithApp(target)) {
      yield* Console.log(
        "This pogon comes with the Pogon app, which updates it. Use Check for Updates in the app menu.",
      );
      return;
    }
    const platform = cliPlatformFor(process.platform, process.arch);
    if (!platform) {
      return yield* new CliFailure({
        message: `pogon upgrade works on macOS and Linux, not ${process.platform}-${process.arch}.`,
      });
    }
    const base = (yield* Config.String("POGON_DOWNLOAD_URL").pipe(
      Config.withDefault(downloadBase),
    )).replace(/\/+$/, "");
    const result = yield* upgrade({
      base,
      current: pkg.version,
      platform,
      target,
    });
    switch (result._tag) {
      case "Current":
        yield* Console.log(`pogon ${result.version} is the latest version.`);
        return;
      case "Ahead":
        yield* Console.log(
          `pogon ${result.version} is newer than the latest release, ${result.latest}. Nothing to do.`,
        );
        return;
      case "Upgraded":
        yield* Console.log(
          `Upgraded pogon from ${result.from} to ${result.to} at ${target}.`,
        );
        if (supportsService && (yield* serviceStatus).running) {
          yield* Console.log(
            `The background runner keeps running ${result.from} until it restarts. Run pogon service install to restart it now.`,
          );
        }
    }
  }),
).pipe(Command.withDescription("Install the latest pogon over this one"));

Command.make("pogon").pipe(
  Command.withDescription(
    "Run Pogon tasks with Claude Code or Codex on this machine",
  ),
  Command.withSubcommands([
    login,
    start,
    repo,
    serviceCommand,
    doctor,
    upgradeCommand,
    clean,
    logout,
    cloud,
  ]),
  Command.run({ version: pkg.version }),
  Effect.catchTags({
    CliFailure: exitWith,
    DoctorFailed: exitWith,
    NotLoggedIn: exitWith,
    RunnerRevoked: (error) =>
      forgetLogin.pipe(Effect.ignore, Effect.andThen(exitWith(error))),
    ServerUnreachable: exitWith,
  }),
  Effect.provide(
    Layer.mergeAll(
      BunServices.layer,
      FetchHttpClient.layer,
      BunSocket.layerWebSocketConstructor,
    ),
  ),
  BunRuntime.runMain,
);
