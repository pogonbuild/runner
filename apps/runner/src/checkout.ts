import { isBranchName, type RepoTarget } from "@pogon/protocol";
import { Effect, FileSystem, Path } from "effect";
import type { Worktree } from "./claude-stream";
import { git, type GitEnv, gitOk, gitValue } from "./git";
import {
  type CheckoutMemory,
  type CheckoutState,
  defaultBranch,
  fallbackPublish,
  fetchBranch,
  freeBranch,
  headBranch,
  lastResortBranch,
  nearestBranch,
  onOrigin,
  pushBranch,
  remoteBranch,
  type TreeBase,
} from "./repo-base";

export type CheckoutTree = Worktree & TreeBase;

export type CheckoutPush =
  | {
      readonly kind: "branch";
      readonly branch: string;
      readonly track: boolean;
      readonly into: string | null;
    }
  | {
      readonly kind: "pogon";
      readonly branch: string | null;
      readonly into: string | null;
    };

export type CheckoutFacts = {
  readonly current: string | null;
  readonly upstream: string | null;
  readonly onGitHub: boolean;
  readonly defaultBranch: string;
  readonly published: string | undefined;
  readonly remembered?: string | null;
  readonly started?: string | null;
  readonly made?: boolean;
  readonly startInto?: string | null;
  readonly open: boolean;
};

const pullRequestHint =
  "Ask for a pull request, or use Push and open PR, and Pogon pushes it";

const named = (branch: string | null | undefined) =>
  branch ?? "a detached HEAD";

function tracking(branch: string, upstream: string | null) {
  return upstream && upstream !== branch ? upstream : null;
}

function sharedInto(branch: string, upstream: string | null, main: string) {
  const tracks = tracking(branch, upstream);
  return tracks && tracks !== main ? tracks : branch;
}

function ownInto(
  branch: string,
  upstream: string | null,
  main: string,
  remembered: string | null | undefined,
) {
  const tracks = tracking(branch, upstream);
  if (tracks) return tracks === main ? null : tracks;
  return remembered ?? null;
}

export function checkoutPush(
  facts: CheckoutFacts,
): { readonly push: CheckoutPush } | { readonly error: string } {
  const { current, upstream, published, open } = facts;
  const main = facts.defaultBranch;
  if (current && current !== main && current === published) {
    return {
      push: {
        kind: "branch",
        branch: current,
        track: !upstream,
        into: ownInto(current, upstream, main, facts.remembered),
      },
    };
  }
  if (facts.started !== undefined && current !== facts.started && !facts.made) {
    return {
      error: `Your checkout moved from ${named(facts.started)} to ${named(current)} during the run, so Pogon didn't push.`,
    };
  }
  if (!current || current === main || facts.onGitHub) {
    const into =
      current && current !== main ? sharedInto(current, upstream, main) : null;
    if (published?.startsWith("pogon/")) {
      return { push: { kind: "pogon", branch: published, into } };
    }
    if (!current) {
      if (open) return { push: { kind: "pogon", branch: null, into } };
      return {
        error: `Committed on a detached HEAD in your checkout. ${pullRequestHint} to its own pogon/ branch.`,
      };
    }
    const own =
      current === main
        ? null
        : ownInto(current, upstream, main, facts.remembered);
    if (open) {
      return {
        push: { kind: "branch", branch: current, track: !upstream, into: own },
      };
    }
    const pull =
      current === main
        ? ", without a pull request"
        : own
          ? ` with a pull request into ${own}`
          : "";
    return {
      error: `Committed on ${current} in your checkout. ${pullRequestHint} as ${current}${pull}.`,
    };
  }
  const into =
    facts.made && !tracking(current, upstream)
      ? (facts.startInto ?? null)
      : ownInto(current, upstream, main, facts.remembered);
  if (open) {
    return {
      push: { kind: "branch", branch: current, track: !upstream, into },
    };
  }
  const pull = into ? ` with a pull request into ${into}` : "";
  return {
    error: upstream
      ? `Committed on ${current}, which tracks ${upstream} on GitHub. ${pullRequestHint} as ${current}${pull}.`
      : `Committed on ${current}, which isn't on GitHub yet. ${pullRequestHint} as ${current}${pull}.`,
  };
}

function rememberedFor(
  memory: CheckoutMemory | undefined,
  branch: string | null,
) {
  return memory && memory.branch === branch ? (memory.base ?? null) : null;
}

function startInto(state: CheckoutState) {
  const started = state.local;
  const main = state.defaultBranch;
  if (!started || started === main) return null;
  if (state.onGitHub) return sharedInto(started, state.upstream, main);
  return ownInto(
    started,
    state.upstream,
    main,
    rememberedFor(state.memory, started),
  );
}

