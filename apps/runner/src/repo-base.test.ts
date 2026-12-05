import { describe, expect, it } from "vite-plus/test";
import {
  ghConfig,
  ghHosts,
  refreshBefore,
  refreshDelay,
  retryEvery,
} from "./github-auth";
import {
  checkoutNote,
  nearest,
  numstatFiles,
  otherBranches,
  readRecord,
  remoteBranch,
} from "./repo-base";
import {
  checkoutMoved,
  checkoutPush,
  publishedBranch,
  readMemory,
} from "./checkout";
import { repoLine } from "./tasks";

const facts = {
  repo: "northwind/api",
  branch: "portal/join-api",
  head: "41f91bcb0c1d",
  defaultBranch: "main",
};

describe("checkoutNote", () => {
  it("says the task starts from the default branch, not the checkout's", () => {
    expect(checkoutNote({ ...facts, branch: "prod" })).toBe(
      "Your checkout of northwind/api is on prod. This task starts from main, the default branch, and its pull request goes into main. To work from prod instead, pick it in the branch picker, or ask in the thread to move the task onto it.",
    );
    expect(checkoutNote({ ...facts, branch: null })).toContain(
      "is on a detached commit, 41f91bcb. This task starts from main",
    );
  });

  it("says nothing when the checkout is on the default branch", () => {
    expect(checkoutNote({ ...facts, branch: "main" })).toBeNull();
  });
});

describe("checkoutPush", () => {
  const input = {
    current: "prod",
    started: "prod",
    upstream: "prod",
    onGitHub: true,
    defaultBranch: "main",
    published: undefined,
    open: false,
  };
  const hint =
    "Ask for a pull request, or use Push and open PR, and Pogon pushes it";

  it("pushes a branch that was on GitHub before under its own name, only when asked", () => {
    const end = checkoutPush(input);
    expect("error" in end && end.error).toBe(
      `Committed on prod in your checkout. ${hint} as prod.`,
    );
    expect(checkoutPush({ ...input, open: true })).toEqual({
      push: { kind: "branch", branch: "prod", track: false, into: null },
    });
    expect(
      checkoutPush({ ...input, published: "pogon/pgn-12-fix-the-login" }),
    ).toEqual({
      push: {
        kind: "pogon",
        branch: "pogon/pgn-12-fix-the-login",
        into: "prod",
      },
    });
    expect(
      checkoutPush({
        ...input,
        current: "hotfix",
        started: "hotfix",
        upstream: "release/2",
        open: true,
      }),
    ).toEqual({
      push: {
        kind: "branch",
        branch: "hotfix",
        track: false,
        into: "release/2",
      },
    });
  });

  it("pushes the default branch without a pull request, and a detached HEAD to a pogon branch", () => {
    const main = {
      ...input,
      current: "main",
      started: "main",
      upstream: "main",
    };
    const end = checkoutPush(main);
    expect("error" in end && end.error).toBe(
      `Committed on main in your checkout. ${hint} as main, without a pull request.`,
    );
    expect(checkoutPush({ ...main, open: true })).toEqual({
      push: { kind: "branch", branch: "main", track: false, into: null },
    });
    expect(checkoutPush({ ...main, published: "pogon/pgn-12-move" })).toEqual({
      push: { kind: "pogon", branch: "pogon/pgn-12-move", into: null },
    });
    const detached = {
      ...input,
      current: null,
      started: null,
      upstream: null,
      onGitHub: false,
    };
    const loose = checkoutPush(detached);
    expect("error" in loose && loose.error).toContain("detached HEAD");
    expect(checkoutPush({ ...detached, open: true })).toEqual({
      push: { kind: "pogon", branch: null, into: null },
    });
  });

  it("pushes a branch that isn't on GitHub under its own name, only when asked", () => {
    const local = {
      ...input,
      current: "claude/security-fixes",
      started: "claude/security-fixes",
      upstream: null,
      onGitHub: false,
    };
    const end = checkoutPush(local);
    expect("error" in end && end.error).toBe(
      `Committed on claude/security-fixes, which isn't on GitHub yet. ${hint} as claude/security-fixes.`,
    );
    expect(checkoutPush({ ...local, open: true })).toEqual({
      push: {
        kind: "branch",
        branch: "claude/security-fixes",
        track: true,
        into: null,
      },
    });
    const tracking = checkoutPush({ ...local, upstream: "main" });
    expect("error" in tracking && tracking.error).toContain(
      "tracks main on GitHub",
    );
    expect(checkoutPush({ ...local, upstream: "main", open: true })).toEqual({
      push: {
        kind: "branch",
        branch: "claude/security-fixes",
        track: false,
        into: null,
      },
    });
    expect(
      checkoutPush({
        ...local,
        current: "fix/login",
        started: "fix/login",
        upstream: "prod",
        open: true,
      }),
    ).toEqual({
      push: { kind: "branch", branch: "fix/login", track: false, into: "prod" },
    });
  });

  it("keeps pushing the task's own published branch, where its pull request goes", () => {
    const own = {
      ...input,
      current: "claude/security-fixes",
      started: "claude/security-fixes",
      upstream: "claude/security-fixes",
      published: "claude/security-fixes",
    };
    expect(checkoutPush(own)).toEqual({
      push: {
        kind: "branch",
        branch: "claude/security-fixes",
        track: false,
        into: null,
      },
    });
    expect(checkoutPush({ ...own, remembered: "prod" })).toEqual({
      push: {
        kind: "branch",
        branch: "claude/security-fixes",
        track: false,
        into: "prod",
      },
    });
  });

  it("treats a branch Claude made during the run as the task's own", () => {
    const made = {
      ...input,
      current: "claude/fix-login",
      upstream: null,
      onGitHub: false,
      made: true,
      startInto: "prod",
    };
    const end = checkoutPush(made);
    expect("error" in end && end.error).toBe(
      `Committed on claude/fix-login, which isn't on GitHub yet. ${hint} as claude/fix-login with a pull request into prod.`,
    );
    expect(checkoutPush({ ...made, open: true })).toEqual({
      push: {
        kind: "branch",
        branch: "claude/fix-login",
        track: true,
        into: "prod",
      },
    });
    expect(checkoutPush({ ...made, published: "claude/fix-login" })).toEqual({
      push: {
        kind: "branch",
        branch: "claude/fix-login",
        track: true,
        into: null,
      },
    });
  });

  it("refuses a checkout that moved to another existing branch during the run", () => {
    for (const open of [false, true]) {
      const moved = checkoutPush({ ...input, current: "develop", open });
      expect("error" in moved && moved.error).toBe(
        "Your checkout moved from prod to develop during the run, so Pogon didn't push.",
      );
    }
  });
});

