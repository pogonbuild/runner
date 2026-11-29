import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isLocalRepo, localRepoKey } from "@pogon/protocol";
import { describe, expect, it } from "vite-plus/test";
import {
  browseFolder,
  expandFolder,
  folderErrors,
  initGit,
  fileReadErrors,
  linkFolder,
  listFiles,
  localBranches,
  localKey,
  localName,
  readFolderFile,
  recentFolders,
  throwawayFolder,
  tildePath,
  worktreeFor,
} from "./folders";
import { gitSandbox, runGit, spawnTimeout } from "./test-git";

const git = gitSandbox("pogon-folders-");
const runnerId = "3f2a9c1e-7b4d-4e2a-9f10-2c3d4e5f6a7b";

const link = (path: string, local = false) =>
  runGit(
    linkFolder({
      path,
      local,
      runnerId,
      links: [],
      skip: [join(git.root, "Pogon")],
      home: git.root,
    }),
  );

describe("folder paths", () => {
  it("expands the home folder and refuses relative paths", () => {
    expect(expandFolder("~/projects/api", "/Users/pogi")).toBe(
      "/Users/pogi/projects/api",
    );
    expect(expandFolder("~", "/Users/pogi")).toBe("/Users/pogi");
    expect(expandFolder("/srv/../opt/app/", "/Users/pogi")).toBe("/opt/app");
    expect(expandFolder("projects/api", "/Users/pogi")).toBeNull();
    expect(expandFolder("   ", "/Users/pogi")).toBeNull();
  });

  it("shows paths under home with a tilde", () => {
    expect(tildePath("/Users/pogi/projects/api", "/Users/pogi")).toBe(
      "~/projects/api",
    );
    expect(tildePath("/Users/pogi", "/Users/pogi")).toBe("~");
    expect(tildePath("/opt/app", "/Users/pogi")).toBe("/opt/app");
  });
});

describe("local names", () => {
  it("names a folder after its remote's owner and repo", () => {
    expect(
      localName({
        path: "/Users/pogi/code/api",
        remote: "https://pogi:secret@gitlab.com/sundial/api.git",
      }),
    ).toEqual({
      name: "sundial/api",
      slug: "api",
      remote: "gitlab.com/sundial/api",
    });
    expect(
      localName({
        path: "/Users/pogi/code/api",
        remote: "git@git.sundial.dev:ops/infra/api.git",
      }),
    ).toEqual({
      name: "infra/api",
      slug: "api",
      remote: "git.sundial.dev/ops/infra/api",
    });
  });

  it("falls back to the folder name", () => {
    expect(localName({ path: "/Users/pogi/notes", remote: null })).toEqual({
      name: "notes",
      slug: "notes",
      remote: undefined,
    });
  });

  it("keeps a folder's key and picks a free one for a new folder", () => {
    const taken = localRepoKey(runnerId, "api");
    const links = [{ repo: taken, path: "/Users/pogi/a/api" }];
    expect(localKey(links, runnerId, "api", "/Users/pogi/a/api")).toBe(taken);
    expect(localKey(links, runnerId, "api", "/Users/pogi/b/api")).toBe(
      localRepoKey(runnerId, "api-2"),
    );
  });
});

