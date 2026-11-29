import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as BunChildProcessSpawner from "@effect/platform-bun/BunChildProcessSpawner";
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import * as BunPath from "@effect/platform-bun/BunPath";
import { Effect, Layer } from "effect";
import { afterAll, describe, expect, it } from "vite-plus/test";
import {
  type Copier,
  dependencyPaths,
  linkTree,
  seedDependencies,
  seedFolders,
  sharedPaths,
} from "./dependencies";

const services = BunChildProcessSpawner.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
);

const root = mkdtempSync(join(tmpdir(), "pogon-deps-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function sh(cwd: string, ...args: string[]) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Northwind",
      GIT_AUTHOR_EMAIL: "dev@northwind.test",
      GIT_COMMITTER_NAME: "Northwind",
      GIT_COMMITTER_EMAIL: "dev@northwind.test",
    },
  }).trim();
}

describe("sharedPaths", () => {
  it("keeps dependency folders and env files", () => {
    expect(
      sharedPaths(
        "node_modules/\0packages/web/node_modules/\0.env\0.env.local\0dist/\0.claude/worktrees/\0",
      ),
    ).toEqual([
      "node_modules",
      "packages/web/node_modules",
      ".env",
      ".env.local",
    ]);
  });
});

describe("seedDependencies", () => {
  it("copies ignored dependencies and env files into a new worktree", async () => {
    const checkout = join(root, "checkout");
    mkdirSync(join(checkout, "packages", "web"), { recursive: true });
    sh(checkout, "init", "-q", "-b", "main");
    writeFileSync(join(checkout, ".gitignore"), "node_modules\n.env*\ndist\n");
    writeFileSync(join(checkout, "packages", "web", "package.json"), "{}\n");
    sh(checkout, "add", "-A");
    sh(checkout, "commit", "-q", "-m", "first");
    mkdirSync(join(checkout, "node_modules", "left-pad"), { recursive: true });
    writeFileSync(
      join(checkout, "node_modules", "left-pad", "index.js"),
      "module.exports = 1;\n",
    );
    mkdirSync(join(checkout, "packages", "web", "node_modules"));
    mkdirSync(join(checkout, "dist"));
    writeFileSync(join(checkout, ".env"), "API_URL=http://localhost\n");
    const tree = join(root, "tree");
    sh(checkout, "worktree", "add", "-q", "-b", "pogon/nw-1", tree, "main");

    const seeded = await Effect.runPromise(
      seedDependencies(checkout, tree).pipe(Effect.provide(services)),
    );

    expect(seeded.toSorted()).toEqual([
      ".env",
      "node_modules",
      "packages/web/node_modules",
    ]);
    expect(
      readFileSync(join(tree, "node_modules", "left-pad", "index.js"), "utf8"),
    ).toBe("module.exports = 1;\n");
    expect(existsSync(join(tree, "dist"))).toBe(false);
    expect(sh(tree, "status", "--porcelain")).toBe("");
  });
});

describe("dependencyPaths", () => {
  it("keeps only dependency folders, never env files", () => {
    expect(
      dependencyPaths(
        "node_modules/\0packages/web/node_modules/\0.env\0.env.local\0.venv/\0dist/\0",
      ),
    ).toEqual(["node_modules", "packages/web/node_modules"]);
  });
});