describe("checkoutMoved", () => {
  const input = {
    repo: "northwind/api",
    current: "portal/join-api",
    worked: "portal/join-api",
    defaultBranch: "main",
  };

  it("publishes only the branch the task worked on", () => {
    expect(checkoutMoved(input)).toBeNull();
    expect(checkoutMoved({ ...input, current: "main", worked: "main" })).toBe(
      null,
    );
    expect(
      checkoutMoved({ ...input, current: "main", worked: "pogon/pgn-12-move" }),
    ).toBeNull();
    expect(checkoutMoved({ ...input, current: null, worked: "HEAD" })).toBe(
      null,
    );
    expect(checkoutMoved({ ...input, current: "spike" })).toBe(
      "Your checkout of northwind/api is on spike now, not portal/join-api where this task worked, so Pogon didn't push. Switch it back, then push again.",
    );
    expect(
      checkoutMoved({
        ...input,
        current: "spike",
        worked: "pogon/pgn-12-move",
      }),
    ).toContain("not main where this task worked");
  });

  it("goes by where the last run left the work when the runner remembers it", () => {
    const memory = { branch: "prod", own: false };
    expect(
      checkoutMoved({ ...input, current: "prod", worked: undefined, memory }),
    ).toBeNull();
    expect(
      checkoutMoved({
        ...input,
        current: "develop",
        worked: "pogon/pgn-12-fix",
        memory,
      }),
    ).toBe(
      "Your checkout of northwind/api is on develop now, not prod where this task worked, so Pogon didn't push. Switch it back, then push again.",
    );
  });
});

describe("publishedBranch", () => {
  const target = { repo: "northwind/api" };

  it("takes the task's branch from its history, or from what the runner pushed itself", () => {
    const pogon = { ...target, branch: "pogon/pgn-12-fix" };
    for (const current of ["main", "prod", null]) {
      expect(
        publishedBranch({
          target: pogon,
          current,
          trusted: false,
          onGitHub: true,
        }),
      ).toBe("pogon/pgn-12-fix");
    }
    const own = { ...target, branch: "claude/security-fixes" };
    const facts = {
      target: own,
      current: "claude/security-fixes",
      onGitHub: true,
    };
    expect(publishedBranch({ ...facts, trusted: true })).toBe(
      "claude/security-fixes",
    );
    expect(publishedBranch({ ...facts, trusted: false })).toBeUndefined();
    expect(
      publishedBranch({
        ...facts,
        trusted: false,
        memory: { branch: "claude/security-fixes", own: true },
      }),
    ).toBe("claude/security-fixes");
    expect(
      publishedBranch({
        target: { ...target, branch: "prod" },
        current: "prod",
        trusted: false,
        onGitHub: true,
        memory: { branch: "prod", own: false, base: "prod" },
      }),
    ).toBeUndefined();
  });
});

