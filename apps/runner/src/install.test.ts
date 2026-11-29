import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as BunChildProcessSpawner from "@effect/platform-bun/BunChildProcessSpawner";
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import * as BunPath from "@effect/platform-bun/BunPath";
import type { RunTask } from "@pogon/protocol";
import { Effect, type FileSystem, Layer, type Path } from "effect";
import type { ChildProcessSpawner } from "effect/process";
import { afterAll, describe, expect, it } from "vite-plus/test";
import type { Copier } from "./dependencies";
import {
  type CommandRunner,
  commandRunner,
  dependencyKey,
  failureLine,
  installCommand,
  installEnv,
  loadInstallRecord,
  madeBySetup,
  nodeTool,
  planInstall,
  pythonTool,
  readyDependencies,
  setupScript,
  took,
  treeNames,
  warmDependencies,
} from "./install";
import type { WorkLayout } from "./layout";
import { prepareRepo } from "./tasks";
import { spawnTimeout } from "./test-git";

const services = BunChildProcessSpawner.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
);

const root = mkdtempSync(join(tmpdir(), "pogon-install-"));
const config = join(root, "gitconfig");
const outer = {
  global: process.env.GIT_CONFIG_GLOBAL,
  system: process.env.GIT_CONFIG_NOSYSTEM,
};
writeFileSync(
  config,
  "[user]\n\tname = Northwind\n\temail = dev@northwind.test\n[commit]\n\tgpgsign = false\n[init]\n\tdefaultBranch = main\n",
);
process.env.GIT_CONFIG_GLOBAL = config;
process.env.GIT_CONFIG_NOSYSTEM = "1";
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  if (outer.global === undefined) delete process.env.GIT_CONFIG_GLOBAL;
  else process.env.GIT_CONFIG_GLOBAL = outer.global;
  if (outer.system === undefined) delete process.env.GIT_CONFIG_NOSYSTEM;
  else process.env.GIT_CONFIG_NOSYSTEM = outer.system;
}, spawnTimeout);

