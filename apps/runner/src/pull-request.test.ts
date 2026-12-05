import type { RepoChange } from "@pogon/protocol";
import { describe, expect, it } from "vite-plus/test";
import { describePullToolName, mcpTools } from "./mcp";
import {
  laterAnswer,
  openedAnswer,
  pullAskErrors,
  pullRequestAnswer,
  pullDescriptionLine,
  pullRequestLine,
  readDescription,
  readPullAsk,
  readPullRequest,
} from "./pull-request";
import {
  anyPullLine,
  composePrompt,
  followUpPrompt,
  githubLines,
  gitDuty,
  repoLine,
  scratchLine,
} from "./tasks";

const change: RepoChange = {
  repo: "northwind/api",
  branch: "claude/invoice-security-fixes",
  base: "main",
  files: 3,
  added: 40,
  removed: 2,
  commit: "9b24ea11",
  pushed: true,
};

const pr = {
  number: 1866,
  url: "https://github.com/northwind/api/pull/1866",
  draft: false,
  state: "open" as const,
};

describe("the pull_request tool", () => {
  it("reads ready and a clipped summary", () => {
    expect(
      readPullRequest({ ready: true, summary: "  Fixes auth.  " }),
    ).toEqual({ ready: true, summary: "Fixes auth." });
    expect(readPullRequest({ ready: "yes", summary: 4 })).toEqual({
      ready: false,
    });
    expect(
      readPullRequest({ ready: false, summary: "x".repeat(30_000) }).summary,
    ).toHaveLength(20_000);
  });

  it("returns the link for Claude to give the person", () => {
    const answer = pullRequestAnswer({
      changes: [{ ...change, pr }],
      empty: new Set(),
      ready: true,
    });
    expect(answer.ok).toBe(true);
    expect(answer.text).toContain("Give the person the link:");
    expect(answer.text).toContain(
      "- northwind/api: https://github.com/northwind/api/pull/1866 (#1866, ready for review). Pogon pushed the work to claude/invoice-security-fixes, and the pull request merges it into main.",
    );
  });

  it("says which branch Pogon pushed and what the pull request targets", () => {
    const answer = pullRequestAnswer({
      changes: [
        {
          ...change,
          branch: "pogon/pgn-12-fix-the-login",
          base: "prod",
          from: "prod",
          pr,
        },
        {
          ...change,
          repo: "northwind/web",
          pushed: undefined,
          base: undefined,
          pr,
        },
      ],
      empty: new Set(["northwind/web"]),
      ready: true,
    });
    expect(answer.text).toContain(
      "(#1866, ready for review). Pogon pushed the work to pogon/pgn-12-fix-the-login, and the pull request merges it into prod.",
    );
    expect(answer.text).toContain(
      "(#1866, ready for review). The pull request is from claude/invoice-security-fixes.",
    );
  });

  it("says when a pull request stayed a draft", () => {
    const answer = pullRequestAnswer({
      changes: [{ ...change, pr: { ...pr, draft: true } }],
      empty: new Set(),
      ready: true,
    });
    expect(answer.text).toContain(
      "still a draft: Pogon couldn't mark it ready for review",
    );
    expect(
      pullRequestAnswer({
        changes: [{ ...change, pr: { ...pr, draft: true } }],
        empty: new Set(),
        ready: false,
      }).text,
    ).toContain("(#1866, a draft)");
  });

  it("gives the exact reason when nothing opened", () => {
    const answer = pullRequestAnswer({
      changes: [
        {
          ...change,
          pushed: false,
          pushError:
            "portal/join-api moved on GitHub and this run's commits don't apply on top of it, so Pogon didn't push.",
        },
        {
          ...change,
          repo: "northwind/web",
          prError:
            "The Pogon GitHub App can't open pull requests on northwind/web.",
        },
        { ...change, repo: "northwind/docs", pushed: undefined },
      ],
      empty: new Set(["northwind/docs"]),
      ready: false,
    });
    expect(answer.ok).toBe(false);
    expect(answer.text.split("\n")).toEqual([
      "Pogon didn't open a pull request. Tell the person why:",
      "- northwind/api: Pogon didn't push it. portal/join-api moved on GitHub and this run's commits don't apply on top of it, so Pogon didn't push.",
      "- northwind/web: Pogon pushed claude/invoice-security-fixes but couldn't open the pull request into main. The Pogon GitHub App can't open pull requests on northwind/web.",
      "- northwind/docs: there are no commits to put in a pull request yet.",
    ]);
  });

  it("doesn't call a merged pull request open", () => {
    const answer = pullRequestAnswer({
      changes: [{ ...change, pr: { ...pr, state: "merged" } }],
      empty: new Set(["northwind/api"]),
      ready: false,
    });
    expect(answer.ok).toBe(false);
    expect(answer.text).toContain(
      "- northwind/api: its pull request https://github.com/northwind/api/pull/1866 (#1866) is already merged, and there are no new commits for another one.",
    );
  });

  it("never promises a pull request an older server won't open", () => {
    expect(laterAnswer(true, true)).toContain(
      "Tell the person to push a branch and open the pull request on GitHub themselves.",
    );
    expect(laterAnswer(true, false)).toContain("ready for review");
  });

  it("describes the tool by what the run can do", () => {
    const now = mcpTools(false, "now").find(
      (tool) => tool.name === "pull_request",
    );
    const later = mcpTools(false).find((tool) => tool.name === "pull_request");
    expect(now?.description).toContain("then returns the link");
    expect(Object.keys(now?.inputSchema.properties ?? {})).toEqual([
      "ready",
      "summary",
    ]);
    expect(later?.description).toContain("after you finish");
  });
});