function startFacts(state: CheckoutState): CheckoutFacts {
  return {
    current: state.local,
    upstream: state.upstream,
    onGitHub: state.onGitHub,
    defaultBranch: state.defaultBranch,
    published: state.published,
    remembered: rememberedFor(state.memory, state.local),
    open: true,
  };
}

export function checkoutLine(tree: {
  readonly from?: string;
  readonly checkout: CheckoutState;
}) {
  const state = tree.checkout;
  const lead = `the person's own checkout on ${state.local ?? `a detached HEAD at ${tree.from ?? "HEAD"}`}.`;
  const plan = checkoutPush(startFacts(state));
  if ("error" in plan) return `${lead} Commit there and don't switch branches.`;
  const push = plan.push;
  if (push.kind === "pogon") {
    const into = push.into ?? state.defaultBranch;
    const here = state.local ? ` You're on ${state.local}.` : "";
    const then = push.branch
      ? `when you finish, Pogon pushes your commits to this task's own branch ${push.branch}, whose pull request goes into ${into}.`
      : `when the person asks for a pull request, Pogon pushes your work to its own branch and opens a pull request into ${into}.`;
    return `${lead}${here} Commit here, or make your own branch with git checkout -b; ${then} Don't switch to another existing branch.`;
  }
  const into = push.into ? ` into ${push.into}` : "";
  if (push.branch === state.published) {
    return `${lead} It is this task's own branch on GitHub: commit there and don't switch branches. When you finish, Pogon pushes ${push.branch}${push.into ? `, whose pull request goes into ${push.into}` : ""}.`;
  }
  if (push.branch === state.defaultBranch) {
    return `${lead} Commit there and don't switch branches. When the person asks for a pull request or a push, Pogon pushes your commits straight to ${push.branch}, without a pull request.`;
  }
  if (state.onGitHub) {
    return `${lead} ${push.branch} is already on GitHub: commit there and don't switch branches. When the person asks for a pull request, Pogon pushes your commits onto ${push.branch} and opens the pull request${into}.`;
  }
  return `${lead} ${push.branch} isn't on GitHub yet: commit there and don't switch branches. When the person asks for a pull request, Pogon pushes ${push.branch} under its own name and opens the pull request${into}.`;
}

export function checkoutMoved(input: {
  readonly repo: string;
  readonly current: string | null;
  readonly worked: string | undefined;
  readonly memory?: CheckoutMemory;
  readonly defaultBranch: string;
}) {
  const { current, worked, memory } = input;
  const main = input.defaultBranch;
  const back = "so Pogon didn't push. Switch it back, then push again.";
  if (memory) {
    if (current === memory.branch) return null;
    return `Your checkout of ${input.repo} is on ${named(current)} now, not ${named(memory.branch)} where this task worked, ${back}`;
  }
  if (current && current === worked) return null;
  const aside =
    !worked ||
    worked === "HEAD" ||
    worked === main ||
    worked.startsWith("pogon/");
  if (aside && (!current || current === main)) return null;
  const was = aside ? (worked === "HEAD" ? "a detached HEAD" : main) : worked;
  return `Your checkout of ${input.repo} is on ${named(current)} now, not ${was} where this task worked, ${back}`;
}

export function publishedBranch(input: {
  readonly target: RepoTarget;
  readonly current: string | null;
  readonly trusted: boolean;
  readonly onGitHub: boolean;
  readonly memory?: CheckoutMemory;
}) {
  const { current, memory } = input;
  const branch = input.target.branch;
  if (branch?.startsWith("pogon/")) return branch;
  if (!current) return undefined;
  if (memory?.own && memory.branch === current && input.onGitHub) {
    return current;
  }
  return input.trusted && branch === current ? branch : undefined;
}

export function readMemory(text: string) {
  const entries: Record<string, CheckoutMemory> = {};
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return entries;
  }
  if (!value || typeof value !== "object") return entries;
  for (const [repo, raw] of Object.entries(value)) {
    if (!raw || typeof raw !== "object") continue;
    const entry = raw as Record<string, unknown>;
    const branch =
      typeof entry.branch === "string" && isBranchName(entry.branch)
        ? entry.branch
        : entry.branch === null
          ? null
          : undefined;
    if (branch === undefined) continue;
    entries[repo] = {
      branch,
      own: entry.own === true,
      ...(typeof entry.base === "string" && isBranchName(entry.base)
        ? { base: entry.base }
        : {}),
    };
  }
  return entries;
}

const memoryName = "checkout.json";

export const loadMemory = Effect.fnUntraced(function* (folder: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return readMemory(
    yield* fs
      .readFileString(path.join(folder, memoryName))
      .pipe(Effect.orElseSucceed(() => "")),
  );
});

export const saveMemory = Effect.fnUntraced(function* (
  folder: string,
  entries: Readonly<Record<string, CheckoutMemory>>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(folder, { recursive: true }).pipe(Effect.ignore);
  yield* fs
    .writeFileString(path.join(folder, memoryName), JSON.stringify(entries))
    .pipe(Effect.ignore);
});

