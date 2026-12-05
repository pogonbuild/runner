import {
  type CommitAttribution,
  type EditedFile,
  isBranchName,
  type RepoStart,
  type RepoTarget,
  suffixedBranch,
  syncBranch,
} from "@pogon/protocol";
import { Effect, FileSystem, Path } from "effect";
import { authorEnv, commitMessage } from "./claude-args";
import { git, type GitEnv, gitOk, gitValue, run, TaskError } from "./git";

export type Base = {
  readonly ref: string;
  readonly from: string;
  readonly target?: string;
  readonly pull?: number;
  readonly stage?: string;
};

export type BaseRecord = Base & { readonly anchor: string };

export type Resolved = {
  readonly head: string;
  readonly start: string;
  readonly from: string;
  readonly target?: string;
};

export type LocalTree = {
  readonly folder: string;
  readonly remote: boolean;
};

export type TreeBase = {
  base: string;
  ref: string;
  from: string;
  target?: string;
  pull?: number;
  stage?: string;
  anchor: string;
  runStart: string;
  resolved?: Resolved;
  checkout?: CheckoutState;
  onDefault?: boolean;
  switched?: string;
  retargeted?: string;
  retargetProblem?: string;
  replaces?: string;
  publish?: string;
  defaultBranch?: string;
  local?: LocalTree;
};

export type CheckoutMemory = {
  readonly branch: string | null;
  readonly own: boolean;
  readonly base?: string;
};

export type CheckoutState = {
  readonly upstream: string | null;
  readonly defaultBranch: string;
  readonly dirty: boolean;
  readonly local: string | null;
  readonly onGitHub: boolean;
  readonly branches: ReadonlyArray<string>;
  published?: string;
  memory?: CheckoutMemory;
};

type Tree = TreeBase & {
  readonly repo: string;
  readonly branch: string;
  readonly path: string;
};

export const pullRef = (pull: number) => `refs/pogon/pull/${pull}`;

export function remoteBranch(ref: string | null) {
  if (!ref?.startsWith("origin/")) return null;
  const name = ref.slice("origin/".length);
  return name !== "HEAD" && isBranchName(name) ? name : null;
}

export type CheckoutFacts = {
  readonly repo: string;
  readonly branch: string | null;
  readonly head: string;
  readonly defaultBranch: string;
};

export function checkoutNote(facts: CheckoutFacts) {
  const main = facts.defaultBranch;
  if (facts.branch === main) return null;
  const where = facts.branch
    ? `is on ${facts.branch}`
    : `is on a detached commit, ${facts.head.slice(0, 8)}`;
  const pick = facts.branch
    ? ` To work from ${facts.branch} instead, pick it in the branch picker, or ask in the thread to move the task onto it.`
    : "";
  return `Your checkout of ${facts.repo} ${where}. This task starts from ${main}, the default branch, and its pull request goes into ${main}.${pick}`;
}

export function readRecord(text: string): BaseRecord | null {
  try {
    const value = JSON.parse(text) as Record<string, unknown>;
    if (
      typeof value.ref !== "string" ||
      typeof value.from !== "string" ||
      typeof value.anchor !== "string"
    ) {
      return null;
    }
    return {
      ref: value.ref,
      from: value.from,
      anchor: value.anchor,
      ...(typeof value.target === "string" ? { target: value.target } : {}),
      ...(typeof value.pull === "number" ? { pull: value.pull } : {}),
      ...(typeof value.stage === "string" ? { stage: value.stage } : {}),
    };
  } catch {
    return null;
  }
}

export function numstatFiles(numstat: string, repo?: string): EditedFile[] {
  return numstat
    .split("\n")
    .filter(Boolean)
    .flatMap((row) => {
      const [added = "0", removed = "0", ...rest] = row.split("\t");
      const path = rest.join("\t");
      if (!path) return [];
      return [
        {
          path,
          ...(repo ? { repo } : {}),
          added: Number(added) || 0,
          removed: Number(removed) || 0,
        },
      ];
    });
}

export function otherBranches(
  refs: ReadonlyArray<string>,
  own: ReadonlyArray<string>,
) {
  return refs.flatMap((ref) => {
    const name = remoteBranch(ref.trim());
    if (!name) return [];
    if (
      own.some(
        (branch) => name === branch || name.startsWith(`${branch}-sync-`),
      )
    ) {
      return [];
    }
    return [name];
  });
}

export function nearest<T extends { readonly distance: number }>(
  candidates: ReadonlyArray<T>,
) {
  let best: T | null = null;
  for (const candidate of candidates) {
    if (!best || candidate.distance < best.distance) best = candidate;
  }
  return best;
}