describe("what Claude reads about publishing", () => {
  const checkout = {
    repo: "northwind/api",
    branch: "claude/invoice-security-fixes",
    path: "/Users/northwind/api/.claude/worktrees/harrison-wang",
    from: "claude/invoice-security-fixes",
    checkout: {
      upstream: null,
      defaultBranch: "main",
      dirty: false,
      local: "claude/invoice-security-fixes",
      onGitHub: false,
      branches: ["main", "claude/invoice-security-fixes"],
    },
  };
  const tree = {
    repo: "northwind/api",
    branch: "",
    path: "/work/.pogon/tasks/t1/api",
    from: "main",
    target: "main",
  };
  const message = {
    _tag: "RunTask" as const,
    taskId: "t1",
    identifier: "PGN-154",
    title: "Invoice security fixes errors",
    brief: "Fix the security errors.",
    repos: [{ repo: "northwind/api" }],
  };

  it("points a checkout task at the tool that opens the pull request now", () => {
    const line = gitDuty([checkout], true);
    expect(line).toContain("the person's own checkout");
    expect(line).toContain("mcp__pogon__pull_request");
    expect(line).toContain("returns its link");
    expect(line).toContain("change git remotes");
    expect(line).not.toContain(
      "when you finish, Pogon pushes your work and opens",
    );
    expect(
      composePrompt({ ...message, checkout: true, pullRequest: true }, [
        checkout,
      ]),
    ).toContain(line);
    const followUp = followUpPrompt(
      "Open the PR please",
      [checkout],
      [],
      false,
      {
        identifier: "PGN-154",
        others: [],
        pullRequest: true,
      },
    );
    expect(followUp).toContain(line);
    expect(followUp).not.toContain("Pogon will do it when you finish");
  });

  it("keeps worktree tasks on drafts at the end of the run", () => {
    expect(gitDuty([tree], true)).toContain(
      "When you finish, Pogon pushes your work and opens the pull requests, as drafts by default.",
    );
  });

  it("tells Claude the truth on an older server", () => {
    expect(gitDuty([checkout], false)).toContain(
      "tell them to open it on GitHub",
    );
    expect(gitDuty([tree], false, true)).toContain(
      "and tell them Pogon will do it when you finish.",
    );
    expect(composePrompt(message, [tree])).toContain(gitDuty([tree], false));
  });
});

