import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as BunChildProcessSpawner from "@effect/platform-bun/BunChildProcessSpawner";
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import * as BunPath from "@effect/platform-bun/BunPath";
import { maxImportBytes } from "@pogon/protocol";
import { Effect, Layer } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import {
  capTurns,
  excludedFolder,
  gitPlace,
  historyPlacer,
  linkedWorktree,
  listSessions,
  placedSession,
  placeSession,
  projectName,
  promptText,
  readSession,
  sessionFolder,
  sessionOf,
  summarizer,
  transcriber,
  truncationNote,
} from "./claude-sessions";
import { spawnTimeout } from "./test-git";

const services = BunChildProcessSpawner.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
);

const sessionId = "7f3c2a10-4b5d-4e6f-8a9b-0c1d2e3f4a5b";
const checkout = {
  repo: "northwind/clicks",
  path: "/Users/northwind/projects/clicks",
};
const fixture = new URL("./fixtures/northwind-session.jsonl", import.meta.url);

async function fixtureLines() {
  return (await readFile(fixture, "utf8")).split("\n").filter(Boolean);
}

describe("promptText", () => {
  it("keeps what the person typed and drops what Claude Code injected", () => {
    expect(promptText("Add a CSV export")).toBe("Add a CSV export");
    expect(
      promptText([
        {
          type: "text",
          text: "<system-reminder>Today is Monday.</system-reminder>",
        },
        { type: "text", text: "Fix the totals" },
      ]),
    ).toBe("Fix the totals");
    expect(
      promptText([{ type: "tool_result", tool_use_id: "t1", content: "ok" }]),
    ).toBeNull();
    expect(
      promptText("<local-command-stdout>Done</local-command-stdout>"),
    ).toBeNull();
    expect(
      promptText([{ type: "text", text: "[Request interrupted by user]" }]),
    ).toBeNull();
  });

  it("turns a slash command into the command the person ran", () => {
    expect(
      promptText(
        "<command-name>/review</command-name>\n<command-message>review</command-message>\n<command-args>the export</command-args>",
      ),
    ).toBe("/review the export");
  });
});

describe("summarizer", () => {
  it("reads the title, first prompt, folder and message count", async () => {
    const summary = summarizer();
    for (const line of await fixtureLines()) summary.add(line);
    expect(summary.done()).toEqual({
      cwd: "/Users/northwind/projects/clicks/apps/web",
      title: "Clicks CSV export",
      firstPrompt: "Add a CSV export to the clicks report",
      messages: 10,
      firstAt: Date.UTC(2026, 10, 2, 9, 0, 0),
      lastAt: Date.UTC(2026, 10, 2, 9, 26, 0),
      sidechain: false,
      parent: null,
      model: "claude-opus-4-5",
    });
  });

  it("falls back to the first prompt when there is no title", () => {
    const summary = summarizer();
    summary.add(
      JSON.stringify({
        type: "user",
        cwd: "/Users/northwind/projects/clicks",
        message: { content: "Speed up\nthe nightly import" },
        timestamp: "2026-11-01T10:00:00.000Z",
      }),
    );
    expect(summary.done().title).toBe("Speed up");
  });
});

