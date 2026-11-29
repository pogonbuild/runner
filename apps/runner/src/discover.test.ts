import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import * as BunPath from "@effect/platform-bun/BunPath";
import { Effect, type FileSystem, Layer, Option, type Path } from "effect";
import { afterAll, describe, expect, it } from "vite-plus/test";
import {
  claudeJsonPath,
  discoverRepos,
  discoveryFile,
  type Found,
  historyCheckouts,
  homeScanEvery,
  homeSkips,
  makeDiscovery,
  mergeRepos,
  originUrl,
  preferCheckout,
  projectFolders,
  rankFound,
  scanFolders,
  scanRoots,
} from "./discover";
import { launchAgentPlist, servicePaths, systemdService } from "./service";

const services = Layer.mergeAll(BunFileSystem.layer, BunPath.layer);
const root = mkdtempSync(join(tmpdir(), "pogon-discover-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const secret = "sk-ant-oat01-never-leaves-the-parser";

function checkout(path: string, origin: string, usedAt: number) {
  mkdirSync(join(path, ".git"), { recursive: true });
  writeFileSync(
    join(path, ".git", "config"),
    `[core]\n\tbare = false\n[remote "origin"]\n\turl = ${origin}\n`,
  );
  const index = join(path, ".git", "index");
  writeFileSync(index, "");
  const at = new Date(usedAt);
  utimesSync(index, at, at);
}

function claudeJson(file: string, folders: ReadonlyArray<string>) {
  writeFileSync(
    file,
    JSON.stringify({
      numStartups: 42,
      primaryApiKey: secret,
      oauthAccount: { emailAddress: "dev@northwind.test", accessToken: secret },
      projects: Object.fromEntries(
        folders.map((folder) => [
          folder,
          { history: [{ display: `use ${secret}` }], mcpServers: {} },
        ]),
      ),
    }),
  );
}

function run<A, E>(
  effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
) {
  return Effect.runPromise(effect.pipe(Effect.provide(services)));
}

function homeFor(name: string) {
  const home = join(root, name);
  mkdirSync(home, { recursive: true });
  return home;
}

describe("originUrl", () => {
  it("reads the origin url from a git config", () => {
    const config = `[core]
\trepositoryformatversion = 0
[remote "upstream"]
\turl = git@github.com:someone/fork.git
[remote "origin"]
\turl = git@github.com:northwind/api.git
\tfetch = +refs/heads/*:refs/remotes/origin/*
[branch "main"]
\tremote = origin`;
    expect(originUrl(config)).toEqual(
      Option.some("git@github.com:northwind/api.git"),
    );
  });

  it("returns none without an origin", () => {
    expect(Option.isNone(originUrl("[core]\n\tbare = false\n"))).toBe(true);
  });
});

describe("Claude Code's project history", () => {
  it("keeps only the folder paths and nothing else from ~/.claude.json", () => {
    const file = join(homeFor("parse"), ".claude.json");
    claudeJson(file, ["/Users/dev/clients/acme", "relative/path"]);
    const folders = projectFolders(readFileSync(file, "utf8"));
    expect(folders).toEqual(["/Users/dev/clients/acme"]);
    expect(JSON.stringify(folders)).not.toContain(secret);
    expect(projectFolders("{ not json")).toEqual([]);
    expect(projectFolders(JSON.stringify({ projects: ["/a"] }))).toEqual([]);
    expect(projectFolders(JSON.stringify({ oauthAccount: secret }))).toEqual(
      [],
    );
  });

  it("follows CLAUDE_CONFIG_DIR like the rest of the runner", () => {
    expect(claudeJsonPath({}, "/Users/dev")).toBe("/Users/dev/.claude.json");
    expect(
      claudeJsonPath({ CLAUDE_CONFIG_DIR: "/opt/claude" }, "/Users/dev"),
    ).toBe("/opt/claude/.claude.json");
  });

  it("finds the checkout of every folder Claude Code ran in, at any path", async () => {
    const home = homeFor("history");
    const billing = join(home, "clients", "acme", "2026", "q4", "billing-api");
    checkout(billing, "git@github.com:acme/billing-api.git", 1_000);
    mkdirSync(join(billing, "packages", "core"), { recursive: true });
    mkdirSync(join(billing, ".claude", "worktrees", "ivy"), {
      recursive: true,
    });
    writeFileSync(
      join(billing, ".claude", "worktrees", "ivy", ".git"),
      `gitdir: ${join(billing, ".git", "worktrees", "ivy")}\n`,
    );
    const outside = join(root, "volumes", "work", "web");
    checkout(outside, "https://github.com/northwind/web.git", 2_000);
    const gitlab = join(home, "gitlab-only");
    checkout(gitlab, "https://gitlab.com/northwind/plain.git", 3_000);
    const file = join(home, ".claude.json");
    claudeJson(file, [
      join(billing, "packages", "core"),
      join(billing, ".claude", "worktrees", "ivy"),
      outside,
      gitlab,
      join(home, "gone"),
    ]);
    const history = await run(historyCheckouts(file));
    expect(history.found).toEqual([
      { repo: "acme/billing-api", path: billing, usedAt: 1_000 },
      { repo: "northwind/web", path: outside, usedAt: 2_000 },
    ]);
    expect(JSON.stringify(history)).not.toContain(secret);
  });

  it("leaves Claude Code folders in skipped places alone", async () => {
    const home = homeFor("history-skip");
    const desk = join(home, "Desktop", "scratch");
    checkout(desk, "git@github.com:northwind/scratch.git", 1_000);
    const code = join(home, "code", "api");
    checkout(code, "git@github.com:northwind/api.git", 2_000);
    const file = join(home, ".claude.json");
    claudeJson(file, [desk, code]);
    const history = await run(
      historyCheckouts(file, {
        skip: homeSkips(home, join(home, "Pogon"), "darwin"),
      }),
    );
    expect(history.found.map((entry) => entry.repo)).toEqual(["northwind/api"]);
    expect(history.denied).toEqual([]);
  });
});

describe("scanning the home folder", () => {
  it("never opens the folders macOS asks permission for", () => {
    const home = "/Users/dev";
    expect(homeSkips(home, "/Users/dev/Pogon", "darwin")).toEqual(
      expect.arrayContaining([
        "/Users/dev/Desktop",
        "/Users/dev/Documents",
        "/Users/dev/Downloads",
      ]),
    );
    expect(homeSkips(home, "/Users/dev/Pogon", "linux")).not.toContain(
      "/Users/dev/Documents",
    );
  });

  it("finds repos wherever they live, and skips what isn't code", async () => {
    const home = homeFor("scan");
    const deep = join(home, "a", "b", "c", "d", "notes");
    checkout(deep, "git@github.com:northwind/notes.git", 1_000);
    checkout(
      join(home, "a", "b", "c", "d", "e", "f", "too-deep"),
      "git@github.com:northwind/too-deep.git",
      1_000,
    );
    checkout(
      join(home, "Library", "Caches", "repo"),
      "git@github.com:northwind/cache.git",
      1_000,
    );
    checkout(
      join(home, ".config", "nvim"),
      "git@github.com:northwind/dotfiles.git",
      1_000,
    );
    checkout(
      join(home, "web", "node_modules", "dep"),
      "git@github.com:northwind/dep.git",
      1_000,
    );
    checkout(
      join(home, "Pogon", "repos", "northwind", "api"),
      "git@github.com:northwind/api.git",
      1_000,
    );
    checkout(
      join(home, "Pogon", "tasks", "PGN-1", "api"),
      "git@github.com:northwind/api.git",
      1_000,
    );
    checkout(
      join(home, "Sites", "shop"),
      "git@github.com:northwind/shop.git",
      1,
    );
    const result = await run(
      scanFolders([{ path: home, depth: 6 }], {
        skip: homeSkips(home, join(home, "Pogon")),
      }),
    );
    expect(result.found.map((entry) => entry.repo).sort()).toEqual([
      "northwind/notes",
      "northwind/shop",
    ]);
    expect(result.denied).toEqual([]);
  });

  it("passes over a folder macOS won't let it read, quietly", async () => {
    const home = homeFor("denied");
    checkout(
      join(home, "Documents", "GitHub", "secret-plans"),
      "git@github.com:northwind/plans.git",
      1_000,
    );
    checkout(join(home, "code", "api"), "git@github.com:northwind/api.git", 1);
    chmodSync(join(home, "Documents"), 0o000);
    try {
      const result = await run(
        scanFolders([{ path: home, depth: 6 }], { skip: [] }),
      );
      expect(result.found.map((entry) => entry.repo)).toEqual([
        "northwind/api",
      ]);
      expect(result.denied).toEqual([join(home, "Documents")]);
      const again = await run(
        scanFolders([{ path: home, depth: 6 }], { denied: result.denied }),
      );
      expect(again.denied).toEqual([]);
    } finally {
      chmodSync(join(home, "Documents"), 0o755);
    }
  });
});

describe("ranking checkouts", () => {
  const entry = (repo: string, path: string, usedAt: number): Found => ({
    repo,
    path,
    usedAt,
  });

  it("prefers explicit roots, then Claude Code's history, then the named folder, then the newest", () => {
    const rooted = [entry("sundial/platform", "/Volumes/x/platform", 1)];
    const history = [
      entry("sundial/platform", "/p/platform-earn", 2),
      entry("northwind/api", "/p/api-copy", 3),
    ];
    const home = [
      entry("sundial/platform", "/p/platform", 9),
      entry("northwind/api", "/p/api", 1),
      entry("northwind/web", "/p/web-old", 1),
      entry("northwind/web", "/p/web-new", 5),
      entry("northwind/docs", "/p/x/docs", 1),
      entry("northwind/docs", "/p/docs-fork", 9),
    ];
    expect(rankFound([rooted, history, home])).toEqual([
      { repo: "northwind/web", path: "/p/web-new" },
      { repo: "northwind/api", path: "/p/api-copy" },
      { repo: "sundial/platform", path: "/Volumes/x/platform" },
      { repo: "northwind/docs", path: "/p/x/docs" },
    ]);
    expect(rankFound([[], history, home])[2]).toEqual({
      repo: "sundial/platform",
      path: "/p/platform-earn",
    });
  });

  it("prefers the folder named like the repo over a fresher sibling copy", () => {
    const named = entry("sundial/platform", "/p/platform", 1);
    const copy = entry("sundial/platform", "/p/platform-earn", 9);
    expect(preferCheckout(named, copy)).toBe(named);
    expect(preferCheckout(copy, named)).toBe(named);
  });

  it("only scans explicit roots it is given", async () => {
    const home = homeFor("roots");
    checkout(join(home, "x", "api"), "git@github.com:northwind/api.git", 1);
    expect(scanRoots(undefined)).toEqual([]);
    expect(await run(discoverRepos(scanRoots([join(home, "x")])))).toEqual([
      { repo: "northwind/api", path: join(home, "x", "api") },
    ]);
  });
});

describe("the discovery cache", () => {
  it("answers from the cache at start, refreshes in the background and keeps nothing from Claude's config", async () => {
    const home = homeFor("cache");
    const cacheFile = discoveryFile(
      join(home, ".config", "pogon", "config.json"),
    );
    const file = join(home, ".claude.json");
    const used = join(home, "work", "clients", "billing");
    checkout(used, "git@github.com:acme/billing.git", 5_000);
    claudeJson(file, [used]);
    checkout(
      join(home, "projects", "api"),
      "git@github.com:northwind/api.git",
      1,
    );
    const input = {
      home,
      claudeJson: file,
      cacheFile,
      skip: homeSkips(home, join(home, "Pogon")),
      roots: Effect.succeed(undefined),
    };
    const first = await run(makeDiscovery(input));
    expect(await run(first.scannedAt)).toBe(0);
    expect(await run(first.due)).toBe(true);
    expect(await run(first.quick)).toEqual([
      { repo: "acme/billing", path: used },
    ]);
    expect(await run(first.full)).toEqual([
      { repo: "acme/billing", path: used },
      { repo: "northwind/api", path: join(home, "projects", "api") },
    ]);
    expect(await run(first.due)).toBe(false);
    expect(statSync(cacheFile).mode & 0o777).toBe(0o600);
    const stored = readFileSync(cacheFile, "utf8");
    expect(stored).not.toContain(secret);
    expect(stored).not.toContain("dev@northwind.test");

    checkout(
      join(home, "odd", "place", "shop"),
      "git@github.com:northwind/shop.git",
      2,
    );
    const second = await run(makeDiscovery(input));
    expect(await run(second.ranked)).toEqual([
      { repo: "acme/billing", path: used },
      { repo: "northwind/api", path: join(home, "projects", "api") },
    ]);
    expect((await run(second.quick)).map((entry) => entry.repo)).toEqual([
      "acme/billing",
      "northwind/api",
    ]);
    expect((await run(second.full)).map((entry) => entry.repo)).toEqual([
      "acme/billing",
      "northwind/shop",
      "northwind/api",
    ]);

    const parsed = JSON.parse(readFileSync(cacheFile, "utf8")) as {
      scannedAt: number;
    };
    writeFileSync(
      cacheFile,
      JSON.stringify({ ...parsed, scannedAt: Date.now() - homeScanEvery - 1 }),
    );
    expect(await run((await run(makeDiscovery(input))).due)).toBe(true);
    writeFileSync(cacheFile, "{ broken");
    expect(await run((await run(makeDiscovery(input))).scannedAt)).toBe(0);
  });

  it("scans a folder reached through a link only once", async () => {
    const home = homeFor("links");
    checkout(join(home, "code", "api"), "git@github.com:northwind/api.git", 1);
    symlinkSync(join(home, "code"), join(home, "src"));
    const result = await run(
      scanFolders([
        { path: join(home, "code"), depth: 3 },
        { path: join(home, "src"), depth: 3 },
      ]),
    );
    expect(result.found).toHaveLength(1);
    expect(result.folders).toBe(2);
  });
});

describe("mergeRepos", () => {
  it("prefers explicitly linked paths over found ones", () => {
    const merged = mergeRepos(
      [{ repo: "northwind/api", path: "/work/api" }],
      [
        { repo: "Northwind/API", path: "/projects/api" },
        { repo: "northwind/web", path: "/projects/web" },
      ],
    );
    expect(merged).toEqual([
      { repo: "northwind/api", path: "/work/api", source: "linked" },
      { repo: "northwind/web", path: "/projects/web", source: "found" },
    ]);
  });
});

describe("launchAgentPlist", () => {
  it("restarts on crashes only and escapes values", () => {
    const plist = launchAgentPlist({
      program: ["/usr/local/bin/pogon", "start", "--service"],
      environment: { PATH: "/usr/bin:/bin", POGON_SERVER: "https://a&b.dev" },
      logFile: "/Users/dev/Library/Logs/pogon.log",
    });
    expect(plist).toContain("<string>build.pogon.runner</string>");
    expect(plist).toContain("<string>--service</string>");
    expect(plist).toContain("<key>SuccessfulExit</key>\n    <false/>");
    expect(plist).toContain("https://a&amp;b.dev");
  });
});

describe("systemdService", () => {
  it("quotes the command and environment for systemd", () => {
    const unit = systemdService({
      program: ["/home/dev/.local/bin/pogon", "start", "--service"],
      environment: {
        PATH: "/usr/bin:/bin",
        POGON_SERVER: "https://a.dev/100%",
      },
      logFile: "/home/dev/.local/state/pogon/pogon.log",
    });
    expect(unit).toContain(
      'ExecStart="/home/dev/.local/bin/pogon" "start" "--service"',
    );
    expect(unit).toContain('Environment="POGON_SERVER=https://a.dev/100%%"');
    expect(unit).toContain("Restart=on-failure");
    expect(unit).toContain(
      "StandardOutput=append:/home/dev/.local/state/pogon/pogon.log",
    );
    expect(unit).toContain("WantedBy=default.target");
  });

  it("puts the unit and log where XDG says", () => {
    expect(servicePaths("systemd", "/home/dev", {})).toEqual({
      file: "/home/dev/.config/systemd/user/pogon.service",
      logFile: "/home/dev/.local/state/pogon/pogon.log",
    });
    expect(
      servicePaths("systemd", "/home/dev", {
        XDG_CONFIG_HOME: "/cfg",
        XDG_STATE_HOME: "/state",
      }),
    ).toEqual({
      file: "/cfg/systemd/user/pogon.service",
      logFile: "/state/pogon/pogon.log",
    });
    expect(servicePaths("launchd", "/Users/dev", {}).file).toBe(
      "/Users/dev/Library/LaunchAgents/build.pogon.runner.plist",
    );
  });
});