describe("linkTree", () => {
  it("hardlinks files that are already shared and copies the rest", async () => {
    const store = join(root, "store");
    const from = join(root, "linked", "node_modules");
    mkdirSync(store, { recursive: true });
    mkdirSync(join(from, ".pnpm", "react@19", "node_modules", "react"), {
      recursive: true,
    });
    mkdirSync(join(from, ".bin"), { recursive: true });
    writeFileSync(join(store, "react.js"), "module.exports = 19;\n");
    linkSync(
      join(store, "react.js"),
      join(from, ".pnpm", "react@19", "node_modules", "react", "index.js"),
    );
    writeFileSync(join(from, ".modules.yaml"), "layoutVersion: 5\n");
    writeFileSync(join(from, ".bin", "tsc"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(from, ".bin", "tsc"), 0o755);
    utimesSync(join(from, ".modules.yaml"), 1_700_000_000, 1_700_000_000);
    symlinkSync(".pnpm/react@19/node_modules/react", join(from, "react"));
    const to = join(root, "linked-tree", "node_modules");
    mkdirSync(join(to, ".."), { recursive: true });

    await linkTree(from, to);

    const shared = join("react", "index.js");
    expect(statSync(join(to, shared)).ino).toBe(
      statSync(join(store, "react.js")).ino,
    );
    expect(statSync(join(to, ".modules.yaml")).ino).not.toBe(
      statSync(join(from, ".modules.yaml")).ino,
    );
    expect(readFileSync(join(to, ".modules.yaml"), "utf8")).toBe(
      "layoutVersion: 5\n",
    );
    expect(statSync(join(to, ".modules.yaml")).mtimeMs).toBe(1_700_000_000_000);
    expect(statSync(join(to, ".bin", "tsc")).mode & 0o777).toBe(0o755);
    expect(lstatSync(join(to, "react")).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(to, "react"))).toBe(
      ".pnpm/react@19/node_modules/react",
    );
    writeFileSync(join(to, ".modules.yaml"), "changed\n");
    expect(readFileSync(join(from, ".modules.yaml"), "utf8")).toBe(
      "layoutVersion: 5\n",
    );
  });
});

describe("seedFolders", () => {
  function folders(name: string) {
    const clone = join(root, `${name}-clone`);
    const tree = join(root, `${name}-tree`);
    for (const entry of ["node_modules", "packages/web/node_modules"]) {
      mkdirSync(join(clone, entry, "left-pad"), { recursive: true });
      writeFileSync(join(clone, entry, "left-pad", "index.js"), `${entry}\n`);
    }
    mkdirSync(join(tree, "packages", "web"), { recursive: true });
    return { clone, tree };
  }

  it("tries reflink first and keeps the copier that worked", async () => {
    const { clone, tree } = folders("chain");
    const tried: string[] = [];
    const reflink: Copier = {
      name: "reflink",
      copy: (_from, to) =>
        Effect.sync(() => {
          tried.push("reflink");
          mkdirSync(join(to, "partial"), { recursive: true });
          return false;
        }),
    };
    const hardlink: Copier = {
      name: "hardlink",
      copy: (from, to) =>
        Effect.promise(() => linkTree(from, to).then(() => true)).pipe(
          Effect.tap(() => Effect.sync(() => tried.push("hardlink"))),
        ),
    };

    const result = await Effect.runPromise(
      seedFolders(
        clone,
        tree,
        [
          "node_modules",
          "packages/web/node_modules",
          "packages/api/node_modules",
        ],
        [reflink, hardlink],
      ).pipe(Effect.provide(services)),
    );

    expect(result).toEqual({
      seeded: ["node_modules", "packages/web/node_modules"],
      copier: "hardlink",
    });
    expect(tried).toEqual(["reflink", "hardlink", "hardlink"]);
    expect(existsSync(join(tree, "node_modules", "partial"))).toBe(false);
    expect(
      readFileSync(
        join(tree, "packages", "web", "node_modules", "left-pad", "index.js"),
        "utf8",
      ),
    ).toBe("packages/web/node_modules\n");
  });

  it("copies for real with the machine's copiers", async () => {
    const { clone, tree } = folders("machine");
    mkdirSync(join(tree, "node_modules"), { recursive: true });

    const result = await Effect.runPromise(
      seedFolders(clone, tree, [
        "node_modules",
        "packages/web/node_modules",
      ]).pipe(Effect.provide(services)),
    );

    expect(result.seeded).toEqual(["packages/web/node_modules"]);
    expect(existsSync(join(tree, "node_modules", "left-pad"))).toBe(false);
    expect(
      existsSync(
        join(tree, "packages", "web", "node_modules", "left-pad", "index.js"),
      ),
    ).toBe(true);
  });
});