describe("checkout memory", () => {
  it("reads what the last run left and ignores junk", () => {
    expect(
      readMemory(
        '{"northwind/api":{"branch":"prod","own":false,"base":"prod"},"northwind/web":{"branch":null,"own":true},"x":{"branch":"a..b"},"y":3}',
      ),
    ).toEqual({
      "northwind/api": { branch: "prod", own: false, base: "prod" },
      "northwind/web": { branch: null, own: true },
    });
    expect(readMemory("nope")).toEqual({});
  });
});

describe("branch helpers", () => {
  it("reads origin branches and skips the task's own", () => {
    expect(remoteBranch("origin/portal/join-api")).toBe("portal/join-api");
    expect(remoteBranch("origin/HEAD")).toBeNull();
    expect(remoteBranch("upstream/main")).toBeNull();
    expect(
      otherBranches(
        [
          "origin",
          "origin/HEAD",
          "origin/portal/join-api",
          "origin/pogon/pgn-7-x",
          "origin/pogon/pgn-7-x-sync-02dd7834d8f3",
        ],
        ["pogon/pgn-7-x"],
      ),
    ).toEqual(["portal/join-api"]);
    expect(
      nearest([
        { branch: "main", distance: 40 },
        { branch: "portal/join-api", distance: 1 },
      ])?.branch,
    ).toBe("portal/join-api");
    expect(nearest([])).toBeNull();
  });

  it("turns numstat into per-run edits", () => {
    expect(
      numstatFiles(
        "6\t6\tapps/portal-api/src/join/types.ts\n-\t-\tlogo.png\n",
        "northwind/api",
      ),
    ).toEqual([
      {
        path: "apps/portal-api/src/join/types.ts",
        repo: "northwind/api",
        added: 6,
        removed: 6,
      },
      { path: "logo.png", repo: "northwind/api", added: 0, removed: 0 },
    ]);
  });

  it("reads a saved base back and ignores junk", () => {
    expect(
      readRecord(
        '{"ref":"origin/portal/join-api","from":"portal/join-api","target":"portal/join-api","anchor":"41f9"}',
      ),
    ).toEqual({
      ref: "origin/portal/join-api",
      from: "portal/join-api",
      target: "portal/join-api",
      anchor: "41f9",
    });
    expect(readRecord("nope")).toBeNull();
    expect(readRecord('{"ref":1}')).toBeNull();
  });
});

describe("gh config", () => {
  it("writes an already migrated hosts file so gh never calls the API to migrate", () => {
    expect(ghConfig).toBe('version: "1"\n');
    const hosts = ghHosts("ghs_abc");
    expect(hosts).toContain("    oauth_token: ghs_abc\n");
    expect(hosts).toContain("    user: x-access-token\n");
    expect(hosts).toContain("            oauth_token: ghs_abc\n");
  });

  it("refreshes ten minutes before expiry and retries every minute", () => {
    const now = 1_000_000;
    expect(refreshDelay(now + 60 * 60_000, now)).toBe(
      60 * 60_000 - refreshBefore,
    );
    expect(refreshDelay(now + 5 * 60_000, now)).toBe(retryEvery);
    expect(refreshDelay(0, now)).toBe(retryEvery);
  });
});

describe("repoLine", () => {
  const tree = { repo: "northwind/api", branch: "pogon/x", path: "/w/api" };

  it("tells Claude where each worktree starts and where its work goes", () => {
    expect(repoLine(tree)).toBe("- northwind/api at /w/api");
    expect(
      repoLine({ ...tree, from: "portal/join-api", target: "portal/join-api" }),
    ).toBe(
      "- northwind/api at /w/api, on the branch pogon/x from portal/join-api. Its pull request will target portal/join-api.",
    );
    expect(
      repoLine({ ...tree, branch: "", from: "main", target: "main" }),
    ).toBe(
      "- northwind/api at /w/api, a detached HEAD at main. Commit there; you don't need a branch, Pogon makes one named after the pull request when it publishes. Its pull request will target main.",
    );
    expect(
      repoLine({
        ...tree,
        branch: "portal/join-api",
        stage: "pogon/x",
        pull: 302,
      }),
    ).toContain("on pull request #302's branch portal/join-api. Commit there.");
  });
});
