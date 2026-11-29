import { createHash } from "node:crypto";
import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";
import { outputTail } from "@pogon/protocol";
import {
  Clock,
  Effect,
  Fiber,
  FileSystem,
  Option,
  Path,
  Schema,
  Semaphore,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import {
  type Copier,
  dependencyPaths,
  ignoredPaths,
  machineCopiers,
  seedFolders,
} from "./dependencies";
import { gitValue, run } from "./git";
import { cleanOutput, maskSecrets, type ShellOutcome, shellEnv } from "./shell";

type Services =
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | Path.Path;

export type NodeTool = "pnpm" | "yarn" | "yarn-classic" | "npm" | "bun";
export type PythonTool = "uv" | "pip";
export type Tool = NodeTool | PythonTool;

export const setupScript = ".pogon/setup.sh";
export const installTimeoutMs = 10 * 60_000;
export const environmentTimeoutMs = 3 * 60_000;
export const retryFailedAfterMs = 30 * 60_000;
const recordName = "pogon-dependencies.json";
const keyVersion = "pogon-dependencies-1";
const tailLines = 15;
const requirementFiles = ["requirements.txt", "requirements-dev.txt"];

const nodeLocks: Record<NodeTool, ReadonlyArray<string>> = {
  pnpm: ["pnpm-lock.yaml"],
  bun: ["bun.lock", "bun.lockb"],
  yarn: ["yarn.lock"],
  "yarn-classic": ["yarn.lock"],
  npm: ["package-lock.json", "npm-shrinkwrap.json"],
};

export const keyPaths = [
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  ".npmrc",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  ".yarnrc",
  ".yarnrc.yml",
  ".yarn/patches",
  "bun.lock",
  "bun.lockb",
  "bunfig.toml",
  "patches",
  "uv.lock",
  "pyproject.toml",
  ".python-version",
  ...requirementFiles,
  setupScript,
];

export const toolNames: Record<Tool, string> = {
  pnpm: "pnpm",
  yarn: "Yarn",
  "yarn-classic": "Yarn",
  npm: "npm",
  bun: "Bun",
  uv: "uv",
  pip: "pip",
};

export function treeNames(listing: string) {
  return new Set(
    listing
      .split("\n")
      .map((line) => line.split("\t")[1] ?? "")
      .filter(Boolean),
  );
}

export function dependencyKey(listing: string, tools: ReadonlyArray<string>) {
  return createHash("sha256")
    .update(`${keyVersion}\n${tools.join(",")}\n${listing.trim()}`)
    .digest("hex");
}

function declaredTool(packageManager: string | undefined): NodeTool | null {
  const match = /^(pnpm|yarn|npm|bun)@(\d+)?/.exec(
    packageManager?.trim() ?? "",
  );
  if (!match) return null;
  if (match[1] !== "yarn") return match[1] as NodeTool;
  return Number(match[2] ?? "1") >= 2 ? "yarn" : "yarn-classic";
}

export function packageManagerOf(packageJson: string | null) {
  if (!packageJson) return undefined;
  try {
    const value = (JSON.parse(packageJson) as { packageManager?: unknown })
      .packageManager;
    return typeof value === "string" ? value : undefined;
  } catch {
    return undefined;
  }
}

export function nodeTool(
  names: ReadonlySet<string>,
  packageManager?: string,
): NodeTool | undefined {
  const has = (tool: NodeTool) =>
    nodeLocks[tool].some((file) => names.has(file));
  const declared = declaredTool(packageManager);
  if (declared && has(declared)) return declared;
  if (has("pnpm")) return "pnpm";
  if (has("bun")) return "bun";
  if (has("yarn")) return names.has(".yarnrc.yml") ? "yarn" : "yarn-classic";
  if (has("npm")) return "npm";
  return undefined;
}

export function pythonTool(names: ReadonlySet<string>): PythonTool | undefined {
  if (names.has("uv.lock")) return "uv";
  if (names.has("requirements.txt")) return "pip";
  return undefined;
}

function requirements(names: ReadonlySet<string>) {
  return requirementFiles
    .filter((file) => names.has(file))
    .map((file) => `-r ${file}`)
    .join(" ");
}

export function installCommand(tool: Tool, names: ReadonlySet<string>) {
  switch (tool) {
    case "pnpm":
      return "corepack pnpm install --frozen-lockfile --prefer-offline";
    case "yarn":
      return "corepack yarn install --immutable";
    case "yarn-classic":
      return "corepack yarn install --frozen-lockfile --prefer-offline";
    case "npm":
      return "npm ci --prefer-offline --no-audit --no-fund";
    case "bun":
      return "bun install --frozen-lockfile";
    case "uv":
      return "uv sync --frozen";
    case "pip":
      return `uv venv --seed .venv && uv pip install --python .venv/bin/python ${requirements(names)}`;
  }
}

export function toolBinary(tool: Tool) {
  if (tool === "uv" || tool === "pip") return "uv";
  if (tool === "npm") return "npm";
  if (tool === "bun") return "bun";
  return "corepack";
}

export function onPath(bin: string, pathValue = process.env.PATH ?? "") {
  return pathValue
    .split(delimiter)
    .filter(Boolean)
    .some((dir) => {
      try {
        accessSync(join(dir, bin), constants.X_OK);
        return true;
      } catch {
        return false;
      }
    });
}

export function installEnv(base: Readonly<Record<string, string | undefined>>) {
  const { env, secrets } = shellEnv(base, false);
  return {
    env: {
      ...env,
      CI: "1",
      COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
      COREPACK_ENABLE_STRICT: "0",
    },
    secrets,
  };
}

export type CommandRunner = (input: {
  readonly command: string;
  readonly cwd: string;
  readonly timeout: number;
}) => Effect.Effect<ShellOutcome, never, Services>;

const keptOutput = 24_000;
const shownOutput = 6_000;

export const commandRunner =
  (base: Readonly<Record<string, string | undefined>>): CommandRunner =>
  (input) => {
    const { env, secrets } = installEnv(base);
    let raw = "";
    const exec = Effect.scoped(
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const handle = yield* spawner.spawn(
          ChildProcess.make("/bin/sh", ["-c", input.command], {
            cwd: input.cwd,
            env,
            extendEnv: false,
            stdin: "ignore",
            forceKillAfter: "2 seconds",
          }),
        );
        const reader = yield* Stream.decodeText(handle.all).pipe(
          Stream.runForEach((chunk) =>
            Effect.sync(() => {
              raw = (raw + chunk).slice(-keptOutput);
            }),
          ),
          Effect.forkChild,
        );
        const code = yield* handle.exitCode;
        yield* Fiber.join(reader).pipe(
          Effect.timeoutOption("1 second"),
          Effect.ignore,
        );
        return { exitCode: Number(code) };
      }),
    ).pipe(
      Effect.timeoutOption(input.timeout),
      Effect.map((ending) =>
        Option.getOrElse(ending, () => ({ timedOut: true as const })),
      ),
      Effect.orElseSucceed(() => ({
        error: "Pogon couldn't start it.",
      })),
    );
    return exec.pipe(
      Effect.map((ending): ShellOutcome => {
        const tail = outputTail(
          maskSecrets(cleanOutput(raw), secrets),
          shownOutput,
        );
        return { output: tail.text, truncated: tail.truncated, ...ending };
      }),
    );
  };

