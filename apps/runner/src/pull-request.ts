import {
  changeBranch,
  isBranchName,
  isRepoName,
  maxPullRequestSummary,
  maxPullRequestTitle,
  type OpenedPull,
  type PushedBranch,
  type RepoChange,
} from "@pogon/protocol";

export const pullRequestWait = "90 seconds";

export function readPullRequest(input: Record<string, unknown>) {
  const text =
    typeof input.description === "string"
      ? input.description
      : typeof input.summary === "string"
        ? input.summary
        : "";
  const summary = text.trim().slice(0, maxPullRequestSummary);
  return { ready: input.ready === true, ...(summary ? { summary } : {}) };
}

export function readDescription(input: Record<string, unknown>) {
  return typeof input.description === "string"
    ? input.description.trim().slice(0, maxPullRequestSummary)
    : "";
}

export const pullDescriptionLine = (tool: string) =>
  `Before you finish, call ${tool} with description set to the pull request's description, written for the people reviewing the code, not as a report to the person: what the change does and why, how you checked it, and anything a reviewer should look at. If the repo has a pull request template (.github/pull_request_template.md, a file in .github/PULL_REQUEST_TEMPLATE/, or pull_request_template.md in docs/ or the root), fill in that template instead. For a change to a user interface, say what changed on screen and where to find it; don't add screenshots. Leave out anything that isn't part of the change, like reviews of other pull requests, errands or problems you only noticed, never quote the person's messages, and don't add issue links: Pogon adds them. On a follow-up that changes the work, call it again with the whole updated description.`;

export type OwnPull = {
  readonly kind: "own";
  readonly ready: boolean;
  readonly summary?: string;
  readonly repo?: string;
  readonly base?: string;
};

export type BranchPull = {
  readonly kind: "branch";
  readonly ready: boolean;
  readonly summary?: string;
  readonly repo: string;
  readonly head: string;
  readonly at?: string;
  readonly base?: string;
  readonly title?: string;
};

export type PullAsk = OwnPull | BranchPull;

type PullTree = {
  readonly repo: string;
  readonly branch: string;
  readonly publish?: string;
};

const githubUrl =
  /^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i;

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function repoOf(value: unknown) {
  const raw = text(value);
  const url = githubUrl.exec(raw);
  return url ? `${url[1]}/${url[2]}` : raw;
}