const upstreamOf = (dir: string, branch: string) =>
  gitValue(
    [
      "rev-parse",
      "--abbrev-ref",
      "--symbolic-full-name",
      `${branch}@{upstream}`,
    ],
    dir,
  ).pipe(Effect.map(remoteBranch));

const localBranches = (dir: string) =>
  gitValue(["for-each-ref", "--format=%(refname)", "refs/heads"], dir).pipe(
    Effect.map((refs) =>
      (refs ?? "")
        .split("\n")
        .filter((ref) => ref.startsWith("refs/heads/"))
        .map((ref) => ref.slice("refs/heads/".length)),
    ),
  );

const knownOnGitHub = (
  dir: string,
  branch: string | null,
  main: string,
  env: GitEnv,
) => {
  if (!branch) return Effect.succeed(false);
  if (branch === main) return Effect.succeed(true);
  return onOrigin(dir, branch, env);
};

const localDefault = (dir: string, branch: string | null) =>
  gitValue(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], dir).pipe(
    Effect.map((ref) => remoteBranch(ref) ?? branch ?? lastResortBranch),
  );

export const prepareCheckout = Effect.fnUntraced(function* (input: {
  readonly target: RepoTarget;
  readonly dir: string;
  readonly fetch: boolean;
  readonly env: GitEnv;
  readonly memory?: CheckoutMemory;
  readonly trusted?: boolean;
  readonly local?: boolean;
}) {
  const { target, dir, env, memory } = input;
  if (input.fetch && !input.local) {
    yield* git(["fetch", "--prune", "origin"], dir, env).pipe(Effect.ignore);
  }
  const branch = yield* headBranch(dir);
  const head = yield* git(["rev-parse", "HEAD"], dir);
  const upstream = branch ? yield* upstreamOf(dir, branch) : null;
  const dirty = Boolean(yield* gitValue(["status", "--porcelain"], dir));
  const main = input.local
    ? yield* localDefault(dir, branch)
    : yield* defaultBranch(dir);
  const onGitHub = input.local
    ? false
    : yield* knownOnGitHub(dir, branch, main, env);
  const published = publishedBranch({
    target,
    current: branch,
    trusted: input.trusted ?? true,
    onGitHub,
    ...(memory ? { memory } : {}),
  });
  const state: CheckoutState = {
    upstream,
    defaultBranch: main,
    dirty,
    local: branch,
    onGitHub,
    branches: yield* localBranches(dir),
    ...(published ? { published } : {}),
    ...(memory ? { memory } : {}),
  };
  const plan = checkoutPush(startFacts(state));
  const tree: CheckoutTree = {
    repo: target.repo,
    branch: "push" in plan ? (plan.push.branch ?? "") : "",
    path: dir,
    ref: head,
    from: branch ?? head.slice(0, 8),
    base: head,
    anchor: head,
    runStart: head,
    checkout: state,
    ...(target.publish ? { publish: target.publish } : {}),
    ...(input.local
      ? {
          local: {
            folder: dir,
            remote: Boolean(yield* gitValue(["remote"], dir)),
          },
        }
      : {}),
  };
  return {
    tree,
    note: dirty
      ? `Your checkout of ${target.repo} had uncommitted changes when the task started. Claude works alongside them, and Pogon leaves uncommitted whatever Claude doesn't commit itself.`
      : null,
  };
});

const checkoutFacts = Effect.fnUntraced(function* (input: {
  readonly tree: CheckoutTree;
  readonly state: CheckoutState;
  readonly current: string | null;
  readonly during: boolean;
  readonly open: boolean;
  readonly env: GitEnv;
}) {
  const { tree, state, current } = input;
  const main = state.defaultBranch;
  const upstream = current ? yield* upstreamOf(tree.path, current) : null;
  const onGitHub = yield* knownOnGitHub(tree.path, current, main, input.env);
  const made =
    input.during &&
    current !== null &&
    current !== state.local &&
    current !== main &&
    !onGitHub &&
    !state.branches.includes(current) &&
    (yield* gitOk(
      ["merge-base", "--is-ancestor", tree.runStart, "HEAD"],
      tree.path,
    ));
  return {
    current,
    upstream,
    onGitHub,
    defaultBranch: main,
    published: state.published,
    remembered: rememberedFor(state.memory, current),
    ...(input.during ? { started: state.local } : {}),
    made,
    startInto: startInto(state),
    open: input.open,
  } satisfies CheckoutFacts;
});

function memoryOf(
  branch: string | null,
  push: CheckoutPush,
  state: CheckoutState,
): CheckoutMemory {
  const shared =
    branch === state.defaultBranch ||
    (state.onGitHub && branch === state.local && branch !== state.published);
  return {
    branch,
    own: push.kind === "branch" && !shared,
    ...(push.into ? { base: push.into } : {}),
  };
}