describe("forked sessions", () => {
  const parentId = "11111111-2222-4333-8444-555555555555";
  const forkId = "66666666-7777-4888-8999-aaaaaaaaaaaa";
  const line = (record: Record<string, unknown>) => JSON.stringify(record);
  const copied = [
    line({
      type: "user",
      sessionId: parentId,
      cwd: "/Users/northwind/radar/.claude/worktrees/auth-pages",
      message: { content: "Build the sign-in pages" },
      timestamp: "2026-11-01T09:00:00.000Z",
    }),
    line({
      type: "custom-title",
      sessionId: parentId,
      customTitle: "Auth pages",
    }),
    line({
      type: "assistant",
      sessionId: parentId,
      message: { content: [{ type: "text", text: "Done." }] },
      timestamp: "2026-11-01T09:10:00.000Z",
    }),
  ];
  const own = [
    line({
      type: "user",
      sessionId: forkId,
      cwd: "/Users/northwind/radar/.claude/worktrees/merge-301",
      message: { content: "Finish merging #301" },
      timestamp: "2026-11-03T14:00:00.000Z",
    }),
    line({
      type: "custom-title",
      sessionId: forkId,
      customTitle: "Merge #301",
    }),
    line({
      type: "assistant",
      sessionId: forkId,
      message: { content: [{ type: "text", text: "Merged." }] },
      timestamp: "2026-11-03T14:05:00.000Z",
    }),
  ];

  it("reads the session id at the start of a record", () => {
    expect(sessionOf(own[0]!)).toBe(forkId);
    expect(sessionOf('{"type":"summary","leafUuid":"x"}')).toBeNull();
    expect(
      sessionOf('{"sessionId":"../../etc/passwd-not-a-session-id"}'),
    ).toBeNull();
  });

  it("finds the parent of a fork and keeps only the fork's own work", () => {
    const summary = summarizer(forkId);
    for (const entry of [...copied, ...own]) summary.add(entry);
    expect(summary.done()).toEqual({
      cwd: "/Users/northwind/radar/.claude/worktrees/merge-301",
      title: "Merge #301",
      firstPrompt: "Finish merging #301",
      messages: 2,
      firstAt: Date.UTC(2026, 10, 3, 14, 0, 0),
      lastAt: Date.UTC(2026, 10, 3, 14, 5, 0),
      sidechain: false,
      parent: parentId,
    });
  });

  it("takes the nearest ancestor when a fork was forked again", () => {
    const grandparent = "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff";
    const summary = summarizer(forkId);
    summary.add(
      line({
        type: "user",
        sessionId: grandparent,
        message: { content: "Start" },
      }),
    );
    for (const entry of [...copied, ...own]) summary.add(entry);
    expect(summary.done().parent).toBe(parentId);
  });

  it("falls back to the copied history before the fork has work of its own", () => {
    const summary = summarizer(forkId);
    for (const entry of copied) summary.add(entry);
    expect(summary.done()).toMatchObject({
      parent: parentId,
      title: "Auth pages",
      firstPrompt: "Build the sign-in pages",
      messages: 0,
      firstAt: Date.UTC(2026, 10, 1, 9, 10, 0),
    });
  });

  it("finds no parent in a session of its own", () => {
    const summary = summarizer(parentId);
    for (const entry of copied) summary.add(entry);
    expect(summary.done()).toMatchObject({ parent: null, messages: 2 });
  });
});

describe("transcriber", () => {
  it("converts the main thread into turns of text and tool lines", async () => {
    const transcript = transcriber(checkout);
    for (const line of await fixtureLines()) transcript.add(line);
    const turns = transcript.done();
    expect(turns.map((turn) => turn.prompt)).toEqual([
      "Add a CSV export to the clicks report",
      "Name the file northwind-clicks.csv",
      "Also add a total row",
    ]);
    const [first, second, third] = turns;
    expect(first?.transcript).toEqual([
      { kind: "thought", text: "Look at the report module." },
      { kind: "text", text: "I will look at the report first." },
      {
        kind: "tool",
        tool: { tool: "Read", target: "apps/web/src/report.ts", id: "t1" },
      },
      {
        kind: "tool",
        tool: {
          tool: "Edit",
          target: "apps/web/src/report.ts",
          added: 2,
          removed: 1,
          patch: " export function report() {\n+  return toCsv(rows);",
          id: "t2",
        },
      },
      {
        kind: "tool",
        tool: {
          tool: "Bash",
          target: "pnpm test --filter web",
          description: "Run the web tests",
          id: "t3",
        },
      },
      { kind: "text", text: "Added the CSV export and the tests pass." },
    ]);
    expect(second?.transcript).toEqual([
      { kind: "text", text: "Renamed the download to northwind-clicks.csv." },
    ]);
    expect(third?.transcript).toEqual([
      { kind: "text", text: "Added a total row at the bottom." },
    ]);
    expect(first?.startedAt).toBe(Date.UTC(2026, 10, 2, 9, 0, 0));
    expect(first?.finishedAt).toBe(Date.UTC(2026, 10, 2, 9, 9, 0));
  });

  it("joins a prompt Claude never answered with the next one", () => {
    const transcript = transcriber(checkout);
    const line = (uuid: string, parentUuid: string | null, record: object) =>
      transcript.add(JSON.stringify({ uuid, parentUuid, ...record }));
    line("p1", null, {
      type: "user",
      message: { content: "Check the import" },
    });
    line("p2", "p1", {
      type: "user",
      message: { content: "Only the nightly one" },
    });
    line("p3", "p2", {
      type: "assistant",
      message: {
        content: [{ type: "text", text: "The nightly import is fine." }],
      },
    });
    expect(transcript.done()).toEqual([
      {
        prompt: "Check the import\n\nOnly the nightly one",
        startedAt: 0,
        finishedAt: 0,
        transcript: [{ kind: "text", text: "The nightly import is fine." }],
      },
    ]);
  });
});