describe("linking a folder", { timeout: spawnTimeout }, () => {
  it("links a GitHub checkout by its repo, or as a local folder when asked", async () => {
    const dir = git.repo("web", { remote: "git@github.com:sundial/web.git" });
    const github = await link(dir);
    if (!("folder" in github)) throw new Error(github.error);
    expect(github.folder).toMatchObject({
      repo: "sundial/web",
      github: "sundial/web",
      git: true,
      branch: "main",
      path: dir,
    });
    expect(github.links).toEqual([{ repo: "sundial/web", path: dir }]);
    const local = await link(dir, true);
    if (!("folder" in local)) throw new Error(local.error);
    expect(isLocalRepo(local.folder.repo)).toBe(true);
    expect(local.folder.name).toBe("sundial/web");
  });

  it("links a repo with another host's remote as a local folder", async () => {
    const dir = git.repo("billing", {
      remote: "https://pogi:secret@gitlab.com/sundial/billing.git",
    });
    const linked = await link(dir);
    if (!("folder" in linked)) throw new Error(linked.error);
    expect(linked.folder).toMatchObject({
      repo: localRepoKey(runnerId, "billing"),
      name: "sundial/billing",
      remote: "gitlab.com/sundial/billing",
      git: true,
    });
    expect(linked.folder.github).toBeUndefined();
  });

  it("links a repo with no remote and the root of a subfolder", async () => {
    const dir = git.repo("ledger", { files: { "src/app.ts": "export {};\n" } });
    const linked = await link(join(dir, "src"));
    if (!("folder" in linked)) throw new Error(linked.error);
    expect(linked.folder).toMatchObject({
      repo: localRepoKey(runnerId, "ledger"),
      name: "ledger",
      path: dir,
      git: true,
    });
    expect(linked.folder.remote).toBeUndefined();
  });

  it("links a plain folder and finds its favicon", async () => {
    const dir = git.folder("brochure", {
      "public/favicon.svg": '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
      "index.html": "<p>Sundial</p>\n",
    });
    const linked = await link(dir);
    if (!("folder" in linked)) throw new Error(linked.error);
    expect(linked.folder).toMatchObject({
      repo: localRepoKey(runnerId, "brochure"),
      name: "brochure",
      git: false,
    });
    expect(linked.folder.icon).toMatch(/^data:image\/svg\+xml;base64,/);
  });

  it("explains folders it can't link", async () => {
    const file = join(git.folder("loose"), "notes.txt");
    writeFileSync(file, "hi\n");
    const pogon = join(git.root, "Pogon", "tasks");
    mkdirSync(pogon, { recursive: true });
    expect(await link("projects/api")).toEqual({
      error: folderErrors.relative,
    });
    expect(await link(join(git.root, "gone"))).toEqual({
      error: folderErrors.missing("~/gone"),
    });
    expect(await link(file)).toEqual({
      error: folderErrors.file("~/loose/notes.txt"),
    });
    expect(await link(pogon)).toEqual({
      error: folderErrors.pogon("~/Pogon/tasks"),
    });
  });
});