export const rememberCheckout = Effect.fnUntraced(function* (
  tree: CheckoutTree,
  env: GitEnv,
) {
  const state = tree.checkout;
  if (!state) return null;
  const current = yield* headBranch(tree.path);
  const plan = checkoutPush(
    yield* checkoutFacts({
      tree,
      state,
      current,
      during: true,
      open: true,
      env,
    }),
  );
  if ("push" in plan) return memoryOf(current, plan.push, state);
  const start = checkoutPush(startFacts(state));
  return "push" in start
    ? memoryOf(state.local, start.push, state)
    : ({ branch: state.local, own: false } satisfies CheckoutMemory);
});

export type CheckoutPublished = {
  readonly branch: string;
  readonly error: string | null;
  readonly output?: string;
  readonly base: string | null;
  readonly head: string | null;
  readonly empty: boolean;
};

const ahead = (path: string, ref: string) =>
  gitValue(["rev-list", "--count", `${ref}..HEAD`], path).pipe(
    Effect.map(Number),
  );

const pullBase = Effect.fnUntraced(function* (
  path: string,
  main: string,
  into: string | null,
  own: ReadonlyArray<string>,
  env: GitEnv,
) {
  if (into) {
    yield* fetchBranch(path, into, env).pipe(Effect.ignore);
    const ref = `refs/remotes/origin/${into}`;
    if (yield* gitOk(["rev-parse", "--verify", "--quiet", ref], path)) {
      return { base: into, empty: (yield* ahead(path, ref)) === 0 };
    }
  }
  yield* fetchBranch(path, main, env).pipe(Effect.ignore);
  const ref = `refs/remotes/origin/${main}`;
  const stacked = yield* nearestBranch(path, ref, own).pipe(
    Effect.orElseSucceed(() => null),
  );
  const base = stacked?.branch ?? main;
  return {
    base,
    empty: (yield* ahead(path, `refs/remotes/origin/${base}`)) === 0,
  };
});

const mainBase = Effect.fnUntraced(function* (
  path: string,
  main: string,
  env: GitEnv,
) {
  yield* fetchBranch(path, main, env).pipe(Effect.ignore);
  const ref = `refs/remotes/origin/${main}`;
  const known = yield* gitOk(["rev-parse", "--verify", "--quiet", ref], path);
  return {
    base: null,
    empty: known && (yield* ahead(path, ref)) === 0,
  };
});

export const publishCheckout = Effect.fnUntraced(function* (input: {
  readonly tree: CheckoutTree;
  readonly taskId: string;
  readonly open: boolean;
  readonly during: boolean;
  readonly env: GitEnv;
  readonly onName?: (branch: string) => Effect.Effect<void>;
}) {
  const { tree, env } = input;
  const state = tree.checkout;
  const refused = (error: string): CheckoutPublished => ({
    branch: tree.branch,
    error,
    base: null,
    head: null,
    empty: false,
  });
  if (!state)
    return refused("Pogon lost track of this checkout, so it didn't push.");
  const current = yield* headBranch(tree.path);
  const plan = checkoutPush(
    yield* checkoutFacts({
      tree,
      state,
      current,
      during: input.during,
      open: input.open,
      env,
    }),
  );
  if ("error" in plan) return refused(plan.error);
  const push = plan.push;
  const branch =
    push.branch ??
    (yield* freeBranch(
      tree.path,
      tree.publish ?? fallbackPublish(input.taskId),
      input.taskId,
      env,
    ));
  const target =
    branch === state.defaultBranch
      ? yield* mainBase(tree.path, branch, env)
      : yield* pullBase(
          tree.path,
          state.defaultBranch,
          push.into,
          [branch, current ?? ""].filter(Boolean),
          env,
        );
  if (target.empty) {
    return {
      branch: tree.branch,
      error: null,
      base: target.base,
      head: null,
      empty: true,
    } satisfies CheckoutPublished;
  }
  if (input.onName) yield* input.onName(branch);
  const head = yield* git(["rev-parse", "HEAD"], tree.path);
  const failed = yield* pushBranch(
    {
      path: tree.path,
      branch,
      track: push.kind === "branch" && push.track,
    },
    env,
  );
  if (failed) {
    return {
      ...refused(failed.message),
      branch,
      ...(failed.output ? { output: failed.output } : {}),
    };
  }
  tree.branch = branch;
  state.published = branch;
  state.memory = memoryOf(current, push, state);
  if (target.base) tree.target = target.base;
  else delete tree.target;
  delete tree.resolved;
  return {
    branch,
    error: null,
    base: target.base,
    head,
    empty: false,
  } satisfies CheckoutPublished;
});
