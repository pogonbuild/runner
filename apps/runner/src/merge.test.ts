import { describe, expect, it } from "vite-plus/test";
import { allowedTools, claudeArgs } from "./claude-args";
import { mcpTools } from "./mcp";
import {
  mergeAnswer,
  mergeErrors,
  mergeLine,
  mergeToolName,
  readMerge,
} from "./merge";
import { composePrompt } from "./tasks";

const asked = { repo: "sundial/sundial-api", number: 1907 };
const reply = {
  _tag: "MergePullRequestReply" as const,
  taskId: "t1",
  requestId: "r1",
  repo: "sundial/sundial-api",
  number: 1907,
  base: "prod",
};

describe("the merge tool", () => {
  it("is only offered when the room can merge, and needs no permission prompt since the person confirms", () => {
    const names = (merges: boolean) =>
      mcpTools(false, "any", false, merges).map((tool) => tool.name);
    expect(names(true)).toContain("merge_pull_request");
    expect(names(false)).not.toContain("merge_pull_request");
    expect(allowedTools).toContain(mergeToolName);
  });

  it("reads repo, number and an optional method", () => {
    expect(readMerge({ repo: "sundial/sundial-api", number: 1907 })).toEqual({
      ok: true,
      ...asked,
    });
    expect(
      readMerge({
        repo: "https://github.com/sundial/sundial-api",
        number: "1907",
        method: "squash",
      }),
    ).toEqual({ ok: true, ...asked, method: "squash" });
    expect(readMerge({ repo: "sundial", number: 1 })).toEqual({
      ok: false,
      message: mergeErrors.repo,
    });
    expect(readMerge({ repo: "a/b", number: 0 })).toEqual({
      ok: false,
      message: mergeErrors.number,
    });
    expect(readMerge({ repo: "a/b", number: 2, method: "octopus" })).toEqual({
      ok: false,
      message: mergeErrors.method,
    });
  });

  it("tells Claude what the person decided and what GitHub said", () => {
    expect(
      mergeAnswer(asked, { ...reply, outcome: "merged", sha: "9a8b7c6d5e4f" }),
    ).toEqual({
      ok: true,
      text: "The person confirmed, and Pogon merged sundial/sundial-api#1907 into prod, merge commit 9a8b7c6. Tell the person it's merged.",
    });
    expect(mergeAnswer(asked, { ...reply, outcome: "auto" }).text).toContain(
      "once its checks pass",
    );
    expect(mergeAnswer(asked, { ...reply, outcome: "cancelled" })).toEqual({
      ok: false,
      text: "The person cancelled merging sundial/sundial-api#1907. Don't merge it another way; ask them what they want instead.",
    });
    expect(
      mergeAnswer(asked, {
        ...reply,
        outcome: "refused",
        error: "At least 1 approving review is required.",
      }),
    ).toEqual({
      ok: false,
      text: "GitHub didn't merge sundial/sundial-api#1907: At least 1 approving review is required. Tell the person why.",
    });
    expect(mergeAnswer(asked, null)).toEqual({
      ok: false,
      text: mergeErrors.failed,
    });
  });

  it("says when Pogon brought the branch up to date first, or hit conflicts", () => {
    expect(
      mergeAnswer(asked, { ...reply, outcome: "auto", updated: true }),
    ).toEqual({
      ok: true,
      text: "The person confirmed. sundial/sundial-api#1907 was behind prod, which its branch rules don't allow, so Pogon brought it up to date and merges it into prod once its checks pass again. Pogon notes in this thread when it merges or why it couldn't. Tell the person it isn't merged yet.",
    });
    const conflict = mergeAnswer(asked, {
      ...reply,
      outcome: "refused",
      error: "merging prod into release/x conflicts.",
      conflicts: true,
    });
    expect(conflict.ok).toBe(false);
    expect(conflict.text).toContain(
      "Merge prod into the pull request's branch, resolve the conflicts, and push.",
    );
    expect(conflict.text).toContain("mcp__pogon__merge_pull_request again");
  });

  it("tells Claude to merge through the tool only when it can", () => {
    const message = {
      _tag: "RunTask" as const,
      taskId: "t1",
      identifier: "PGN-171",
      title: "Release candidates",
      brief: "Open the release candidates.",
      repos: [],
    };
    expect(composePrompt({ ...message, merge: true }, [])).toContain(mergeLine);
    expect(composePrompt(message, [])).not.toContain(mergeLine);
  });
});

describe("merging only through the card", () => {
  it("blocks gh pr merge for runs that have the merge tool", () => {
    const base = {
      prompt: "p",
      sessionId: "s",
      mcpUrl: "http://127.0.0.1:1/t",
      mcpSecret: "run-secret",
      addDirs: [],
    };
    const blocked = (args: ReadonlyArray<string>) => {
      const start = args.indexOf("--disallowedTools");
      const end = args.indexOf("--allowedTools");
      return args.slice(start + 1, end);
    };
    expect(blocked(claudeArgs({ ...base, merges: true }, "/run"))).toContain(
      "Bash(gh pr merge:*)",
    );
    expect(blocked(claudeArgs(base, "/run"))).not.toContain(
      "Bash(gh pr merge:*)",
    );
  });
});
