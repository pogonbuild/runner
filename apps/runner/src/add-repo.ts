import { isRepoName, type RunTask } from "@pogon/protocol";
import { handoffToolName } from "./handoff";

export const addRepoToolName = "mcp__pogon__add_repo";

export const addRepoTool = {
  name: "add_repo",
  description:
    "Adds another GitHub repo of this Pogon workspace to this task while you work, so you can change it in this same turn. Use it when part of the work belongs in another repo and no other task owns that work, instead of proposing a new task with handoff. Pogon checks that its GitHub App reaches the repo, clones it when this machine doesn't have it yet, makes a git worktree for it from the repo's default branch, and returns the worktree's path and branch. When you finish, Pogon commits, pushes and opens its pull request together with the task's other repos. To only open a pull request in another repo, like a release candidate, you don't need this: use pull_request with repo and head.",
  inputSchema: {
    type: "object",
    properties: {
      repo: {
        type: "string",
        description: "The repo as owner/name, like northwind/web.",
      },
    },
    required: ["repo"],
  },
};

export function addsRepos(message: Pick<RunTask, "addRepo" | "checkout">) {
  return message.addRepo === true && message.checkout !== true;
}

type TaskRepo = { readonly repo: string; readonly path: string };

export type AddRepoRead =
  | { readonly ok: true; readonly repo: string }
  | { readonly ok: false; readonly message: string };

const githubUrl =
  /^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i;

function repoName(value: unknown) {
  const text = typeof value === "string" ? value.trim() : "";
  const url = githubUrl.exec(text);
  return url ? `${url[1]}/${url[2]}` : text;
}

const folderOf = (repo: string) => (repo.split("/")[1] ?? repo).toLowerCase();

export const addRepoErrors = {
  name: "Pass repo as owner/name, like northwind/web.",
  notRunning: "This task isn't running in Pogon.",
  preparing:
    "Pogon is still getting this task's repos ready. Try again in a moment.",
  unsupported:
    "Pogon can't add repos to this task while it runs. Tell the person which repo the work needs: they can add it to the task, and it arrives with their next message.",
  failed: "Pogon couldn't add the repo. Try again in a moment.",
  already: (repo: string, path: string) =>
    `${repo} is already one of this task's repos, at ${path}. Work there.`,
  clash: (repo: string, other: string) =>
    `This task already has ${other}, which uses the same folder name, so Pogon can't add ${repo} while it runs. Propose a new task for it with ${handoffToolName}, passing a title and the repo.`,
  taken: (repo: string, path: string) =>
    `There's already a folder at ${path} that isn't a git worktree, so Pogon can't put ${repo} there. Move or rename that folder, then call this again.`,
  worktree: (repo: string, reason: string) =>
    `Pogon couldn't make a worktree for ${repo}, so it isn't added: ${reason}`,
  timeout: (repo: string) =>
    `Pogon didn't answer in time, so ${repo} isn't added. Try again in a moment.`,
} as const;

export function readAddRepo(
  input: Record<string, unknown>,
  repos: ReadonlyArray<TaskRepo>,
): AddRepoRead {
  const repo = repoName(input.repo);
  if (!isRepoName(repo)) return { ok: false, message: addRepoErrors.name };
  const present = repos.find(
    (entry) => entry.repo.toLowerCase() === repo.toLowerCase(),
  );
  if (present) {
    return {
      ok: false,
      message: addRepoErrors.already(present.repo, present.path),
    };
  }
  const clash = repos.find((entry) => folderOf(entry.repo) === folderOf(repo));
  if (clash) {
    return { ok: false, message: addRepoErrors.clash(repo, clash.repo) };
  }
  return { ok: true, repo };
}

export const addRepoLine = `If part of the work belongs in another repo of this workspace and no other task owns that work, add the repo to this task with ${addRepoToolName} (repo as owner/name) and keep working here in this turn instead of proposing a new task. Pogon checks that its GitHub App reaches the repo, clones it when this machine doesn't have it, makes a git worktree for it and returns the path, and publishes it with this task's other repos when you finish.`;

export function addRepoReply(input: {
  readonly repo: string;
  readonly line: string;
  readonly branch: string;
  readonly publish?: string;
  readonly guide?: string;
}) {
  return [
    `Added ${input.repo} to this task. Do its part of the work here, in this turn. Its worktree:`,
    input.line,
    ...(input.branch
      ? []
      : input.publish
        ? [
            `Pogon names its branch ${input.publish} when it publishes, unless another task already has that name.`,
          ]
        : []),
    "It is a working directory of this session, so read, edit and run commands there by its absolute path. Commit there as in the task's other repos; when you finish, Pogon commits what is left, pushes it and opens its pull request with the others.",
    ...(input.guide
      ? [
          `This session started before the repo was added, so it hasn't read the repo's ${input.guide}. Read it before you change anything there.`,
        ]
      : []),
  ].join("\n");
}

export function clonedNote(repo: string, path: string) {
  return `Pogon cloned ${repo} into ${path}, since it wasn't on this machine yet.`;
}

export function addedNote(repo: string, from: string | undefined) {
  return from
    ? `Claude added ${repo} to this task and works on it in a new worktree from ${from}.`
    : `Claude added ${repo} to this task and works on it in a new worktree.`;
}
