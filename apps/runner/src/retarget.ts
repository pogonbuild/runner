import { isBranchName, type RepoChange } from "@pogon/protocol";

export const retargetToolName = "mcp__pogon__retarget";

export const retargetTool = {
  name: "retarget",
  description:
    "Moves this task's work in one repo onto another base branch, with no person involved: for example from prod onto develop, when the work should go to the repo's work branch. Pogon re-applies only this task's own commits onto the latest base from GitHub, publishes them under a new pogon/ branch (it never force pushes), opens the pull request into the new base and closes the old pull request with a comment linking the new one. Commit your changes first. When re-applying conflicts, Pogon stops, leaves everything as it was and says which files conflict. Don't rebase or reset the worktree yourself.",
  inputSchema: {
    type: "object",
    properties: {
      repo: {
        type: "string",
        description:
          "The repo as owner/name. Leave it out when the task has one repo.",
      },
      base: {
        type: "string",
        description: "The branch the work should go into, like develop.",
      },
    },
    required: ["base"],
  },
};

export const retargetErrorsFor = {
  notRunning: "This task isn't running in Pogon.",
  preparing:
    "Pogon is still getting this task's repos ready. Try again in a moment.",
  unsupported:
    "This Pogon can't move a task onto another base yet. Tell the person to pick the branch in the task's status line in Pogon.",
  base: "Pass base as a branch name, like develop.",
  repo: "Pass repo as owner/name, one of this task's repos.",
  which: (repos: ReadonlyArray<string>) =>
    `This task has ${repos.length} repos (${repos.join(", ")}). Pass repo to say which one to move.`,
  notTaskRepo: (repo: string) =>
    `${repo} isn't one of this task's repos, so there's no work of this task to move there. To open a pull request in it, use pull_request with repo and head.`,
  noRepo:
    "This task has no repo, so there's no work to move. Add one with add_repo first.",
  checkout: (repo: string) =>
    `This task works in the person's own checkout of ${repo}, so Pogon doesn't move it. Tell the person to switch branches there.`,
  onBranch: (repo: string, branch: string) =>
    `This task works on ${branch} in ${repo} itself, not on a branch of its own, so there's nothing of its own to move. Tell the person to pick a branch in the task's status line if the work should go elsewhere.`,
  same: (repo: string, base: string) =>
    `${repo} already starts from ${base}, and its pull request goes into it. Nothing to move.`,
  failed:
    "Pogon couldn't move the task. Tell the person to try again from the branch picker in Pogon.",
  timeout:
    "Pogon moved and pushed the work but didn't hear back from its server about the pull request. Tell the person to check the task in Pogon.",
} as const;

type RetargetTree = {
  readonly repo: string;
  readonly from: string;
  readonly target?: string;
  readonly stage?: string;
  readonly checkout?: unknown;
  readonly branch: string;
};

export function readRetarget(
  input: Record<string, unknown>,
  trees: ReadonlyArray<RetargetTree>,
): { ok: true; repo: string; base: string } | { ok: false; message: string } {
  const base =
    typeof input.base === "string"
      ? input.base
          .trim()
          .replace(/^refs\/heads\//, "")
          .replace(/^origin\//, "")
      : "";
  if (!base || !isBranchName(base)) {
    return { ok: false, message: retargetErrorsFor.base };
  }
  if (trees.length === 0)
    return { ok: false, message: retargetErrorsFor.noRepo };
  const named =
    typeof input.repo === "string"
      ? input.repo
          .trim()
          .replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, "")
          .replace(/\.git$/, "")
          .replace(/\/+$/, "")
      : "";
  if (input.repo !== undefined && !/^[\w.-]+\/[\w.-]+$/.test(named)) {
    return { ok: false, message: retargetErrorsFor.repo };
  }
  const tree = named
    ? trees.find((entry) => entry.repo.toLowerCase() === named.toLowerCase())
    : trees.length === 1
      ? trees[0]
      : undefined;
  if (!tree) {
    return {
      ok: false,
      message: named
        ? retargetErrorsFor.notTaskRepo(named)
        : retargetErrorsFor.which(trees.map((entry) => entry.repo)),
    };
  }
  if (tree.checkout) {
    return { ok: false, message: retargetErrorsFor.checkout(tree.repo) };
  }
  if (tree.stage) {
    return {
      ok: false,
      message: retargetErrorsFor.onBranch(tree.repo, tree.branch),
    };
  }
  if (tree.from === base && (tree.target ?? base) === base) {
    return { ok: false, message: retargetErrorsFor.same(tree.repo, base) };
  }
  return { ok: true, repo: tree.repo, base };
}

export const retargetLine = `To move this task's work in a repo onto another base branch (say the person wants it in develop, not prod), call ${retargetToolName} with repo and base. Pogon carries only this task's commits over, opens the new pull request and closes the old one. Never rebase, reset or switch branches yourself for that.`;

export function retargetAnswer(input: {
  readonly repo: string;
  readonly from: string;
  readonly base: string;
  readonly commits: number;
  readonly branch: string;
  readonly change?: RepoChange;
  readonly replaces?: string | null;
}) {
  const carried =
    input.commits === 0
      ? "There were no commits of this task to carry over."
      : `Pogon re-applied this task's ${input.commits === 1 ? "commit" : `${input.commits} commits`} on ${input.branch || "a detached HEAD"}.`;
  const lead = `Moved ${input.repo} from ${input.from} onto ${input.base}. ${carried}`;
  const change = input.change;
  if (!change) {
    return `${lead} Nothing of it was on GitHub yet, so Pogon publishes it into ${input.base} when you finish. Keep working in the same worktree.`;
  }
  if (change.pr) {
    const replaced = !input.replaces
      ? ""
      : change.replaces
        ? ` Pogon couldn't close the old pull request from ${input.replaces}, so tell the person to close it.`
        : ` Pogon closed the old pull request from ${input.replaces} with a comment linking the new one.`;
    return `${lead} The new pull request into ${input.base}: ${change.pr.url} (#${change.pr.number}, ${change.pr.draft ? "a draft" : "ready for review"}).${replaced} Give the person the link.`;
  }
  if (change.pushError) {
    return `${lead} Pogon didn't push it: ${change.pushError} Tell the person; they can use Push and open PR in Pogon.`;
  }
  return `${lead} Pogon pushed ${change.branch} but couldn't open the pull request into ${input.base}: ${change.prError ?? "GitHub didn't say why."} Tell the person.`;
}
