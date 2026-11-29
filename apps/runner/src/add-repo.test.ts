import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as BunChildProcessSpawner from "@effect/platform-bun/BunChildProcessSpawner";
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import * as BunPath from "@effect/platform-bun/BunPath";
import type {
  AddRepoReply,
  AddRepoStage,
  RepoTarget,
  RunnerMessage,
  RunTask,
} from "@pogon/protocol";
import { Effect, type FileSystem, Layer, type Path } from "effect";
import type { ChildProcessSpawner } from "effect/process";
import { afterAll, describe, expect, it } from "vite-plus/test";
import {
  addRepoErrors,
  addRepoLine,
  addRepoToolName,
  addsRepos,
  readAddRepo,
} from "./add-repo";
import { allowedTools } from "./claude-args";
import { parseStreamLine } from "./claude-stream";
import { localLayout } from "./layout";
import { mcpTools } from "./mcp";
import {
  addRepoToRun,
  composePrompt,
  followUpPrompt,
  type LiveRun,
  prepareRepo,
  repoChanges,
  scratchLine,
  sessionDirs,
} from "./tasks";
import { spawnTimeout } from "./test-git";

const services = BunChildProcessSpawner.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
);

const root = mkdtempSync(join(tmpdir(), "pogon-add-repo-"));
const config = join(root, "gitconfig");
const outer = {
  global: process.env.GIT_CONFIG_GLOBAL,
  system: process.env.GIT_CONFIG_NOSYSTEM,
};
writeFileSync(
  config,
  "[user]\n\tname = Northwind\n\temail = dev@northwind.test\n[commit]\n\tgpgsign = false\n[init]\n\tdefaultBranch = main\n",
);
process.env.GIT_CONFIG_GLOBAL = config;
process.env.GIT_CONFIG_NOSYSTEM = "1";
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  if (outer.global === undefined) delete process.env.GIT_CONFIG_GLOBAL;
  else process.env.GIT_CONFIG_GLOBAL = outer.global;
  if (outer.system === undefined) delete process.env.GIT_CONFIG_NOSYSTEM;
  else process.env.GIT_CONFIG_NOSYSTEM = outer.system;
}, spawnTimeout);

const publish = "pogon/pgn-12-move-the-webhook-queue";
const taskId = "4d2a7c1e-8b3f-4e6a-9c5d-7f1e2a3b4c5d";

