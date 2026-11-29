import { Redacted, Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";
import {
  BrowserClientMessageJson,
  BrowserMessageJson,
  DeviceResult,
  isBranchName,
  isEffort,
  isGitHubToken,
  minimumProtocol,
  protocolVersion,
  type RepoTarget,
  RepoStart,
  RoomMessageJson,
  RunnerMessageJson,
  runPullRequests,
  saferMode,
  supportedProtocol,
  syncBranch,
  targetsFor,
  withRunPull,
} from "./index";

describe("protocol", () => {
  it("round-trips a runner hello", () => {
    const hello = {
      _tag: "RunnerHello",
      protocol: protocolVersion,
      runnerVersion: "0.0.0",
      hostname: "northwind-mbp",
      os: "macOS 15.5",
      arch: "arm64",
      slots: 2,
      repos: ["northwind/api"],
    } as const;
    const json = Schema.encodeSync(RunnerMessageJson)(hello);
    expect(Schema.decodeUnknownSync(RunnerMessageJson)(json)).toEqual(hello);
  });

  it("rejects a hello without slots", () => {
    expect(() =>
      Schema.decodeUnknownSync(RunnerMessageJson)(
        '{"_tag":"RunnerHello","protocol":1,"runnerVersion":"0","hostname":"a","os":"b","arch":"c","repos":[]}',
      ),
    ).toThrow();
  });

  it("rejects a message with an unknown tag", () => {
    expect(() =>
      Schema.decodeUnknownSync(RoomMessageJson)('{"_tag":"Nope"}'),
    ).toThrow();
  });

  it("round-trips presence for the browser", () => {
    const presence = {
      _tag: "Presence",
      runners: [
        {
          id: "r1",
          kind: "local",
          hostname: "mac-studio",
          slots: 4,
          busy: 2,
          repos: 3,
          connectedAt: 1,
        },
      ],
    } as const;
    const json = Schema.encodeSync(BrowserMessageJson)(presence);
    expect(Schema.decodeUnknownSync(BrowserMessageJson)(json)).toEqual(
      presence,
    );
  });

  it("rejects presence without the runner kind", () => {
    expect(() =>
      Schema.decodeUnknownSync(BrowserMessageJson)(
        '{"_tag":"Presence","runners":[{"id":"r1","hostname":"a","slots":1,"busy":0,"repos":0,"connectedAt":1}]}',
      ),
    ).toThrow();
  });

  it("round-trips a run with commit attribution", () => {
    const message = {
      _tag: "RunTask",
      taskId: "task-1",
      identifier: "NW-1",
      title: "Fix the build",
      brief: "Fix it",
      repos: [{ repo: "northwind/api", branch: "pogon/nw-1-fix-the-build" }],
      attribution: {
        author: {
          name: "Northwind Dev",
          email: "1+northwind-dev@users.noreply.github.com",
        },
        coAuthor: {
          name: "Pogon",
          email: "2+pogon[bot]@users.noreply.github.com",
        },
      },
    } as const;
    const json = Schema.encodeSync(RoomMessageJson)(message);
    expect(Schema.decodeUnknownSync(RoomMessageJson)(json)).toEqual(message);
  });

  it("rejects an identity that could forge a trailer", () => {
    const run = (author: unknown) =>
      JSON.stringify({
        _tag: "RunTask",
        taskId: "t",
        identifier: "NW-1",
        title: "a",
        brief: "b",
        repos: [],
        attribution: { author },
      });
    const decode = Schema.decodeUnknownSync(RoomMessageJson);
    expect(() =>
      decode(run({ name: "A\nCo-authored-by: B <b@x.dev>", email: "a@x.dev" })),
    ).toThrow();
    expect(() =>
      decode(run({ name: "A", email: "a@x.dev> <b@x.dev" })),
    ).toThrow();
    expect(() => decode(run({ name: "", email: "a@x.dev" }))).toThrow();
    expect(() => decode(run({ name: "A", email: "nope" }))).toThrow();
  });

  it("sends the GitHub token but never prints it once decoded", () => {
    const json = Schema.encodeSync(RoomMessageJson)({
      _tag: "RunTask",
      taskId: "task-1",
      identifier: "NW-1",
      title: "Fix the build",
      brief: "Fix it",
      repos: [{ repo: "northwind/api", branch: "pogon/nw-1-fix-the-build" }],
      github: { token: Redacted.make("ghs_secret123"), expiresAt: 1000 },
    });
    expect(json).toContain('"token":"ghs_secret123"');
    const decoded = Schema.decodeUnknownSync(RoomMessageJson)(json);
    if (decoded._tag !== "RunTask" || !decoded.github) {
      throw new Error("Expected a run with GitHub access");
    }
    expect(Redacted.value(decoded.github.token)).toBe("ghs_secret123");
    expect(String(decoded.github.token)).not.toContain("ghs_secret123");
    expect(JSON.stringify(decoded)).not.toContain("ghs_secret123");
  });

  it("round-trips a token refresh both ways", () => {
    const request = { _tag: "GitHubTokenRequest", taskId: "task-1" } as const;
    expect(
      Schema.decodeUnknownSync(RunnerMessageJson)(
        Schema.encodeSync(RunnerMessageJson)(request),
      ),
    ).toEqual(request);
    const reply = Schema.decodeUnknownSync(RoomMessageJson)(
      '{"_tag":"GitHubToken","taskId":"task-1","github":{"token":"ghs_next","expiresAt":2000}}',
    );
    expect(reply._tag).toBe("GitHubToken");
    if (reply._tag === "GitHubToken") {
      expect(Redacted.value(reply.github.token)).toBe("ghs_next");
      expect(reply.github.expiresAt).toBe(2000);
    }
  });

  it("round-trips adding a repo to a running task both ways", () => {
    const request = {
      _tag: "AddRepoRequest",
      taskId: "task-1",
      requestId: "req-1",
      repo: "northwind/web",
      stage: "check",
    } as const;
    expect(
      Schema.decodeUnknownSync(RunnerMessageJson)(
        Schema.encodeSync(RunnerMessageJson)(request),
      ),
    ).toEqual(request);
    const reply = {
      _tag: "AddRepoReply",
      taskId: "task-1",
      requestId: "req-1",
      stage: "add",
      target: { repo: "northwind/web", publish: "pogon/pgn-12-move" },
    } as const;
    expect(
      Schema.decodeUnknownSync(RoomMessageJson)(
        Schema.encodeSync(RoomMessageJson)(reply),
      ),
    ).toEqual(reply);
    expect(() =>
      Schema.decodeUnknownSync(RunnerMessageJson)(
        JSON.stringify({ ...request, stage: "force" }),
      ),
    ).toThrow();
    const run = Schema.decodeUnknownSync(RoomMessageJson)(
      '{"_tag":"RunTask","taskId":"t","identifier":"PGN-12","title":"a","brief":"b","repos":[],"addRepo":true}',
    );
    expect(run._tag === "RunTask" && run.addRepo).toBe(true);
  });

  it("round-trips opening a pull request during a run both ways", () => {
    const change = {
      repo: "northwind/api",
      branch: "pogon/pgn-12-move-the-webhook-queue",
      base: "main",
      files: 2,
      added: 10,
      removed: 1,
      commit: "abc123",
      pushed: true,
    };
    const request = {
      _tag: "PullRequestRequest",
      taskId: "task-1",
      requestId: "req-1",
      ready: true,
      summary: "Moves the webhook queue.",
      changes: [change],
    } as const;
    expect(
      Schema.decodeUnknownSync(RunnerMessageJson)(
        Schema.encodeSync(RunnerMessageJson)(request),
      ),
    ).toEqual(request);
    const reply = {
      _tag: "PullRequestReply",
      taskId: "task-1",
      requestId: "req-1",
      changes: [
        {
          ...change,
          pr: {
            number: 12,
            url: "https://github.com/northwind/api/pull/12",
            draft: false,
            state: "open",
          },
        },
      ],
    } as const;
    expect(
      Schema.decodeUnknownSync(RoomMessageJson)(
        Schema.encodeSync(RoomMessageJson)(reply),
      ),
    ).toEqual(reply);
    expect(() =>
      Schema.decodeUnknownSync(RunnerMessageJson)(
        JSON.stringify({ ...request, summary: "x".repeat(20_001) }),
      ),
    ).toThrow();
    const run = Schema.decodeUnknownSync(RoomMessageJson)(
      '{"_tag":"RunTask","taskId":"t","identifier":"PGN-12","title":"a","brief":"b","repos":[],"pullRequest":true}',
    );
    expect(run._tag === "RunTask" && run.pullRequest).toBe(true);
    const publish = Schema.decodeUnknownSync(RoomMessageJson)(
      '{"_tag":"PublishTask","taskId":"t","repos":[{"repo":"northwind/api","branch":"feature/export"}],"checkout":true,"dir":"apps/web"}',
    );
    expect(publish).toEqual({
      _tag: "PublishTask",
      taskId: "t",
      repos: [{ repo: "northwind/api", branch: "feature/export" }],
      checkout: true,
      dir: "apps/web",
    });
  });

  it("rejects a token that could break the gh config", () => {
    const decode = Schema.decodeUnknownSync(RoomMessageJson);
    const reply = (token: string) =>
      JSON.stringify({
        _tag: "GitHubToken",
        taskId: "t",
        github: { token, expiresAt: 1 },
      });
    expect(() => decode(reply("ghs_a\n    oauth_token: x"))).toThrow();
    expect(() => decode(reply(""))).toThrow();
    expect(isGitHubToken("ghs_16C7e42F292c6912E7710c838347Ae178B4a")).toBe(
      true,
    );
    expect(isGitHubToken("ghs a")).toBe(false);
  });

  it("round-trips every way a repo can start", () => {
    const message = {
      _tag: "RunTask",
      taskId: "task-1",
      identifier: "NW-1",
      title: "Address the review",
      brief: "See #302",
      repos: [
        {
          repo: "northwind/api",
          branch: "feature/billing",
          start: {
            kind: "on",
            stage: "pogon/nw-1-address-the-review",
            pull: 302,
          },
        },
        {
          repo: "northwind/web",
          branch: "pogon/nw-1-address-the-review",
          start: { kind: "pull", pull: 18, into: "main" },
        },
        {
          repo: "northwind/docs",
          branch: "pogon/nw-1-address-the-review",
          start: { kind: "branch", ref: "main" },
        },
        { repo: "northwind/cli", branch: "pogon/nw-1-address-the-review" },
      ],
    } as const;
    const json = Schema.encodeSync(RoomMessageJson)(message);
    expect(Schema.decodeUnknownSync(RoomMessageJson)(json)).toEqual(message);
  });

  it("carries the effort and checkout mode, and rejects unknown efforts", () => {
    const run = {
      _tag: "RunTask",
      taskId: "t",
      identifier: "NW-1",
      title: "a",
      brief: "b",
      repos: [],
      effort: "xhigh",
      checkout: true,
    } as const;
    const decode = Schema.decodeUnknownSync(RoomMessageJson);
    expect(decode(Schema.encodeSync(RoomMessageJson)(run))).toEqual(run);
    expect(() => decode(JSON.stringify({ ...run, effort: "turbo" }))).toThrow();
  });

  it("carries the ultracode effort", () => {
    const run = {
      _tag: "RunTask",
      taskId: "t",
      identifier: "NW-1",
      title: "a",
      brief: "b",
      repos: [],
      effort: "ultracode",
    } as const;
    const decode = Schema.decodeUnknownSync(RoomMessageJson);
    expect(decode(Schema.encodeSync(RoomMessageJson)(run))).toEqual(run);
    expect(isEffort("ultracode")).toBe(true);
  });

  it("names a fresh sync branch for every commit", () => {
    expect(syncBranch("pogon/nw-1-fix", "02dd7834d8f3cb83b5af7876")).toBe(
      "pogon/nw-1-fix-sync-02dd7834d8f3",
    );
  });

  it("refuses base branches that git could read as something else", () => {
    for (const ref of ["main", "feature/billing", "release-1.2", "a_b"]) {
      expect(isBranchName(ref)).toBe(true);
    }
    for (const ref of [
      "",
      "-upload-pack=x",
      "a..b",
      "a//b",
      "a/.b",
      "a.lock",
      "a/",
      "a.",
      "a b",
      "a~1",
      "a^",
      "a:b",
      "@{u}",
    ]) {
      expect(isBranchName(ref)).toBe(false);
    }
    expect(() =>
      Schema.decodeUnknownSync(RoomMessageJson)(
        '{"_tag":"RunTask","taskId":"t","identifier":"NW-1","title":"a","brief":"b","repos":[{"repo":"o/r","branch":"pogon/x","start":{"kind":"branch","ref":"--force"}}]}',
      ),
    ).toThrow();
  });

  it("decodes every device poll result", () => {
    const decode = Schema.decodeUnknownSync(DeviceResult);
    expect(decode({ _tag: "DevicePending" })._tag).toBe("DevicePending");
    expect(
      decode({
        _tag: "DeviceApproved",
        token: "pgn_x",
        runnerId: "r1",
        workspace: { id: "w", name: "Northwind", slug: "northwind" },
      })._tag,
    ).toBe("DeviceApproved");
  });
});

describe("multiplayer messages", () => {
  it("round-trips who is looking at and typing in which task", () => {
    const people = {
      _tag: "People",
      people: [
        { userId: "u1", taskId: "task-1", typingIn: "task-1", typingAt: 5 },
        { userId: "u2" },
      ],
    } as const;
    const json = Schema.encodeSync(BrowserMessageJson)(people);
    expect(Schema.decodeUnknownSync(BrowserMessageJson)(json)).toEqual(people);
  });

  it("round-trips a mention", () => {
    const mentioned = {
      _tag: "Mentioned",
      taskId: "task-1",
      userId: "u2",
      by: "Northwind Ops",
    } as const;
    const json = Schema.encodeSync(BrowserMessageJson)(mentioned);
    expect(Schema.decodeUnknownSync(BrowserMessageJson)(json)).toEqual(
      mentioned,
    );
  });

  it("rejects a mention without the author", () => {
    expect(() =>
      Schema.decodeUnknownSync(BrowserMessageJson)(
        '{"_tag":"Mentioned","taskId":"task-1","userId":"u2"}',
      ),
    ).toThrow();
  });

  it("round-trips what a browser tab says about itself", () => {
    for (const message of [
      { _tag: "Viewing", taskId: "task-1" },
      { _tag: "Viewing" },
      { _tag: "Typing", taskId: "task-1" },
    ] as const) {
      const json = Schema.encodeSync(BrowserClientMessageJson)(message);
      expect(Schema.decodeUnknownSync(BrowserClientMessageJson)(json)).toEqual(
        message,
      );
    }
  });

  it("rejects typing without a task and unknown browser messages", () => {
    const decode = Schema.decodeUnknownSync(BrowserClientMessageJson);
    expect(() => decode('{"_tag":"Typing"}')).toThrow();
    expect(() => decode('{"_tag":"Presence","runners":[]}')).toThrow();
    expect(() => decode("not json")).toThrow();
  });
});

describe("runners on protocol 12", () => {
  const detached: RepoTarget = {
    repo: "northwind/api",
    publish: "pogon/pgn-28-start-the-dev-server",
  };
  const on: RepoTarget = {
    repo: "northwind/web",
    branch: "portal/join-api",
    start: { kind: "on", stage: "pogon/pgn-28-start-the-dev-server" },
    publish: "pogon/pgn-28-start-the-dev-server",
  };

  it("accepts protocol 12 and 13 and closes anything else", () => {
    expect(minimumProtocol).toBe(12);
    expect(protocolVersion).toBe(13);
    expect(supportedProtocol(12)).toBe(true);
    expect(supportedProtocol(13)).toBe(true);
    expect(supportedProtocol(11)).toBe(false);
    expect(supportedProtocol(14)).toBe(false);
    expect(supportedProtocol(12.5)).toBe(false);
  });

  it("gives an old runner a branch up front, named for publishing", () => {
    expect(targetsFor([detached, on], 12)).toEqual([
      { ...detached, branch: "pogon/pgn-28-start-the-dev-server" },
      on,
    ]);
    const current = [detached, on];
    expect(targetsFor(current, 13)).toBe(current);
    const named = [on];
    expect(targetsFor(named, 12)).toBe(named);
  });

  it("decodes a filled target with the old schema, ignoring publish", () => {
    const oldTarget = Schema.Struct({
      repo: Schema.String,
      branch: Schema.String,
      start: Schema.optional(RepoStart),
    });
    const [filled] = targetsFor([detached], 12);
    expect(Schema.decodeUnknownSync(oldTarget)(filled)).toEqual({
      repo: "northwind/api",
      branch: "pogon/pgn-28-start-the-dev-server",
    });
    expect(() => Schema.decodeUnknownSync(oldTarget)(detached)).toThrow();
  });

  it("still decodes what an old runner sends", () => {
    const finished = {
      _tag: "TaskFinished",
      taskId: "t",
      outcome: "done",
      summary: "Done.",
      changes: [
        {
          repo: "northwind/api",
          branch: "pogon/pgn-28-start-the-dev-server",
          base: "main",
          files: 1,
          added: 2,
          removed: 0,
          pushed: true,
        },
      ],
    };
    const published = {
      _tag: "TaskPublished",
      taskId: "t",
      results: [{ repo: "northwind/api", pushed: true, commit: "1a2b" }],
    };
    for (const message of [finished, published]) {
      expect(
        Schema.decodeUnknownSync(RunnerMessageJson)(JSON.stringify(message)),
      ).toEqual(message);
    }
  });
});

describe("RunTask env", () => {
  it("still decodes the env an older Worker sends", () => {
    const message = {
      _tag: "RunTask",
      taskId: "task-1",
      identifier: "NW-1",
      title: "Fix the build",
      brief: "Fix it",
      repos: [{ repo: "northwind/api", branch: "pogon/nw-1-fix-the-build" }],
      env: { DATABASE_URL: "postgres://localhost/app" },
    } as const;
    const json = Schema.encodeSync(RoomMessageJson)(message);
    expect(Schema.decodeUnknownSync(RoomMessageJson)(json)).toEqual(message);
  });

  it("rejects an env with values that aren't strings", () => {
    expect(() =>
      Schema.decodeUnknownSync(RoomMessageJson)(
        '{"_tag":"RunTask","taskId":"t","identifier":"NW-1","title":"a","brief":"b","repos":[],"env":{"A":1}}',
      ),
    ).toThrow();
  });
});

describe("a task's pull requests", () => {
  const pr = (number: number, repo = "northwind/api") => ({
    number,
    url: `https://github.com/${repo}/pull/${number}`,
    draft: true,
    state: "open" as const,
  });
  const release = {
    repo: "northwind/web",
    head: "release/prod-2026-11-18",
    base: "prod",
    pr: pr(912, "northwind/web"),
  };

  it("lists the task's own and every other pull request it opened, once each", () => {
    expect(
      runPullRequests({
        changes: [
          {
            repo: "northwind/api",
            branch: "pogon/pgn-171-release",
            base: "develop",
            files: 1,
            added: 1,
            removed: 0,
            pr: pr(5),
          },
          {
            repo: "northwind/docs",
            branch: "",
            files: 0,
            added: 0,
            removed: 0,
          },
        ],
        pulls: [release, { ...release, repo: "Northwind/Web" }],
      }),
    ).toEqual([
      {
        repo: "northwind/api",
        pr: pr(5),
        head: "pogon/pgn-171-release",
        base: "develop",
      },
      release,
    ]);
    expect(runPullRequests(null)).toEqual([]);
  });

  it("replaces a pull request with the same repo and number", () => {
    const merged = {
      ...release,
      pr: { ...release.pr, state: "merged" as const },
    };
    expect(withRunPull([release], merged)).toEqual([merged]);
    expect(withRunPull(undefined, release)).toEqual([release]);
  });

  it("decodes a run with pull requests from other repos and a push's output", () => {
    const run = Schema.decodeUnknownSync(
      Schema.fromJsonString(
        Schema.Struct({
          pulls: Schema.optional(Schema.Array(Schema.Unknown)),
        }),
      ),
    )(JSON.stringify({ pulls: [release] }));
    expect(run.pulls).toHaveLength(1);
    expect(() =>
      Schema.decodeUnknownSync(RunnerMessageJson)(
        JSON.stringify({
          _tag: "OpenPullRequest",
          taskId: "t",
          requestId: "r",
          repo: "northwind/web",
          head: "release/prod-2026-11-18",
          at: "main",
          base: "prod",
          ready: false,
        }),
      ),
    ).not.toThrow();
    expect(() =>
      Schema.decodeUnknownSync(RunnerMessageJson)(
        JSON.stringify({
          _tag: "OpenPullRequest",
          taskId: "t",
          requestId: "r",
          repo: "northwind/web",
          head: "release/../prod",
          ready: false,
        }),
      ),
    ).toThrow();
  });
});

describe("saferMode", () => {
  it("turns Allow everything into Accept edits for an untrusted task", () => {
    expect(saferMode("auto", "untrusted")).toBe("edits");
    expect(saferMode("auto", "trusted")).toBe("auto");
    expect(saferMode("auto", undefined)).toBe("auto");
    for (const mode of ["ask", "edits", "plan"] as const) {
      expect(saferMode(mode, "untrusted")).toBe(mode);
    }
  });

  it("round-trips an untrusted run", () => {
    const run = {
      _tag: "RunTask",
      taskId: "t1",
      identifier: "api#12",
      title: "Fix the export",
      brief: "api#12",
      repos: [],
      mode: "edits",
      trust: "untrusted",
    };
    const decoded = Schema.decodeUnknownSync(RoomMessageJson)(
      JSON.stringify(run),
    );
    expect(decoded).toEqual(run);
  });
});