describe("opening any pull request", () => {
  const trees = [
    {
      repo: "northwind/api",
      branch: "pogon/pgn-171-release",
      publish: "pogon/pgn-171-release",
    },
  ];

  it("reads this task's own work when there's no head", () => {
    expect(readPullAsk({ ready: true, base: "develop" }, trees)).toEqual({
      ok: true,
      ask: { kind: "own", ready: true, base: "develop" },
    });
    expect(readPullAsk({ ready: false, repo: "Northwind/API" }, trees)).toEqual(
      {
        ok: true,
        ask: { kind: "own", ready: false, repo: "northwind/api" },
      },
    );
    expect(
      readPullAsk({ ready: false, head: "pogon/pgn-171-release" }, trees),
    ).toEqual({
      ok: true,
      ask: { kind: "own", ready: false, repo: "northwind/api" },
    });
  });

  it("reads a release candidate in any repo of the workspace", () => {
    expect(
      readPullAsk(
        {
          ready: false,
          repo: "https://github.com/northwind/web",
          head: "refs/heads/release/prod-2026-11-18",
          at: "main",
          base: "prod",
          title: "Release   candidate\nfor prod",
        },
        trees,
      ),
    ).toEqual({
      ok: true,
      ask: {
        kind: "branch",
        ready: false,
        repo: "northwind/web",
        head: "release/prod-2026-11-18",
        at: "main",
        base: "prod",
        title: "Release candidate for prod",
      },
    });
  });

  it("says what to fix in a bad call", () => {
    expect(readPullAsk({ ready: false, repo: "web" }, trees)).toEqual({
      ok: false,
      message: pullAskErrors.repo,
    });
    expect(readPullAsk({ ready: false, at: "main" }, trees)).toEqual({
      ok: false,
      message: pullAskErrors.at,
    });
    expect(
      readPullAsk({ ready: false, head: "a..b", repo: "northwind/web" }, trees),
    ).toEqual({ ok: false, message: pullAskErrors.branch("head", "a..b") });
    expect(
      readPullAsk({ ready: false, head: "prod", base: "prod" }, trees),
    ).toEqual({ ok: false, message: pullAskErrors.sameBranch("prod") });
    expect(
      readPullAsk(
        { ready: false, head: "prod", base: "prod", at: "875abf7" },
        trees,
      ).ok,
    ).toBe(true);
    expect(readPullAsk({ ready: false, repo: "northwind/web" }, trees)).toEqual(
      { ok: false, message: pullAskErrors.notTaskRepo("northwind/web") },
    );
    expect(readPullAsk({ ready: false }, [])).toEqual({
      ok: false,
      message: pullAskErrors.noRepo,
    });
    expect(readPullAsk({ ready: false, head: "develop" }, [])).toEqual({
      ok: false,
      message: pullAskErrors.whichRepo,
    });
    expect(
      readPullAsk(
        { ready: false, head: "pogon/pgn-171-release", at: "main" },
        trees,
      ),
    ).toEqual({
      ok: false,
      message: pullAskErrors.ownWithAt("pogon/pgn-171-release"),
    });
  });

  it("offers repo, head, at, base and title to runs whose room opens any pull request", () => {
    const any = mcpTools(false, "any").find(
      (tool) => tool.name === "pull_request",
    );
    expect(Object.keys(any?.inputSchema.properties ?? {})).toEqual([
      "ready",
      "summary",
      "repo",
      "head",
      "at",
      "base",
      "title",
    ]);
    expect(any?.description).toContain(
      "release candidates across several repos",
    );
  });

  it("gives Claude the link in the same turn", () => {
    expect(
      openedAnswer(
        {
          repo: "northwind/web",
          head: "release/prod-2026-11-18",
          base: "prod",
          pr: {
            ...pr,
            url: "https://github.com/northwind/web/pull/912",
            number: 912,
            draft: true,
          },
          created: true,
          sha: "4f1c2a9e0b7d",
        },
        {
          kind: "branch",
          ready: false,
          repo: "northwind/web",
          head: "release/prod-2026-11-18",
          at: "main",
          base: "prod",
        },
      ),
    ).toBe(
      [
        "Pogon opened the pull request. Give the person the link:",
        "- northwind/web: https://github.com/northwind/web/pull/912 (#912, a draft), from release/prod-2026-11-18 into prod.",
        "Pogon created release/prod-2026-11-18 at main (4f1c2a9) for it.",
        "It shows in this task's thread in Pogon. Opening it merged nothing.",
      ].join("\n"),
    );
  });

  it("tells Claude where Pogon pushed its local commit", () => {
    expect(
      openedAnswer(
        {
          repo: "northwind/clicks",
          head: "pogon/pgn-279-null-byte-fix-prod",
          base: "prod",
          pr: {
            ...pr,
            url: "https://github.com/northwind/clicks/pull/41",
            number: 41,
            draft: true,
          },
          sha: "875abf79c0de4b1a9e2f",
          published: true,
        },
        {
          kind: "branch",
          ready: false,
          repo: "northwind/clicks",
          head: "prod-null-byte-fix",
          at: "875abf7",
          base: "prod",
        },
      ),
    ).toBe(
      [
        "Pogon opened the pull request. Give the person the link:",
        "- northwind/clicks: https://github.com/northwind/clicks/pull/41 (#41, a draft), from pogon/pgn-279-null-byte-fix-prod into prod.",
        "Your commit 875abf7 wasn't on GitHub, so Pogon pushed it from this machine to the new branch pogon/pgn-279-null-byte-fix-prod, since this Pogon only publishes a local commit to a new pogon/ branch.",
        "It shows in this task's thread in Pogon. Opening it merged nothing.",
      ].join("\n"),
    );
  });

  it("carries the push's reason and git's last lines to Claude", () => {
    expect(
      pullRequestLine(
        {
          ...change,
          pushed: false,
          pushError: "GitHub rejected it (non-fast-forward).",
          pushOutput:
            "To github.com:northwind/api.git\n ! [rejected] HEAD -> pogon/x (fetch first)",
        },
        false,
        false,
      ),
    ).toBe(
      [
        "- northwind/api: Pogon didn't push it. GitHub rejected it (non-fast-forward).",
        "  The last lines from git push:",
        "    To github.com:northwind/api.git",
        "     ! [rejected] HEAD -> pogon/x (fetch first)",
      ].join("\n"),
    );
  });
});