function sh(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function commit(dir: string, file: string, text: string) {
  writeFileSync(join(dir, file), text);
  sh(dir, "add", "-A");
  sh(dir, "commit", "-q", "-m", `Change ${file}`);
  return sh(dir, "rev-parse", "HEAD");
}

function repo(dir: string, clone: string, files: Record<string, string>) {
  const seed = join(dir, "seed");
  mkdirSync(seed, { recursive: true });
  sh(seed, "init", "-q");
  for (const [file, text] of Object.entries(files)) {
    writeFileSync(join(seed, file), text);
  }
  sh(seed, "add", "-A");
  sh(seed, "commit", "-q", "-m", "Start");
  const origin = join(dir, "origin.git");
  sh(dir, "clone", "-q", "--bare", seed, origin);
  mkdirSync(join(clone, ".."), { recursive: true });
  sh(dir, "clone", "-q", origin, clone);
  return { seed, origin, clone };
}

function runEffect<A, E>(
  effect: Effect.Effect<
    A,
    E,
    ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path
  >,
) {
  return Effect.runPromise(effect.pipe(Effect.provide(services)));
}

const unreachable =
  "The Pogon GitHub App can't reach northwind/web, so Pogon can't add it to this task.";

const api: RepoTarget = { repo: "northwind/api", publish };
const web: RepoTarget = { repo: "northwind/web", publish };

function message(overrides: Partial<RunTask> = {}): RunTask {
  return {
    _tag: "RunTask",
    taskId,
    identifier: "PGN-12",
    title: "Move the webhook queue",
    brief: "Move the webhook queue.",
    repos: [api],
    addRepo: true,
    ...overrides,
  };
}

async function setup(name: string) {
  const dir = join(root, name);
  const layout = localLayout(join(dir, "pogon"));
  const apiRepo = repo(
    join(dir, "api"),
    join(layout.clones, "northwind", "api"),
    { "README.md": "api\n" },
  );
  const webRepo = repo(
    join(dir, "web"),
    join(layout.clones, "northwind", "web"),
    { "README.md": "web\n", "CLAUDE.md": "Use pnpm.\n" },
  );
  const first = message();
  const { worktree } = await runEffect(prepareRepo({ layout }, first, api));
  const run: LiveRun = {
    message: first,
    targets: [...first.repos],
    worktrees: [worktree],
  };
  return { layout, run, api: apiRepo, web: webRepo };
}

type Asked = { stage: AddRepoStage; repo: string };

function room(
  answers: Partial<Record<AddRepoStage, Omit<AddRepoReply, "_tag"> | null>>,
) {
  const asked: Asked[] = [];
  const ask = (stage: AddRepoStage, name: string) =>
    Effect.sync(() => {
      asked.push({ stage, repo: name });
      const answer = answers[stage];
      return answer === undefined
        ? ({
            _tag: "AddRepoReply",
            taskId,
            requestId: "r",
            stage,
            target: web,
          } satisfies AddRepoReply)
        : answer === null
          ? null
          : ({ _tag: "AddRepoReply", ...answer } satisfies AddRepoReply);
    });
  return { asked, ask };
}

function outbox() {
  const sent: RunnerMessage[] = [];
  const emit = (value: RunnerMessage) => Effect.sync(() => sent.push(value));
  return { sent, emit };
}

describe("add_repo input", () => {
  const trees = [{ repo: "northwind/api", path: "/tasks/PGN-12/api" }];

  it("takes owner/name or a GitHub link", () => {
    expect(readAddRepo({ repo: " northwind/web " }, trees)).toEqual({
      ok: true,
      repo: "northwind/web",
    });
    expect(
      readAddRepo({ repo: "https://github.com/northwind/web.git" }, trees),
    ).toEqual({ ok: true, repo: "northwind/web" });
  });

  it("refuses names that aren't owner/name", () => {
    for (const value of ["web", "", 42, "northwind/web/tree/main", "a b/c"]) {
      expect(readAddRepo({ repo: value }, trees)).toEqual({
        ok: false,
        message: addRepoErrors.name,
      });
    }
  });

  it("points at the worktree a repo already has", () => {
    expect(readAddRepo({ repo: "Northwind/API" }, trees)).toEqual({
      ok: false,
      message: addRepoErrors.already("northwind/api", "/tasks/PGN-12/api"),
    });
  });

  it("refuses a second repo with the same folder name", () => {
    const read = readAddRepo({ repo: "contoso/api" }, trees);
    expect(read).toMatchObject({ ok: false });
    expect(!read.ok && read.message).toContain("same folder name");
  });
});

describe("add_repo tool", () => {
  it("runs without a permission prompt and stays out of the work log", () => {
    expect(allowedTools).toContain(addRepoToolName);
    const line = JSON.stringify({
      type: "assistant",
      message: {
        content: [
          {
            type: "tool_use",
            name: addRepoToolName,
            input: { repo: "northwind/web" },
          },
        ],
      },
    });
    expect(parseStreamLine(line, [])).toEqual([]);
  });

  it("is only listed for runs whose room can add repos", () => {
    const names = (adds: boolean) => mcpTools(adds).map((tool) => tool.name);
    expect(names(true)).toContain("add_repo");
    expect(names(false)).not.toContain("add_repo");
    expect(names(false)).toContain("handoff");
    expect(addsRepos({ addRepo: true })).toBe(true);
    expect(addsRepos({})).toBe(false);
    expect(addsRepos({ addRepo: true, checkout: true })).toBe(false);
  });
});

describe("add_repo session folders", () => {
  it("makes the task folder a working directory, so later worktrees are in it", () => {
    const others = [{ path: "/tasks/PGN-12/web" }];
    expect(sessionDirs(others, "/tasks/PGN-12", true)).toEqual([
      "/tasks/PGN-12/web",
      "/tasks/PGN-12",
    ]);
    expect(sessionDirs(others, "/tasks/PGN-12", false)).toEqual([
      "/tasks/PGN-12/web",
    ]);
  });
});

describe("add_repo prompt", () => {
  const trees = [
    { repo: "northwind/api", branch: "", path: "/tasks/PGN-12/api" },
  ];

  it("tells Claude to add the repo instead of proposing a task", () => {
    expect(composePrompt(message(), trees)).toContain(addRepoLine);
    expect(addRepoLine).toContain("instead of proposing a new task");
    expect(
      followUpPrompt("Also fix the lambda", trees, undefined, false, {
        identifier: "PGN-12",
        others: [],
        addRepo: true,
      }),
    ).toContain(addRepoLine);
  });

  it("says nothing about it to runs that can't add repos", () => {
    expect(composePrompt(message({ addRepo: undefined }), trees)).not.toContain(
      addRepoToolName,
    );
    expect(composePrompt(message({ checkout: true }), trees)).not.toContain(
      addRepoToolName,
    );
    expect(
      followUpPrompt("Also fix the lambda", trees, undefined, false, {
        identifier: "PGN-12",
        others: [],
      }),
    ).not.toContain(addRepoToolName);
  });

  it("lets a task without a repo add one itself", () => {
    expect(scratchLine("/tasks/PGN-12", true)).toContain(addRepoToolName);
    expect(scratchLine("/tasks/PGN-12")).not.toContain(addRepoToolName);
    const prompt = composePrompt(
      message({ repos: [] }),
      [],
      false,
      false,
      undefined,
      "/tasks/PGN-12",
    );
    expect(prompt).toContain(scratchLine("/tasks/PGN-12", true));
    expect(prompt).not.toContain(addRepoLine);
  });
});

describe("adding a repo to a running task", { timeout: spawnTimeout }, () => {
  it("makes a worktree from the default branch and reports it with the others", async () => {
    const { layout, run, web: webRepo } = await setup("added");
    const latest = commit(webRepo.seed, "README.md", "web again\n");
    sh(webRepo.seed, "remote", "add", "origin", webRepo.origin);
    sh(webRepo.seed, "push", "-q", "origin", "main");
    const { asked, ask } = room({});
    const { sent, emit } = outbox();
    const result = await runEffect(
      addRepoToRun({
        options: { layout },
        run,
        input: { repo: "northwind/web" },
        ask,
        emit,
      }),
    );
    const tree = join(layout.tasks, taskId, "web");
    expect(result.ok).toBe(true);
    expect(result.text).toContain("Added northwind/web to this task.");
    expect(result.text).toContain(`- northwind/web at ${tree}`);
    expect(result.text).toContain(`Pogon names its branch ${publish}`);
    expect(result.text).toContain("hasn't read the repo's CLAUDE.md");
    expect(asked).toEqual([
      { stage: "check", repo: "northwind/web" },
      { stage: "add", repo: "northwind/web" },
    ]);
    expect(run.targets).toEqual([api, web]);
    expect(run.worktrees.map((entry) => entry.path)).toEqual([
      join(layout.tasks, taskId, "api"),
      tree,
    ]);
    expect(sh(tree, "rev-parse", "HEAD")).toBe(latest);
    expect(run.worktrees[1]).toMatchObject({
      repo: "northwind/web",
      branch: "",
      from: "main",
      target: "main",
      publish,
    });
    const notes = sent.flatMap((entry) =>
      entry._tag === "TaskProgress" && entry.text ? [entry.text] : [],
    );
    expect(notes).toContain(
      "Claude added northwind/web to this task and works on it in a new worktree from main.",
    );
    const reported = sent.flatMap((entry) =>
      entry._tag === "TaskProgress" && entry.changes ? [entry.changes] : [],
    );
    expect(reported.at(-1)?.map((change) => change.repo)).toEqual([
      "northwind/api",
      "northwind/web",
    ]);

    commit(tree, "queue.ts", "export {};\n");
    const finished = await runEffect(
      repoChanges(run.worktrees, { subject: "PGN-12: Move the webhook queue" }),
    );
    expect(finished.find((change) => change.repo === "northwind/web")).toEqual(
      expect.objectContaining({ files: 1, added: 1, base: "main" }),
    );
    expect(
      finished.find((change) => change.repo === "northwind/web")?.commit,
    ).toBe(sh(tree, "rev-parse", "HEAD"));
  });

  it("adds nothing when the room refuses the repo", async () => {
    const { layout, run } = await setup("refused");
    const error = unreachable;
    const { asked, ask } = room({
      check: { taskId, requestId: "r", stage: "check", error },
    });
    const { sent, emit } = outbox();
    const result = await runEffect(
      addRepoToRun({
        options: { layout },
        run,
        input: { repo: "northwind/web" },
        ask,
        emit,
      }),
    );
    expect(result).toEqual({ ok: false, text: error });
    expect(asked.map((entry) => entry.stage)).toEqual(["check"]);
    expect(run.worktrees).toHaveLength(1);
    expect(run.targets).toEqual([api]);
    expect(existsSync(join(layout.tasks, taskId, "web"))).toBe(false);
    expect(sent).toEqual([]);
  });

  it("removes the new worktree when the room can't save the repo", async () => {
    const { layout, run, web: webRepo } = await setup("unsaved");
    const { ask } = room({
      add: {
        taskId,
        requestId: "r",
        stage: "add",
        error: "This task isn't running in Pogon.",
      },
    });
    const { sent, emit } = outbox();
    const result = await runEffect(
      addRepoToRun({
        options: { layout },
        run,
        input: { repo: "northwind/web" },
        ask,
        emit,
      }),
    );
    expect(result).toEqual({
      ok: false,
      text: "This task isn't running in Pogon.",
    });
    expect(run.worktrees).toHaveLength(1);
    expect(existsSync(join(layout.tasks, taskId, "web"))).toBe(false);
    expect(sh(webRepo.clone, "worktree", "list")).not.toContain(
      join(layout.tasks, taskId, "web"),
    );
    expect(sent).toEqual([]);
  });

  it("clones a repo that isn't on this Mac into repos/ and adds it", async () => {
    const { layout, run } = await setup("missing");
    const dir = join(root, "missing", "lambda");
    const seed = join(dir, "seed");
    mkdirSync(seed, { recursive: true });
    sh(seed, "init", "-q");
    commit(seed, "handler.ts", "export {};\n");
    const origin = join(dir, "origin.git");
    sh(dir, "clone", "-q", "--bare", seed, origin);
    sh(
      root,
      "config",
      "--global",
      `url.file://${origin}.insteadOf`,
      "https://github.com/northwind/lambda.git",
    );
    const lambda: RepoTarget = { repo: "northwind/lambda", publish };
    const reachable = (stage: AddRepoStage, name: string) =>
      Effect.sync(() => {
        asked.push({ stage, repo: name });
        return {
          _tag: "AddRepoReply",
          taskId,
          requestId: "r",
          stage,
          target: lambda,
        } satisfies AddRepoReply;
      });
    const asked: Asked[] = [];
    let changed = 0;
    const { sent, emit } = outbox();
    const result = await runEffect(
      addRepoToRun({
        options: {
          layout,
          reposChanged: Effect.sync(() => {
            changed += 1;
          }),
        },
        run,
        input: { repo: "northwind/lambda" },
        ask: reachable,
        emit,
      }),
    );
    const clone = join(layout.clones, "northwind", "lambda");
    expect(result.ok).toBe(true);
    expect(asked.map((entry) => entry.stage)).toEqual(["check", "add"]);
    expect(existsSync(join(clone, ".git"))).toBe(true);
    expect(sh(clone, "config", "--get", "remote.origin.url")).toBe(
      "https://github.com/northwind/lambda.git",
    );
    const tree = join(layout.tasks, taskId, "lambda");
    expect(existsSync(join(tree, "handler.ts"))).toBe(true);
    expect(changed).toBe(1);
    const notes = sent.flatMap((entry) =>
      entry._tag === "TaskProgress" && entry.text ? [entry.text] : [],
    );
    expect(notes[0]).toBe(
      `Pogon cloned northwind/lambda into ${clone}, since it wasn't on this machine yet.`,
    );
  });

  it("checks that the GitHub App reaches a repo before cloning it", async () => {
    const { layout, run } = await setup("unreachable-clone");
    const { asked, ask } = room({
      check: {
        taskId,
        requestId: "r",
        stage: "check",
        error: unreachable,
      },
    });
    const { emit } = outbox();
    const result = await runEffect(
      addRepoToRun({
        options: { layout },
        run,
        input: { repo: "northwind/lambda" },
        ask,
        emit,
      }),
    );
    expect(result).toEqual({ ok: false, text: unreachable });
    expect(asked).toEqual([{ stage: "check", repo: "northwind/lambda" }]);
    expect(existsSync(join(layout.clones, "northwind", "lambda"))).toBe(false);
  });

  it("says when the room doesn't answer, and leaves nothing behind", async () => {
    const { layout, run } = await setup("quiet");
    const { ask } = room({ add: null });
    const { emit } = outbox();
    const result = await runEffect(
      addRepoToRun({
        options: { layout },
        run,
        input: { repo: "northwind/web" },
        ask,
        emit,
      }),
    );
    expect(result).toEqual({
      ok: false,
      text: addRepoErrors.timeout("northwind/web"),
    });
    expect(existsSync(join(layout.tasks, taskId, "web"))).toBe(false);
  });

  it("never touches a folder that isn't a worktree", async () => {
    const { layout, run } = await setup("taken");
    const folder = join(layout.tasks, taskId, "web");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "notes.md"), "keep me\n");
    const { asked, ask } = room({});
    const { emit } = outbox();
    const result = await runEffect(
      addRepoToRun({
        options: { layout },
        run,
        input: { repo: "northwind/web" },
        ask,
        emit,
      }),
    );
    expect(result).toEqual({
      ok: false,
      text: addRepoErrors.taken("northwind/web", folder),
    });
    expect(asked.map((entry) => entry.stage)).toEqual(["check"]);
    expect(existsSync(join(folder, "notes.md"))).toBe(true);
  });

  it("refuses runs that can't add repos before asking the room", async () => {
    const { layout, run } = await setup("checkout");
    const { asked, ask } = room({});
    const { emit } = outbox();
    const result = await runEffect(
      addRepoToRun({
        options: { layout },
        run: { ...run, message: message({ checkout: true }) },
        input: { repo: "northwind/web" },
        ask,
        emit,
      }),
    );
    expect(result).toEqual({ ok: false, text: addRepoErrors.unsupported });
    expect(asked).toEqual([]);
  });
});
