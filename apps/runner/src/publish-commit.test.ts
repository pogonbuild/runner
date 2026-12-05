import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as BunChildProcessSpawner from "@effect/platform-bun/BunChildProcessSpawner";
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import * as BunPath from "@effect/platform-bun/BunPath";
import { Effect, Layer } from "effect";
import { afterAll, describe, expect, it } from "vite-plus/test";
import { makeMasker } from "./mask";
import {
  type PublishCommitInput,
  publishCommitErrors,
  publishLocalCommit,
} from "./publish-commit";
import { spawnTimeout } from "./test-git";

const services = BunChildProcessSpawner.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
);

const root = mkdtempSync(join(tmpdir(), "pogon-publish-commit-"));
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

function sh(
  cwd: string,
  args: string[],
  options: { env?: Record<string, string>; input?: string } = {},
) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    ...(options.input === undefined ? {} : { input: options.input }),
    ...(options.env ? { env: { ...process.env, ...options.env } } : {}),
  }).trim();
}

function commit(dir: string, file: string, text: string) {
  writeFileSync(join(dir, file), text);
  sh(dir, ["add", "-A"]);
  sh(dir, ["commit", "-q", "-m", `Change ${file}`]);
  return sh(dir, ["rev-parse", "HEAD"]);
}

function setup(name: string) {
  const dir = join(root, name);
  const seed = join(dir, "seed");
  mkdirSync(seed, { recursive: true });
  sh(seed, ["init", "-q"]);
  commit(seed, "README.md", "hello\n");
  sh(seed, ["branch", "prod"]);
  commit(seed, "server.ts", "export const port = 5173;\n");
  const origin = join(dir, "origin.git");
  sh(dir, ["clone", "-q", "--bare", seed, origin]);
  const clone = join(dir, "clone");
  sh(dir, ["clone", "-q", origin, clone]);
  const tree = join(dir, "tree");
  sh(clone, ["worktree", "add", "-q", "--detach", tree, "origin/main"]);
  return { origin, clone, tree };
}

function pickOntoProd(
  tree: string,
  file: string,
  text: string,
  parent = "origin/prod",
) {
  const index = join(tree, "..", `index-${file}`);
  const env = { GIT_INDEX_FILE: index };
  sh(tree, ["read-tree", parent], { env });
  const blob = sh(tree, ["hash-object", "-w", "--stdin"], { input: text });
  sh(tree, ["update-index", "--add", "--cacheinfo", `100644,${blob},${file}`], {
    env,
  });
  const written = sh(tree, ["write-tree"], { env });
  return sh(tree, [
    "commit-tree",
    written,
    "-p",
    parent,
    "-m",
    "Strip null bytes",
  ]);
}

function onOrigin(origin: string, branch: string) {
  try {
    return sh(origin, [
      "rev-parse",
      "--verify",
      "--quiet",
      `refs/heads/${branch}`,
    ]);
  } catch {
    return null;
  }
}

function publish(
  input: Partial<PublishCommitInput> & { path: string; sha: string },
) {
  return Effect.runPromise(
    publishLocalCommit({
      repo: "northwind/clicks",
      branch: "pogon/pgn-279-null-byte-fix-prod",
      env: { GIT_TERMINAL_PROMPT: "0" },
      secret: () => false,
      ...input,
    }).pipe(Effect.provide(services)),
  );
}