export const shellRunner = commandRunner(process.env);

export function took(ms: number) {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const rest = seconds % 60;
  return `${Math.floor(seconds / 60)}m${rest ? ` ${rest}s` : ""}`;
}

export function outputLines(output: string, count = tailLines) {
  return output
    .trimEnd()
    .split("\n")
    .slice(-count)
    .join("\n")
    .replaceAll("```", "'''");
}

export function failureLine(what: string, outcome: ShellOutcome, ms: number) {
  const tail = outputLines(outcome.output);
  const reason = outcome.timedOut
    ? `took longer than ${took(ms)}, so Pogon stopped it`
    : outcome.error
      ? `couldn't run: ${outcome.error}`
      : `failed with exit code ${outcome.exitCode ?? "unknown"}`;
  const line = `${what} ${reason}. The task starts without it.`;
  return tail ? `${line} The last lines:\n\n\`\`\`\n${tail}\n\`\`\`` : line;
}

const Step = Schema.Struct({
  tool: Schema.String,
  ok: Schema.Boolean,
});

const InstallRecord = Schema.Struct({
  key: Schema.String,
  at: Schema.Number,
  steps: Schema.Array(Step),
  outputs: Schema.Array(Schema.String),
});

export type InstallRecord = typeof InstallRecord.Type;