export const fetchBranch = (cwd: string, branch: string, env: GitEnv) =>
  git(
    [
      "fetch",
      "--no-tags",
      "origin",
      `+refs/heads/${branch}:refs/remotes/origin/${branch}`,
    ],
    cwd,
    env,
  );

const allBranches = "+refs/heads/*:refs/remotes/origin/*";

export const fetchesAllBranches = (cwd: string) =>
  gitValue(["config", "--get-all", "remote.origin.fetch"], cwd).pipe(
    Effect.map((refspecs) => refspecs === allBranches),
  );

const freshBranch = Effect.fnUntraced(function* (
  cwd: string,
  branch: string,
  env: GitEnv,
  fetched: boolean,
) {
  if (
    fetched &&
    (yield* gitOk(
      ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`],
      cwd,
    ))
  ) {
    return;
  }
  yield* fetchBranch(cwd, branch, env);
});

const hasCommit = (cwd: string, ref: string) =>
  gitOk(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], cwd);

const fetchPull = (cwd: string, pull: number, env: GitEnv) =>
  git(
    [
      "fetch",
      "--no-tags",
      "origin",
      `+refs/pull/${pull}/head:${pullRef(pull)}`,
    ],
    cwd,
    env,
  );

const askedDefaults = new Map<string, string>();

export function symrefBranch(output: string) {
  const name = /^ref: refs\/heads\/(\S+)\s+HEAD$/m.exec(output)?.[1];
  return name && isBranchName(name) ? name : null;
}

export const lastResortBranch = "main";

export const defaultBranch = (cwd: string) =>
  Effect.gen(function* () {
    const local = remoteBranch(
      yield* gitValue(
        ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"],
        cwd,
      ),
    );
    if (local) return local;
    const known = askedDefaults.get(cwd);
    if (known) return known;
    const listed = yield* run(
      "git",
      ["ls-remote", "--symref", "origin", "HEAD"],
      cwd,
      { GIT_TERMINAL_PROMPT: "0" },
    ).pipe(Effect.orElseSucceed(() => null));
    const asked = listed?.code === 0 ? symrefBranch(listed.stdout) : null;
    if (asked) {
      askedDefaults.set(cwd, asked);
      return asked;
    }
    return lastResortBranch;
  });

const recordFile = Effect.fnUntraced(function* (tree: string) {
  const path = yield* Path.Path;
  const dir = yield* gitValue(["rev-parse", "--absolute-git-dir"], tree);
  return dir ? path.join(dir, "pogon-base.json") : null;
});

export const loadRecord = Effect.fnUntraced(function* (tree: string) {
  const fs = yield* FileSystem.FileSystem;
  const file = yield* recordFile(tree);
  if (!file) return null;
  return readRecord(
    yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => "")),
  );
});

export const saveRecord = Effect.fnUntraced(function* (
  tree: string,
  record: BaseRecord,
) {
  const fs = yield* FileSystem.FileSystem;
  const file = yield* recordFile(tree);
  if (file) {
    yield* fs.writeFileString(file, JSON.stringify(record)).pipe(Effect.ignore);
  }
});

const refreshed = Effect.fnUntraced(function* (
  cwd: string,
  record: BaseRecord,
  env: GitEnv,
  fetched: boolean,
) {
  const branch = remoteBranch(record.ref);
  if (branch) {
    return yield* freshBranch(cwd, branch, env, fetched).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
  }
  if (
    record.pull &&
    record.ref === pullRef(record.pull) &&
    !(fetched && (yield* hasCommit(cwd, record.ref)))
  ) {
    yield* fetchPull(cwd, record.pull, env).pipe(Effect.ignore);
  }
  return yield* hasCommit(cwd, record.ref);
});

const checkoutFacts = Effect.fnUntraced(function* (
  repo: string,
  cwd: string,
  fallback: string,
) {
  const branch = yield* gitValue(
    ["symbolic-ref", "--quiet", "--short", "HEAD"],
    cwd,
  );
  const head = (yield* gitValue(["rev-parse", "HEAD"], cwd)) ?? "";
  return {
    repo,
    branch,
    head,
    defaultBranch: fallback,
  } satisfies CheckoutFacts;
});

export type BaseInput = {
  readonly repo: string;
  readonly cwd: string;
  readonly tree: string;
  readonly present: boolean;
  readonly checkout: boolean;
  readonly branch: string | undefined;
  readonly start: RepoStart | undefined;
  readonly env: GitEnv;
  readonly fetched: boolean;
};

export const chooseBase = Effect.fnUntraced(function* (input: BaseInput) {
  const { cwd, env, start, fetched } = input;
  if (start?.kind === "on") {
    if (!input.branch || !isBranchName(input.branch)) {
      return yield* new TaskError({
        message: `Pogon can't work on a branch named ${input.branch ?? "nothing"}.`,
      });
    }
    yield* freshBranch(cwd, input.branch, env, fetched);
    const base: Base = {
      ref: `origin/${input.branch}`,
      from: input.branch,
      stage: start.stage,
      ...(start.pull ? { pull: start.pull } : {}),
    };
    return { base, notes: [] as string[] };
  }
  if (start?.kind === "branch") {
    yield* freshBranch(cwd, start.ref, env, fetched);
    const base: Base = {
      ref: `origin/${start.ref}`,
      from: start.ref,
      target: start.ref,
    };
    return { base, notes: [] as string[] };
  }
  if (start?.kind === "pull") {
    if (!(fetched && (yield* hasCommit(cwd, pullRef(start.pull))))) {
      yield* fetchPull(cwd, start.pull, env);
    }
    const base: Base = {
      ref: pullRef(start.pull),
      from: `pull/${start.pull}`,
      target: start.into,
      pull: start.pull,
    };
    return { base, notes: [] as string[] };
  }
  const fallback = yield* defaultBranch(cwd);
  const notes: string[] = [];
  const record = input.present ? yield* loadRecord(input.tree) : null;
  if (record && !record.stage) {
    if (yield* refreshed(cwd, record, env, fetched)) {
      const { anchor: _, ...base } = record;
      return { base: base as Base, notes };
    }
    notes.push(
      `${record.from} is no longer on GitHub, so this run compares ${input.repo} with ${fallback} instead.`,
    );
  }
  if (!input.present && input.checkout) {
    const facts = yield* checkoutFacts(input.repo, cwd, fallback);
    const note = facts.head ? checkoutNote(facts) : null;
    if (note) notes.push(note);
  }
  yield* freshBranch(cwd, fallback, env, fetched);
  const base: Base = {
    ref: `origin/${fallback}`,
    from: fallback,
    target: fallback,
  };
  return { base, notes };
});

