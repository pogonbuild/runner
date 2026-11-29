import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as BunChildProcessSpawner from "@effect/platform-bun/BunChildProcessSpawner";
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import * as BunPath from "@effect/platform-bun/BunPath";
import type { RepoTarget, RunTask } from "@pogon/protocol";
import { Effect, type FileSystem, Layer, type Path } from "effect";
import type { ChildProcessSpawner } from "effect/process";
import { afterAll, describe, expect, it } from "vite-plus/test";
import { allowedTools } from "./claude-args";
import { localLayout } from "./layout";
import { mcpTools } from "./mcp";
import {
  loadRecord,
  publishName,
  pushPublished,
  retargetErrors,
  retargetTree,
} from "./repo-base";
import {
  readRetarget,
  retargetAnswer,
  retargetErrorsFor,
  retargetToolName,
} from "./retarget";
import { composePrompt, prepareRepo, repoChanges } from "./tasks";
import { spawnTimeout } from "./test-git";

const services = BunChildProcessSpawner.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
);

const root = mkdtempSync(join(tmpdir(), "pogon-retarget-"));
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

const publish = "pogon/pgn-171-fix-the-payout-rounding";
const taskId = "9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f";

function sh(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function commit(dir: string, file: string, text: string) {
  writeFileSync(join(dir, file), text);
  sh(dir, "add", "-A");
  sh(dir, "commit", "-q", "-m", `Change ${file}`);
  return sh(dir, "rev-parse", "HEAD");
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

function setup(name: string) {
  const dir = join(root, name);
  const seed = join(dir, "seed");
  mkdirSync(seed, { recursive: true });
  sh(seed, "init", "-q");
  commit(seed, "README.md", "payouts\n");
  sh(seed, "checkout", "-q", "-b", "develop");
  commit(seed, "develop.ts", "export const next = true;\n");
  sh(seed, "checkout", "-q", "main");
  sh(seed, "checkout", "-q", "-b", "prod");
  commit(seed, "hotfix.ts", "export const prodOnly = true;\n");
  sh(seed, "checkout", "-q", "main");
  const origin = join(dir, "origin.git");
  sh(dir, "clone", "-q", "--bare", seed, origin);
  sh(seed, "remote", "add", "origin", origin);
  const layout = localLayout(join(dir, "pogon"));
  const clone = join(layout.clones, "northwind", "api");
  mkdirSync(join(layout.clones, "northwind"), { recursive: true });
  sh(dir, "clone", "-q", origin, clone);
  return { seed, origin, clone, layout };
}

function message(repos: RepoTarget[], overrides: Partial<RunTask> = {}) {
  return {
    _tag: "RunTask",
    taskId,
    identifier: "PGN-171",
    title: "Fix the payout rounding",
    brief: "Fix the payout rounding.",
    repos,
    ...overrides,
  } satisfies RunTask;
}

const onProd: RepoTarget = {
  repo: "northwind/api",
  publish,
  start: { kind: "branch", ref: "prod" },
};

async function publishedOnProd(name: string, file = "payouts.ts") {
  const setupDone = setup(name);
  const { worktree } = await runEffect(
    prepareRepo({ layout: setupDone.layout }, message([onProd]), onProd),
  );
  const fix = commit(worktree.path, file, "export const round = Math.round;\n");
  await runEffect(
    publishName({
      path: worktree.path,
      branch: "",
      publish,
      taskId,
      bases: ["prod", "main"],
      env: undefined,
    }),
  );
  const pushed = await runEffect(
    pushPublished({
      path: worktree.path,
      branch: publish,
      stage: publish,
      env: undefined,
    }),
  );
  expect(pushed.error).toBeNull();
  return { ...setupDone, worktree, fix };
}

function subjects(tree: string, range: string) {
  return sh(tree, "log", "--format=%s", range).split("\n").filter(Boolean);
}

describe("moving a task onto another base", { timeout: spawnTimeout }, () => {
  it("carries only the task's commit from prod onto the work branch, under a new pogon branch", async () => {
    const { origin, worktree, fix } = await publishedOnProd("prod-to-develop");
    const tree = worktree.path;
    const moved = await runEffect(
      retargetTree({
        repo: "northwind/api",
        path: tree,
        branch: publish,
        anchor: worktree.anchor,
        runStart: worktree.runStart,
        publish,
        base: "develop",
        env: undefined,
      }),
    );
    if (!moved.ok) throw new Error(moved.message);
    expect(moved.value).toMatchObject({
      base: "develop",
      branch: `${publish}-develop`,
      replaces: publish,
      commits: 1,
      onto: sh(tree, "rev-parse", "origin/develop"),
    });
    expect(sh(tree, "symbolic-ref", "--short", "HEAD")).toBe(
      `${publish}-develop`,
    );
    expect(subjects(tree, "origin/develop..HEAD")).toEqual([
      "Change payouts.ts",
    ]);
    expect(sh(tree, "rev-parse", "HEAD~1")).toBe(
      sh(tree, "rev-parse", "origin/develop"),
    );
    expect(existsSync(join(tree, "develop.ts"))).toBe(true);
    expect(existsSync(join(tree, "hotfix.ts"))).toBe(false);
    expect(sh(origin, "rev-parse", `refs/heads/${publish}`)).toBe(fix);
    expect(sh(tree, "rev-parse", `refs/heads/${publish}`)).toBe(fix);
    expect(await runEffect(loadRecord(tree))).toEqual({
      ref: "origin/develop",
      from: "develop",
      target: "develop",
      anchor: sh(tree, "rev-parse", "origin/develop"),
    });
  });

  it("stops on a conflict and leaves everything as it was", async () => {
    const { seed, worktree, fix } = await publishedOnProd(
      "conflict",
      "README.md",
    );
    sh(seed, "checkout", "-q", "develop");
    commit(seed, "README.md", "payouts, rounded up on develop\n");
    sh(seed, "push", "-q", "origin", "develop");
    const tree = worktree.path;
    const before = await runEffect(loadRecord(tree));
    const moved = await runEffect(
      retargetTree({
        repo: "northwind/api",
        path: tree,
        branch: publish,
        anchor: worktree.anchor,
        runStart: worktree.runStart,
        publish,
        base: "develop",
        env: undefined,
      }),
    );
    expect(moved).toEqual({
      ok: false,
      message: retargetErrors.conflict("northwind/api", "develop", [
        "README.md",
      ]),
      reason: "re-applying this task's commits conflicts in README.md",
    });
    expect(sh(tree, "rev-parse", "HEAD")).toBe(fix);
    expect(sh(tree, "symbolic-ref", "--short", "HEAD")).toBe(publish);
    expect(sh(tree, "status", "--porcelain")).toBe("");
    expect(sh(tree, "branch", "--list", `${publish}-develop`)).toBe("");
    expect(await runEffect(loadRecord(tree))).toEqual(before);
  });

  it("refuses uncommitted changes and a base that isn't on GitHub", async () => {
    const { worktree } = await publishedOnProd("refusals");
    const tree = worktree.path;
    const input = {
      repo: "northwind/api",
      path: tree,
      branch: publish,
      anchor: worktree.anchor,
      runStart: worktree.runStart,
      publish,
      env: undefined,
    };
    const missing = await runEffect(
      retargetTree({ ...input, base: "staging" }),
    );
    expect(missing.ok).toBe(false);
    expect(!missing.ok && missing.message).toBe(
      retargetErrors.missing("northwind/api", "staging"),
    );
    writeFileSync(join(tree, "draft.ts"), "export {};\n");
    const dirty = await runEffect(retargetTree({ ...input, base: "develop" }));
    expect(!dirty.ok && dirty.message).toBe(
      retargetErrors.dirty("northwind/api"),
    );
    expect(existsSync(join(tree, "draft.ts"))).toBe(true);
  });

  it("moves on the next run when the person picks another branch", async () => {
    const { layout, worktree } = await publishedOnProd("picker");
    const picked: RepoTarget = {
      repo: "northwind/api",
      branch: publish,
      publish,
      start: { kind: "branch", ref: "develop" },
    };
    const next = await runEffect(
      prepareRepo(
        { layout },
        message([picked], { retarget: true, followUp: "Carry on." }),
        picked,
      ),
    );
    expect(next.worktree).toMatchObject({
      branch: `${publish}-develop`,
      from: "develop",
      target: "develop",
      replaces: publish,
      retargeted: "prod",
    });
    expect(next.notes).toContain(
      `Moved northwind/api from prod onto develop. Pogon carried this task's commit over on ${publish}-develop. Its pull request goes into develop now, and the one from ${publish} closes once the new one opens.`,
    );
    const [change] = await runEffect(repoChanges([next.worktree]));
    expect(change).toMatchObject({
      branch: `${publish}-develop`,
      base: "develop",
      from: "develop",
      files: 1,
      replaces: publish,
    });
    expect(subjects(worktree.path, "origin/develop..HEAD")).toEqual([
      "Change payouts.ts",
    ]);
    const prompt = composePrompt(
      message([picked], { retarget: true, followUp: "Carry on." }),
      [next.worktree],
    );
    expect(prompt).toContain(
      "Since your last turn, the reviewer moved this task's work in northwind/api from prod onto develop.",
    );
    expect(prompt).toContain(retargetToolName);
  });

  it("stays on its base for the run when moving it conflicts", async () => {
    const { seed, layout, worktree, fix } = await publishedOnProd(
      "picker-conflict",
      "README.md",
    );
    sh(seed, "checkout", "-q", "develop");
    commit(seed, "README.md", "payouts, rounded up on develop\n");
    sh(seed, "push", "-q", "origin", "develop");
    const picked: RepoTarget = {
      repo: "northwind/api",
      branch: publish,
      publish,
      start: { kind: "branch", ref: "develop" },
    };
    const next = await runEffect(
      prepareRepo(
        { layout },
        message([picked], { retarget: true, followUp: "Carry on." }),
        picked,
      ),
    );
    expect(next.worktree).toMatchObject({ branch: publish, from: "prod" });
    expect(next.notes).toContain(
      "Pogon couldn't move northwind/api onto develop, so it stays on prod for this run: re-applying this task's commits conflicts in README.md.",
    );
    expect(sh(worktree.path, "rev-parse", "HEAD")).toBe(fix);
  });

  it("keeps old runners' behavior when the room didn't ask for it", async () => {
    const { layout } = await publishedOnProd("no-retarget");
    const picked: RepoTarget = {
      repo: "northwind/api",
      branch: publish,
      publish,
      start: { kind: "branch", ref: "develop" },
    };
    const next = await runEffect(
      prepareRepo(
        { layout },
        message([picked], { followUp: "Carry on." }),
        picked,
      ),
    );
    expect(next.worktree.branch).toBe(publish);
    expect(next.worktree.replaces).toBeUndefined();
  });
});

describe("the retarget tool", () => {
  const trees = [
    { repo: "northwind/api", from: "prod", target: "prod", branch: publish },
    {
      repo: "northwind/web",
      from: "main",
      target: "main",
      branch: "",
    },
  ];

  it("takes a repo and a base", () => {
    expect(
      readRetarget({ repo: "northwind/api", base: "develop" }, trees),
    ).toEqual({ ok: true, repo: "northwind/api", base: "develop" });
    expect(
      readRetarget({ base: "origin/develop" }, [trees[0] ?? trees[1]!]),
    ).toEqual({ ok: true, repo: "northwind/api", base: "develop" });
    expect(readRetarget({ base: "develop" }, trees)).toEqual({
      ok: false,
      message: retargetErrorsFor.which(["northwind/api", "northwind/web"]),
    });
    expect(
      readRetarget({ repo: "northwind/api", base: "a..b" }, trees),
    ).toEqual({ ok: false, message: retargetErrorsFor.base });
    expect(
      readRetarget({ repo: "northwind/docs", base: "develop" }, trees),
    ).toEqual({
      ok: false,
      message: retargetErrorsFor.notTaskRepo("northwind/docs"),
    });
    expect(
      readRetarget({ repo: "northwind/api", base: "prod" }, trees),
    ).toEqual({
      ok: false,
      message: retargetErrorsFor.same("northwind/api", "prod"),
    });
  });

  it("refuses your own checkout and a task working on an existing branch", () => {
    expect(
      readRetarget({ base: "develop" }, [{ ...trees[0]!, checkout: {} }]),
    ).toEqual({
      ok: false,
      message: retargetErrorsFor.checkout("northwind/api"),
    });
    expect(
      readRetarget({ base: "develop" }, [
        { ...trees[0]!, stage: publish, branch: "portal/join-api" },
      ]),
    ).toEqual({
      ok: false,
      message: retargetErrorsFor.onBranch("northwind/api", "portal/join-api"),
    });
  });

  it("is only offered when the room can move tasks, and never asks for permission", () => {
    const names = (retargets: boolean) =>
      mcpTools(false, "any", retargets).map((tool) => tool.name);
    expect(names(true)).toContain("retarget");
    expect(names(false)).not.toContain("retarget");
    expect(allowedTools).toContain(retargetToolName);
  });

  it("gives Claude the new link and says the old one closed", () => {
    const text = retargetAnswer({
      repo: "northwind/api",
      from: "prod",
      base: "develop",
      commits: 1,
      branch: `${publish}-develop`,
      replaces: publish,
      change: {
        repo: "northwind/api",
        branch: `${publish}-develop`,
        base: "develop",
        files: 1,
        added: 1,
        removed: 0,
        pushed: true,
        pr: {
          number: 41,
          url: "https://github.com/northwind/api/pull/41",
          draft: true,
          state: "open",
        },
      },
    });
    expect(text).toBe(
      `Moved northwind/api from prod onto develop. Pogon re-applied this task's commit on ${publish}-develop. The new pull request into develop: https://github.com/northwind/api/pull/41 (#41, a draft). Pogon closed the old pull request from ${publish} with a comment linking the new one. Give the person the link.`,
    );
  });
});