const decodeRecord = Schema.decodeUnknownOption(
  Schema.fromJsonString(InstallRecord),
);

const recordPath = (clone: string) => join(clone, ".git", recordName);

export const loadInstallRecord = Effect.fnUntraced(function* (clone: string) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs
    .readFileString(recordPath(clone))
    .pipe(Effect.orElseSucceed(() => ""));
  return Option.getOrNull(decodeRecord(text));
});

const saveInstallRecord = Effect.fnUntraced(function* (
  clone: string,
  record: InstallRecord,
) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs
    .writeFileString(recordPath(clone), JSON.stringify(record))
    .pipe(Effect.ignore);
});

export type InstallPlan = {
  readonly commit: string;
  readonly names: ReadonlySet<string>;
  readonly node: NodeTool | undefined;
  readonly python: PythonTool | undefined;
  readonly setup: boolean;
  readonly key: string;
};

export const planInstall = Effect.fnUntraced(function* (
  clone: string,
  commit: string,
) {
  const listing =
    (yield* gitValue(["ls-tree", commit, "--", ...keyPaths], clone)) ?? "";
  const names = treeNames(listing);
  const packageJson = names.has("package.json")
    ? yield* gitValue(["show", `${commit}:package.json`], clone)
    : null;
  const node = nodeTool(names, packageManagerOf(packageJson));
  const python = pythonTool(names);
  const setup = names.has(setupScript);
  if (!node && !python && !setup) return null;
  const tools = [node, python, setup ? "setup" : undefined].filter(
    (tool): tool is string => Boolean(tool),
  );
  return {
    commit,
    names,
    node,
    python,
    setup,
    key: dependencyKey(listing, tools),
  } satisfies InstallPlan;
});

export type InstallOptions = {
  readonly runner?: CommandRunner;
  readonly copiers?: ReadonlyArray<Copier>;
  readonly label?: string;
  readonly available?: (bin: string) => boolean;
};

const locks = new Map<string, Semaphore.Semaphore>();

const lockFor = (clone: string) => {
  let lock = locks.get(clone);
  if (!lock) {
    lock = Semaphore.makeUnsafe(1);
    locks.set(clone, lock);
  }
  return lock;
};

export const withCloneLock = <A, E, R>(
  clone: string,
  effect: Effect.Effect<A, E, R>,
) => lockFor(clone).withPermits(1)(effect);

const isPython = (tool: Tool): tool is PythonTool =>
  tool === "uv" || tool === "pip";

const subject = (label: string | undefined, python = false) => {
  const kind = python ? "Python dependencies" : "dependencies";
  return label ? `${label}'s ${kind}` : kind;
};

const inRepo = (label: string | undefined) => (label ? ` in ${label}` : "");

function isEnv(entry: string) {
  const name = entry.split("/").at(-1) ?? "";
  return name === ".env" || name.startsWith(".env.");
}

function isDependencyFolder(entry: string) {
  const name = entry.split("/").at(-1) ?? "";
  return name === "node_modules" || name === ".venv";
}