export const addWorktree = Effect.fnUntraced(function* (
  cwd: string,
  tree: string,
  branch: string | undefined,
  base: Base,
  published: boolean,
  ownClone: boolean,
) {
  if (!branch) {
    yield* git(["worktree", "add", "--detach", tree, base.ref], cwd);
    return;
  }
  if (!base.stage) {
    yield* git(
      [
        "worktree",
        "add",
        "-B",
        branch,
        tree,
        published ? `origin/${branch}` : base.ref,
      ],
      cwd,
    );
    return;
  }
  const detached = git(
    ["worktree", "add", "--detach", tree, `origin/${branch}`],
    cwd,
  );
  if (!ownClone) {
    yield* detached;
    return;
  }
  yield* git(
    ["worktree", "add", "-B", branch, tree, `origin/${branch}`],
    cwd,
  ).pipe(Effect.catch(() => detached));
});

export const headBranch = (path: string) =>
  gitValue(["symbolic-ref", "--quiet", "--short", "HEAD"], path);

export function workBranch(input: {
  readonly current: string | null;
  readonly branch: string;
  readonly bases: ReadonlyArray<string | undefined>;
}) {
  const { current } = input;
  if (current && isBranchName(current) && !input.bases.includes(current)) {
    return current;
  }
  return input.branch;
}

export function treeBases(tree: {
  readonly from: string;
  readonly target?: string;
  readonly defaultBranch?: string;
}) {
  return [tree.from, tree.target, tree.defaultBranch];
}

