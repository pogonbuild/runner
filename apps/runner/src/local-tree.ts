import {
  isBranchName,
  isLocalRepo,
  publishBranchPrefix,
  repoLabel,
  type RepoStart,
} from "@pogon/protocol";
import { Effect } from "effect";
import { git, type GitEnv, gitOk, gitValue, TaskError } from "./git";
import { tildePath } from "./folders";
import {
  type Base,
  type BaseRecord,
  headBranch,
  type LocalTree,
  pushBranch,
  remoteBranch,
} from "./repo-base";

export const localErrors = {
  noBranch: (branch: string, folder: string) =>
    `There's no branch ${branch} in ${tildePath(folder)}. Pick another branch and retry.`,
  empty: (folder: string) =>
    `${tildePath(folder)} has no commits yet, so Pogon can't make a worktree from it. Make a first commit there, or run the task in your checkout.`,
  busy: (folder: string) =>
    `Another task is already working in ${tildePath(folder)}. Wait for it to finish, then retry.`,
  unborn: (folder: string) =>
    `${tildePath(folder)} has no commits yet, so this task works in the folder itself. Make a first commit there to get worktrees.`,
  mixed:
    "A folder without git can't share a task with other repos. Start a task for it on its own.",
  detached:
    "Detached HEAD: check out a branch before pushing. Pogon didn't push.",
  noRemote:
    'Add an "origin" remote before pushing. The work stays on its branch in your folder.',
  main: (branch: string) =>
    `Pogon never pushes the default branch, so ${branch} stays as it is. Make a branch for this work, then push again.`,
} as const;

const hasCommit = (cwd: string, ref: string) =>
  gitOk(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], cwd);

export const hasOrigin = (cwd: string) =>
  gitValue(["remote", "get-url", "origin"], cwd).pipe(
    Effect.map((url) => url !== null),
  );

export const anyRemote = (cwd: string) =>
  gitValue(["remote"], cwd).pipe(Effect.map((names) => Boolean(names?.trim())));

export const chooseLocalBase = Effect.fnUntraced(function* (input: {
  readonly cwd: string;
  readonly start: RepoStart | undefined;
  readonly record: BaseRecord | null;
}) {
  const { cwd, start, record } = input;
  if (start?.kind === "branch") {
    const ref = `refs/heads/${start.ref}`;
    if (!(yield* hasCommit(cwd, ref))) {
      return yield* new TaskError({
        message: localErrors.noBranch(start.ref, cwd),
      });
    }
    return { ref, from: start.ref, target: start.ref } satisfies Base;
  }
  if (record && !record.stage && (yield* hasCommit(cwd, record.ref))) {
    const { anchor: _, ...kept } = record;
    return kept satisfies Base;
  }
  const branch = yield* headBranch(cwd);
  if (branch && (yield* hasCommit(cwd, `refs/heads/${branch}`))) {
    return {
      ref: `refs/heads/${branch}`,
      from: branch,
      target: branch,
    } satisfies Base;
  }
  const head = yield* gitValue(
    ["rev-parse", "--verify", "--quiet", "HEAD"],
    cwd,
  );
  if (!head) return yield* new TaskError({ message: localErrors.empty(cwd) });
  return { ref: head, from: head.slice(0, 8) } satisfies Base;
});

export const addLocalWorktree = Effect.fnUntraced(function* (input: {
  readonly cwd: string;
  readonly tree: string;
  readonly branch: string;
  readonly base: Base;
}) {
  const { cwd, tree, branch, base } = input;
  yield* git(["worktree", "prune"], cwd).pipe(Effect.ignore);
  if (yield* hasCommit(cwd, `refs/heads/${branch}`)) {
    yield* git(["worktree", "add", tree, branch], cwd);
    return;
  }
  yield* git(["worktree", "add", "-b", branch, tree, base.ref], cwd);
});

export function localBranchName(
  wanted: ReadonlyArray<string | undefined>,
  fallback: string,
) {
  return wanted.find((name) => name && isBranchName(name)) ?? fallback;
}

export function localRepoLine(tree: {
  readonly repo: string;
  readonly path: string;
  readonly branch: string;
  readonly from?: string;
  readonly checkout?: unknown;
  readonly local: LocalTree;
}) {
  const at = `- ${tree.repo} at ${tree.path}`;
  const keeps = !tree.local.remote
    ? "The folder has no git remote, so your commits stay there."
    : tree.checkout
      ? "Pogon keeps your commits there and pushes the branch only when the person asks, with no pull request."
      : `When you finish, Pogon pushes ${tree.branch} to the folder's origin remote, with no pull request.`;
  if (tree.checkout) {
    return `${at}, the person's own folder ${repoLabel(tree.repo)}${tree.branch ? `, on ${tree.branch}` : ""}. Commit there and don't switch branches. ${keeps}`;
  }
  return `${at}, a git worktree of the person's folder ${tildePath(tree.local.folder)}, on the branch ${tree.branch}${tree.from ? ` from ${tree.from}` : ""}. Commit there. ${keeps}`;
}

export const localDuty =
  "Do not push, open pull requests, change git remotes or make other git worktrees yourself. These folders aren't on GitHub: Pogon commits what you leave uncommitted when you finish, keeps it on the task's branch, pushes only as each folder's line says, and opens no pull request.";

export function plainLine(folder: string, git = false) {
  const kind = git
    ? "a git repository with no commits yet"
    : "which isn't a git repository";
  return `This task works in the person's folder ${folder}, ${kind}. Edit the files there directly. Pogon can't track or undo changes in it, so keep edits to what the task asks and say which files you changed.`;
}

export const hasCommits = (cwd: string) =>
  gitOk(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], cwd);

export function allLocal(repos: ReadonlyArray<{ readonly repo: string }>) {
  return repos.length > 0 && repos.every((target) => isLocalRepo(target.repo));
}

export function pushesOnItsOwn(tree: {
  readonly branch: string;
  readonly publish?: string;
  readonly checkout?: unknown;
  readonly local?: LocalTree;
}) {
  return Boolean(
    tree.local?.remote &&
    !tree.checkout &&
    tree.branch &&
    (tree.branch === tree.publish ||
      tree.branch.startsWith(publishBranchPrefix)),
  );
}

const defaultNames = new Set(["main", "master", "trunk", "develop"]);

export const pushLocal = Effect.fnUntraced(function* (
  path: string,
  env: GitEnv,
) {
  const branch = yield* headBranch(path);
  if (!branch) return { branch: null, error: localErrors.detached } as const;
  if (!(yield* hasOrigin(path))) {
    return { branch, error: localErrors.noRemote } as const;
  }
  const main = remoteBranch(
    yield* gitValue(
      ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"],
      path,
    ),
  );
  if (branch === main || (!main && defaultNames.has(branch))) {
    return { branch, error: localErrors.main(branch) } as const;
  }
  const head = yield* git(["rev-parse", "HEAD"], path);
  const failed = yield* pushBranch({ path, branch, track: true }, env);
  if (failed) {
    return {
      branch,
      error: failed.message.replace(/^GitHub rejected/, "The remote rejected"),
      ...(failed.output ? { output: failed.output } : {}),
    } as const;
  }
  return { branch, head, error: null } as const;
});
