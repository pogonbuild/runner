import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as BunChildProcessSpawner from "@effect/platform-bun/BunChildProcessSpawner";
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import * as BunPath from "@effect/platform-bun/BunPath";
import type { RepoTarget } from "@pogon/protocol";
import { Effect, Layer } from "effect";
import { afterAll, describe, expect, it } from "vite-plus/test";
import {
  type BaseInput,
  type BaseRecord,
  chooseBase,
  fetchesAllBranches,
  needsSwitch,
  pogonBranchOf,
  savedBranch,
  type SwitchInput,
  switchCheckout,
  switchNote,
  switchWorktree,
} from "./repo-base";
import { followUpPrompt } from "./tasks";
import { spawnTimeout } from "./test-git";

const pogon = "pogon/nw-1-fix-the-build";
const onFeature: RepoTarget = {
  repo: "northwind/api",
  branch: "portal/join-api",
  start: { kind: "on", stage: pogon },
};
const onDefault: RepoTarget = {
  repo: "northwind/api",
  branch: pogon,
  start: { kind: "branch", ref: "main" },
};
const featureRecord: BaseRecord = {
  ref: "origin/portal/join-api",
  from: "portal/join-api",
  stage: pogon,
  anchor: "41f9",
};
const defaultRecord: BaseRecord = {
  ref: "origin/main",
  from: "main",
  target: "main",
  anchor: "41f9",
};

describe("needsSwitch", () => {
  it("switches when the task moves onto or off an existing branch", () => {
    expect(needsSwitch(defaultRecord, onFeature)).toBe(true);
    expect(needsSwitch(null, onFeature)).toBe(true);
    expect(needsSwitch(featureRecord, onDefault)).toBe(true);
    expect(
      needsSwitch(featureRecord, { ...onFeature, branch: "release/2" }),
    ).toBe(true);
  });

  it("leaves a follow-up on the same branch alone", () => {
    expect(needsSwitch(featureRecord, onFeature)).toBe(false);
    expect(needsSwitch(defaultRecord, onDefault)).toBe(false);
    expect(needsSwitch(null, { repo: "northwind/api", branch: pogon })).toBe(
      false,
    );
  });
});

describe("switchCheckout", () => {
  const base = { ref: "origin/main", from: "main", target: "main" };

  it("works on an existing branch from GitHub's copy, never the local one", () => {
    expect(
      switchCheckout({
        target: onFeature,
        base: { ref: "origin/portal/join-api", from: "portal/join-api" },
        local: true,
        published: true,
      }),
    ).toEqual({
      args: ["checkout", "--detach", "refs/remotes/origin/portal/join-api"],
      created: false,
      ff: false,
    });
  });

  it("picks the default branch as a new pogon branch from it", () => {
    expect(
      switchCheckout({
        target: onDefault,
        base,
        local: false,
        published: false,
      }),
    ).toEqual({
      args: ["checkout", "-B", pogon, "origin/main"],
      created: true,
      ff: false,
    });
  });

  it("goes back to a detached HEAD at the default branch before the task has a branch", () => {
    const detached: RepoTarget = { repo: "northwind/api", publish: pogon };
    expect(needsSwitch(featureRecord, detached)).toBe(true);
    expect(needsSwitch(defaultRecord, detached)).toBe(false);
    expect(pogonBranchOf(detached)).toBe(pogon);
    expect(
      switchCheckout({
        target: detached,
        base,
        local: false,
        published: false,
      }),
    ).toEqual({
      args: ["checkout", "--detach", "origin/main"],
      created: false,
      ff: false,
    });
  });

  it("goes back to the task's own pogon branch when it already exists", () => {
    expect(
      switchCheckout({ target: onDefault, base, local: true, published: true }),
    ).toEqual({ args: ["checkout", pogon], created: false, ff: true });
    expect(
      switchCheckout({ target: onDefault, base, local: false, published: true })
        .args,
    ).toEqual(["checkout", "-B", pogon, `refs/remotes/origin/${pogon}`]);
  });
});

describe("switchNote", () => {
  it("says where the task went and what happened to the old work", () => {
    const note = {
      repo: null,
      from: pogon,
      to: "portal/join-api",
      created: null,
      committed: false,
      saved: null,
    };
    expect(switchNote(note)).toBe("Switched to portal/join-api.");
    expect(switchNote({ ...note, committed: true })).toBe(
      `Switched to portal/join-api. The uncommitted changes on ${pogon} were committed there first.`,
    );
    expect(
      switchNote({
        ...note,
        repo: "northwind/api",
        from: "portal/join-api",
        to: pogon,
        created: "main",
        saved: savedBranch(pogon, "0123456789abcdef"),
      }),
    ).toBe(
      `Switched northwind/api to ${pogon}, a new branch from main. The commits on portal/join-api that aren't on GitHub are kept on the local branch ${pogon}-saved-0123456789ab.`,
    );
  });
});

describe("followUpPrompt", () => {
  it("tells Claude the worktree moved to another branch", () => {
    const prompt = followUpPrompt("Carry on", [
      {
        repo: "northwind/api",
        branch: "portal/join-api",
        path: "/w/api",
        stage: pogon,
        switched: pogon,
      },
    ]);
    expect(prompt).toContain(
      `the reviewer switched northwind/api from ${pogon} to portal/join-api`,
    );
  });
});

const services = BunChildProcessSpawner.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
);

const root = mkdtempSync(join(tmpdir(), "pogon-switch-"));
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