const trackedHere = (path: string, name: string) =>
  gitOk(
    ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${name}`],
    path,
  );

export const onOrigin = Effect.fnUntraced(function* (
  path: string,
  name: string,
  env: GitEnv,
) {
  if (yield* trackedHere(path, name)) return true;
  const listed = yield* run(
    "git",
    ["ls-remote", "--exit-code", "--heads", "origin", `refs/heads/${name}`],
    path,
    env,
  ).pipe(Effect.orElseSucceed(() => null));
  return listed?.code !== 2;
});

export const reportedBranch = Effect.fnUntraced(function* (tree: Tree) {
  if (tree.stage || tree.checkout) return tree.branch;
  const kept = workBranch({
    current: yield* headBranch(tree.path),
    branch: tree.branch,
    bases: treeBases(tree),
  });
  if (kept && kept !== tree.branch && (yield* trackedHere(tree.path, kept))) {
    return tree.branch;
  }
  return kept;
});

export function pushFailure(output: string) {
  const lines = output
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const remote = lines
    .filter((line) => line.startsWith("remote:"))
    .map((line) => line.slice("remote:".length).trim())
    .filter(Boolean);
  const rejected = lines
    .find((line) => line.startsWith("!"))
    ?.split("\t")
    .at(-1);
  const failure = lines
    .filter((line) => /^(error|fatal):/.test(line))
    .map((line) => line.replace(/^(error|fatal):\s*/, ""))
    .at(-1);
  return (
    remote.join(" ") ||
    (rejected ? `GitHub rejected it ${rejected}.` : "") ||
    failure ||
    "git push failed"
  ).slice(0, 300);
}

const outputLines = 15;
const outputLength = 2_000;

export function pushOutput(output: string) {
  const lines = output
    .replace(/\r/g, "\n")
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0);
  const tail = lines.slice(-outputLines).join("\n");
  return tail.length > outputLength ? tail.slice(-outputLength) : tail;
}

export type PushFailure = {
  readonly message: string;
  readonly output?: string;
};

export const hooklessPush: Readonly<Record<string, string>> = {
  LEFTHOOK: "0",
  HUSKY: "0",
};

export const pushBranch = (
  tree: {
    path: string;
    branch: string;
    track?: boolean;
    sha?: string;
    lease?: string;
  },
  env: GitEnv,
) =>
  run(
    "git",
    [
      "push",
      "--no-verify",
      "--porcelain",
      ...(tree.track ? ["--set-upstream"] : []),
      ...(tree.lease
        ? [`--force-with-lease=refs/heads/${tree.branch}:${tree.lease}`]
        : []),
      "origin",
      `${tree.sha ?? "HEAD"}:refs/heads/${tree.branch}`,
    ],
    tree.path,
    { ...env, ...hooklessPush },
  ).pipe(
    Effect.map((output): PushFailure | null => {
      if (output.code === 0) return null;
      const text = `${output.stdout}\n${output.stderr}`;
      const tail = pushOutput(text);
      return {
        message: pushFailure(text),
        ...(tail ? { output: tail } : {}),
      };
    }),
    Effect.catch((error) =>
      Effect.succeed<PushFailure | null>({ message: error.message }),
    ),
  );

export function failureFields(failure: PushFailure | null) {
  return {
    error: failure?.message ?? null,
    ...(failure?.output ? { output: failure.output } : {}),
  };
}

const localBranch = (path: string, name: string) =>
  gitOk(["rev-parse", "--verify", "--quiet", `refs/heads/${name}`], path);

const remoteHas = (path: string, name: string, env: GitEnv) =>
  run(
    "git",
    ["ls-remote", "--exit-code", "--heads", "origin", `refs/heads/${name}`],
    path,
    env,
  ).pipe(
    Effect.map((output) => output.code === 0),
    Effect.orElseSucceed(() => false),
  );

export function fallbackPublish(taskId: string) {
  const name = taskId
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 12);
  return `pogon/${name || "work"}`;
}

export const freeBranch = Effect.fnUntraced(function* (
  path: string,
  candidate: string,
  taskId: string,
  env: GitEnv,
) {
  const suffixed = suffixedBranch(candidate, taskId);
  for (const name of [candidate, suffixed]) {
    if (yield* localBranch(path, name)) continue;
    if (yield* remoteHas(path, name, env)) continue;
    return name;
  }
  return suffixed;
});

export const attachBranch = Effect.fnUntraced(function* (
  path: string,
  name: string,
) {
  if (!(yield* localBranch(path, name))) {
    yield* git(["checkout", "-b", name], path);
    return;
  }
  const ours = yield* gitOk(
    ["merge-base", "--is-ancestor", `refs/heads/${name}`, "HEAD"],
    path,
  );
  if (!ours) {
    return yield* new TaskError({
      message: `A local branch ${name} already has other commits, so Pogon didn't publish this work on it. Rename or delete that branch, then push again.`,
    });
  }
  yield* git(["checkout", "-B", name], path);
});

export type PublishInput = {
  readonly path: string;
  readonly branch: string;
  readonly publish: string | undefined;
  readonly taskId: string;
  readonly bases: ReadonlyArray<string | undefined>;
  readonly env: GitEnv;
};

export const publishName = Effect.fnUntraced(function* (input: PublishInput) {
  const chosen = workBranch({
    current: yield* headBranch(input.path),
    branch: input.branch,
    bases: input.bases,
  });
  const theirs =
    chosen &&
    chosen !== input.branch &&
    (yield* onOrigin(input.path, chosen, input.env));
  const kept = theirs ? input.branch : chosen;
  if (kept) return { branch: kept, created: false };
  const name = yield* freeBranch(
    input.path,
    input.publish ?? fallbackPublish(input.taskId),
    input.taskId,
    input.env,
  );
  yield* attachBranch(input.path, name);
  return { branch: name, created: true };
});

