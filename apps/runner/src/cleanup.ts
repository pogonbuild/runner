import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { type TaskState, TaskStates } from "@pogon/protocol";
import { Effect, Schema } from "effect";
import { gitValue, run } from "./git";
import { safeSegment, taskMarker } from "./layout";
import { dropWorktree } from "./tasks";

export const idleAfter = 14 * 24 * 60 * 60 * 1000;
export const sweepEvery = 6 * 60 * 60 * 1000;
export const machineIdleAfter = 24 * 60 * 60 * 1000;
export const machineSweepEvery = 60 * 60 * 1000;

export type TaskFolder = {
  readonly taskId: string;
  readonly path: string;
  readonly trees: ReadonlyArray<string>;
};

export type Kept = {
  readonly taskId: string;
  readonly tree: string;
  readonly reason: string;
};

export type SweepResult = {
  readonly removed: ReadonlyArray<{
    readonly taskId: string;
    readonly tree: string;
  }>;
  readonly kept: ReadonlyArray<Kept>;
};

export type StatesClient = (
  ids: ReadonlyArray<string>,
) => Promise<ReadonlyArray<TaskState>>;

function isDirectory(path: string) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isWorktree(path: string) {
  try {
    return statSync(join(path, ".git")).isFile();
  } catch {
    return false;
  }
}

export function taskFolders(root: string): TaskFolder[] {
  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch {
    return [];
  }
  return entries.flatMap((entry) => {
    const path = join(root, entry);
    if (!isDirectory(path)) return [];
    let taskId = entry;
    try {
      taskId = readFileSync(join(path, taskMarker), "utf8").trim() || entry;
    } catch {}
    if (!safeSegment(taskId)) return [];
    let children: string[] = [];
    try {
      children = readdirSync(path);
    } catch {}
    const trees = children.map((child) => join(path, child)).filter(isWorktree);
    return [{ taskId, path, trees }];
  });
}

export function cleanable(
  state: TaskState | undefined,
  now: number,
  after = idleAfter,
) {
  if (!state) return false;
  if (state.state === "archived") return true;
  return (
    state.state === "settled" &&
    state.since !== null &&
    now - state.since >= after
  );
}

export const checkTree = (tree: string) =>
  Effect.gen(function* () {
    const status = yield* run("git", ["status", "--porcelain"], tree).pipe(
      Effect.orElseSucceed(() => null),
    );
    if (!status || status.code !== 0) return "git can't read it";
    if (status.stdout.trim()) return "it has uncommitted changes";
    const pushed = yield* gitValue(
      [
        "for-each-ref",
        "--contains",
        "HEAD",
        "--format=%(refname)",
        "refs/remotes",
      ],
      tree,
    );
    return pushed ? null : "its last commit isn't on GitHub";
  });

const decodeStates = Schema.decodeUnknownSync(TaskStates);

export function statesClient(
  server: string,
  token: string,
  fetcher: typeof fetch = fetch,
): StatesClient {
  return async (ids) => {
    const reply = await fetcher(`${server}/api/runner/tasks/state`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ ids }),
    });
    if (!reply.ok) throw new Error(`Pogon answered ${reply.status}`);
    return decodeStates(await reply.json()).tasks;
  };
}

export const sweepTasks = (input: {
  readonly root: string;
  readonly states: StatesClient;
  readonly busy: (taskId: string) => boolean;
  readonly now: number;
  readonly idleAfter?: number;
  readonly dryRun?: boolean;
}) =>
  Effect.gen(function* () {
    const folders = taskFolders(input.root).filter(
      (folder) => folder.trees.length > 0 && !input.busy(folder.taskId),
    );
    const removed: Array<{ taskId: string; tree: string }> = [];
    const kept: Kept[] = [];
    if (folders.length === 0) return { removed, kept } satisfies SweepResult;
    const states = new Map<string, TaskState>();
    const ids = [...new Set(folders.map((folder) => folder.taskId))];
    for (let at = 0; at < ids.length; at += 500) {
      const found = yield* Effect.tryPromise({
        try: () => input.states(ids.slice(at, at + 500)),
        catch: (error) =>
          new Error(`Reading the tasks failed: ${String(error)}`),
      });
      for (const state of found) states.set(state.id, state);
    }
    for (const folder of folders) {
      if (!cleanable(states.get(folder.taskId), input.now, input.idleAfter)) {
        continue;
      }
      for (const tree of folder.trees) {
        const reason = yield* checkTree(tree);
        if (reason) {
          kept.push({ taskId: folder.taskId, tree, reason });
          continue;
        }
        if (!input.dryRun) yield* dropWorktree(tree);
        removed.push({ taskId: folder.taskId, tree });
      }
    }
    return { removed, kept } satisfies SweepResult;
  });
