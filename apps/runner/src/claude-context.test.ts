import { execFileSync } from "node:child_process";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as BunChildProcessSpawner from "@effect/platform-bun/BunChildProcessSpawner";
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import * as BunPath from "@effect/platform-bun/BunPath";
import { Effect, Layer } from "effect";
import { afterAll, describe, expect, it } from "vite-plus/test";
import { claudeFiles, claudeSettingsFile } from "./claude-args";
import {
  contextLinks,
  droppedNote,
  memoryFolder,
  parentFiles,
  parentFolders,
  userContext,
} from "./claude-context";
import { spawnTimeout } from "./test-git";

describe("parentFolders", () => {
  const home = "/Users/northwind";
  const tasks = "/Users/northwind/Pogon/tasks/t1";

  it("lists the folders between the checkout and the home folder", () => {
    expect(parentFolders("/Users/northwind/projects/api", tasks, home)).toEqual(
      ["/Users/northwind/projects"],
    );
    expect(
      parentFolders("/Users/northwind/code/clients/api", tasks, home),
    ).toEqual(["/Users/northwind/code", "/Users/northwind/code/clients"]);
    expect(parentFolders("/Users/northwind/api", tasks, home)).toEqual([]);
  });

  it("stops at folders the task folder already sits in", () => {
    expect(
      parentFolders(
        "/Users/northwind/projects/api",
        "/Users/northwind/projects/Pogon/tasks/t1",
        home,
      ),
    ).toEqual([]);
    expect(parentFolders("/Volumes/Work/code/api", tasks, home)).toEqual([
      "/Volumes",
      "/Volumes/Work",
      "/Volumes/Work/code",
    ]);
  });

  it("checks each folder's instruction files in Claude Code's order", () => {
    expect(parentFiles(["/Users/northwind/projects"])).toEqual([
      "/Users/northwind/projects/CLAUDE.md",
      "/Users/northwind/projects/.claude/CLAUDE.md",
      "/Users/northwind/projects/CLAUDE.local.md",
    ]);
  });
});

describe("contextLinks", () => {
  it("keeps Claude Code's order across the task folder's slots", () => {
    expect(contextLinks(["/p/CLAUDE.md"]).links).toEqual([
      { slot: "CLAUDE.md", target: "/p/CLAUDE.md" },
    ]);
    expect(contextLinks(["/p/CLAUDE.md", "/p/api/CLAUDE.local.md"])).toEqual({
      links: [
        { slot: "CLAUDE.md", target: "/p/CLAUDE.md" },
        { slot: "CLAUDE.local.md", target: "/p/api/CLAUDE.local.md" },
      ],
      dropped: [],
    });
    expect(contextLinks([]).links).toEqual([]);
  });

  it("keeps the three closest files and names the rest", () => {
    const files = ["/a/CLAUDE.md", "/a/b/CLAUDE.md", "/a/b/.claude/CLAUDE.md"];
    const picked = contextLinks([...files, "/a/b/CLAUDE.local.md"]);
    expect(picked.links.map((link) => link.slot)).toEqual([
      "CLAUDE.md",
      ".claude/CLAUDE.md",
      "CLAUDE.local.md",
    ]);
    expect(picked.links[0]?.target).toBe("/a/b/CLAUDE.md");
    expect(picked.dropped).toEqual(["/a/CLAUDE.md"]);
    expect(droppedNote(["/Users/northwind/CLAUDE.md"], "/Users")).toEqual([
      "In a worktree Claude gets up to three of the CLAUDE.md files around your checkout, so it doesn't see ~/northwind/CLAUDE.md.",
    ]);
    expect(droppedNote([], "/Users")).toEqual([]);
  });
});

describe("memoryFolder", { timeout: spawnTimeout }, () => {
  it("names the checkout's folder the way Claude Code does", () => {
    expect(memoryFolder("/c/projects", "/Users/northwind/projects/api")).toBe(
      "/c/projects/-Users-northwind-projects-api/memory",
    );
    expect(
      memoryFolder("/c/projects", `/Users/northwind/${"a".repeat(200)}`),
    ).toBeUndefined();
  });

  it("goes into the settings Claude gets", () => {
    const files = claudeFiles({
      prompt: "Fix the build",
      sessionId: "session-1",
      mcpUrl: "http://127.0.0.1:4000/t1",
      mcpSecret: "run-secret",
      addDirs: [],
      memory: "/c/projects/-Users-northwind-projects-api/memory",
    });
    expect(JSON.parse(files[claudeSettingsFile] ?? "")).toEqual({
      attribution: { commit: "", pr: "" },
      includeCoAuthoredBy: false,
      autoMemoryDirectory: "/c/projects/-Users-northwind-projects-api/memory",
    });
  });
});

const services = BunChildProcessSpawner.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
);

const root = realpathSync(mkdtempSync(join(tmpdir(), "pogon-context-")));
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