export const pushPublished = Effect.fnUntraced(function* (input: {
  readonly path: string;
  readonly branch: string;
  readonly stage: string;
  readonly env: GitEnv;
}) {
  const { path, branch, env } = input;
  const head = yield* git(["rev-parse", "HEAD"], path);
  if (branch.startsWith("pogon/")) {
    return {
      ...failureFields(yield* pushBranch({ path, branch }, env)),
      via: null,
      head,
    };
  }
  if (yield* remoteHas(path, branch, env)) {
    yield* fetchBranch(path, branch, env);
    const contained = yield* gitOk(
      ["merge-base", "--is-ancestor", `refs/remotes/origin/${branch}`, "HEAD"],
      path,
    );
    if (!contained) {
      return {
        error: `${branch} moved on GitHub and doesn't hold this work, so Pogon didn't push. Update ${branch} and retry.`,
        via: null,
        head,
      };
    }
  }
  const via = syncBranch(input.stage, head);
  const failed = yield* pushBranch({ path, branch: via }, env);
  return { ...failureFields(failed), via: failed ? null : via, head };
});

const descends = (tree: string, head: string, commit: string) =>
  commit === head
    ? Effect.succeed(true)
    : gitOk(["merge-base", "--is-ancestor", commit, "HEAD"], tree);

export const nearestBranch = Effect.fnUntraced(function* (
  path: string,
  ref: string,
  own: ReadonlyArray<string>,
) {
  const head = yield* git(["rev-parse", "HEAD"], path);
  const first = (yield* gitValue(
    ["rev-list", "--reverse", "--topo-order", "HEAD", "--not", ref],
    path,
  ))?.split("\n")[0];
  if (!first) return null;
  const refs = yield* gitValue(
    [
      "for-each-ref",
      "--contains",
      first,
      "--format=%(refname:short)",
      "refs/remotes/origin",
    ],
    path,
  );
  const names = otherBranches(refs?.split("\n") ?? [], own).slice(0, 20);
  const candidates: Array<{ branch: string; start: string; distance: number }> =
    [];
  for (const branch of names) {
    const start = yield* gitValue(
      ["merge-base", "HEAD", `refs/remotes/origin/${branch}`],
      path,
    );
    if (!start || start === head) continue;
    const distance =
      Number(
        yield* gitValue(["rev-list", "--count", `${start}..HEAD`], path),
      ) || 0;
    candidates.push({ branch, start, distance });
  }
  return nearest(candidates);
});

const movedOnto = Effect.fnUntraced(function* (tree: Tree) {
  const current = yield* headBranch(tree.path);
  return yield* nearestBranch(
    tree.path,
    tree.ref,
    [tree.branch, current ?? "", tree.stage ?? ""].filter(Boolean),
  );
});

export const resolveTree = Effect.fnUntraced(function* (tree: Tree) {
  const head = yield* git(["rev-parse", "HEAD"], tree.path);
  if (tree.resolved?.head === head) return tree.resolved;
  const target = tree.target ? { target: tree.target } : {};
  const kept =
    tree.stage ||
    tree.checkout ||
    (yield* descends(tree.path, head, tree.anchor));
  const moved = kept && !tree.onDefault ? null : yield* movedOnto(tree);
  let resolved: Resolved;
  if (moved) {
    resolved = {
      head,
      start: moved.start,
      from: moved.branch,
      target: moved.branch,
    };
  } else {
    const start = (yield* descends(tree.path, head, tree.base))
      ? tree.base
      : ((yield* gitValue(["merge-base", "HEAD", tree.ref], tree.path)) ??
        tree.base);
    resolved = { head, start, from: tree.from, ...target };
  }
  tree.resolved = resolved;
  return resolved;
});

export const runEdits = Effect.fnUntraced(function* (
  tree: Tree,
  multi: boolean,
) {
  const resolved = yield* resolveTree(tree);
  const from = (yield* descends(tree.path, resolved.head, tree.runStart))
    ? tree.runStart
    : resolved.start;
  const numstat = yield* git(
    ["diff", "--numstat", "--no-renames", from, "HEAD"],
    tree.path,
  );
  return numstatFiles(numstat, multi ? tree.repo : undefined);
});