describe("capTurns", () => {
  const turn = (prompt: string, count: number) => ({
    prompt,
    startedAt: 1,
    finishedAt: 2,
    transcript: Array.from({ length: count }, (_, index) => ({
      kind: "text" as const,
      text: `${prompt} step ${index}`,
    })),
  });

  it("keeps everything that fits", () => {
    const turns = [turn("one", 2), turn("two", 2)];
    expect(capTurns(turns)).toEqual({ turns, dropped: 0, truncated: false });
  });

  it("keeps the newest items and notes what it left out", () => {
    const capped = capTurns([turn("one", 4), turn("two", 3)], {
      items: 6,
      bytes: maxImportBytes,
    });
    expect(capped.truncated).toBe(true);
    expect(capped.dropped).toBe(0);
    expect(capped.turns.map((entry) => entry.prompt)).toEqual(["one", "two"]);
    expect(capped.turns[0]?.transcript).toEqual([
      { kind: "text", text: truncationNote },
      { kind: "text", text: "one step 2" },
      { kind: "text", text: "one step 3" },
    ]);
    expect(capped.turns.flatMap((entry) => entry.transcript)).toHaveLength(6);
  });

  it("drops whole turns that no longer fit", () => {
    const capped = capTurns([turn("one", 3), turn("two", 3)], {
      items: 4,
      bytes: maxImportBytes,
    });
    expect(capped.dropped).toBe(1);
    expect(capped.turns.map((entry) => entry.prompt)).toEqual(["two"]);
    expect(capped.turns[0]?.transcript[0]).toEqual({
      kind: "text",
      text: truncationNote,
    });
  });
});

describe("folders", () => {
  it("matches Claude Code's project folder names", () => {
    expect(projectName("/Users/northwind/projects/clicks.web")).toBe(
      "-Users-northwind-projects-clicks-web",
    );
  });

  it("leaves out the folders T3 Code leaves out, and Pogon's own", () => {
    const home = "/Users/northwind";
    const pogon = `${home}/Pogon`;
    expect(excludedFolder(home, home, pogon)).toBe(true);
    expect(excludedFolder("/tmp", home, pogon)).toBe(true);
    expect(excludedFolder(`${home}/Downloads/demo`, home, pogon)).toBe(true);
    expect(excludedFolder(`${pogon}/tasks/PGN-4/api`, home, pogon)).toBe(true);
    expect(excludedFolder(`${home}/projects/clicks`, home, pogon)).toBe(false);
    expect(excludedFolder(`${home}/Pogonfire`, home, pogon)).toBe(false);
  });

  it("places a session in the deepest checkout that holds it", () => {
    const nested = {
      repo: "northwind/widgets",
      path: `${checkout.path}/vendor/widgets`,
    };
    expect(
      placeSession(`${checkout.path}/apps/web`, [checkout, nested]),
    ).toEqual({
      checkout,
      dir: "apps/web",
    });
    expect(placeSession(`${nested.path}/src`, [checkout, nested])).toEqual({
      checkout: nested,
      dir: "src",
    });
    expect(
      placeSession("/Users/northwind/projects/other", [checkout]),
    ).toBeNull();
  });

  it("never leaves the checkout", () => {
    expect(sessionFolder("/repo", "apps/web")).toBe("/repo/apps/web");
    expect(sessionFolder("/repo", "../elsewhere")).toBe("/repo");
    expect(sessionFolder("/repo", undefined)).toBe("/repo");
  });
});