function branchOf(value: unknown) {
  return text(value).replace(/^refs\/heads\//, "");
}

const sameRepo = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export const pullAskErrors = {
  repo: "Pass repo as owner/name, like northwind/web.",
  branch: (field: string, value: string) =>
    `${value} isn't a branch name Pogon can use for ${field}. Pass a plain branch name, like release/prod-2026-11-18.`,
  at: "Pass head with at: head is the new branch's name, and at is the branch, tag or commit it starts from.",
  whichRepo:
    "Pass repo as owner/name too, so Pogon knows which repo head is in.",
  notTaskRepo: (repo: string) =>
    `${repo} isn't one of this task's repos, so there's no work of this task to publish there. To open a pull request in it, pass head: a branch already on GitHub, or a new branch name with at, the branch, tag or commit to create it at.`,
  ownWithAt: (head: string) =>
    `${head} is this task's own branch, which Pogon pushes your commits to. Leave out at to open its pull request, or pick a new branch name to create one at another commit.`,
  sameBranch: (head: string) =>
    `head and base are both ${head}. A pull request needs two different branches. To push a commit to ${head} without a pull request, pass at with it.`,
  noRepo:
    "This task has no repo of its own, so there's no work of this task to publish. To open a pull request in a repo of this workspace, pass repo and head: a branch already on GitHub, or a new branch name with at, the branch, tag or commit to create it at.",
} as const;

export function readPullAsk(
  input: Record<string, unknown>,
  trees: ReadonlyArray<PullTree>,
): { ok: true; ask: PullAsk } | { ok: false; message: string } {
  const basics = readPullRequest(input);
  const repo = repoOf(input.repo);
  const head = branchOf(input.head);
  const at = text(input.at);
  const base = branchOf(input.base);
  const title = text(input.title)
    .replace(/\s+/g, " ")
    .slice(0, maxPullRequestTitle);
  if (repo && !isRepoName(repo))
    return { ok: false, message: pullAskErrors.repo };
  for (const [field, value] of [
    ["head", head],
    ["base", base],
    ["at", at],
  ] as const) {
    if (value && !isBranchName(value)) {
      return { ok: false, message: pullAskErrors.branch(field, value) };
    }
  }
  if (head && base && head === base && !at) {
    return { ok: false, message: pullAskErrors.sameBranch(head) };
  }
  if (!head) {
    if (at) return { ok: false, message: pullAskErrors.at };
    if (trees.length === 0) return { ok: false, message: pullAskErrors.noRepo };
    const tree = repo
      ? trees.find((entry) => sameRepo(entry.repo, repo))
      : undefined;
    if (repo && !tree) {
      return { ok: false, message: pullAskErrors.notTaskRepo(repo) };
    }
    return {
      ok: true,
      ask: {
        kind: "own",
        ...basics,
        ...(tree ? { repo: tree.repo } : {}),
        ...(base ? { base } : {}),
      },
    };
  }
  const only = trees.length === 1 ? trees[0] : undefined;
  const named = repo || only?.repo || "";
  if (!named) return { ok: false, message: pullAskErrors.whichRepo };
  const tree = trees.find((entry) => sameRepo(entry.repo, named));
  if (tree && (head === tree.branch || head === tree.publish)) {
    if (at) return { ok: false, message: pullAskErrors.ownWithAt(head) };
    return {
      ok: true,
      ask: {
        kind: "own",
        ...basics,
        repo: tree.repo,
        ...(base ? { base } : {}),
      },
    };
  }
  return {
    ok: true,
    ask: {
      kind: "branch",
      ...basics,
      repo: named,
      head,
      ...(at ? { at } : {}),
      ...(base ? { base } : {}),
      ...(title ? { title } : {}),
    },
  };
}

function openedState(pull: OpenedPull, ready: boolean) {
  if (pull.pr.state !== "open") return `already ${pull.pr.state}`;
  if (!pull.pr.draft) return "ready for review";
  return ready
    ? "still a draft: Pogon couldn't mark it ready for review"
    : "a draft";
}

export function openedAnswer(pull: OpenedPull, ask: BranchPull) {
  return [
    pull.reused
      ? "That pull request was already open, so Pogon kept it. Give the person the link:"
      : "Pogon opened the pull request. Give the person the link:",
    `- ${pull.repo}: ${pull.pr.url} (#${pull.pr.number}, ${openedState(pull, ask.ready)}), from ${pull.head} into ${pull.base}.`,
    ...(pull.published
      ? [
          `Your commit ${pull.sha?.slice(0, 7) ?? ask.at ?? ""} wasn't on GitHub, so Pogon pushed it from this machine to ${pull.head === ask.head ? pull.head : `the new branch ${pull.head}, since this Pogon only publishes a local commit to a new pogon/ branch`}.`,
        ]
      : []),
    ...(pull.created
      ? [
          `Pogon created ${pull.head} at ${ask.at ?? "the commit you gave"}${pull.sha ? ` (${pull.sha.slice(0, 7)})` : ""} for it.`,
        ]
      : []),
    ...(pull.moved
      ? [
          `${pull.head} was at another commit, so Pogon moved it to ${ask.at ?? "the commit you gave"}${pull.sha ? ` (${pull.sha.slice(0, 7)})` : ""}.`,
        ]
      : []),
    "It shows in this task's thread in Pogon. Opening it merged nothing.",
  ].join("\n");
}

export function pushedAnswer(pushed: PushedBranch) {
  return `Pogon pushed ${pushed.sha.slice(0, 7)} to ${pushed.branch} in ${pushed.repo}, without a pull request, since head and base are the same branch. Tell the person.`;
}

export function openRefused(error: string) {
  return `Pogon didn't open the pull request. Tell the person why: ${error}`;
}

export const pullRequestErrors = {
  notRunning: "This task isn't running in Pogon.",
  preparing:
    "Pogon is still preparing this task's repos. Call the tool again in a moment.",
  noRepo:
    "This task has no repo, so there's nothing to open a pull request for. Tell the person.",
  failed:
    "Pogon couldn't open the pull request. Tell the person to try Push and open PR in Pogon once you finish.",
  timeout:
    "Pogon pushed the work but didn't hear back from Pogon's server about the pull request. Tell the person to check the task in Pogon, and to use Push and open PR there if no pull request shows.",
  quiet:
    "Pogon didn't hear back from its server about the pull request. Tell the person to check the task in Pogon before you try again.",
} as const;

function pullState(change: RepoChange, ready: boolean) {
  if (!change.pr?.draft) return "ready for review";
  return ready
    ? "still a draft: Pogon couldn't mark it ready for review"
    : "a draft";
}

function pushedWhere(change: RepoChange) {
  const branch = changeBranch(change);
  if (!branch) return "";
  const into = change.base ? ` into ${change.base}` : "";
  return change.pushed
    ? ` Pogon pushed the work to ${branch}, and the pull request merges it${into}.`
    : ` The pull request is from ${branch}${into}.`;
}

export function pullRequestLine(
  change: RepoChange,
  ready: boolean,
  empty: boolean,
) {
  const pr = change.pr;
  if (pr?.state === "open") {
    return `- ${change.repo}: ${pr.url} (#${pr.number}, ${pullState(change, ready)}).${pushedWhere(change)}`;
  }
  if (change.pushError) {
    return `- ${change.repo}: Pogon didn't push it. ${change.pushError}${
      change.pushOutput
        ? `\n  The last lines from git push:\n${change.pushOutput
            .split("\n")
            .map((line) => `    ${line}`)
            .join("\n")}`
        : ""
    }`;
  }
  if (change.prError) {
    return `- ${change.repo}: Pogon pushed ${change.branch} but couldn't open the pull request${change.base ? ` into ${change.base}` : ""}. ${change.prError}`;
  }
  if (pr) {
    return `- ${change.repo}: its pull request ${pr.url} (#${pr.number}) is already ${pr.state}${empty ? ", and there are no new commits for another one." : "."}`;
  }
  if (empty) {
    return `- ${change.repo}: there are no commits to put in a pull request yet.`;
  }
  return `- ${change.repo}: Pogon has no pull request for it.`;
}

export function pullRequestAnswer(input: {
  readonly changes: ReadonlyArray<RepoChange>;
  readonly empty: ReadonlySet<string>;
  readonly ready: boolean;
}) {
  const opened = input.changes.filter((change) => change.pr?.state === "open");
  const lines = input.changes.map((change) =>
    pullRequestLine(change, input.ready, input.empty.has(change.repo)),
  );
  if (opened.length === 0) {
    return {
      ok: false,
      text: [
        "Pogon didn't open a pull request. Tell the person why:",
        ...lines,
      ].join("\n"),
    };
  }
  return {
    ok: true,
    text: [
      opened.length === 1
        ? "Pogon pushed the work and the pull request is open. Give the person the link:"
        : "Pogon pushed the work and the pull requests are open. Give the person the links:",
      ...lines,
      "If you commit more before you finish, Pogon pushes it to the same pull request when you finish.",
    ].join("\n"),
  };
}

export function laterAnswer(ready: boolean, checkout: boolean) {
  if (checkout) {
    return "This task works in the person's own checkout, and the Pogon server it talks to can't open pull requests from it. When you finish, Pogon pushes only a branch this task already published, and links its open pull request. Tell the person to push a branch and open the pull request on GitHub themselves.";
  }
  return ready
    ? "Pogon will open the pull request ready for review when it publishes the branch after you finish."
    : "Pogon will keep the pull request a draft.";
}
