import { join } from "node:path";
import { localRepoKey, type RunTask } from "@pogon/protocol";
import { Effect, Option } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { localLayout } from "./layout";
import {
  chooseLocalBase,
  localDuty,
  localErrors,
  plainLine,
  pushesOnItsOwn,
  pushLocal,
} from "./local-tree";
import { gitDuty, plainFolder, prepareRepo, repoLine } from "./tasks";
import { gitSandbox, runGit, spawnTimeout } from "./test-git";

const git = gitSandbox("pogon-local-tree-");
const runnerId = "3f2a9c1e-7b4d-4e2a-9f10-2c3d4e5f6a7b";
const taskId = "9b24ea11-4c55-4e6a-9c5d-7f1e2a3b4c5d";
const publish = "pogon/pgn-7-invoice-totals";

function linked(name: string, dir: string) {
  const repo = localRepoKey(runnerId, name);
  return {
    repo,
    options: {
      layout: localLayout(join(git.root, `pogon-${name}`)),
      checkout: (wanted: string) =>
        Effect.succeed(
          wanted === repo ? Option.some(dir) : Option.none<string>(),
        ),
    },
  };
}

function message(repo: string, extra: Partial<RunTask> = {}): RunTask {
  return {
    _tag: "RunTask",
    taskId,
    identifier: "PGN-7",
    title: "Fix invoice totals",
    brief: "Fix invoice totals",
    repos: [{ repo, publish }],
    ...extra,
  };
}

describe("local base", { timeout: spawnTimeout }, () => {
  it("starts from the folder's current branch or a picked one", async () => {
    const dir = git.repo("base");
    git.sh(dir, "branch", "release");
    expect(
      await runGit(
        chooseLocalBase({ cwd: dir, start: undefined, record: null }),
      ),
    ).toEqual({ ref: "refs/heads/main", from: "main", target: "main" });
    expect(
      await runGit(
        chooseLocalBase({
          cwd: dir,
          start: { kind: "branch", ref: "release" },
          record: null,
        }),
      ),
    ).toEqual({
      ref: "refs/heads/release",
      from: "release",
      target: "release",
    });
    const missing = await runGit(
      chooseLocalBase({
        cwd: dir,
        start: { kind: "branch", ref: "nope" },
        record: null,
      }).pipe(Effect.flip),
    );
    expect(missing.message).toBe(localErrors.noBranch("nope", dir));
  });

  it("explains a repo with no commits", async () => {
    const dir = git.folder("empty");
    git.sh(dir, "init", "-q");
    const failed = await runGit(
      chooseLocalBase({ cwd: dir, start: undefined, record: null }).pipe(
        Effect.flip,
      ),
    );
    expect(failed.message).toBe(localErrors.empty(dir));
  });
});

describe("local worktrees", { timeout: spawnTimeout }, () => {
  it("makes a worktree on the task's branch without touching a remote", async () => {
    const dir = git.repo("ledger", {
      remote: "https://gitlab.invalid/sundial/ledger.git",
    });
    const { repo, options } = linked("ledger", dir);
    const { worktree, notes } = await runGit(
      prepareRepo(options, message(repo), { repo, publish }),
    );
    expect(worktree.path).toBe(join(options.layout.tasks, taskId, "ledger"));
    expect(worktree.branch).toBe(publish);
    expect(worktree.from).toBe("main");
    expect(worktree.local).toEqual({ folder: dir, remote: true });
    expect(git.sh(worktree.path, "symbolic-ref", "--short", "HEAD")).toBe(
      publish,
    );
    expect(git.sh(dir, "symbolic-ref", "--short", "HEAD")).toBe("main");
    expect(notes[0]).toContain("Your folder stays as it is.");
    git.commit(worktree.path, "totals.ts", "export const total = 1;\n");
    const again = await runGit(
      prepareRepo(options, message(repo), { repo, publish }),
    );
    expect(again.worktree.path).toBe(worktree.path);
    expect(again.worktree.branch).toBe(publish);
    expect(git.sh(dir, "rev-parse", publish)).toBe(
      git.sh(worktree.path, "rev-parse", "HEAD"),
    );
  });

  it("tells the agent where the work stays", async () => {
    const dir = git.repo("prompt");
    const { repo, options } = linked("prompt", dir);
    const { worktree } = await runGit(
      prepareRepo(options, message(repo), { repo, publish }),
    );
    expect(repoLine(worktree)).toContain(
      "The folder has no git remote, so your commits stay there.",
    );
    expect(gitDuty([worktree], false)).toBe(localDuty);
  });

  it("runs a plain folder in place and keeps it alone", async () => {
    const dir = git.folder("notes", { "todo.md": "- invoices\n" });
    const { repo, options } = linked("notes", dir);
    expect(await runGit(plainFolder(options, message(repo)))).toBe(dir);
    const mixed = await runGit(
      plainFolder(
        options,
        message(repo, {
          repos: [{ repo }, { repo: "sundial/web" }],
        }),
      ).pipe(Effect.flip),
    );
    expect(mixed.message).toBe(localErrors.mixed);
    expect(plainLine(dir)).toContain("isn't a git repository");
  });
});

describe("pushing a local branch", { timeout: spawnTimeout }, () => {
  it("pushes whatever branch the folder is on, the default branch too", async () => {
    const origin = git.bare("ledger-origin");
    const dir = git.repo("pushed", { remote: origin });
    const main = git.commit(dir, "notes.md", "invoices\n");
    expect(await runGit(pushLocal(dir, undefined))).toEqual({
      branch: "main",
      head: main,
      error: null,
    });
    expect(git.sh(origin, "rev-parse", "main")).toBe(main);
    git.sh(dir, "checkout", "-q", "-b", publish);
    const head = git.commit(dir, "totals.ts", "export const total = 2;\n");
    expect(await runGit(pushLocal(dir, undefined))).toEqual({
      branch: publish,
      head,
      error: null,
    });
    expect(git.sh(origin, "rev-parse", publish)).toBe(head);
  });

  it("says why it can't push", async () => {
    const lonely = git.repo("lonely");
    git.sh(lonely, "checkout", "-q", "-b", publish);
    expect(await runGit(pushLocal(lonely, undefined))).toEqual({
      branch: publish,
      error: localErrors.noRemote,
    });
    git.sh(lonely, "checkout", "-q", "--detach");
    expect(await runGit(pushLocal(lonely, undefined))).toEqual({
      branch: null,
      error: localErrors.detached,
    });
  });
});

describe("folders without commits", { timeout: spawnTimeout }, () => {
  it("runs a repo with no commits yet in place, like a plain folder", async () => {
    const dir = git.folder("unborn");
    git.sh(dir, "init", "-q");
    const { repo, options } = linked("unborn", dir);
    expect(await runGit(plainFolder(options, message(repo)))).toBe(dir);
    expect(plainLine(dir, true)).toContain(
      "a git repository with no commits yet",
    );
  });
});

describe("pushing on its own", () => {
  const tree = {
    branch: publish,
    publish,
    local: { folder: "/Users/pogi/ledger", remote: true },
  };

  it("pushes only the task's own branch from a worktree of a folder with a remote", () => {
    expect(pushesOnItsOwn(tree)).toBe(true);
    expect(pushesOnItsOwn({ ...tree, checkout: {} })).toBe(false);
    expect(
      pushesOnItsOwn({ ...tree, local: { ...tree.local, remote: false } }),
    ).toBe(false);
    expect(pushesOnItsOwn({ ...tree, branch: "main" })).toBe(false);
  });
});