export const syncOnto = Effect.fnUntraced(function* (
  path: string,
  branch: string,
  anchor: string,
  env: GitEnv,
) {
  const head = yield* git(["rev-parse", "HEAD"], path);
  if (!(yield* descends(path, head, anchor))) {
    return yield* new TaskError({
      message: `This worktree no longer builds on ${branch}, so Pogon didn't push it there.`,
    });
  }
  yield* fetchBranch(path, branch, env);
  const remote = `refs/remotes/origin/${branch}`;
  if (yield* gitOk(["merge-base", "--is-ancestor", remote, "HEAD"], path)) {
    return { head, base: null };
  }
  const rebased = yield* run("git", ["rebase", "--onto", remote, anchor], path);
  if (rebased.code !== 0) {
    yield* run("git", ["rebase", "--abort"], path).pipe(Effect.ignore);
    return yield* new TaskError({
      message: `${branch} moved on GitHub and this run's commits don't apply on top of it, so Pogon didn't push. Update ${branch} and retry.`,
    });
  }
  return {
    head: yield* git(["rev-parse", "HEAD"], path),
    base: yield* git(["rev-parse", remote], path),
  };
});

export type CommitWith = {
  readonly subject: string;
  readonly attribution?: CommitAttribution;
};

export const commitLeftovers = Effect.fnUntraced(function* (
  path: string,
  commitWith: CommitWith,
) {
  yield* git(["add", "-A"], path);
  const staged = yield* run("git", ["diff", "--cached", "--quiet"], path);
  if (staged.code === 0) return false;
  const author = authorEnv(commitWith.attribution);
  yield* git(
    [
      "commit",
      "--no-verify",
      "-m",
      commitMessage(commitWith.subject, commitWith.attribution),
    ],
    path,
    Object.keys(author).length > 0 ? author : undefined,
  );
  return true;
});

export function workedBranch(record: BaseRecord | null) {
  if (!record?.stage) return null;
  return remoteBranch(record.ref) ?? record.from;
}

export function needsSwitch(record: BaseRecord | null, target: RepoTarget) {
  const on = target.start?.kind === "on";
  const current = workedBranch(record);
  if (current === null) return on;
  return !on || current !== target.branch;
}

export function pogonBranchOf(target: RepoTarget) {
  if (target.start?.kind === "on") return target.start.stage;
  return target.branch ?? target.publish ?? "pogon/work";
}

export function savedBranch(pogonBranch: string, head: string) {
  return `${pogonBranch}-saved-${head.slice(0, 12)}`;
}

export function switchCheckout(input: {
  readonly target: RepoTarget;
  readonly base: Base;
  readonly local: boolean;
  readonly published: boolean;
}) {
  const branch = input.target.branch;
  if (!branch) {
    return {
      args: ["checkout", "--detach", input.base.ref],
      created: false,
      ff: false,
    };
  }
  const remote = `refs/remotes/origin/${branch}`;
  if (input.target.start?.kind === "on") {
    return {
      args: ["checkout", "--detach", remote],
      created: false,
      ff: false,
    };
  }
  if (input.local) {
    return { args: ["checkout", branch], created: false, ff: input.published };
  }
  return {
    args: ["checkout", "-B", branch, input.published ? remote : input.base.ref],
    created: !input.published,
    ff: false,
  };
}

export function switchNote(input: {
  readonly repo: string | null;
  readonly from: string;
  readonly to: string;
  readonly created: string | null;
  readonly committed: boolean;
  readonly saved: string | null;
}) {
  const where = input.repo ? `${input.repo} ` : "";
  const lead = `Switched ${where}to ${input.to}${input.created ? `, a new branch from ${input.created}` : ""}.`;
  if (input.committed) {
    return `${lead} The uncommitted changes on ${input.from} were committed there first${input.saved ? ` and kept on the local branch ${input.saved}` : ""}.`;
  }
  if (input.saved) {
    return `${lead} The commits on ${input.from} that aren't on GitHub are kept on the local branch ${input.saved}.`;
  }
  return lead;
}

export type SwitchInput = {
  readonly repo: string;
  readonly multi: boolean;
  readonly tree: string;
  readonly record: BaseRecord | null;
  readonly target: RepoTarget;
  readonly base: Base;
  readonly commitWith: CommitWith;
};