describe("listing folders", { timeout: spawnTimeout }, () => {
  it("lists the folders in a path, marking git repos", async () => {
    const parent = git.folder("browse");
    git.repo("browse/api");
    git.folder("browse/docs");
    git.folder("browse/.cache");
    const listed = await runGit(browseFolder(`${parent}/`, git.root));
    expect(listed.path).toBe(parent);
    expect(listed.folders.map(({ name, git }) => ({ name, git }))).toEqual([
      { name: ".cache", git: false },
      { name: "api", git: true },
      { name: "docs", git: false },
    ]);
    const missing = await runGit(browseFolder("~/nowhere/", git.root));
    expect(missing.folders).toEqual([]);
    expect(missing.error).toBe(folderErrors.missing("~/nowhere"));
  });

  it("lists linked folders first, then real folders from Claude Code's history", async () => {
    const linked = git.repo("recent/linked");
    const used = git.folder("recent/used");
    const sundial = git.repo("recent/sundial");
    const claudeTree = join(
      sundial,
      ".claude",
      "worktrees",
      "new-session-cd6e69",
    );
    git.sh(
      sundial,
      "worktree",
      "add",
      "-q",
      "-b",
      "claude/new-session",
      claudeTree,
    );
    const sibling = join(git.root, "recent", "sundial-review");
    git.sh(sundial, "worktree", "add", "-q", "-b", "review", sibling);
    const codex = git.folder("recent/api/.codex/run-1");
    const hidden = git.folder(".config/tool");
    const scratch = git.folder("scratch/session");
    const task = git.folder("Pogon/tasks/PGN-1/api");
    const alias = join(git.root, "recent", "used-link");
    symlinkSync(used, alias);
    const claudeJson = join(git.root, "claude.json");
    writeFileSync(
      claudeJson,
      JSON.stringify({
        projects: Object.fromEntries(
          [
            used,
            alias,
            sundial,
            claudeTree,
            sibling,
            codex,
            hidden,
            scratch,
            task,
            join(git.root, "recent", "deleted"),
          ].map((path) => [path, {}]),
        ),
      }),
    );
    const folders = await runGit(
      recentFolders({
        links: [{ repo: localRepoKey(runnerId, "linked"), path: linked }],
        claudeJson,
        skip: [join(git.root, "Pogon")],
        home: git.root,
        temps: [join(git.root, "scratch")],
      }),
    );
    const paths = folders.map((folder) => folder.path);
    expect(paths[0]).toBe(linked);
    expect(paths.toSorted()).toEqual([sundial, linked, used].toSorted());
    expect(folders.find((folder) => folder.path === sundial)?.git).toBe(true);
  });

  it("tells throwaway folders from project folders", () => {
    const rules = {
      home: "/Users/pogi",
      skip: ["/Users/pogi/Pogon"],
      temps: ["/private/tmp", "/var/folders"],
    };
    for (const path of [
      "/Users/pogi",
      "/Users/pogi/projects/sundial/.claude/worktrees/check-and-fix-f8d1ae",
      "/Users/pogi/projects/api/.codex/sessions",
      "/Users/pogi/.t3/worktrees/ledger/t3-1a2b",
      "/Users/pogi/.config/tool",
      "/Users/pogi/Pogon/tasks/PGN-7/ledger",
      "/private/tmp/scratch",
      "/var/folders/b6/T/session",
    ]) {
      expect(throwawayFolder(path, rules)).toBe(true);
    }
    expect(throwawayFolder("/Users/pogi/projects/sundial", rules)).toBe(false);
    expect(throwawayFolder("/Volumes/work/ledger", rules)).toBe(false);
  });

  it("hides linked worktrees under a typed path unless you typed your way into one", async () => {
    const parent = git.folder("browse-trees");
    const main = git.repo("browse-trees/ledger");
    const tree = join(parent, "ledger-review");
    git.sh(main, "worktree", "add", "-q", "-b", "review", tree);
    const listed = await runGit(browseFolder(`${parent}/`, git.root, []));
    expect(listed.folders.map((folder) => folder.name)).toEqual(["ledger"]);
    const inside = join(main, ".claude", "worktrees");
    git.sh(
      main,
      "worktree",
      "add",
      "-q",
      "-b",
      "claude/one",
      join(inside, "one"),
    );
    const typed = await runGit(browseFolder(`${inside}/`, git.root, []));
    expect(typed.folders.map((folder) => folder.name)).toEqual(["one"]);
  });

  it("lists a repo's local branches with the current one", async () => {
    const dir = git.repo("branches");
    git.sh(dir, "branch", "feature/invoices");
    expect(await runGit(localBranches(dir))).toEqual({
      branches: expect.arrayContaining(["main", "feature/invoices"]),
      current: "main",
    });
  });
});

describe("folder files", { timeout: spawnTimeout }, () => {
  const scratchGit = join(git.root, "Pogon", ".folder-files");

  it("lists a repo's tracked and new files, skipping what git ignores", async () => {
    const dir = git.repo("files-repo", {
      files: {
        ".gitignore": "dist/\n",
        "src/app.ts": "export {};\n",
        ".claude/skills/release/SKILL.md":
          "---\ndescription: Cut a release\n---\n",
        ".claude/commands/ship.md": "---\ndescription: Ship it\n---\n",
      },
    });
    git.write(dir, { "src/new.ts": "export {};\n", "dist/out.js": "x\n" });
    const listed = await runGit(listFiles(dir, scratchGit, git.root));
    expect(listed.files.toSorted()).toEqual([
      ".claude/commands/ship.md",
      ".claude/skills/release/SKILL.md",
      ".gitignore",
      "README.md",
      "src/app.ts",
      "src/new.ts",
    ]);
    expect(listed.skills).toEqual([
      { name: "release", description: "Cut a release" },
    ]);
    expect(listed.commands).toEqual([{ name: "ship", description: "Ship it" }]);
    expect(listed.truncated).toBe(false);
  });

  it("lists a plain folder with the same ignore rules and no node_modules", async () => {
    const dir = git.folder("files-plain", {
      ".gitignore": "build/\n",
      "notes.md": "# Notes\n",
      "src/app.ts": "export {};\n",
      "build/out.js": "x\n",
      "node_modules/left/index.js": "x\n",
    });
    const listed = await runGit(listFiles(dir, scratchGit, git.root));
    expect(listed.files.toSorted()).toEqual([
      ".gitignore",
      "notes.md",
      "src/app.ts",
    ]);
  });

  it("initializes git in a plain folder without committing", async () => {
    const dir = git.folder("files-init", { "notes.md": "# Notes\n" });
    expect(await runGit(initGit(dir))).toBeNull();
    expect(git.sh(dir, "rev-parse", "--is-inside-work-tree")).toBe("true");
    expect(git.sh(dir, "status", "--porcelain")).toBe("?? notes.md");
  });
});