export function madeBySetup(before: string, after: string) {
  const known = new Set(before.split("\0"));
  return after
    .split("\0")
    .filter((entry) => entry && !known.has(entry))
    .map((entry) => entry.replace(/\/$/, ""))
    .filter((entry) => !isEnv(entry) && !isDependencyFolder(entry));
}

const stepOk = (record: InstallRecord | null, tool: string | undefined) =>
  Boolean(tool && record?.steps.some((step) => step.tool === tool && step.ok));

const install = Effect.fnUntraced(function* (
  clone: string,
  plan: InstallPlan,
  previous: InstallRecord | null,
  options: InstallOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const runner = options.runner ?? shellRunner;
  const available = options.available ?? ((bin: string) => onPath(bin));
  const notes: string[] = [];
  const checkout = yield* run(
    "git",
    ["checkout", "--quiet", "--force", "--detach", plan.commit],
    clone,
  ).pipe(Effect.orElseSucceed(() => ({ code: 1, stdout: "", stderr: "" })));
  if (checkout.code !== 0) {
    const detail = outputLines(checkout.stderr || checkout.stdout, 5);
    notes.push(
      `Pogon couldn't check out ${plan.commit.slice(0, 8)} in its clone to install ${subject(options.label)}, so the task starts without them.${detail ? `\n\n\`\`\`\n${detail}\n\`\`\`` : ""}`,
    );
    return { notes, record: null };
  }
  const steps: Array<{ tool: string; ok: boolean }> = [];
  for (const tool of [plan.node, plan.python]) {
    if (!tool) continue;
    const name = toolNames[tool];
    const what = `${subject(options.label, isPython(tool))} with ${name}`;
    if (!available(toolBinary(tool))) {
      notes.push(
        `${toolBinary(tool)} isn't on this machine, so Pogon skipped installing ${what}.`,
      );
      steps.push({ tool, ok: false });
      continue;
    }
    if (tool === "pip") {
      yield* fs
        .remove(join(clone, ".venv"), { recursive: true })
        .pipe(Effect.ignore);
    }
    const started = yield* Clock.currentTimeMillis;
    const outcome = yield* runner({
      command: installCommand(tool, plan.names),
      cwd: clone,
      timeout: installTimeoutMs,
    });
    const ms = (yield* Clock.currentTimeMillis) - started;
    const ok = outcome.exitCode === 0;
    steps.push({ tool, ok });
    notes.push(
      ok
        ? `Installed ${what} in ${took(ms)}.`
        : failureLine(
            `Installing ${what}`,
            outcome,
            outcome.timedOut ? installTimeoutMs : ms,
          ),
    );
  }
  let outputs: string[] = [];
  if (plan.setup) {
    if (steps.every((step) => step.ok)) {
      for (const entry of previous?.outputs ?? []) {
        yield* fs
          .remove(join(clone, entry), { recursive: true })
          .pipe(Effect.ignore);
      }
      const before = (yield* ignoredPaths(clone)) ?? "";
      const started = yield* Clock.currentTimeMillis;
      const outcome = yield* runner({
        command: `bash ${setupScript}`,
        cwd: clone,
        timeout: installTimeoutMs,
      });
      const ms = (yield* Clock.currentTimeMillis) - started;
      const ok = outcome.exitCode === 0;
      steps.push({ tool: "setup", ok });
      if (ok) outputs = madeBySetup(before, (yield* ignoredPaths(clone)) ?? "");
      notes.push(
        ok
          ? `Ran ${setupScript}${inRepo(options.label)} in ${took(ms)}.`
          : failureLine(
              `Running ${setupScript}${inRepo(options.label)}`,
              outcome,
              outcome.timedOut ? installTimeoutMs : ms,
            ),
      );
    } else {
      steps.push({ tool: "setup", ok: false });
      notes.push(
        `Pogon skipped ${setupScript}${inRepo(options.label)}, since the install before it failed.`,
      );
    }
  }
  const record: InstallRecord = {
    key: plan.key,
    at: yield* Clock.currentTimeMillis,
    steps,
    outputs,
  };
  yield* saveInstallRecord(clone, record);
  return { notes, record };
});