function sh(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function write(dir: string, files: Record<string, string>) {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(join(dir, file, ".."), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
}

function commit(dir: string, files: Record<string, string>) {
  write(dir, files);
  sh(dir, "add", "-A");
  sh(dir, "commit", "-q", "-m", "Change");
  return sh(dir, "rev-parse", "HEAD");
}

let count = 0;

function cloneWith(files: Record<string, string>) {
  count += 1;
  const clone = join(root, `clone-${count}`);
  mkdirSync(clone, { recursive: true });
  sh(clone, "init", "-q");
  commit(clone, {
    ".gitignore": "node_modules\n.venv\n.env*\ngenerated\n",
    ...files,
  });
  return clone;
}

function worktree(clone: string, name = "tree") {
  count += 1;
  const tree = join(root, `${name}-${count}`);
  sh(clone, "worktree", "add", "-q", "--detach", tree, "HEAD");
  return tree;
}

function runEffect<A, E>(
  effect: Effect.Effect<
    A,
    E,
    ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path
  >,
) {
  return Effect.runPromise(effect.pipe(Effect.provide(services)));
}

type Call = { command: string; cwd: string };

function fakeRunner(
  answer: (call: Call) => {
    exitCode?: number;
    output?: string;
    timedOut?: boolean;
  } = () => ({}),
) {
  const calls: Call[] = [];
  const runner: CommandRunner = (input) =>
    Effect.sync(() => {
      const call = { command: input.command, cwd: input.cwd };
      calls.push(call);
      const reply = answer(call);
      const failed = reply.exitCode !== undefined && reply.exitCode !== 0;
      if (!failed && !reply.timedOut && !input.command.startsWith("bash")) {
        mkdirSync(join(input.cwd, "node_modules", "left-pad"), {
          recursive: true,
        });
        writeFileSync(
          join(input.cwd, "node_modules", "left-pad", "index.js"),
          `module.exports = ${JSON.stringify(input.command)};\n`,
        );
      }
      return {
        output: reply.output ?? "",
        truncated: false,
        ...(reply.timedOut
          ? { timedOut: true as const }
          : { exitCode: reply.exitCode ?? 0 }),
      };
    });
  return { runner, calls };
}

const always = () => true;

const pnpmFiles = {
  "package.json": '{"name":"northwind","packageManager":"pnpm@10.32.1"}\n',
  "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
};

describe("detecting the package manager", { timeout: spawnTimeout }, () => {
  it("reads lockfiles at the root", () => {
    expect(nodeTool(new Set(["package.json", "pnpm-lock.yaml"]))).toBe("pnpm");
    expect(nodeTool(new Set(["package-lock.json"]))).toBe("npm");
    expect(nodeTool(new Set(["npm-shrinkwrap.json"]))).toBe("npm");
    expect(nodeTool(new Set(["bun.lock"]))).toBe("bun");
    expect(nodeTool(new Set(["bun.lockb"]))).toBe("bun");
    expect(nodeTool(new Set(["yarn.lock"]))).toBe("yarn-classic");
    expect(nodeTool(new Set(["yarn.lock", ".yarnrc.yml"]))).toBe("yarn");
    expect(nodeTool(new Set(["package.json"]))).toBeUndefined();
  });

  it("prefers the packageManager field when its lockfile is there", () => {
    const both = new Set(["yarn.lock", "package-lock.json"]);
    expect(nodeTool(both)).toBe("yarn-classic");
    expect(nodeTool(both, "npm@11.1.0")).toBe("npm");
    expect(nodeTool(new Set(["yarn.lock"]), "yarn@4.5.0")).toBe("yarn");
    expect(nodeTool(new Set(["yarn.lock"]), "yarn@1.22.22")).toBe(
      "yarn-classic",
    );
    expect(nodeTool(new Set(["pnpm-lock.yaml"]), "yarn@4.5.0")).toBe("pnpm");
  });

  it("covers Python with uv or a requirements file", () => {
    expect(pythonTool(new Set(["uv.lock", "pyproject.toml"]))).toBe("uv");
    expect(pythonTool(new Set(["requirements.txt"]))).toBe("pip");
    expect(pythonTool(new Set(["pyproject.toml"]))).toBeUndefined();
  });

  it("installs from the lockfile without changing it", () => {
    const names = new Set(["requirements.txt", "requirements-dev.txt"]);
    expect(installCommand("pnpm", names)).toBe(
      "corepack pnpm install --frozen-lockfile --prefer-offline",
    );
    expect(installCommand("yarn", names)).toBe(
      "corepack yarn install --immutable",
    );
    expect(installCommand("yarn-classic", names)).toBe(
      "corepack yarn install --frozen-lockfile --prefer-offline",
    );
    expect(installCommand("npm", names)).toBe(
      "npm ci --prefer-offline --no-audit --no-fund",
    );
    expect(installCommand("bun", names)).toBe("bun install --frozen-lockfile");
    expect(installCommand("uv", names)).toBe("uv sync --frozen");
    expect(installCommand("pip", names)).toBe(
      "uv venv --seed .venv && uv pip install --python .venv/bin/python -r requirements.txt -r requirements-dev.txt",
    );
  });

  it("keeps tokens out of the install's environment", () => {
    const { env, secrets } = installEnv({
      PATH: "/usr/bin",
      GH_TOKEN: "ghs_1234567890abcdef",
      POGON_TOKEN: "pogon_secret_value",
    });
    expect(env).toEqual({
      PATH: "/usr/bin",
      CI: "1",
      COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
      COREPACK_ENABLE_STRICT: "0",
    });
    expect(secrets).toContain("pogon_secret_value");
  });

  it("finds the tools in a real repo's commit", async () => {
    const clone = cloneWith({
      ...pnpmFiles,
      "uv.lock": "version = 1\n",
      "pyproject.toml": "[project]\nname = 'northwind'\n",
      [setupScript]: "echo ready\n",
      "apps/web/package-lock.json": "{}\n",
    });
    const plan = await runEffect(
      planInstall(clone, sh(clone, "rev-parse", "HEAD")),
    );
    expect(plan).toMatchObject({ node: "pnpm", python: "uv", setup: true });
    expect([...(plan?.names ?? [])].toSorted()).toEqual([
      ".pogon/setup.sh",
      "package.json",
      "pnpm-lock.yaml",
      "pyproject.toml",
      "uv.lock",
    ]);
  });

  it("leaves a repo without a lockfile alone", async () => {
    const clone = cloneWith({ "package.json": "{}\n", "README.md": "hi\n" });
    const tree = worktree(clone);
    const { runner, calls } = fakeRunner();
    const notes = await runEffect(
      readyDependencies(clone, tree, { runner, available: always }),
    );
    expect(notes).toEqual([]);
    expect(calls).toEqual([]);
  });
});

describe("the dependency key", { timeout: spawnTimeout }, () => {
  it("changes with the lockfile and nothing else", async () => {
    const clone = cloneWith({ ...pnpmFiles, "src/index.ts": "export {};\n" });
    const first = await runEffect(
      planInstall(clone, sh(clone, "rev-parse", "HEAD")),
    );
    const code = commit(clone, { "src/index.ts": "export const a = 1;\n" });
    const second = await runEffect(planInstall(clone, code));
    const locked = commit(clone, {
      "pnpm-lock.yaml": "lockfileVersion: '9.1'\n",
    });
    const third = await runEffect(planInstall(clone, locked));
    expect(second?.key).toBe(first?.key);
    expect(third?.key).not.toBe(first?.key);
  });

  it("hashes the listing with the tools", () => {
    const listing = "100644 blob abc\tpnpm-lock.yaml";
    expect(dependencyKey(listing, ["pnpm"])).not.toBe(
      dependencyKey(listing, ["npm"]),
    );
    expect([...treeNames(`${listing}\n040000 tree def\tpatches`)]).toEqual([
      "pnpm-lock.yaml",
      "patches",
    ]);
  });
});

describe("readyDependencies", { timeout: spawnTimeout }, () => {
  it("installs once per lockfile in the clone and seeds every worktree", async () => {
    const clone = cloneWith(pnpmFiles);
    writeFileSync(join(clone, ".env"), "API_URL=http://localhost\n");
    const { runner, calls } = fakeRunner();
    const first = worktree(clone);
    const notes = await runEffect(
      readyDependencies(clone, first, { runner, available: always }),
    );
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/^Installed dependencies with pnpm in \d+s\.$/);
    expect(calls).toEqual([
      {
        command: "corepack pnpm install --frozen-lockfile --prefer-offline",
        cwd: clone,
      },
    ]);
    expect(
      readFileSync(join(first, "node_modules", "left-pad", "index.js"), "utf8"),
    ).toContain("pnpm");
    expect(existsSync(join(first, ".env"))).toBe(false);
    expect(sh(first, "status", "--porcelain")).toBe("");

    const second = worktree(clone);
    const again = await runEffect(
      readyDependencies(clone, second, { runner, available: always }),
    );
    expect(again).toEqual(["Dependencies are up to date."]);
    expect(calls).toHaveLength(1);
    expect(
      existsSync(join(second, "node_modules", "left-pad", "index.js")),
    ).toBe(true);

    commit(clone, { "pnpm-lock.yaml": "lockfileVersion: '9.1'\n" });
    const third = worktree(clone);
    const changed = await runEffect(
      readyDependencies(clone, third, {
        runner,
        available: always,
        label: "northwind/web",
      }),
    );
    expect(changed[0]).toMatch(
      /^Installed northwind\/web's dependencies with pnpm in \d+s\.$/,
    );
    expect(calls).toHaveLength(2);
    expect((await runEffect(loadInstallRecord(clone)))?.steps).toEqual([
      { tool: "pnpm", ok: true },
    ]);
  });

  it("installs at the commit the task starts from", async () => {
    const clone = cloneWith(pnpmFiles);
    const base = sh(clone, "rev-parse", "HEAD");
    commit(clone, { "pnpm-lock.yaml": "lockfileVersion: '9.1'\n" });
    sh(clone, "checkout", "-q", "--detach", "HEAD");
    const tree = join(root, "older");
    sh(clone, "worktree", "add", "-q", "--detach", tree, base);
    const { runner } = fakeRunner();
    await runEffect(
      readyDependencies(clone, tree, { runner, available: always }),
    );
    expect(sh(clone, "rev-parse", "HEAD")).toBe(base);
    expect(readFileSync(join(clone, "pnpm-lock.yaml"), "utf8")).toBe(
      "lockfileVersion: '9.0'\n",
    );
  });

  it("warms the clone before any task", async () => {
    const clone = cloneWith(pnpmFiles);
    const { runner, calls } = fakeRunner();
    await runEffect(warmDependencies(clone, { runner, available: always }));
    expect(calls).toHaveLength(1);
    const tree = worktree(clone);
    const notes = await runEffect(
      readyDependencies(clone, tree, { runner, available: always }),
    );
    expect(notes).toEqual(["Dependencies are up to date."]);
    expect(existsSync(join(tree, "node_modules", "left-pad"))).toBe(true);
  });

  it("falls back to the next copier", async () => {
    const clone = cloneWith(pnpmFiles);
    const tree = worktree(clone);
    const tried: string[] = [];
    const broken: Copier = {
      name: "reflink",
      copy: (_from, to) =>
        Effect.sync(() => {
          tried.push("reflink");
          mkdirSync(join(to, "half"), { recursive: true });
          return false;
        }),
    };
    const plain: Copier = {
      name: "copy",
      copy: (from, to) =>
        Effect.sync(() => {
          tried.push("copy");
          execFileSync("cp", ["-R", from, to]);
          return true;
        }),
    };
    const { runner } = fakeRunner();
    const notes = await runEffect(
      readyDependencies(clone, tree, {
        runner,
        available: always,
        copiers: [broken, plain],
      }),
    );
    expect(notes).toHaveLength(1);
    expect(tried).toEqual(["reflink", "copy"]);
    expect(existsSync(join(tree, "node_modules", "half"))).toBe(false);
    expect(existsSync(join(tree, "node_modules", "left-pad", "index.js"))).toBe(
      true,
    );
  });

  it("says so when no copier works", async () => {
    const clone = cloneWith(pnpmFiles);
    const tree = worktree(clone);
    const { runner } = fakeRunner();
    const notes = await runEffect(
      readyDependencies(clone, tree, {
        runner,
        available: always,
        copiers: [{ name: "none", copy: () => Effect.succeed(false) }],
      }),
    );
    expect(notes[1]).toBe(
      "Pogon couldn't copy node_modules into the task's worktree.",
    );
  });

  it("runs the repo's setup script after the install and seeds what it made", async () => {
    const clone = cloneWith({
      ...pnpmFiles,
      [setupScript]:
        'set -e\nmkdir -p generated\necho "client for $(cat pnpm-lock.yaml)" > generated/client.ts\necho SECRET=1 > .env.local\n',
    });
    const tree = worktree(clone);
    const fake = fakeRunner();
    const real = commandRunner({ PATH: process.env.PATH, HOME: root });
    const runner: CommandRunner = (input) =>
      input.command.startsWith("bash") ? real(input) : fake.runner(input);
    const notes = await runEffect(
      readyDependencies(clone, tree, { runner, available: always }),
    );
    expect(notes[0]).toMatch(/^Installed dependencies with pnpm/);
    expect(notes[1]).toMatch(/^Ran \.pogon\/setup\.sh in \d+s\.$/);
    expect(readFileSync(join(tree, "generated", "client.ts"), "utf8")).toBe(
      "client for lockfileVersion: '9.0'\n",
    );
    expect(existsSync(join(clone, ".env.local"))).toBe(true);
    expect(existsSync(join(tree, ".env.local"))).toBe(false);
    expect((await runEffect(loadInstallRecord(clone)))?.outputs).toEqual([
      "generated",
    ]);

    commit(clone, {
      [setupScript]: "mkdir -p generated\necho v2 > generated/client.ts\n",
    });
    const next = worktree(clone);
    const rerun = await runEffect(
      readyDependencies(clone, next, { runner, available: always }),
    );
    expect(rerun[1]).toMatch(/^Ran \.pogon\/setup\.sh/);
    expect(readFileSync(join(next, "generated", "client.ts"), "utf8")).toBe(
      "v2\n",
    );
  });

  it("starts the task anyway when the install fails, with the last lines", async () => {
    const clone = cloneWith({ ...pnpmFiles, [setupScript]: "echo never\n" });
    const tree = worktree(clone);
    const output = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`)
      .concat("ERR_PNPM_OUTDATED_LOCKFILE Cannot install with frozen-lockfile")
      .join("\n");
    const { runner, calls } = fakeRunner(() => ({ exitCode: 1, output }));
    const notes = await runEffect(
      readyDependencies(clone, tree, { runner, available: always }),
    );
    expect(notes[0]).toBe(
      `Installing dependencies with pnpm failed with exit code 1. The task starts without it. The last lines:\n\n\`\`\`\n${output
        .split("\n")
        .slice(-15)
        .join("\n")}\n\`\`\``,
    );
    expect(notes[1]).toBe(
      "Pogon skipped .pogon/setup.sh, since the install before it failed.",
    );
    expect(calls).toHaveLength(1);
    expect(existsSync(join(tree, "node_modules"))).toBe(false);

    const again = await runEffect(
      readyDependencies(clone, worktree(clone), { runner, available: always }),
    );
    expect(again[0]).toMatch(
      /^Pogon skipped installing dependencies, since it failed for this lockfile \d+s ago\.$/,
    );
    expect(calls).toHaveLength(1);
  });

  it("reports a failing setup script with its output", async () => {
    const clone = cloneWith({
      ...pnpmFiles,
      [setupScript]: "echo 'prisma: schema.prisma not found' >&2\nexit 3\n",
    });
    const tree = worktree(clone);
    const fake = fakeRunner();
    const real = commandRunner({ PATH: process.env.PATH, HOME: root });
    const runner: CommandRunner = (input) =>
      input.command.startsWith("bash") ? real(input) : fake.runner(input);
    const notes = await runEffect(
      readyDependencies(clone, tree, { runner, available: always }),
    );
    expect(notes[1]).toBe(
      "Running .pogon/setup.sh failed with exit code 3. The task starts without it. The last lines:\n\n```\nprisma: schema.prisma not found\n```",
    );
    expect(existsSync(join(tree, "node_modules", "left-pad"))).toBe(true);
  });

  it("skips a tool the machine doesn't have", async () => {
    const clone = cloneWith({ "uv.lock": "version = 1\n" });
    const tree = worktree(clone);
    const { runner, calls } = fakeRunner();
    const notes = await runEffect(
      readyDependencies(clone, tree, {
        runner,
        available: (bin) => bin !== "uv",
      }),
    );
    expect(notes).toEqual([
      "uv isn't on this machine, so Pogon skipped installing Python dependencies with uv.",
    ]);
    expect(calls).toEqual([]);
  });

  it("makes each worktree its own Python environment from the warm cache", async () => {
    const clone = cloneWith({ "requirements.txt": "requests==2.32.3\n" });
    const tree = worktree(clone);
    const { runner, calls } = fakeRunner();
    const notes = await runEffect(
      readyDependencies(clone, tree, { runner, available: always }),
    );
    expect(notes[0]).toMatch(/^Installed Python dependencies with pip in/);
    const command =
      "uv venv --seed .venv && uv pip install --python .venv/bin/python -r requirements.txt";
    expect(calls).toEqual([
      { command, cwd: clone },
      { command, cwd: tree },
    ]);
  });

  it("says when an install runs out of time", () => {
    expect(
      failureLine(
        "Installing dependencies with npm",
        { output: "", truncated: false, timedOut: true },
        600_000,
      ),
    ).toBe(
      "Installing dependencies with npm took longer than 10m, so Pogon stopped it. The task starts without it.",
    );
    expect(took(41_200)).toBe("41s");
    expect(took(125_000)).toBe("2m 5s");
    expect(took(120_000)).toBe("2m");
  });

  it("only seeds what setup made, never env files or dependency folders", () => {
    expect(
      madeBySetup(
        "node_modules/\0",
        "node_modules/\0generated/\0.env\0apps/web/.env.local\0.venv/\0src/gen/\0",
      ),
    ).toEqual(["generated", "src/gen"]);
  });
});