export const switchWorktree = Effect.fnUntraced(function* (input: SwitchInput) {
  const { tree, target } = input;
  const before = yield* gitValue(
    ["symbolic-ref", "--quiet", "--short", "HEAD"],
    tree,
  );
  const startHead = yield* git(["rev-parse", "HEAD"], tree);
  const from = workedBranch(input.record) ?? before ?? startHead.slice(0, 8);
  const committed = yield* commitLeftovers(tree, input.commitWith);
  const head = yield* git(["rev-parse", "HEAD"], tree);
  const onGitHub = Boolean(
    yield* gitValue(
      [
        "for-each-ref",
        "--count=1",
        "--contains",
        head,
        "--format=%(refname)",
        "refs/remotes/origin",
      ],
      tree,
    ),
  );
  const keep = (input.record?.stage !== undefined || !before) && !onGitHub;
  const saved = keep ? savedBranch(pogonBranchOf(target), head) : null;
  if (saved) yield* git(["branch", "-f", saved, head], tree);
  const to = target.branch ?? input.base.from;
  const step = switchCheckout({
    target,
    base: input.base,
    local: target.branch
      ? yield* gitOk(
          ["rev-parse", "--verify", "--quiet", `refs/heads/${target.branch}`],
          tree,
        )
      : false,
    published: target.branch
      ? yield* gitOk(
          [
            "rev-parse",
            "--verify",
            "--quiet",
            `refs/remotes/origin/${target.branch}`,
          ],
          tree,
        )
      : false,
  });
  const switched = yield* run("git", step.args, tree);
  if (switched.code !== 0) {
    return yield* new TaskError({
      message: `Pogon couldn't switch ${input.repo} to ${to}: ${(switched.stderr.trim() || switched.stdout.trim()).slice(0, 300)}`,
    });
  }
  if (step.ff) {
    yield* run(
      "git",
      ["merge", "--ff-only", `refs/remotes/origin/${to}`],
      tree,
    ).pipe(Effect.ignore);
  }
  return {
    from,
    note: switchNote({
      repo: input.multi ? input.repo : null,
      from,
      to,
      created: step.created ? input.base.from : null,
      committed,
      saved,
    }),
  };
});

export type RetargetInput = {
  readonly repo: string;
  readonly path: string;
  readonly branch: string;
  readonly anchor: string;
  readonly runStart: string;
  readonly publish: string | undefined;
  readonly base: string;
  readonly env: GitEnv;
};

export type Retargeted = {
  readonly base: string;
  readonly branch: string;
  readonly replaces: string | null;
  readonly commits: number;
  readonly onto: string;
  readonly runStart: string;
  readonly head: string;
};

export const retargetErrors = {
  missing: (repo: string, base: string) =>
    `${base} isn't a branch of ${repo} on GitHub, so Pogon can't move this task onto it. Check the name.`,
  dirty: (repo: string) =>
    `${repo} has uncommitted changes. Commit them first, then call retarget again, so Pogon carries them over with the rest.`,
  conflict: (repo: string, base: string, files: ReadonlyArray<string>) =>
    `Re-applying this task's commits in ${repo} onto ${base} conflicts${files.length > 0 ? ` in ${files.slice(0, 8).join(", ")}` : ""}, so Pogon stopped and left everything as it was. Resolve it by changing the work so it applies on ${base}, or tell the person why it can't move.`,
  failed: (repo: string, base: string, reason: string) =>
    `Pogon couldn't move ${repo} onto ${base}: ${reason}. Nothing changed.`,
} as const;

const quietGit: Readonly<Record<string, string>> = {
  ...hooklessPush,
  GIT_EDITOR: "true",
  GIT_SEQUENCE_EDITOR: "true",
};

function baseSlug(base: string) {
  return (
    base
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "base"
  );
}

export function retargetStem(publish: string | undefined, owned: string) {
  if (publish?.startsWith("pogon/")) return publish;
  if (owned.startsWith("pogon/")) return owned;
  const slug = baseSlug(owned);
  return `pogon/${slug}`;
}

export const retargetName = Effect.fnUntraced(function* (
  path: string,
  stem: string,
  base: string,
  env: GitEnv,
) {
  const first = `${stem}-${baseSlug(base)}`
    .slice(0, 190)
    .replace(/[-./]+$/, "");
  for (let count = 1; count <= 20; count += 1) {
    const name = count === 1 ? first : `${first}-${count}`;
    if (!isBranchName(name)) continue;
    if (yield* localBranch(path, name)) continue;
    if (yield* remoteHas(path, name, env)) continue;
    return name;
  }
  const head = yield* git(["rev-parse", "--short=7", "HEAD"], path);
  return `${first}-${head}`;
});

const countRange = (path: string, range: string) =>
  gitValue(["rev-list", "--count", range], path).pipe(
    Effect.map((value) => Number(value) || 0),
  );

const restoreHead = Effect.fnUntraced(function* (
  path: string,
  branch: string | null,
  head: string,
) {
  yield* run("git", ["rebase", "--abort"], path, quietGit).pipe(Effect.ignore);
  yield* run(
    "git",
    branch
      ? ["checkout", "--quiet", branch]
      : ["checkout", "--quiet", "--detach", head],
    path,
    quietGit,
  ).pipe(Effect.ignore);
});