describe("publishing a commit Claude made", { timeout: spawnTimeout }, () => {
  it("pushes a commit made with a temporary index to a new branch and leaves the worktree alone", async () => {
    const { origin, tree } = setup("cherry-pick");
    const head = sh(tree, ["rev-parse", "HEAD"]);
    const picked = pickOntoProd(tree, "decode.ts", "export const clean = 1;\n");
    const pushes: string[] = [];
    expect(
      await publish({
        path: tree,
        sha: picked.slice(0, 7),
        onPush: (branch) => Effect.sync(() => void pushes.push(branch)),
      }),
    ).toEqual({ sha: picked, pushed: true });
    expect(pushes).toEqual(["pogon/pgn-279-null-byte-fix-prod"]);
    expect(onOrigin(origin, "pogon/pgn-279-null-byte-fix-prod")).toBe(picked);
    expect(sh(tree, ["rev-parse", "HEAD"])).toBe(head);
    expect(sh(tree, ["status", "--porcelain"])).toBe("");

    expect(await publish({ path: tree, sha: picked })).toEqual({
      sha: picked,
      pushed: false,
    });
  });

  it("adds commits on top of a branch that is already on GitHub", async () => {
    const { origin, tree } = setup("update");
    const prod = onOrigin(origin, "prod") ?? "";
    const picked = pickOntoProd(tree, "decode.ts", "export const clean = 1;\n");
    expect(await publish({ path: tree, sha: picked, branch: "prod" })).toEqual({
      sha: picked,
      pushed: true,
    });
    expect(onOrigin(origin, "prod")).toBe(picked);
    expect(sh(origin, ["merge-base", "--is-ancestor", prod, picked])).toBe("");
    const next = pickOntoProd(
      tree,
      "decode.ts",
      "export const clean = 2;\n",
      picked,
    );
    expect(await publish({ path: tree, sha: next, branch: "prod" })).toEqual({
      sha: next,
      pushed: true,
    });
    expect(onOrigin(origin, "prod")).toBe(next);
  });

  it("pushes the default branch too", async () => {
    const { origin, tree } = setup("main");
    const picked = pickOntoProd(
      tree,
      "decode.ts",
      "export const clean = 1;\n",
      "origin/main",
    );
    expect(await publish({ path: tree, sha: picked, branch: "main" })).toEqual({
      sha: picked,
      pushed: true,
    });
    expect(onOrigin(origin, "main")).toBe(picked);
  });

  it("forces a branch that went another way, leasing the commit it saw", async () => {
    const { origin, tree } = setup("rewrite");
    const branch = "pogon/pgn-279-null-byte-fix-prod";
    const picked = pickOntoProd(tree, "decode.ts", "export const clean = 1;\n");
    await publish({ path: tree, sha: picked });
    const sibling = pickOntoProd(
      tree,
      "decode.ts",
      "export const clean = 3;\n",
    );
    expect(await publish({ path: tree, sha: sibling })).toEqual({
      sha: sibling,
      pushed: true,
    });
    expect(onOrigin(origin, branch)).toBe(sibling);
  });

  it("refuses a name git doesn't accept", async () => {
    const { origin, tree } = setup("branches");
    const picked = pickOntoProd(tree, "decode.ts", "export const clean = 1;\n");
    const main = onOrigin(origin, "main");
    expect(
      await publish({ path: tree, sha: picked, branch: "pogon/../main" }),
    ).toEqual({ error: publishCommitErrors.branch("pogon/../main") });
    expect(onOrigin(origin, "main")).toBe(main);
  });

  it("refuses a sha the machine doesn't have, or a ref that only looks like one", async () => {
    const { tree } = setup("unknown");
    const missing = "0123456789abcdef0123456789abcdef01234567";
    expect(await publish({ path: tree, sha: missing })).toEqual({
      error: publishCommitErrors.unknown(missing, "northwind/clicks"),
    });
    sh(tree, ["branch", "abcdef1"]);
    expect(await publish({ path: tree, sha: "abcdef1" })).toEqual({
      error: publishCommitErrors.unknown("abcdef1", "northwind/clicks"),
    });
    expect(await publish({ path: tree, sha: "HEAD" })).toEqual({
      error: publishCommitErrors.unknown("HEAD", "northwind/clicks"),
    });
  });

  it("refuses a stash, which can carry untracked files", async () => {
    const { origin, tree } = setup("stash");
    writeFileSync(join(tree, "server.ts"), "export const port = 3000;\n");
    writeFileSync(join(tree, "notes.txt"), "private\n");
    sh(tree, ["stash", "push", "-q", "--include-untracked"]);
    const stash = sh(tree, ["rev-parse", "refs/stash"]);
    expect(await publish({ path: tree, sha: stash })).toEqual({
      error: publishCommitErrors.stash(stash),
    });
    const untracked = sh(tree, ["rev-parse", "refs/stash^3"]);
    expect(await publish({ path: tree, sha: untracked })).toEqual({
      error: publishCommitErrors.stash(untracked),
    });
    expect(onOrigin(origin, "pogon/pgn-279-null-byte-fix-prod")).toBeNull();
  });

  it("refuses commits that carry one of the task's secret values", async () => {
    const { origin, tree } = setup("secret");
    const value = "sk_live_51Nw8hJ2eZvKYlo2C";
    const picked = pickOntoProd(
      tree,
      "config.ts",
      `export const key = "${value}";\n`,
    );
    const masker = makeMasker([{ name: "STRIPE_SECRET_KEY", value }]);
    expect(
      await publish({
        path: tree,
        sha: picked,
        secret: (text) => masker.mask(text) !== text,
      }),
    ).toEqual({ error: publishCommitErrors.secret(picked) });
    expect(onOrigin(origin, "pogon/pgn-279-null-byte-fix-prod")).toBeNull();
  });
});