function setup(name: string) {
  const dir = mkdtempSync(join(root, `${name}-`));
  const seed = join(dir, "seed");
  mkdirSync(seed);
  sh(seed, "init", "-q");
  writeFileSync(join(seed, "README.md"), "hello\n");
  sh(seed, "add", "-A");
  sh(seed, "commit", "-q", "-m", "first");
  sh(seed, "switch", "-q", "-c", "portal/join-api");
  writeFileSync(join(seed, "join.ts"), "export {};\n");
  sh(seed, "add", "-A");
  sh(seed, "commit", "-q", "-m", "join");
  sh(seed, "switch", "-q", "main");
  sh(dir, "clone", "-q", "--bare", seed, "origin.git");
  sh(dir, "clone", "-q", join(dir, "origin.git"), "clone");
  const clone = join(dir, "clone");
  sh(clone, "fetch", "-q", "origin");
  const tree = join(dir, "tree");
  sh(clone, "worktree", "add", "-q", "-B", pogon, tree, "origin/main");
  return { dir, seed, clone, tree };
}

function runSwitch(input: SwitchInput) {
  return Effect.runPromise(
    switchWorktree(input).pipe(Effect.provide(services)),
  );
}

describe("switchWorktree", { timeout: spawnTimeout }, () => {
  it("commits a dirty worktree on its branch, then moves to the picked one", async () => {
    const { tree } = setup("dirty");
    writeFileSync(join(tree, "README.md"), "hello, partners\n");
    const result = await runSwitch({
      repo: "northwind/api",
      multi: false,
      tree,
      record: defaultRecord,
      target: onFeature,
      base: {
        ref: "origin/portal/join-api",
        from: "portal/join-api",
        stage: pogon,
      },
      commitWith: { subject: "NW-1: Leftover changes before switching" },
    });
    expect(result.from).toBe(pogon);
    expect(result.note).toBe(
      `Switched to portal/join-api. The uncommitted changes on ${pogon} were committed there first.`,
    );
    expect(sh(tree, "log", "-1", "--format=%s", pogon)).toBe(
      "NW-1: Leftover changes before switching",
    );
    expect(sh(tree, "show", `${pogon}:README.md`)).toBe("hello, partners");
    expect(sh(tree, "rev-parse", "HEAD")).toBe(
      sh(tree, "rev-parse", "origin/portal/join-api"),
    );
    expect(sh(tree, "status", "--porcelain")).toBe("");
  });

  it("keeps unpushed work from an existing branch and starts the pogon branch again", async () => {
    const { tree } = setup("back");
    sh(tree, "checkout", "-q", "--detach", "origin/portal/join-api");
    writeFileSync(join(tree, "join.ts"), "export const join = 1;\n");
    const result = await runSwitch({
      repo: "northwind/api",
      multi: true,
      tree,
      record: featureRecord,
      target: onDefault,
      base: { ref: "origin/main", from: "main", target: "main" },
      commitWith: { subject: "NW-1: Leftover changes before switching" },
    });
    const kept = sh(
      tree,
      "branch",
      "--list",
      `${pogon}-saved-*`,
      "--format=%(refname:short)",
    );
    expect(kept).toMatch(new RegExp(`^${pogon}-saved-[0-9a-f]{12}$`));
    expect(sh(tree, "show", `${kept}:join.ts`)).toBe("export const join = 1;");
    expect(sh(tree, "symbolic-ref", "--short", "HEAD")).toBe(pogon);
    expect(result.note).toBe(
      `Switched northwind/api to ${pogon}. The uncommitted changes on portal/join-api were committed there first and kept on the local branch ${kept}.`,
    );
  });
});

function runBase(input: BaseInput) {
  return Effect.runPromise(chooseBase(input).pipe(Effect.provide(services)));
}

describe("chooseBase", { timeout: spawnTimeout }, () => {
  it("trusts the fetch that just ran instead of fetching the branch again", async () => {
    const { clone, tree } = setup("fetched");
    expect(
      await Effect.runPromise(
        fetchesAllBranches(clone).pipe(Effect.provide(services)),
      ),
    ).toBe(true);
    sh(clone, "remote", "set-url", "origin", join(root, "missing.git"));
    const input: BaseInput = {
      repo: "northwind/api",
      cwd: clone,
      tree,
      present: false,
      checkout: false,
      branch: "portal/join-api",
      start: { kind: "on", stage: pogon },
      env: undefined,
      fetched: true,
    };
    expect((await runBase(input)).base).toEqual({
      ref: "origin/portal/join-api",
      from: "portal/join-api",
      stage: pogon,
    });
    await expect(runBase({ ...input, fetched: false })).rejects.toThrow(
      "git fetch failed",
    );
    await expect(runBase({ ...input, branch: "portal/gone" })).rejects.toThrow(
      "git fetch failed",
    );
  });

  it("fetches the default branch before starting a new task from it", async () => {
    const { dir, seed, clone, tree } = setup("default");
    writeFileSync(join(seed, "README.md"), "hello again\n");
    sh(seed, "commit", "-q", "-am", "second");
    sh(seed, "push", "-q", join(dir, "origin.git"), "main");
    const latest = sh(seed, "rev-parse", "HEAD");
    expect(sh(clone, "rev-parse", "origin/main")).not.toBe(latest);
    const { base } = await runBase({
      repo: "northwind/api",
      cwd: clone,
      tree,
      present: false,
      checkout: false,
      branch: "pogon/nw-2-new",
      start: undefined,
      env: undefined,
      fetched: false,
    });
    expect(base).toEqual({ ref: "origin/main", from: "main", target: "main" });
    expect(sh(clone, "rev-parse", "origin/main")).toBe(latest);
  });

  it("fetches the branch when origin only tracks some branches", async () => {
    const { clone } = setup("narrow");
    sh(
      clone,
      "config",
      "remote.origin.fetch",
      "+refs/heads/main:refs/remotes/origin/main",
    );
    expect(
      await Effect.runPromise(
        fetchesAllBranches(clone).pipe(Effect.provide(services)),
      ),
    ).toBe(false);
  });
});
