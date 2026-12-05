import {
  isRepoName,
  type MergeMethod,
  type MergePullRequestReply,
} from "@pogon/protocol";

export const mergeToolName = "mcp__pogon__merge_pull_request";

export const mergeTool = {
  name: "merge_pull_request",
  description:
    "Merges a pull request in any GitHub repo of this Pogon workspace, once the person confirms it. Use it when the person wants to confirm the merge themselves; you can also merge directly with gh pr merge. Pogon shows the person a card with the pull request, its checks and whether GitHub can merge it, and only their tap merges; the call waits until they answer. GitHub's rules apply: branch protection, required reviews and checks, and the repo's allowed merge methods. When the branch rules require the branch to be up to date with its base, Pogon brings it up to date first and merges once its checks pass again. Leave out method to use the repo's usual one. When checks are still running, the person can choose to merge once they pass. The result says whether it merged (with the merge commit), whether the person turned on merging when checks pass, cancelled, or why GitHub refused.",
  inputSchema: {
    type: "object",
    properties: {
      repo: { type: "string", description: "The repo as owner/name." },
      number: { type: "number", description: "The pull request's number." },
      method: {
        type: "string",
        enum: ["merge", "squash", "rebase"],
        description: "Leave it out to use the repo's usual merge method.",
      },
    },
    required: ["repo", "number"],
  },
};

export const mergeLine = `When the person asks you to merge a pull request, you can merge it with gh pr merge, or call ${mergeToolName} with repo and number to have Pogon ask them to confirm first.`;

export const mergeErrors = {
  notRunning: "This task isn't running in Pogon.",
  preparing:
    "Pogon is still getting this task's repos ready. Try again in a moment.",
  unsupported:
    "This Pogon can't merge pull requests yet. Give the person the pull request's link to merge it on GitHub.",
  repo: "Pass repo as owner/name, like northwind/api.",
  number: "Pass number, the pull request's number, like 1907.",
  method: "Pass method as merge, squash or rebase, or leave it out.",
  failed:
    "Pogon couldn't ask the person to merge it. Give them the pull request's link to merge it on GitHub.",
} as const;

const githubUrl =
  /^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i;

export function readMerge(input: Record<string, unknown>):
  | {
      ok: true;
      repo: string;
      number: number;
      method?: MergeMethod;
    }
  | { ok: false; message: string } {
  const raw = typeof input.repo === "string" ? input.repo.trim() : "";
  const url = githubUrl.exec(raw);
  const repo = url ? `${url[1]}/${url[2]}` : raw;
  if (!isRepoName(repo)) return { ok: false, message: mergeErrors.repo };
  const number =
    typeof input.number === "string" ? Number(input.number) : input.number;
  if (typeof number !== "number" || !Number.isInteger(number) || number < 1) {
    return { ok: false, message: mergeErrors.number };
  }
  const method = input.method;
  if (method === undefined || method === null || method === "") {
    return { ok: true, repo, number };
  }
  if (method !== "merge" && method !== "squash" && method !== "rebase") {
    return { ok: false, message: mergeErrors.method };
  }
  return { ok: true, repo, number, method };
}

export function mergeAnswer(
  asked: { readonly repo: string; readonly number: number },
  reply: MergePullRequestReply | null,
) {
  const name = `${asked.repo}#${asked.number}`;
  if (!reply) return { ok: false, text: mergeErrors.failed };
  const into = reply.base ? ` into ${reply.base}` : "";
  switch (reply.outcome) {
    case "merged":
      return {
        ok: true,
        text: `The person confirmed, and Pogon merged ${name}${into}${reply.sha ? `, merge commit ${reply.sha.slice(0, 7)}` : ""}. Tell the person it's merged.`,
      };
    case "auto":
      if (reply.updated) {
        return {
          ok: true,
          text: `The person confirmed. ${name} was behind${reply.base ? ` ${reply.base}` : " its base"}, which its branch rules don't allow, so Pogon brought it up to date and merges it${into} once its checks pass again. Pogon notes in this thread when it merges or why it couldn't. Tell the person it isn't merged yet.`,
        };
      }
      return {
        ok: true,
        text: `The person chose to merge ${name} once its checks pass: GitHub merges it${into} by itself then. Tell the person it isn't merged yet.`,
      };
    case "cancelled":
      return {
        ok: false,
        text: `The person cancelled merging ${name}. Don't merge it another way; ask them what they want instead.`,
      };
    case "refused":
      if (reply.conflicts) {
        const base = reply.base ?? "its base";
        return {
          ok: false,
          text: `Pogon didn't merge ${name}: it is behind ${base}, which its branch rules don't allow, and bringing it up to date conflicts. Merge ${base} into the pull request's branch, resolve the conflicts, and push. Then tell the person, and call ${mergeToolName} again so they can confirm the merge.`,
        };
      }
      return {
        ok: false,
        text: `GitHub didn't merge ${name}: ${reply.error ?? "it gave no reason."} Tell the person why.`,
      };
  }
}