describe("reading a folder's file", { timeout: spawnTimeout }, () => {
  const scratchGit = join(git.root, "Pogon", ".folder-files");
  const read = (dir: string, path: string, ref?: string) =>
    runGit(readFolderFile({ dir, path, ref, scratchGit }));

  it("reads a plain folder's file but nothing it ignores or can't show", async () => {
    const dir = git.folder("read-plain", {
      ".gitignore": "secrets/\n",
      "notes.md": "# Notes\n",
      "secrets/key.txt": "hidden\n",
      "node_modules/left/index.js": "x\n",
    });
    writeFileSync(
      join(dir, "logo.png"),
      new Uint8Array([137, 80, 78, 71, 0, 1]),
    );
    writeFileSync(join(dir, "big.log"), "a".repeat(600 * 1024));
    symlinkSync(join(git.root, "gitconfig"), join(dir, "outside"));
    expect(await read(dir, "notes.md")).toEqual({
      content: "# Notes\n",
      truncated: false,
    });
    const missing = { problem: "missing" };
    expect(await read(dir, "secrets/key.txt")).toMatchObject(missing);
    expect(await read(dir, "node_modules/left/index.js")).toMatchObject(
      missing,
    );
    expect(await read(dir, "../read-plain/notes.md")).toMatchObject(missing);
    expect(await read(dir, "outside")).toMatchObject(missing);
    expect(await read(dir, "logo.png")).toEqual({
      problem: "binary",
      error: fileReadErrors.binary("logo.png"),
    });
    const big = await read(dir, "big.log");
    expect(big).toMatchObject({ truncated: true });
    expect("content" in big && big.content.length).toBe(512 * 1024);
  });

  it("reads a task's worktree by its branch, else the branch, else the folder", async () => {
    const dir = git.repo("read-repo", {
      files: {
        ".gitignore": "*.local\n",
        "src/totals.ts": "export const total = 1;\n",
      },
    });
    git.write(dir, { "settings.local": "private\n" });
    const tree = join(git.root, "read-repo-task");
    git.sh(dir, "worktree", "add", "-q", "-b", "pogon/pgn-7-totals", tree);
    git.write(tree, { "src/totals.ts": "export const total = 2;\n" });
    git.sh(dir, "branch", "pogon/pgn-8-older");
    git.write(dir, { "src/totals.ts": "export const total = 3;\n" });
    expect(await read(dir, "src/totals.ts", "pogon/pgn-7-totals")).toEqual({
      content: "export const total = 2;\n",
      truncated: false,
    });
    expect(await read(dir, "src/totals.ts", "pogon/pgn-8-older")).toEqual({
      content: "export const total = 1;\n",
      truncated: false,
    });
    expect(await read(dir, "src/totals.ts")).toEqual({
      content: "export const total = 3;\n",
      truncated: false,
    });
    expect(await read(dir, "settings.local")).toMatchObject({
      problem: "missing",
    });
    expect(await read(dir, ".git/config")).toMatchObject({
      problem: "missing",
    });
  });

  it("finds the worktree that has a branch checked out", () => {
    const listed = [
      "worktree /Users/pogi/ledger",
      "HEAD 1111111",
      "branch refs/heads/main",
      "",
      "worktree /Users/pogi/Pogon/tasks/PGN-7/ledger",
      "HEAD 2222222",
      "branch refs/heads/pogon/pgn-7-totals",
    ].join("\n");
    expect(worktreeFor(listed, "pogon/pgn-7-totals")).toBe(
      "/Users/pogi/Pogon/tasks/PGN-7/ledger",
    );
    expect(worktreeFor(listed, "main")).toBe("/Users/pogi/ledger");
    expect(worktreeFor(listed, "gone")).toBeNull();
  });
});
