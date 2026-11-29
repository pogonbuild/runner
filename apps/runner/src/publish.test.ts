import { execFileSync } from "node:child_process";
import {
  chmodSync,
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
import {
  type RepoTarget,
  type RunTask,
  suffixedBranch,
  syncBranch,
} from "@pogon/protocol";
import { Effect, FileSystem, Layer, Option, Path } from "effect";
import type { ChildProcessSpawner } from "effect/process";
import { afterAll, describe, expect, it } from "vite-plus/test";
import { projectName, sessionIn } from "./claude-sessions";
import { localLayout } from "./layout";
import {
  hooklessPush,
  publishName,
  pushOutput,
  pushPublished,
  reportedBranch,
  workBranch,
} from "./repo-base";
import {
  composePrompt,
  prepareRepo,
  prepareRepos,
  scratchFolder,
  scratchLine,
  settledFollowUp,
} from "./tasks";
import { spawnTimeout } from "./test-git";

const services = BunChildProcessSpawner.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
);

const root = mkdtempSync(join(tmpdir(), "pogon-publish-"));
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

const publish = "pogon/pgn-28-start-the-dev-server";
const taskId = "6f1c2a90-4b1e-4c55-9d1a-2f0e8b7c1d33";

function sh(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function attached(tree: string) {
  try {
    return sh(tree, "symbolic-ref", "--quiet", "--short", "HEAD");
  } catch {
    return null;
  }
}

function commit(dir: string, file: string, text: string) {
  writeFileSync(join(dir, file), text);
  sh(dir, "add", "-A");
  sh(dir, "commit", "-q", "-m", `Change ${file}`);
  return sh(dir, "rev-parse", "HEAD");
}

function setup(name: string) {
  const dir = join(root, name);
  const seed = join(dir, "seed");
  mkdirSync(seed, { recursive: true });
  sh(seed, "init", "-q");
  commit(seed, "README.md", "hello\n");
  const origin = join(dir, "origin.git");
  sh(dir, "clone", "-q", "--bare", seed, origin);
  sh(seed, "remote", "add", "origin", origin);
  const layout = localLayout(join(dir, "pogon"));
  const clone = join(layout.clones, "northwind", "api");
  mkdirSync(join(layout.clones, "northwind"), { recursive: true });
  sh(dir, "clone", "-q", origin, clone);
  return { seed, origin, clone, layout };
}

function message(repos: RepoTarget[], id = taskId): RunTask {
  return {
    _tag: "RunTask",
    taskId: id,
    identifier: "PGN-28",
    title: "Start the dev server",
    brief: "Start the dev server, please.",
    repos,
  };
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

const fresh: RepoTarget = { repo: "northwind/api", publish };

describe("starting a task", { timeout: spawnTimeout }, () => {
  it("starts on a detached HEAD at the latest default branch", async () => {
    const { seed, clone, layout } = setup("detached");
    const latest = commit(seed, "README.md", "hello again\n");
    sh(seed, "push", "-q", "origin", "main");
    expect(sh(clone, "rev-parse", "origin/main")).not.toBe(latest);
    const { worktree } = await runEffect(
      prepareRepo({ layout }, message([fresh]), fresh),
    );
    expect(worktree.path).toBe(join(layout.tasks, taskId, "api"));
    expect(attached(worktree.path)).toBeNull();
    expect(sh(worktree.path, "rev-parse", "HEAD")).toBe(latest);
    expect(worktree.branch).toBe("");
    expect(worktree.from).toBe("main");
    expect(worktree.target).toBe("main");
    expect(sh(clone, "branch", "--list", "pogon/*")).toBe("");
    expect(await runEffect(reportedBranch(worktree))).toBe("");
  });

  it("keeps follow-ups in the same detached worktree", async () => {
    const { layout } = setup("follow-up");
    const first = await runEffect(
      prepareRepo({ layout }, message([fresh]), fresh),
    );
    const head = commit(first.worktree.path, "server.ts", "export {};\n");
    const again = await runEffect(
      prepareRepo({ layout }, message([fresh]), fresh),
    );
    expect(again.worktree.path).toBe(first.worktree.path);
    expect(attached(again.worktree.path)).toBeNull();
    expect(sh(again.worktree.path, "rev-parse", "HEAD")).toBe(head);
    expect(again.worktree.base).toBe(first.worktree.base);
  });

  it("skips setup for a follow-up in a worktree that is ready", async () => {
    const { seed, clone, layout } = setup("settled");
    const first = message([fresh]);
    expect(await runEffect(settledFollowUp(layout, first))).toBe(false);
    await runEffect(prepareRepo({ layout }, first, fresh));
    const before = sh(clone, "rev-parse", "origin/main");
    commit(seed, "README.md", "moved on\n");
    sh(seed, "push", "-q", "origin", "main");
    const next = { ...message([fresh]), followUp: "Now add a health check." };
    expect(await runEffect(settledFollowUp(layout, next))).toBe(true);
    await runEffect(prepareRepo({ layout }, next, fresh));
    expect(sh(clone, "rev-parse", "origin/main")).toBe(before);
    const other = { ...next, taskId: "0b9e7c52-1d2f-4a8e-b3c6-5e4f3a2b1c0d" };
    expect(await runEffect(settledFollowUp(layout, other))).toBe(false);
  });
});

describe("publishing", { timeout: spawnTimeout }, () => {
  it("names the branch after the pull request title and reuses it", async () => {
    const { origin, layout } = setup("named");
    const { worktree } = await runEffect(
      prepareRepo({ layout }, message([fresh]), fresh),
    );
    const tree = worktree.path;
    const head = commit(tree, "server.ts", "export {};\n");
    const named = await runEffect(
      publishName({
        path: tree,
        branch: "",
        publish,
        taskId,
        bases: ["main"],
        env: undefined,
      }),
    );
    expect(named).toEqual({ branch: publish, created: true });
    expect(attached(tree)).toBe(publish);
    expect(
      await runEffect(
        pushPublished({
          path: tree,
          branch: publish,
          stage: publish,
          env: undefined,
        }),
      ),
    ).toEqual({ error: null, via: null, head });
    expect(sh(origin, "rev-parse", `refs/heads/${publish}`)).toBe(head);

    const target: RepoTarget = { ...fresh, branch: publish };
    const next = await runEffect(
      prepareRepo({ layout }, message([target]), target),
    );
    expect(attached(next.worktree.path)).toBe(publish);
    const later = commit(tree, "server.ts", "export const port = 5173;\n");
    expect(
      await runEffect(
        publishName({
          path: tree,
          branch: publish,
          publish,
          taskId,
          bases: ["main"],
          env: undefined,
        }),
      ),
    ).toEqual({ branch: publish, created: false });
    await runEffect(
      pushPublished({
        path: tree,
        branch: publish,
        stage: publish,
        env: undefined,
      }),
    );
    expect(sh(origin, "rev-parse", `refs/heads/${publish}`)).toBe(later);
  });

  it("adds a suffix from the task id when another task has the name", async () => {
    const { seed, origin, clone, layout } = setup("taken");
    sh(seed, "switch", "-q", "-c", publish);
    commit(seed, "other.ts", "export {};\n");
    sh(seed, "push", "-q", "origin", publish);
    const { worktree } = await runEffect(
      prepareRepo({ layout }, message([fresh]), fresh),
    );
    const head = commit(worktree.path, "server.ts", "export {};\n");
    const named = await runEffect(
      publishName({
        path: worktree.path,
        branch: "",
        publish,
        taskId,
        bases: ["main"],
        env: undefined,
      }),
    );
    const suffixed = suffixedBranch(publish, taskId);
    expect(suffixed).toBe(`${publish}-6f1c2a`);
    expect(named).toEqual({ branch: suffixed, created: true });
    await runEffect(
      pushPublished({
        path: worktree.path,
        branch: suffixed,
        stage: publish,
        env: undefined,
      }),
    );
    expect(sh(origin, "rev-parse", `refs/heads/${suffixed}`)).toBe(head);
    expect(sh(origin, "rev-parse", `refs/heads/${publish}`)).not.toBe(head);

    sh(clone, "branch", "pogon/pgn-29-local", "origin/main");
    const other = "1b2c3d4e-0000-4000-8000-000000000000";
    const target: RepoTarget = {
      repo: "northwind/api",
      publish: "pogon/pgn-29-local",
    };
    const second = await runEffect(
      prepareRepo({ layout }, message([target], other), target),
    );
    commit(second.worktree.path, "local.ts", "export {};\n");
    expect(
      (
        await runEffect(
          publishName({
            path: second.worktree.path,
            branch: "",
            publish: "pogon/pgn-29-local",
            taskId: other,
            bases: ["main"],
            env: undefined,
          }),
        )
      ).branch,
    ).toBe("pogon/pgn-29-local-1b2c3d");
  });

  it("respects a branch Claude made and pushes it through a pogon sync branch", async () => {
    const { origin, layout } = setup("claude-branch");
    const { worktree } = await runEffect(
      prepareRepo({ layout }, message([fresh]), fresh),
    );
    const tree = worktree.path;
    sh(tree, "checkout", "-q", "-b", "fix/login");
    const head = commit(tree, "login.ts", "export {};\n");
    expect(await runEffect(reportedBranch(worktree))).toBe("fix/login");

    const target: RepoTarget = { ...fresh, branch: "fix/login" };
    const next = await runEffect(
      prepareRepo({ layout }, message([target]), target),
    );
    expect(attached(next.worktree.path)).toBe("fix/login");
    expect(sh(next.worktree.path, "rev-parse", "HEAD")).toBe(head);

    const named = await runEffect(
      publishName({
        path: tree,
        branch: "fix/login",
        publish,
        taskId,
        bases: ["main"],
        env: undefined,
      }),
    );
    expect(named).toEqual({ branch: "fix/login", created: false });
    const pushed = await runEffect(
      pushPublished({
        path: tree,
        branch: "fix/login",
        stage: publish,
        env: undefined,
      }),
    );
    expect(pushed).toEqual({
      error: null,
      via: syncBranch(publish, head),
      head,
    });
    expect(
      sh(origin, "rev-parse", `refs/heads/${syncBranch(publish, head)}`),
    ).toBe(head);
    expect(sh(origin, "branch", "--list", "fix/login")).toBe("");
  });

  it("never publishes to the base, even when Claude checked it out", () => {
    expect(
      workBranch({ current: "main", branch: "", bases: ["main", "main"] }),
    ).toBe("");
    expect(
      workBranch({ current: null, branch: publish, bases: ["main"] }),
    ).toBe(publish);
    expect(
      workBranch({ current: "fix/login", branch: publish, bases: ["main"] }),
    ).toBe("fix/login");
  });

  it("never publishes a branch Claude switched to that was already on GitHub", async () => {
    const { seed, origin, layout } = setup("theirs");
    sh(seed, "checkout", "-q", "-b", "develop");
    commit(seed, "develop.ts", "export {};\n");
    sh(seed, "push", "-q", "origin", "develop");
    const develop = sh(origin, "rev-parse", "refs/heads/develop");
    const { worktree } = await runEffect(
      prepareRepo({ layout }, message([fresh]), fresh),
    );
    const tree = worktree.path;
    sh(tree, "fetch", "-q", "origin");
    sh(tree, "checkout", "-q", "develop");
    const head = commit(tree, "server.ts", "export {};\n");
    expect(await runEffect(reportedBranch(worktree))).toBe("");
    const named = await runEffect(
      publishName({
        path: tree,
        branch: "",
        publish,
        taskId,
        bases: ["main"],
        env: undefined,
      }),
    );
    expect(named).toEqual({ branch: publish, created: true });
    expect(attached(tree)).toBe(publish);
    const pushed = await runEffect(
      pushPublished({
        path: tree,
        branch: publish,
        stage: publish,
        env: undefined,
      }),
    );
    expect(pushed.error).toBeNull();
    expect(sh(origin, "rev-parse", `refs/heads/${publish}`)).toBe(head);
    expect(sh(origin, "rev-parse", "refs/heads/develop")).toBe(develop);
  });

  it("keeps an existing task's pogon branch as it was", async () => {
    const { origin, clone, layout } = setup("legacy");
    const legacy = "pogon/pgn-7-fix-the-build";
    const tree = join(layout.tasks, taskId, "api");
    mkdirSync(join(layout.tasks, taskId), { recursive: true });
    sh(clone, "worktree", "add", "-q", "-B", legacy, tree, "origin/main");
    const target: RepoTarget = {
      repo: "northwind/api",
      branch: legacy,
      publish,
    };
    const { worktree } = await runEffect(
      prepareRepo({ layout }, message([target]), target),
    );
    expect(attached(worktree.path)).toBe(legacy);
    const head = commit(tree, "build.ts", "export {};\n");
    expect(
      await runEffect(
        publishName({
          path: tree,
          branch: legacy,
          publish,
          taskId,
          bases: ["main"],
          env: undefined,
        }),
      ),
    ).toEqual({ branch: legacy, created: false });
    await runEffect(
      pushPublished({
        path: tree,
        branch: legacy,
        stage: publish,
        env: undefined,
      }),
    );
    expect(sh(origin, "rev-parse", `refs/heads/${legacy}`)).toBe(head);
  });
});

describe("pushing", { timeout: spawnTimeout }, () => {
  it("skips the repo's own git hooks, like a failing lefthook pre-push build", async () => {
    const { origin, clone, layout } = setup("hooks");
    const { worktree } = await runEffect(
      prepareRepo({ layout }, message([fresh]), fresh),
    );
    const tree = worktree.path;
    const ran = join(root, "hooks", "pre-push-ran");
    const hook = join(clone, ".git", "hooks", "pre-push");
    writeFileSync(
      hook,
      `#!/bin/sh\ntouch ${JSON.stringify(ran)}\necho "src/index.ts(3,1): error TS2304" >&2\nexit 1\n`,
    );
    chmodSync(hook, 0o755);
    const head = commit(tree, "server.ts", "export {};\n");
    await runEffect(
      publishName({
        path: tree,
        branch: "",
        publish,
        taskId,
        bases: ["main"],
        env: undefined,
      }),
    );
    expect(
      await runEffect(
        pushPublished({
          path: tree,
          branch: publish,
          stage: publish,
          env: undefined,
        }),
      ),
    ).toEqual({ error: null, via: null, head });
    expect(sh(origin, "rev-parse", `refs/heads/${publish}`)).toBe(head);
    expect(existsSync(ran)).toBe(false);
    expect(hooklessPush).toEqual({ LEFTHOOK: "0", HUSKY: "0" });
    expect(() =>
      sh(tree, "push", "-q", "origin", "HEAD:refs/heads/hooked"),
    ).toThrow();
    expect(existsSync(ran)).toBe(true);
  });

  it("keeps the reason and the last lines of git's output when a push fails", async () => {
    const { seed, origin, layout } = setup("refused");
    const { worktree } = await runEffect(
      prepareRepo({ layout }, message([fresh]), fresh),
    );
    const tree = worktree.path;
    commit(tree, "server.ts", "export {};\n");
    await runEffect(
      publishName({
        path: tree,
        branch: "",
        publish,
        taskId,
        bases: ["main"],
        env: undefined,
      }),
    );
    sh(seed, "checkout", "-q", "-b", publish);
    commit(seed, "other.ts", "export {};\n");
    sh(seed, "push", "-q", "origin", publish);
    const pushed = await runEffect(
      pushPublished({
        path: tree,
        branch: publish,
        stage: publish,
        env: undefined,
      }),
    );
    expect(pushed.error).toContain("rejected");
    expect(pushed.output).toContain(`refs/heads/${publish}`);
    expect(pushed.output?.split("\n").length).toBeLessThanOrEqual(15);
    expect(sh(origin, "rev-parse", `refs/heads/${publish}`)).not.toBe(
      sh(tree, "rev-parse", "HEAD"),
    );
  });

  it("trims git's output to its last lines", () => {
    const output = Array.from({ length: 40 }, (_, index) => `line ${index}`)
      .join("\r\n")
      .concat("\n\n");
    const tail = pushOutput(output).split("\n");
    expect(tail).toHaveLength(15);
    expect(tail[0]).toBe("line 25");
    expect(tail.at(-1)).toBe("line 39");
    expect(pushOutput("x".repeat(5_000))).toHaveLength(2_000);
  });
});

describe("tasks without a repo", { timeout: spawnTimeout }, () => {
  it("prepares no worktrees and gives Claude an empty scratch folder with no git", async () => {
    const { layout } = setup("scratch");
    const empty = message([]);
    expect(await runEffect(prepareRepos({ layout }, empty))).toEqual({
      worktrees: [],
      notes: [],
    });
    const folder = await runEffect(scratchFolder(layout, taskId, []));
    expect(folder).toEqual(Option.some(join(layout.tasks, taskId)));
    expect(() =>
      execFileSync("git", ["rev-parse", "--git-dir"], {
        cwd: join(layout.tasks, taskId),
        stdio: "pipe",
      }),
    ).toThrow();
    const prompt = composePrompt(
      empty,
      [],
      false,
      false,
      undefined,
      join(layout.tasks, taskId),
    );
    expect(prompt).toContain(scratchLine(join(layout.tasks, taskId)));
    expect(prompt).not.toContain("Do not push");
  });

  it("only makes a scratch folder for tasks that have no repos", async () => {
    const { layout } = setup("scratch-repos");
    expect(
      await runEffect(scratchFolder(layout, "task-2", ["northwind/api"])),
    ).toEqual(Option.none());
    expect(await runEffect(scratchFolder(layout, "../etc", []))).toEqual(
      Option.none(),
    );
  });

  it("resumes Claude in the scratch folder after a repo is added", async () => {
    const { layout } = setup("scratch-resume");
    const folder = join(layout.tasks, taskId);
    mkdirSync(folder, { recursive: true });
    const claude = join(root, "claude-config");
    const env = { CLAUDE_CONFIG_DIR: claude };
    const session = "0f6d2c1e-9a7b-4c3d-8e5f-1a2b3c4d5e6f";
    expect(await runEffect(sessionIn(folder, session, env))).toBe(false);
    mkdirSync(join(claude, "projects", projectName(folder)), {
      recursive: true,
    });
    writeFileSync(
      join(claude, "projects", projectName(folder), `${session}.jsonl`),
      "",
    );
    expect(await runEffect(sessionIn(folder, session, env))).toBe(true);
    expect(await runEffect(sessionIn(folder, "../x", env))).toBe(false);
  });
});