describe("prepareRepo on a cloud machine", { timeout: spawnTimeout }, () => {
  const taskId = "7c1e4d2a-8b3f-4e6a-9c5d-7f1e2a3b4c5d";

  function message(): RunTask {
    return {
      _tag: "RunTask",
      taskId,
      identifier: "PGN-31",
      title: "Speed up the importer",
      brief: "Speed up the importer.",
      repos: [{ repo: "northwind/api", publish: "pogon/pgn-31-speed-up" }],
    };
  }

  it("installs in the clone and seeds the new worktree", async () => {
    const dir = join(root, "machine");
    const seed = join(dir, "seed");
    mkdirSync(seed, { recursive: true });
    sh(seed, "init", "-q");
    commit(seed, { ".gitignore": "node_modules\n", ...pnpmFiles });
    const origin = join(dir, "origin.git");
    sh(dir, "clone", "-q", "--bare", seed, origin);
    const layout: WorkLayout = {
      mode: "machine",
      clones: join(dir, "work"),
      tasks: join(dir, "work", ".pogon", "tasks"),
    };
    const clone = join(layout.clones, "northwind", "api");
    mkdirSync(join(clone, ".."), { recursive: true });
    sh(dir, "clone", "-q", origin, clone);
    const { runner, calls } = fakeRunner();
    const run = message();
    const target = run.repos[0];
    if (!target) throw new Error("no repo");
    const { worktree: tree, notes } = await runEffect(
      prepareRepo(
        { layout, dependencies: { runner, available: always } },
        run,
        target,
      ),
    );
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/^Installed dependencies with pnpm in \d+s\.$/);
    expect(calls.map((call) => call.cwd)).toEqual([clone]);
    expect(tree.path).toBe(join(layout.tasks, taskId, "api"));
    expect(existsSync(join(tree.path, "node_modules", "left-pad"))).toBe(true);
  });
});
