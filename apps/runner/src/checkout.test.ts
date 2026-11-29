import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as BunChildProcessSpawner from "@effect/platform-bun/BunChildProcessSpawner";
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import * as BunPath from "@effect/platform-bun/BunPath";
import { type RepoTarget, suffixedBranch } from "@pogon/protocol";
import { Effect, type FileSystem, Layer, type Path } from "effect";
import type { ChildProcessSpawner } from "effect/process";
import { afterAll, describe, expect, it } from "vite-plus/test";
import {
  checkoutMoved,
  type CheckoutTree,
  loadMemory,
  prepareCheckout,
  publishCheckout,
  rememberCheckout,
  saveMemory,
} from "./checkout";
import { sessionTree } from "./claude-sessions";
import type { CheckoutMemory } from "./repo-base";
import { repoChanges, repoLine } from "./tasks";
import { spawnTimeout } from "./test-git";

const services = BunChildProcessSpawner.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
);

const root = mkdtempSync(join(tmpdir(), "pogon-checkout-"));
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

const publish = "pogon/pgn-154-invoice-security-fixes-errors";
const taskId = "9b24ea11-4c55-4e6a-9c5d-7f1e2a3b4c5d";

function sh(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function tryRef(cwd: string, ref: string) {
  try {
    return sh(cwd, "rev-parse", "--verify", "--quiet", ref);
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
  const dir = mkdtempSync(join(root, `${name}-`));
  const seed = join(dir, "seed");
  mkdirSync(seed, { recursive: true });
  sh(seed, "init", "-q");
  commit(seed, "README.md", "hello\n");
  const origin = join(dir, "origin.git");
  sh(dir, "clone", "-q", "--bare", seed, origin);
  sh(seed, "remote", "add", "origin", origin);
  sh(seed, "fetch", "-q", "origin");
  const checkout = join(dir, "checkout");
  sh(dir, "clone", "-q", origin, checkout);
  return { dir, seed, origin, checkout };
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

const target: RepoTarget = { repo: "northwind/api", publish };
const hint =
  "Ask for a pull request, or use Push and open PR, and Pogon pushes it";

const prepare = (
  dir: string,
  repo: RepoTarget = target,
  memory?: CheckoutMemory,
  trusted = true,
) =>
  runEffect(
    prepareCheckout({
      target: repo,
      dir,
      fetch: true,
      env: undefined,
      trusted,
      ...(memory ? { memory } : {}),
    }),
  );

const open = (tree: CheckoutTree, during = true) =>
  runEffect(
    publishCheckout({ tree, taskId, open: true, during, env: undefined }),
  );

const finish = (tree: CheckoutTree) =>
  runEffect(
    publishCheckout({
      tree,
      taskId,
      open: false,
      during: true,
      env: undefined,
    }),
  );

const remember = async (tree: CheckoutTree) => {
  const memory = await runEffect(rememberCheckout(tree, undefined));
  if (!memory) throw new Error("Pogon kept no memory of this checkout.");
  return memory;
};

function onProd(name: string) {
  const repo = setup(name);
  const { seed, origin, checkout } = repo;
  sh(seed, "checkout", "-q", "-b", "prod");
  commit(seed, "deploy.ts", "deploy\n");
  sh(seed, "push", "-q", "origin", "prod");
  sh(seed, "checkout", "-q", "main");
  sh(checkout, "fetch", "-q", "origin");
  sh(checkout, "checkout", "-q", "-b", "prod", "--track", "origin/prod");
  return {
    ...repo,
    prod: sh(origin, "rev-parse", "refs/heads/prod"),
    main: sh(origin, "rev-parse", "refs/heads/main"),
  };
}

describe("publishing your own checkout", { timeout: spawnTimeout }, () => {
  it("pushes a branch without an upstream and tracks it, for a pull request into main", async () => {
    const { origin, checkout } = setup("no-upstream");
    sh(checkout, "checkout", "-q", "-b", "claude/security-fixes");
    const head = commit(checkout, "auth.ts", "check the token\n");
    const { tree } = await prepare(checkout);
    expect(tree.branch).toBe("claude/security-fixes");
    expect(tree.checkout?.upstream).toBeNull();
    const refused = await finish(tree);
    expect(refused.error).toContain("isn't on GitHub yet");
    expect(tryRef(origin, "refs/heads/claude/security-fixes")).toBeNull();
    const done = await open(tree);
    expect(done).toEqual({
      branch: "claude/security-fixes",
      error: null,
      base: "main",
      head,
      empty: false,
    });
    expect(sh(origin, "rev-parse", "refs/heads/claude/security-fixes")).toBe(
      head,
    );
    expect(
      sh(
        checkout,
        "rev-parse",
        "--abbrev-ref",
        "--symbolic-full-name",
        "claude/security-fixes@{upstream}",
      ),
    ).toBe("origin/claude/security-fixes");
    expect(tree.target).toBe("main");
    const [change] = await runEffect(repoChanges([tree]));
    expect(change).toMatchObject({
      branch: "claude/security-fixes",
      base: "main",
    });
    const next = commit(checkout, "auth.ts", "check the token twice\n");
    const again = await finish(tree);
    expect(again.error).toBeNull();
    expect(sh(origin, "rev-parse", "refs/heads/claude/security-fixes")).toBe(
      next,
    );
  });

  it("keeps the task's own published branch fast-forward only", async () => {
    const { seed, origin, checkout } = setup("own-branch");
    sh(checkout, "checkout", "-q", "-b", "claude/security-fixes");
    commit(checkout, "auth.ts", "check the token\n");
    await open((await prepare(checkout)).tree);
    const own: RepoTarget = { ...target, branch: "claude/security-fixes" };
    const later = await prepare(checkout, own);
    expect(later.tree.branch).toBe("claude/security-fixes");
    expect(later.tree.checkout?.published).toBe("claude/security-fixes");
    const next = commit(checkout, "auth.ts", "check the token twice\n");
    expect(await finish(later.tree)).toMatchObject({
      branch: "claude/security-fixes",
      error: null,
      base: "main",
      head: next,
    });
    expect(sh(origin, "rev-parse", "refs/heads/claude/security-fixes")).toBe(
      next,
    );
    sh(seed, "fetch", "-q", "origin");
    sh(
      seed,
      "checkout",
      "-q",
      "-b",
      "claude/security-fixes",
      "origin/claude/security-fixes",
    );
    const theirs = commit(seed, "auth.ts", "a reviewer's fix\n");
    sh(seed, "push", "-q", "origin", "claude/security-fixes");
    const third = await prepare(checkout, own);
    const ours = commit(checkout, "auth.ts", "check the token three times\n");
    const rejected = await finish(third.tree);
    expect(rejected.error).toContain("rejected");
    expect(sh(origin, "rev-parse", "refs/heads/claude/security-fixes")).toBe(
      theirs,
    );
    expect(sh(checkout, "rev-parse", "HEAD")).toBe(ours);
  });

  it("pushes work on the default branch to a pogon branch and leaves main alone", async () => {
    const { origin, checkout } = setup("default-branch");
    const main = sh(origin, "rev-parse", "refs/heads/main");
    const head = commit(checkout, "auth.ts", "check the token\n");
    const { tree } = await prepare(checkout);
    expect(tree.branch).toBe("");
    expect(tree.from).toBe("main");
    const refused = await finish(tree);
    expect(refused.error).toBe(
      `Committed on main in your checkout, which Pogon never pushes. ${hint} to its own pogon/ branch with a pull request into main, and leaves main as it is.`,
    );
    const done = await open(tree);
    expect(done.error).toBeNull();
    expect(done.branch).toBe(publish);
    expect(done.base).toBe("main");
    expect(sh(origin, "rev-parse", `refs/heads/${publish}`)).toBe(head);
    expect(sh(origin, "rev-parse", "refs/heads/main")).toBe(main);
    expect(sh(checkout, "symbolic-ref", "--short", "HEAD")).toBe("main");
    expect(sh(checkout, "rev-parse", "main")).toBe(head);
    expect(tryRef(checkout, `refs/heads/${publish}`)).toBeNull();
    const next = commit(checkout, "auth.ts", "check the token twice\n");
    expect((await finish(tree)).error).toBeNull();
    expect(sh(origin, "rev-parse", `refs/heads/${publish}`)).toBe(next);
    expect(sh(origin, "rev-parse", "refs/heads/main")).toBe(main);
    const later = await prepare(checkout, { ...target, branch: publish });
    expect(later.tree.branch).toBe(publish);
    expect(later.tree.checkout?.published).toBe(publish);
  });

  it("never pushes prod, and opens its pull request from a pogon branch into prod", async () => {
    const { origin, checkout, prod, main } = onProd("prod");
    const { tree } = await prepare(checkout);
    expect(tree.branch).toBe("");
    expect(tree.from).toBe("prod");
    expect(tree.checkout).toMatchObject({ upstream: "prod", onGitHub: true });
    expect(repoLine(tree)).toContain(
      "You're on prod, which Pogon never pushes to. Commit here, or make your own branch with git checkout -b; when the person asks for a pull request, Pogon pushes your work to its own branch and opens a pull request into prod.",
    );
    const head = commit(checkout, "auth.ts", "check the token\n");
    const end = await finish(tree);
    expect(end.error).toBe(
      `Committed on prod in your checkout, which Pogon never pushes. ${hint} to its own pogon/ branch with a pull request into prod, and leaves prod as it is.`,
    );
    expect(sh(origin, "rev-parse", "refs/heads/prod")).toBe(prod);
    expect(tryRef(origin, `refs/heads/${publish}`)).toBeNull();
    const done = await open(tree);
    expect(done).toEqual({
      branch: publish,
      error: null,
      base: "prod",
      head,
      empty: false,
    });
    expect(sh(origin, "rev-parse", `refs/heads/${publish}`)).toBe(head);
    expect(sh(origin, "rev-parse", "refs/heads/prod")).toBe(prod);
    expect(sh(origin, "rev-parse", "refs/heads/main")).toBe(main);
    expect(sh(checkout, "symbolic-ref", "--short", "HEAD")).toBe("prod");
    expect(sh(checkout, "rev-parse", "prod")).toBe(head);
    expect(tryRef(checkout, `refs/heads/${publish}`)).toBeNull();
    const [change] = await runEffect(repoChanges([tree]));
    expect(change).toMatchObject({
      branch: publish,
      base: "prod",
      from: "prod",
    });
    const next = commit(checkout, "auth.ts", "check the token twice\n");
    expect(await finish(tree)).toMatchObject({
      branch: publish,
      error: null,
      base: "prod",
    });
    expect(sh(origin, "rev-parse", `refs/heads/${publish}`)).toBe(next);
    expect(sh(origin, "rev-parse", "refs/heads/prod")).toBe(prod);
    expect(await remember(tree)).toEqual({
      branch: "prod",
      own: false,
      base: "prod",
    });
  });

  it("reuses the pogon branch on a follow-up and still leaves prod alone", async () => {
    const { origin, checkout, prod, main } = onProd("prod-follow-up");
    commit(checkout, "auth.ts", "check the token\n");
    const first = await prepare(checkout);
    await open(first.tree);
    const memory = await remember(first.tree);
    const later = await prepare(
      checkout,
      { ...target, branch: publish },
      memory,
    );
    expect(later.tree.branch).toBe(publish);
    expect(later.tree.checkout?.published).toBe(publish);
    expect(repoLine(later.tree)).toContain(
      `when you finish, Pogon pushes your commits to this task's own branch ${publish}, whose pull request goes into prod.`,
    );
    const next = commit(checkout, "auth.ts", "check the token twice\n");
    expect(await finish(later.tree)).toEqual({
      branch: publish,
      error: null,
      base: "prod",
      head: next,
      empty: false,
    });
    expect(sh(origin, "rev-parse", `refs/heads/${publish}`)).toBe(next);
    expect(sh(origin, "rev-parse", "refs/heads/prod")).toBe(prod);
    expect(sh(origin, "rev-parse", "refs/heads/main")).toBe(main);
    expect(
      sh(origin, "for-each-ref", "--format=%(refname:short)", "refs/heads"),
    ).toBe(["main", publish, "prod"].sort().join("\n"));
  });

  it("publishes from Push and open PR after the run, by what the runner remembers, never to prod", async () => {
    const { dir, origin, checkout, prod } = onProd("prod-later");
    const run = await prepare(checkout);
    const head = commit(checkout, "auth.ts", "check the token\n");
    await finish(run.tree);
    const folder = join(dir, "task");
    const memory = await remember(run.tree);
    expect(memory).toEqual({ branch: "prod", own: false, base: "prod" });
    await runEffect(saveMemory(folder, { "northwind/api": memory }));
    const saved = (await runEffect(loadMemory(folder)))["northwind/api"];
    expect(saved).toEqual(memory);
    const reported: RepoTarget = { ...target, branch: "prod" };
    const later = await prepare(checkout, reported, saved, false);
    expect(later.tree.checkout?.published).toBeUndefined();
    expect(
      checkoutMoved({
        repo: "northwind/api",
        current: later.tree.checkout?.local ?? null,
        worked: reported.branch,
        defaultBranch: "main",
        ...(saved ? { memory: saved } : {}),
      }),
    ).toBeNull();
    const done = await open(later.tree, false);
    expect(done).toEqual({
      branch: publish,
      error: null,
      base: "prod",
      head,
      empty: false,
    });
    expect(sh(origin, "rev-parse", "refs/heads/prod")).toBe(prod);
    const legacy = await prepare(checkout, reported, undefined, false);
    expect(legacy.tree.checkout?.published).toBeUndefined();
    sh(checkout, "checkout", "-q", "-b", "develop");
    expect(
      checkoutMoved({
        repo: "northwind/api",
        current: "develop",
        worked: undefined,
        defaultBranch: "main",
        ...(saved ? { memory: saved } : {}),
      }),
    ).toBe(
      "Your checkout of northwind/api is on develop now, not prod where this task worked, so Pogon didn't push. Switch it back, then push again.",
    );
  });

  it("pushes a branch Claude made during the run under its own name, into the branch the run started on", async () => {
    const { origin, checkout, prod, main } = onProd("claude-branch");
    const { tree } = await prepare(checkout);
    sh(checkout, "checkout", "-q", "-b", "claude/fix-login");
    const head = commit(checkout, "login.ts", "fix the login\n");
    const end = await finish(tree);
    expect(end.error).toBe(
      `Committed on claude/fix-login, which isn't on GitHub yet. ${hint} as claude/fix-login with a pull request into prod.`,
    );
    expect(tryRef(origin, "refs/heads/claude/fix-login")).toBeNull();
    expect(await remember(tree)).toEqual({
      branch: "claude/fix-login",
      own: true,
      base: "prod",
    });
    const done = await open(tree);
    expect(done).toEqual({
      branch: "claude/fix-login",
      error: null,
      base: "prod",
      head,
      empty: false,
    });
    expect(sh(origin, "rev-parse", "refs/heads/claude/fix-login")).toBe(head);
    expect(sh(origin, "rev-parse", "refs/heads/prod")).toBe(prod);
    expect(sh(origin, "rev-parse", "refs/heads/main")).toBe(main);
    const next = commit(checkout, "login.ts", "fix the login twice\n");
    expect(await finish(tree)).toMatchObject({
      branch: "claude/fix-login",
      error: null,
      base: "prod",
      head: next,
    });
    expect(sh(origin, "rev-parse", "refs/heads/claude/fix-login")).toBe(next);
    const memory = await remember(tree);
    const later = await prepare(
      checkout,
      { ...target, branch: "claude/fix-login" },
      memory,
    );
    expect(later.tree.branch).toBe("claude/fix-login");
    const third = commit(checkout, "login.ts", "fix the login three times\n");
    expect(await finish(later.tree)).toMatchObject({
      branch: "claude/fix-login",
      error: null,
      base: "prod",
      head: third,
    });
    expect(sh(origin, "rev-parse", "refs/heads/prod")).toBe(prod);
  });

  it("still refuses when the person switched to another existing branch during the run", async () => {
    const { seed, origin, checkout, prod } = onProd("moved");
    sh(seed, "checkout", "-q", "-b", "develop");
    commit(seed, "develop.ts", "develop\n");
    sh(seed, "push", "-q", "origin", "develop");
    const develop = sh(origin, "rev-parse", "refs/heads/develop");
    sh(checkout, "branch", "-q", "spike", "prod");
    const { tree } = await prepare(checkout);
    sh(checkout, "checkout", "-q", "develop");
    commit(checkout, "auth.ts", "check the token\n");
    for (const done of [await finish(tree), await open(tree)]) {
      expect(done.error).toBe(
        "Your checkout moved from prod to develop during the run, so Pogon didn't push.",
      );
    }
    sh(checkout, "checkout", "-q", "spike");
    commit(checkout, "spike.ts", "spike\n");
    expect((await open(tree)).error).toBe(
      "Your checkout moved from prod to spike during the run, so Pogon didn't push.",
    );
    expect(sh(origin, "rev-parse", "refs/heads/develop")).toBe(develop);
    expect(sh(origin, "rev-parse", "refs/heads/prod")).toBe(prod);
    expect(tryRef(origin, `refs/heads/${publish}`)).toBeNull();
    expect(tryRef(origin, "refs/heads/spike")).toBeNull();
  });

  it("takes the suffixed name when another task holds the pogon branch", async () => {
    const { seed, origin, checkout } = setup("collision");
    sh(seed, "checkout", "-q", "-b", publish);
    commit(seed, "other.ts", "someone else's work\n");
    sh(seed, "push", "-q", "origin", publish);
    const theirs = sh(origin, "rev-parse", `refs/heads/${publish}`);
    const head = commit(checkout, "auth.ts", "check the token\n");
    const { tree } = await prepare(checkout);
    const done = await open(tree);
    const suffixed = suffixedBranch(publish, taskId);
    expect(done.branch).toBe(suffixed);
    expect(sh(origin, "rev-parse", `refs/heads/${suffixed}`)).toBe(head);
    expect(sh(origin, "rev-parse", `refs/heads/${publish}`)).toBe(theirs);
  });

  it("publishes an imported session from a Claude app worktree inside the checkout", async () => {
    const { origin, checkout } = setup("nested");
    const nested = join(checkout, ".claude", "worktrees", "harrison-wang");
    sh(
      checkout,
      "worktree",
      "add",
      "-q",
      "-b",
      "claude/invoice-security-fixes",
      nested,
      "origin/main",
    );
    sh(nested, "branch", "--unset-upstream");
    const head = commit(nested, "auth.ts", "check the token\n");
    const dir = await runEffect(
      sessionTree(checkout, ".claude/worktrees/harrison-wang"),
    );
    expect(dir).toBe(nested);
    const { tree } = await prepare(dir);
    expect(tree.path).toBe(nested);
    expect(tree.from).toBe("claude/invoice-security-fixes");
    const done = await open(tree);
    expect(done.error).toBeNull();
    expect(done.branch).toBe("claude/invoice-security-fixes");
    expect(done.base).toBe("main");
    expect(
      sh(origin, "rev-parse", "refs/heads/claude/invoice-security-fixes"),
    ).toBe(head);
    expect(sh(checkout, "symbolic-ref", "--short", "HEAD")).toBe("main");
  });

  it("opens the pull request against the branch the work is stacked on", async () => {
    const { seed, origin, checkout } = setup("stacked");
    sh(seed, "checkout", "-q", "-b", "feature/export");
    commit(seed, "export.ts", "export\n");
    sh(seed, "push", "-q", "origin", "feature/export");
    sh(checkout, "fetch", "-q", "origin");
    sh(
      checkout,
      "checkout",
      "-q",
      "-b",
      "feature/export-csv",
      "origin/feature/export",
    );
    sh(checkout, "branch", "--unset-upstream");
    commit(checkout, "csv.ts", "csv\n");
    const { tree } = await prepare(checkout);
    const done = await open(tree);
    expect(done.error).toBeNull();
    expect(done.base).toBe("feature/export");
    expect(tryRef(origin, "refs/heads/feature/export-csv")).not.toBeNull();
  });

  it("leaves a teammate's branch alone, even when it moved on GitHub", async () => {
    const { seed, origin, checkout } = setup("teammate");
    sh(checkout, "checkout", "-q", "-b", "portal/join-api");
    commit(checkout, "join.ts", "first\n");
    sh(checkout, "push", "-q", "-u", "origin", "portal/join-api");
    sh(seed, "fetch", "-q", "origin");
    sh(
      seed,
      "checkout",
      "-q",
      "-b",
      "portal/join-api",
      "origin/portal/join-api",
    );
    const theirs = commit(seed, "join.ts", "theirs\n");
    sh(seed, "push", "-q", "origin", "portal/join-api");
    const { tree } = await prepare(checkout);
    expect(tree.checkout?.onGitHub).toBe(true);
    const ours = commit(checkout, "join.ts", "ours\n");
    expect((await finish(tree)).error).toContain(
      "Committed on portal/join-api in your checkout, which Pogon never pushes.",
    );
    const done = await open(tree);
    expect(done).toMatchObject({
      branch: publish,
      error: null,
      base: "portal/join-api",
      head: ours,
    });
    expect(sh(origin, "rev-parse", "refs/heads/portal/join-api")).toBe(theirs);
    expect(sh(origin, "rev-parse", `refs/heads/${publish}`)).toBe(ours);
    expect(sh(checkout, "rev-parse", "HEAD")).toBe(ours);
    expect(sh(checkout, "symbolic-ref", "--short", "HEAD")).toBe(
      "portal/join-api",
    );
  });

  it("has nothing to publish when the checkout has no commits beyond main", async () => {
    const { origin, checkout } = setup("empty");
    sh(checkout, "checkout", "-q", "-b", "claude/nothing-yet");
    const { tree } = await prepare(checkout);
    const done = await open(tree);
    expect(done.empty).toBe(true);
    expect(done.error).toBeNull();
    expect(tryRef(origin, "refs/heads/claude/nothing-yet")).toBeNull();
  });
});