function sh(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function setup(name: string) {
  const home = join(root, name);
  const checkout = join(home, "projects", "api");
  mkdirSync(checkout, { recursive: true });
  sh(checkout, "init", "-q");
  writeFileSync(join(checkout, ".gitignore"), "CLAUDE.local.md\n");
  writeFileSync(join(checkout, "README.md"), "# Northwind API\n");
  sh(checkout, "add", "-A");
  sh(checkout, "commit", "-q", "-m", "first");
  const tree = join(home, "Pogon", "tasks", "t1", "api");
  mkdirSync(join(home, "Pogon", "tasks", "t1"), { recursive: true });
  sh(checkout, "worktree", "add", "-q", "-b", "pogon/nw-1", tree);
  return {
    home,
    checkout,
    tree,
    taskFolder: join(home, "Pogon", "tasks", "t1"),
    projects: join(home, ".claude", "projects"),
  };
}

function link(path: string) {
  return lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()
    ? readlinkSync(path)
    : null;
}

function context(paths: ReturnType<typeof setup>, checkout?: string) {
  return Effect.runPromise(
    userContext({
      checkout,
      tree: paths.tree,
      home: paths.home,
      projects: paths.projects,
    }).pipe(Effect.provide(services)),
  );
}

describe("userContext", { timeout: spawnTimeout }, () => {
  it("links the checkout's parent and local files into the task folder", async () => {
    const paths = setup("links");
    const parent = join(paths.home, "projects", "CLAUDE.md");
    const local = join(paths.checkout, "CLAUDE.local.md");
    writeFileSync(parent, "Use pnpm.\n");
    writeFileSync(local, "Use the staging API.\n");
    writeFileSync(join(paths.home, "CLAUDE.md"), "Home.\n");
    const found = await context(paths, paths.checkout);
    expect(found).toEqual({ notes: [] });
    expect(link(join(paths.taskFolder, "CLAUDE.md"))).toBe(parent);
    expect(link(join(paths.taskFolder, "CLAUDE.local.md"))).toBe(local);
    expect(sh(paths.tree, "status", "--porcelain")).toBe("");

    rmSync(parent);
    await context(paths, paths.checkout);
    expect(link(join(paths.taskFolder, "CLAUDE.md"))).toBe(local);
    expect(
      lstatSync(join(paths.taskFolder, "CLAUDE.local.md"), {
        throwIfNoEntry: false,
      }),
    ).toBeUndefined();

    await context(paths, undefined);
    expect(
      lstatSync(join(paths.taskFolder, "CLAUDE.md"), { throwIfNoEntry: false }),
    ).toBeUndefined();
  });

  it("uses all three slots and cleans the extra folder up again", async () => {
    const paths = setup("three");
    const projects = join(paths.home, "projects");
    mkdirSync(join(projects, ".claude"));
    writeFileSync(join(projects, "CLAUDE.md"), "One.\n");
    writeFileSync(join(projects, ".claude", "CLAUDE.md"), "Two.\n");
    writeFileSync(join(projects, "CLAUDE.local.md"), "Three.\n");
    writeFileSync(join(paths.checkout, "CLAUDE.local.md"), "Four.\n");
    const found = await context(paths, paths.checkout);
    expect(found.notes).toEqual([
      "In a worktree Claude gets up to three of the CLAUDE.md files around your checkout, so it doesn't see ~/projects/CLAUDE.md.",
    ]);
    expect(link(join(paths.taskFolder, ".claude", "CLAUDE.md"))).toBe(
      join(projects, "CLAUDE.local.md"),
    );
    rmSync(join(projects, ".claude"), { recursive: true });
    rmSync(join(projects, "CLAUDE.local.md"));
    await context(paths, paths.checkout);
    expect(
      lstatSync(join(paths.taskFolder, ".claude"), { throwIfNoEntry: false }),
    ).toBeUndefined();
  });

  it("never replaces a file it didn't link", async () => {
    const paths = setup("own");
    writeFileSync(join(paths.home, "projects", "CLAUDE.md"), "Use pnpm.\n");
    writeFileSync(join(paths.taskFolder, "CLAUDE.md"), "Mine.\n");
    await context(paths, paths.checkout);
    expect(link(join(paths.taskFolder, "CLAUDE.md"))).toBeNull();
  });

  it("points memory at the checkout only when the worktree isn't one of its own", async () => {
    const paths = setup("memory");
    expect((await context(paths, paths.checkout)).memory).toBeUndefined();
    const clone = join(paths.home, "Pogon", "repos", "northwind", "api");
    sh(paths.home, "clone", "-q", paths.checkout, clone);
    const tree = join(paths.home, "Pogon", "tasks", "t2", "api");
    sh(clone, "worktree", "add", "-q", "-b", "pogon/nw-2", tree);
    const found = await context({ ...paths, tree }, paths.checkout);
    expect(found.memory).toBe(
      join(
        paths.projects,
        paths.checkout.replace(/[^a-zA-Z0-9]/g, "-"),
        "memory",
      ),
    );
  });
});
