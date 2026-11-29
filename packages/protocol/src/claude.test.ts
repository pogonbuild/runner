import { Option, Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";
import {
  ImportClaudeSessions,
  isSessionDir,
  isWorktreePath,
  protocolVersion,
  RoomMessageJson,
  RunnerMessageJson,
} from "./index";

const sessionId = "7f3c2a10-4b5d-4e6f-8a9b-0c1d2e3f4a5b";

const session = {
  id: sessionId,
  repo: "northwind/clicks",
  cwd: "/Users/northwind/projects/clicks/apps/web",
  dir: "apps/web",
  title: "Clicks CSV export",
  lastActivity: 1_793_611_560_000,
  messages: 10,
};

const roundTrip = <A>(schema: Schema.Codec<A, string>, value: A) =>
  Schema.decodeUnknownSync(schema)(Schema.encodeSync(schema)(value));

describe("claude sessions protocol", () => {
  it("round-trips the room's requests", () => {
    const list = { _tag: "ListClaudeSessions", requestId: "r1" } as const;
    const read = {
      _tag: "ReadClaudeSession",
      requestId: "r2",
      sessionId,
    } as const;
    expect(roundTrip(RoomMessageJson, list)).toEqual(list);
    expect(roundTrip(RoomMessageJson, read)).toEqual(read);
    expect(() =>
      Schema.decodeUnknownSync(RoomMessageJson)(
        JSON.stringify({ ...read, sessionId: "../../.credentials" }),
      ),
    ).toThrow();
  });

  it("round-trips the runner's answers", () => {
    const listed = {
      _tag: "ClaudeSessionsListed",
      requestId: "r1",
      sessions: [session],
    } as const;
    const read = {
      _tag: "ClaudeSessionRead",
      requestId: "r2",
      transcript: {
        session,
        prompt: "Add a CSV export to the clicks report",
        turns: [
          {
            prompt: "Add a CSV export to the clicks report",
            startedAt: 1,
            finishedAt: 2,
            transcript: [
              { kind: "text", text: "Added the export." },
              {
                kind: "tool",
                tool: { tool: "Bash", target: "pnpm test --filter web" },
              },
            ],
          },
        ],
        dropped: 0,
        truncated: false,
      },
    } as const;
    const failed = {
      _tag: "ClaudeSessionRead",
      requestId: "r3",
      error: "That Claude Code session isn't on this Mac anymore.",
    } as const;
    expect(roundTrip(RunnerMessageJson, listed)).toEqual(listed);
    expect(roundTrip(RunnerMessageJson, read)).toEqual(read);
    expect(roundTrip(RunnerMessageJson, failed)).toEqual(failed);
  });

  it("rejects a session folder that leaves the checkout", () => {
    expect(isSessionDir("")).toBe(true);
    expect(isSessionDir(".claude/worktrees/csv-export")).toBe(true);
    expect(isSessionDir("../elsewhere")).toBe(false);
    expect(isSessionDir("/etc")).toBe(false);
    expect(isSessionDir("apps//web")).toBe(false);
    expect(() =>
      Schema.decodeUnknownSync(RunnerMessageJson)(
        JSON.stringify({
          _tag: "ClaudeSessionsListed",
          requestId: "r1",
          sessions: [{ ...session, dir: "../.." }],
        }),
      ),
    ).toThrow();
  });

  it("takes only an absolute linked worktree and lists Codex sessions", () => {
    expect(isWorktreePath("/Users/pogi/.codex/worktrees/a1b2/clicks")).toBe(
      true,
    );
    expect(isWorktreePath("clicks")).toBe(false);
    expect(isWorktreePath("/Users/pogi/../etc")).toBe(false);
    expect(isWorktreePath("/Users//pogi")).toBe(false);
    const codex = {
      ...session,
      source: "codex" as const,
      root: "/Users/pogi/projects/clicks",
      worktree: "/Users/pogi/.codex/worktrees/a1b2/clicks",
      model: "gpt-6-sol",
    };
    const listed = {
      _tag: "ClaudeSessionsListed",
      requestId: "r1",
      sessions: [codex],
      truncated: true,
    } as const;
    expect(roundTrip(RunnerMessageJson, listed)).toEqual(listed);
    expect(() =>
      Schema.decodeUnknownSync(RunnerMessageJson)(
        JSON.stringify({
          ...listed,
          sessions: [{ ...codex, worktree: "../x" }],
        }),
      ),
    ).toThrow();
  });

  it("carries the feature flag on the hello and the fork on a run", () => {
    const hello = {
      _tag: "RunnerHello",
      protocol: protocolVersion,
      runnerVersion: "0.0.0",
      hostname: "northwind-mbp",
      os: "macOS 15.5",
      arch: "arm64",
      slots: 2,
      repos: ["northwind/clicks"],
      features: ["claude-sessions"],
    } as const;
    expect(roundTrip(RunnerMessageJson, hello)).toEqual(hello);
    const run = {
      _tag: "RunTask",
      taskId: "task-1",
      identifier: "PGN-4",
      title: "Clicks CSV export",
      brief: "Add a CSV export to the clicks report",
      repos: [{ repo: "northwind/clicks", branch: "pogon/pgn-4-clicks" }],
      followUp: "Add a total row",
      resume: sessionId,
      fork: true,
      dir: "apps/web",
      checkout: true,
    } as const;
    expect(roundTrip(RoomMessageJson, run)).toEqual(run);
    expect(() =>
      Schema.decodeUnknownSync(RoomMessageJson)(
        JSON.stringify({ ...run, dir: "../../etc" }),
      ),
    ).toThrow();
  });

  it("decodes an import request of 1 to 20 sessions", () => {
    const decode = Schema.decodeUnknownOption(ImportClaudeSessions);
    expect(decode({ sessionIds: [sessionId] })).toEqual(
      Option.some({ sessionIds: [sessionId] }),
    );
    expect(Option.isNone(decode({ sessionIds: [] }))).toBe(true);
    expect(
      Option.isNone(decode({ sessionIds: Array(21).fill(sessionId) })),
    ).toBe(true);
    expect(Option.isNone(decode({ sessionIds: ["not-a-session"] }))).toBe(true);
    expect(Option.isNone(decode({}))).toBe(true);
  });
});
