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
import type { TaskState } from "@pogon/protocol";
import { Effect, Layer } from "effect";
import { afterAll, describe, expect, it } from "vite-plus/test";
import {
  cleanable,
  idleAfter,
  machineIdleAfter,
  sweepTasks,
  taskFolders,
} from "./cleanup";
import { spawnTimeout } from "./test-git";

const services = BunChildProcessSpawner.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
);

const root = mkdtempSync(join(tmpdir(), "pogon-cleanup-"));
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

const now = 1_800_000_000_000;

describe("which tasks to clean", () => {
  it("cleans archived tasks and ones settled for two weeks", () => {
    const state = (value: Partial<TaskState>): TaskState => ({
      id: "t",
      state: "settled",
      since: now,
      ...value,
    });
    expect(cleanable(state({ state: "archived" }), now)).toBe(true);
    expect(cleanable(state({ since: now - idleAfter }), now)).toBe(true);
    expect(cleanable(state({ since: now - idleAfter + 60_000 }), now)).toBe(
      false,
    );
    expect(cleanable(state({ state: "active", since: null }), now)).toBe(false);
    expect(cleanable(undefined, now)).toBe(false);
  });

  it("cleans the cloud machine's settled tasks after a day", () => {
    const settled = (since: number): TaskState => ({
      id: "t",
      state: "settled",
      since,
    });
    expect(
      cleanable(settled(now - machineIdleAfter), now, machineIdleAfter),
    ).toBe(true);
    expect(
      cleanable(
        settled(now - machineIdleAfter + 60_000),
        now,
        machineIdleAfter,
      ),
    ).toBe(false);
    expect(cleanable(settled(now - machineIdleAfter), now)).toBe(false);
  });
});

describe("sweeping task folders", { timeout: spawnTimeout }, () => {
  it("removes worktrees whose work is on GitHub and keeps the rest", async () => {
    const dir = join(root, "sweep");
    const seed = join(dir, "seed");
    mkdirSync(seed, { recursive: true });
    sh(seed, "init", "-q");
    writeFileSync(join(seed, "README.md"), "hi\n");
    sh(seed, "add", "-A");
    sh(seed, "commit", "-q", "-m", "Start");
    const origin = join(dir, "origin.git");
    sh(dir, "clone", "-q", "--bare", seed, origin);
    const clone = join(dir, "clone");
    sh(dir, "clone", "-q", origin, clone);
    const tasks = join(dir, "tasks");
    const add = (folder: string, taskId: string) => {
      mkdirSync(join(tasks, folder), { recursive: true });
      writeFileSync(join(tasks, folder, ".pogon-task"), `${taskId}\n`);
      const tree = join(tasks, folder, "app");
      sh(clone, "worktree", "add", "-q", "--detach", tree, "origin/main");
      return tree;
    };
    const pushed = add("PGN-1", "task-pushed");
    const dirty = add("PGN-2", "task-dirty");
    writeFileSync(join(dirty, "notes.md"), "draft\n");
    const local = add("PGN-3", "task-local");
    writeFileSync(join(local, "README.md"), "changed\n");
    sh(local, "commit", "-q", "-am", "Local only");
    const busy = add("PGN-4", "task-busy");
    const active = add("PGN-5", "task-active");

    expect(
      taskFolders(tasks)
        .map((folder) => folder.taskId)
        .sort(),
    ).toEqual([
      "task-active",
      "task-busy",
      "task-dirty",
      "task-local",
      "task-pushed",
    ]);

    const states = async (ids: ReadonlyArray<string>) =>
      ids.map((id): TaskState =>
        id === "task-active"
          ? { id, state: "active", since: null }
          : { id, state: "archived", since: now },
      );
    const result = await Effect.runPromise(
      sweepTasks({
        root: tasks,
        states,
        busy: (id) => id === "task-busy",
        now,
      }).pipe(Effect.provide(services)),
    );
    expect(result.removed.map((entry) => entry.taskId)).toEqual([
      "task-pushed",
    ]);
    expect(
      Object.fromEntries(
        result.kept.map((entry) => [entry.taskId, entry.reason]),
      ),
    ).toEqual({
      "task-dirty": "it has uncommitted changes",
      "task-local": "its last commit isn't on GitHub",
    });
    expect(existsSync(pushed)).toBe(false);
    expect(existsSync(join(tasks, "PGN-1", ".pogon-task"))).toBe(true);
    expect(existsSync(dirty)).toBe(true);
    expect(existsSync(local)).toBe(true);
    expect(existsSync(busy)).toBe(true);
    expect(existsSync(active)).toBe(true);
  });
});