describe("history placement", { timeout: spawnTimeout }, () => {
  let base = "";
  let repo = "";
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-C", cwd, ...args], { stdio: "ignore" });

  beforeAll(async () => {
    base = await realpath(await mkdtemp(join(tmpdir(), "pogon-history-")));
    repo = join(base, "radar");
    await mkdir(join(repo, "apps", "web"), { recursive: true });
    git(repo, "init", "-q");
    git(repo, "remote", "add", "origin", "git@github.com:northwind/radar.git");
    git(
      repo,
      "-c",
      "user.name=Northwind",
      "-c",
      "user.email=dev@northwind.test",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "start",
    );
    git(repo, "worktree", "add", "-q", ".claude/worktrees/fix-login");
    git(repo, "worktree", "add", "-q", join(base, "radar-spike"));
    await mkdir(join(base, "notes"), { recursive: true });
  });

  afterAll(async () => {
    if (base) await rm(base, { recursive: true, force: true });
  });

  it("finds the GitHub repo and folder of a session from git", async () => {
    expect(await gitPlace(join(repo, "apps", "web"))).toEqual({
      checkout: { repo: "northwind/radar", path: repo },
      dir: "apps/web",
    });
    expect(await gitPlace(join(repo, ".claude/worktrees/fix-login"))).toEqual({
      checkout: { repo: "northwind/radar", path: repo },
      dir: ".claude/worktrees/fix-login",
    });
    expect(await gitPlace(join(base, "radar-spike"))).toEqual({
      checkout: { repo: "northwind/radar", path: join(base, "radar-spike") },
      dir: "",
      main: repo,
    });
    expect(await gitPlace(join(base, "notes"))).toBeNull();
    expect(await gitPlace(join(base, "missing"))).toBeNull();
  });

  it("counts a linked worktree toward its main checkout and keeps its path", async () => {
    const place = await gitPlace(join(base, "radar-spike"));
    if (!place) throw new Error("The worktree should be placed.");
    expect(
      placedSession(place, {
        id: "1b2c3d4e-0000-4000-8000-000000000009",
        cwd: join(base, "radar-spike"),
        title: "Spike",
        lastActivity: 1,
        messages: 1,
      }),
    ).toMatchObject({
      repo: "northwind/radar",
      root: repo,
      dir: "",
      worktree: join(base, "radar-spike"),
    });
  });

  it("continues only in a real worktree of the same checkout", async () => {
    const check = (worktree: string) =>
      Effect.runPromise(
        linkedWorktree(repo, worktree).pipe(Effect.provide(services)),
      );
    expect(await check(join(base, "radar-spike"))).toBe(
      join(base, "radar-spike"),
    );
    expect(await check(join(base, "notes"))).toBeNull();
    expect(await check(repo)).toBeNull();
    expect(await check(`${base}/radar-spike/../notes`)).toBeNull();
  });

  it("prefers linked checkouts and skips excluded folders", async () => {
    const asked: string[] = [];
    const place = historyPlacer({
      checkouts: [checkout],
      excluded: (folder) => folder.startsWith("/Users/northwind/Pogon"),
      git: async (cwd) => {
        asked.push(cwd);
        return null;
      },
    });
    expect(await place(`${checkout.path}/apps/web`)).toEqual({
      checkout,
      dir: "apps/web",
    });
    expect(await place("/Users/northwind/Pogon/tasks/PGN-4/clicks")).toBeNull();
    expect(await place("relative/folder")).toBeNull();
    expect(await place("/Users/northwind/scratch")).toBeNull();
    expect(asked).toEqual(["/Users/northwind/scratch"]);
  });
});

