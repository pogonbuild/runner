import {
  isCommitSha,
  isPublishBranch,
  publishBranchPrefix,
} from "@pogon/protocol";
import { Effect } from "effect";
import { type GitEnv, gitOk, gitValue, run } from "./git";
import { pushBranch } from "./repo-base";

export const maxPublishedCommits = 200;

const short = (sha: string) => sha.slice(0, 7);

export const publishCommitErrors = {
  notRunning:
    "This task isn't running on this machine anymore, so Pogon didn't publish the commit.",
  notTaskRepo: (repo: string) =>
    `${repo} isn't one of this task's repos on this machine, so Pogon can't publish a commit from it. Pass a commit you made in one of this task's worktrees.`,
  branch: (branch: string) =>
    `Pogon only publishes a local commit to a new ${publishBranchPrefix} branch, never to ${branch}. Pass head as a new ${publishBranchPrefix} branch name.`,
  own: (branch: string) =>
    `${branch} is this task's own branch, which Pogon pushes this task's work to when it publishes. Pass head as another new ${publishBranchPrefix} branch name.`,
  unknown: (sha: string, repo: string) =>
    `${sha} isn't a commit in ${repo} on this machine. Pass the full sha of a commit you made in this task's worktree for ${repo} (git rev-parse HEAD prints the current one).`,
  taken: (branch: string, at: string) =>
    `${branch} already exists on GitHub at another commit (${short(at)}), so Pogon didn't push to it or move it. Pass head as a new ${publishBranchPrefix} branch name.`,
  unchecked: (branch: string) =>
    `Pogon couldn't ask GitHub whether ${branch} exists, so it didn't push. Try again in a moment.`,
  tooMany: (sha: string) =>
    `${short(sha)} brings more than ${maxPublishedCommits} commits that aren't on GitHub yet, so Pogon didn't publish it. Make the commit on top of a branch that is on GitHub, like origin/prod.`,
  stash: (sha: string) =>
    `${short(sha)} is or contains a git stash, which can hold uncommitted and untracked files, so Pogon didn't publish it. Commit only the changes you mean to publish, then pass that commit.`,
  unread: (sha: string) =>
    `Pogon couldn't read the commits it would publish for ${short(sha)}, so it didn't push them. Try again in a moment.`,
  secret: (sha: string) =>
    `The commits Pogon would publish for ${short(sha)} contain a secret value from this task's environment, like a value from .env, so Pogon didn't push them. Make a commit without it, then pass that one.`,
  push: (sha: string, branch: string, reason: string) =>
    `Pogon couldn't push ${short(sha)} to ${branch}: ${reason}`,
} as const;

export type PublishedCommit =
  | { readonly sha: string; readonly pushed: boolean }
  | { readonly error: string };

export type PublishCommitInput = {
  readonly path: string;
  readonly repo: string;
  readonly sha: string;
  readonly branch: string;
  readonly own: ReadonlyArray<string | undefined>;
  readonly kept: ReadonlyArray<string | undefined>;
  readonly env: GitEnv;
  readonly secret: (text: string) => boolean;
  readonly onPush?: (branch: string) => Effect.Effect<void>;
};

const remoteHead = Effect.fnUntraced(function* (
  path: string,
  branch: string,
  env: GitEnv,
) {
  const listed = yield* run(
    "git",
    ["ls-remote", "--exit-code", "--heads", "origin", `refs/heads/${branch}`],
    path,
    env,
  ).pipe(Effect.orElseSucceed(() => null));
  if (!listed) return { checked: false as const };
  if (listed.code === 2) return { checked: true as const, sha: null };
  if (listed.code !== 0) return { checked: false as const };
  const line = listed.stdout
    .split("\n")
    .map((entry) => entry.trim().split(/\s+/))
    .find((parts) => parts[1] === `refs/heads/${branch}`);
  return { checked: true as const, sha: line?.[0] ?? null };
});

const lines = (output: { code: number; stdout: string }) =>
  output.code === 0
    ? output.stdout
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
    : null;

const newCommits = (path: string, sha: string) =>
  run(
    "git",
    [
      "rev-list",
      `--max-count=${maxPublishedCommits + 1}`,
      sha,
      "--not",
      "--remotes=origin",
    ],
    path,
  ).pipe(
    Effect.map(lines),
    Effect.orElseSucceed(() => null),
  );

const stashCommits = Effect.fnUntraced(function* (path: string) {
  if (
    !(yield* gitOk(["rev-parse", "--verify", "--quiet", "refs/stash"], path))
  ) {
    return new Set<string>();
  }
  const listed = yield* run(
    "git",
    ["log", "--walk-reflogs", "--format=%H %P", "refs/stash"],
    path,
  ).pipe(
    Effect.map(lines),
    Effect.orElseSucceed(() => null),
  );
  if (!listed) return null;
  const found = new Set<string>();
  for (const line of listed) {
    const [entry, , ...saved] = line.split(/\s+/);
    if (entry) found.add(entry);
    for (const parent of saved) found.add(parent);
  }
  return found;
});

const publishedText = (path: string, sha: string) =>
  run(
    "git",
    [
      "log",
      "-p",
      "--cc",
      "--unified=0",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      "--format=%H%n%B",
      sha,
      "--not",
      "--remotes=origin",
    ],
    path,
  ).pipe(
    Effect.map((output) => (output.code === 0 ? output.stdout : null)),
    Effect.orElseSucceed(() => null),
  );

const refuse = (error: string): PublishedCommit => ({ error });

const published = (sha: string, pushed: boolean): PublishedCommit => ({
  sha,
  pushed,
});

export const publishLocalCommit = Effect.fnUntraced(function* (
  input: PublishCommitInput,
) {
  const { path, branch, env } = input;
  if (!isPublishBranch(branch) || input.kept.includes(branch)) {
    return refuse(publishCommitErrors.branch(branch));
  }
  if (input.own.includes(branch))
    return refuse(publishCommitErrors.own(branch));
  const unknown = refuse(publishCommitErrors.unknown(input.sha, input.repo));
  if (!isCommitSha(input.sha)) return unknown;
  const full = yield* gitValue(
    ["rev-parse", "--verify", "--quiet", `${input.sha.toLowerCase()}^{commit}`],
    path,
  );
  if (!full || !full.startsWith(input.sha.toLowerCase())) return unknown;
  const remote = yield* remoteHead(path, branch, env);
  if (!remote.checked) return refuse(publishCommitErrors.unchecked(branch));
  if (remote.sha) {
    return remote.sha === full
      ? published(full, false)
      : refuse(publishCommitErrors.taken(branch, remote.sha));
  }
  const commits = yield* newCommits(path, full);
  if (!commits) return refuse(publishCommitErrors.unread(full));
  if (commits.length > maxPublishedCommits) {
    return refuse(publishCommitErrors.tooMany(full));
  }
  const stashes = yield* stashCommits(path);
  if (!stashes) return refuse(publishCommitErrors.unread(full));
  if (commits.some((commit) => stashes.has(commit))) {
    return refuse(publishCommitErrors.stash(full));
  }
  if (commits.length > 0) {
    const text = yield* publishedText(path, full);
    if (text === null) return refuse(publishCommitErrors.unread(full));
    if (input.secret(text)) return refuse(publishCommitErrors.secret(full));
  }
  if (input.onPush) yield* input.onPush(branch);
  const failed = yield* pushBranch({ path, branch, sha: full }, env);
  if (failed) {
    return refuse(publishCommitErrors.push(full, branch, failed.message));
  }
  return published(full, true);
});