describe("what Claude reads about pull requests and gh", () => {
  const tree = {
    repo: "northwind/api",
    branch: "",
    path: "/work/.pogon/tasks/t1/api",
    from: "develop",
    target: "develop",
    defaultBranch: "main",
  };

  it("tells Claude to use the tool for every pull request, and never forbids them", () => {
    const line = gitDuty([tree], true, false, true);
    expect(line).toContain(anyPullLine);
    expect(line).not.toContain("open pull requests");
    expect(anyPullLine).toContain("release/prod-2026-11-18");
    expect(scratchLine("/tmp/scratch", true, true)).toContain(
      "you can open pull requests in any repo of this workspace",
    );
  });

  it("names the work branch the pull request goes into", () => {
    expect(repoLine(tree)).toBe(
      "- northwind/api at /work/.pogon/tasks/t1/api, a detached HEAD at develop. Commit there; you don't need a branch, Pogon makes one named after the pull request when it publishes. Its pull request will target develop, where this repo's work goes, not the default branch main.",
    );
    expect(repoLine({ ...tree, from: "main", target: "main" })).toContain(
      "Its pull request will target main.",
    );
  });

  it("lets gh write pull requests in the cloud like on a Mac", () => {
    expect(githubLines(["pull_requests", "issues"]).join("\n")).toContain(
      "comment on, review, edit, label, request reviewers on, close or reopen pull requests",
    );
    expect(githubLines(["pull_requests"]).join("\n")).toContain(
      "It can read issues but not change them.",
    );
    expect(githubLines(true).join("\n")).toContain("read-only access");
    expect(githubLines(false)).toEqual([]);
  });
});

describe("the pull request's description", () => {
  const tree = {
    repo: "northwind/api",
    branch: "",
    path: "/work/.pogon/tasks/t1/api",
    from: "main",
    target: "main",
  };
  const names = (tools: ReadonlyArray<{ name: string }>) =>
    tools.map((tool) => tool.name);

  it("has its own tool next to pull_request, except in read-only steps", () => {
    expect(names(mcpTools(false))).toContain("describe_pull_request");
    expect(names(mcpTools(false, "now"))).toContain("describe_pull_request");
    expect(names(mcpTools(false, "any"))).toContain("describe_pull_request");
    expect(
      names(mcpTools(false, "now", false, false, false, false, true, true)),
    ).not.toContain("describe_pull_request");
  });

  it("reads the description, trimmed", () => {
    expect(readDescription({ description: "  Adds due dates.\n" })).toBe(
      "Adds due dates.",
    );
    expect(readDescription({ summary: "not this one" })).toBe("");
  });

  it("takes description in place of summary when Claude opens a pull request", () => {
    expect(
      readPullRequest({ ready: false, description: "Adds due dates." }),
    ).toEqual({ ready: false, summary: "Adds due dates." });
  });

  it("asks for it, written for reviewers, wherever Pogon opens pull requests", () => {
    const line = pullDescriptionLine(describePullToolName);
    for (const duty of [
      gitDuty([tree], false),
      gitDuty([tree], true),
      gitDuty([tree], true, false, true),
    ]) {
      expect(duty).toContain(line);
    }
    expect(line).toContain("pull request template");
    expect(line).toContain("don't add screenshots");
    expect(line).toContain("never quote the person's messages");
  });
});