describe("listSessions and readSession", () => {
  let root = "";
  const now = Date.UTC(2026, 10, 9);
  const radar = { repo: "northwind/radar", path: "/Users/northwind/radar" };
  const radarId = "1b2c3d4e-0000-4000-8000-000000000003";
  const git = async (cwd: string) =>
    cwd.startsWith(radar.path)
      ? { checkout: radar, dir: cwd.slice(radar.path.length + 1) }
      : null;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "pogon-claude-"));
    const project = join(root, projectName(`${checkout.path}/apps/web`));
    await mkdir(project, { recursive: true });
    await writeFile(
      join(project, `${sessionId}.jsonl`),
      await readFile(fixture),
    );
    const elsewhere = join(root, projectName("/Users/northwind/scratch"));
    await mkdir(elsewhere, { recursive: true });
    await writeFile(
      join(elsewhere, "1b2c3d4e-0000-4000-8000-000000000001.jsonl"),
      `${JSON.stringify({ type: "user", cwd: "/Users/northwind/scratch", message: { content: "Try a thing" }, timestamp: "2026-11-03T10:00:00.000Z" })}\n`,
    );
    const unlinked = join(root, projectName(`${radar.path}/ios`));
    await mkdir(unlinked, { recursive: true });
    await writeFile(
      join(unlinked, `${radarId}.jsonl`),
      `${JSON.stringify({ type: "user", cwd: `${radar.path}/ios`, message: { content: "Fix the widget" }, timestamp: "2026-11-04T10:00:00.000Z" })}\n`,
    );
    const old = join(project, "1b2c3d4e-0000-4000-8000-000000000002.jsonl");
    await writeFile(
      old,
      `${JSON.stringify({ type: "user", cwd: checkout.path, message: { content: "Old work" }, timestamp: "2026-08-01T10:00:00.000Z" })}\n`,
    );
    await utimes(old, new Date("2026-08-01"), new Date("2026-08-01"));
    await writeFile(join(project, "notes.txt"), "not a session");
  });

  afterAll(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });

  it("lists recent sessions from Claude Code's history in GitHub checkouts", async () => {
    const sessions = await listSessions({
      root,
      links: [checkout],
      now,
      cache: new Map(),
      git,
    });
    expect(sessions).toEqual([
      {
        id: radarId,
        source: "claude",
        repo: "northwind/radar",
        root: radar.path,
        cwd: `${radar.path}/ios`,
        dir: "ios",
        title: "Fix the widget",
        startedAt: Date.UTC(2026, 10, 4, 10, 0, 0),
        lastActivity: Date.UTC(2026, 10, 4, 10, 0, 0),
        messages: 1,
      },
      {
        id: sessionId,
        source: "claude",
        repo: "northwind/clicks",
        root: checkout.path,
        cwd: `${checkout.path}/apps/web`,
        dir: "apps/web",
        title: "Clicks CSV export",
        model: "claude-opus-4-5",
        startedAt: Date.UTC(2026, 10, 2, 9, 0, 0),
        lastActivity: Date.UTC(2026, 10, 2, 9, 26, 0),
        messages: 10,
      },
    ]);
  });

  it("reads one session as an import, with the checkout to link", async () => {
    const read = await readSession({
      root,
      links: [checkout],
      sessionId,
      git,
    });
    if (!read) throw new Error("The session should be there.");
    const { transcript, checkout: found } = read;
    expect(found).toEqual(checkout);
    expect(transcript.session.id).toBe(sessionId);
    expect(transcript.prompt).toBe("Add a CSV export to the clicks report");
    expect(transcript.dropped).toBe(0);
    expect(transcript.truncated).toBe(false);
    expect(transcript.turns).toHaveLength(3);
    const unlinked = await readSession({
      root,
      links: [checkout],
      sessionId: radarId,
      git,
    });
    expect(unlinked?.checkout).toEqual(radar);
  });

  it("answers nothing for a session that isn't in Claude Code's history", async () => {
    expect(
      await readSession({
        root,
        links: [checkout],
        sessionId: "1b2c3d4e-0000-4000-8000-00000000ffff",
        git,
      }),
    ).toBeNull();
  });

  it("refuses a session outside a GitHub checkout", async () => {
    await expect(
      readSession({
        root,
        links: [checkout],
        sessionId: "1b2c3d4e-0000-4000-8000-000000000001",
        git,
      }),
    ).rejects.toThrow();
  });
});