export const retargetTree = Effect.fnUntraced(function* (input: RetargetInput) {
  const { path, env, base, repo } = input;
  const fetched = yield* run(
    "git",
    [
      "fetch",
      "--no-tags",
      "origin",
      `+refs/heads/${base}:refs/remotes/origin/${base}`,
    ],
    path,
    env,
  ).pipe(Effect.orElseSucceed(() => null));
  if (!fetched || fetched.code !== 0) {
    return {
      ok: false as const,
      message: retargetErrors.missing(repo, base),
      reason: `${base} isn't on GitHub`,
    };
  }
  const onto = yield* git(["rev-parse", `refs/remotes/origin/${base}`], path);
  const dirty = yield* git(["status", "--porcelain"], path);
  if (dirty.trim()) {
    return {
      ok: false as const,
      message: retargetErrors.dirty(repo),
      reason: "it has uncommitted changes",
    };
  }
  const head = yield* git(["rev-parse", "HEAD"], path);
  const current = yield* headBranch(path);
  const anchored = yield* gitOk(
    ["merge-base", "--is-ancestor", input.anchor, "HEAD"],
    path,
  );
  const anchor = anchored
    ? input.anchor
    : ((yield* gitValue(["merge-base", "HEAD", input.anchor], path)) ?? onto);
  const total = yield* countRange(path, `${anchor}..HEAD`);
  const started = (yield* gitOk(
    ["merge-base", "--is-ancestor", anchor, input.runStart],
    path,
  ))
    ? yield* countRange(path, `${anchor}..${input.runStart}`)
    : 0;
  yield* git(["checkout", "--quiet", "--detach"], path, quietGit);
  if (total > 0) {
    const rebased = yield* run(
      "git",
      ["rebase", "--no-verify", "--onto", onto, anchor],
      path,
      quietGit,
    );
    if (rebased.code !== 0) {
      const files = (
        (yield* gitValue(["diff", "--name-only", "--diff-filter=U"], path)) ??
        ""
      )
        .split("\n")
        .filter(Boolean);
      yield* restoreHead(path, current, head);
      const reason = (rebased.stderr.trim() || rebased.stdout.trim()).slice(
        0,
        300,
      );
      const conflicted = files.length > 0 || /conflict/i.test(reason);
      return {
        ok: false as const,
        message: conflicted
          ? retargetErrors.conflict(repo, base, files)
          : retargetErrors.failed(repo, base, reason || "git rebase failed"),
        reason: conflicted
          ? `re-applying this task's commits conflicts${files.length > 0 ? ` in ${files.slice(0, 8).join(", ")}` : ""}`
          : reason || "git rebase failed",
      };
    }
  } else {
    const moved = yield* run(
      "git",
      ["checkout", "--quiet", "--detach", onto],
      path,
      quietGit,
    );
    if (moved.code !== 0) {
      yield* restoreHead(path, current, head);
      const reason = moved.stderr.trim().slice(0, 300) || "git checkout failed";
      return {
        ok: false as const,
        message: retargetErrors.failed(repo, base, reason),
        reason,
      };
    }
  }
  const owned = input.branch || current || "";
  let branch = "";
  let replaces: string | null = null;
  if (owned) {
    const published = yield* onOrigin(path, owned, env);
    if (published) replaces = owned;
    branch =
      published || owned !== current
        ? yield* retargetName(
            path,
            retargetStem(input.publish, owned),
            base,
            env,
          )
        : owned;
    yield* git(["checkout", "--quiet", "-B", branch], path, quietGit);
  }
  const now = yield* git(["rev-parse", "HEAD"], path);
  const carried = yield* countRange(path, `${onto}..HEAD`);
  const thisRun = Math.min(carried, Math.max(total - started, 0));
  const runStart =
    thisRun > 0 ? yield* git(["rev-parse", `HEAD~${thisRun}`], path) : now;
  yield* saveRecord(path, {
    ref: `origin/${base}`,
    from: base,
    target: base,
    anchor: onto,
  });
  return {
    ok: true as const,
    value: {
      base,
      branch,
      replaces,
      commits: carried,
      onto,
      runStart,
      head: now,
    } satisfies Retargeted,
  };
});

export function retargetNote(input: {
  readonly repo: string;
  readonly from: string;
  readonly done: Retargeted;
  readonly by: "claude" | "picker";
}) {
  const who = input.by === "claude" ? "Claude moved" : "Moved";
  const carried =
    input.done.commits === 0
      ? "There were no commits of this task to carry over."
      : `Pogon carried this task's ${input.done.commits === 1 ? "commit" : `${input.done.commits} commits`} over${input.done.branch ? ` on ${input.done.branch}` : ""}.`;
  const pull = input.done.replaces
    ? ` Its pull request goes into ${input.done.base} now, and the one from ${input.done.replaces} closes once the new one opens.`
    : ` Its pull request goes into ${input.done.base}.`;
  return `${who} ${input.repo} from ${input.from} onto ${input.done.base}. ${carried}${pull}`;
}