export const installInClone = Effect.fnUntraced(function* (
  clone: string,
  commit: string,
  options: InstallOptions = {},
) {
  const plan = yield* planInstall(clone, commit);
  if (!plan) return { notes: [] as string[], record: null, plan };
  const previous = yield* loadInstallRecord(clone);
  if (previous?.key === plan.key) {
    const ok = previous.steps.every((step) => step.ok);
    if (ok) {
      return {
        notes: [
          options.label
            ? `${options.label}'s dependencies are up to date.`
            : "Dependencies are up to date.",
        ],
        record: previous,
        plan,
      };
    }
    const now = yield* Clock.currentTimeMillis;
    if (now - previous.at < retryFailedAfterMs) {
      return {
        notes: [
          `Pogon skipped installing ${subject(options.label)}, since it failed for this lockfile ${took(now - previous.at)} ago.`,
        ],
        record: previous,
        plan,
      };
    }
  }
  const installed = yield* install(clone, plan, previous, options);
  return { ...installed, plan };
});

export const warmDependencies = Effect.fnUntraced(function* (
  clone: string,
  options: InstallOptions = {},
) {
  const commit = yield* gitValue(["rev-parse", "HEAD"], clone);
  if (!commit) return;
  yield* withCloneLock(clone, installInClone(clone, commit, options));
});

const environmentCommand = (tool: PythonTool, names: ReadonlySet<string>) =>
  tool === "uv" ? "uv sync --frozen" : installCommand(tool, names);

export const readyDependencies = Effect.fnUntraced(function* (
  clone: string,
  tree: string,
  options: InstallOptions = {},
) {
  const commit = yield* gitValue(["rev-parse", "HEAD"], tree);
  if (!commit) return [] as string[];
  const prepared = yield* withCloneLock(
    clone,
    Effect.gen(function* () {
      const installed = yield* installInClone(clone, commit, options);
      const { record, plan } = installed;
      if (!record || !plan) return { ...installed, seededNote: null };
      const entries = [
        ...(stepOk(record, plan.node)
          ? dependencyPaths((yield* ignoredPaths(clone)) ?? "")
          : []),
        ...(stepOk(record, "setup") ? record.outputs : []),
      ];
      const missing: string[] = [];
      if (entries.length > 0) {
        const seeded = yield* seedFolders(
          clone,
          tree,
          entries,
          options.copiers ?? machineCopiers,
        );
        const path = yield* Path.Path;
        const fs = yield* FileSystem.FileSystem;
        const exists = (target: string) =>
          fs.exists(target).pipe(Effect.orElseSucceed(() => false));
        for (const entry of entries) {
          const to = path.join(tree, entry);
          if (seeded.seeded.includes(entry) || (yield* exists(to))) continue;
          if (yield* exists(path.dirname(to))) missing.push(entry);
        }
      }
      return {
        ...installed,
        seededNote:
          missing.length > 0
            ? `Pogon couldn't copy ${missing.join(", ")} into the task's worktree${options.label ? ` of ${options.label}` : ""}.`
            : null,
      };
    }),
  );
  const notes = [...prepared.notes];
  if (prepared.seededNote) notes.push(prepared.seededNote);
  const python = prepared.plan?.python;
  if (python && stepOk(prepared.record, python)) {
    const runner = options.runner ?? shellRunner;
    const started = yield* Clock.currentTimeMillis;
    const outcome = yield* runner({
      command: environmentCommand(python, prepared.plan?.names ?? new Set()),
      cwd: tree,
      timeout: environmentTimeoutMs,
    });
    if (outcome.exitCode !== 0) {
      const ms = (yield* Clock.currentTimeMillis) - started;
      notes.push(
        failureLine(
          `Making the task's Python environment${options.label ? ` for ${options.label}` : ""} with ${toolNames[python]}`,
          outcome,
          outcome.timedOut ? environmentTimeoutMs : ms,
        ),
      );
    }
  }
  return notes;
});
