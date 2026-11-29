import type { OtherTask, RunTask } from "@pogon/protocol";
import { describe, expect, it } from "vite-plus/test";
import { allowedTools } from "./claude-args";
import { parseStreamLine } from "./claude-stream";
import {
  handoffLines,
  handoffReply,
  handoffToolName,
  otherTaskLine,
  readHandoff,
} from "./handoff";
import { composePrompt, followUpPrompt } from "./tasks";

const others: OtherTask[] = [
  {
    identifier: "PGN-10",
    title: "Address review comments on the export",
    status: "running",
    repos: ["northwind/api"],
    branch: "feature/export",
    pulls: [{ repo: "northwind/api", number: 1866, state: "open" }],
  },
  {
    identifier: "PGN-9",
    title: "Fix the flaky\ncheckout test",
    status: "done",
    repos: ["northwind/web"],
    pulls: [{ repo: "northwind/web", number: 412, state: "open", draft: true }],
  },
];

const board = { identifier: "PGN-12", others };

const worktrees = [
  { repo: "northwind/web", branch: "pogon/pgn-12", path: "/work/t/web" },
];

describe("readHandoff", () => {
  it("accepts a listed task and matches its identifier without case", () => {
    expect(
      readHandoff(
        {
          task: "pgn-10",
          title: "ignored",
          message: "  https://github.com/northwind/api/pull/1866 comments  ",
        },
        board,
      ),
    ).toEqual({
      ok: true,
      proposal: {
        task: "PGN-10",
        message: "https://github.com/northwind/api/pull/1866 comments",
      },
    });
  });

  it("refuses this task, unknown tasks and empty messages", () => {
    expect(readHandoff({ task: "PGN-12", message: "x" }, board)).toMatchObject({
      ok: false,
      message: expect.stringContaining("is this task"),
    });
    expect(readHandoff({ task: "PGN-99", message: "x" }, board)).toMatchObject({
      ok: false,
      message: expect.stringContaining("isn't one of the tasks"),
    });
    expect(readHandoff({ task: "PGN-10", message: " " }, board)).toMatchObject({
      ok: false,
    });
    expect(readHandoff({ message: "x" }, board)).toMatchObject({ ok: false });
  });

  it("proposes a new task with a title and a repo", () => {
    expect(
      readHandoff(
        {
          title: "Address review comments\non northwind/api#1866",
          repo: "northwind/api",
          message: "comments",
        },
        board,
      ),
    ).toEqual({
      ok: true,
      proposal: {
        title: "Address review comments on northwind/api#1866",
        repo: "northwind/api",
        message: "comments",
      },
    });
    expect(
      readHandoff({ title: "Fix it", repo: "api", message: "x" }, board),
    ).toMatchObject({ ok: false });
  });

  it("clips a long message", () => {
    const read = readHandoff(
      { task: "PGN-10", message: "a".repeat(5_000) },
      board,
    );
    expect(read.ok && read.proposal.message.length).toBe(4_000);
  });

  it("tells Claude to stop and leave the decision to the person", () => {
    expect(handoffReply({ task: "PGN-10", message: "x" })).toContain(
      "send this to PGN-10",
    );
    expect(handoffReply({ title: "Export", message: "x" })).toContain(
      'start a new task, "Export"',
    );
  });
});

describe("handoff prompt", () => {
  it("renders each task on one line with its repos, branch and PRs", () => {
    expect(otherTaskLine(others[0]!)).toBe(
      "- PGN-10: Address review comments on the export · running · northwind/api · branch feature/export · PR northwind/api#1866 (open)",
    );
    expect(otherTaskLine(others[1]!)).toBe(
      "- PGN-9: Fix the flaky checkout test · done · northwind/web · PR northwind/web#412 (draft)",
    );
  });

  it("skips the section on a first turn with no other tasks", () => {
    expect(handoffLines("PGN-12", [], false)).toEqual([]);
    expect(handoffLines("PGN-12", undefined, true).join("\n")).toContain(
      "propose a new task",
    );
  });

  it("puts the tasks and the rule in every follow-up", () => {
    const prompt = followUpPrompt(
      "https://github.com/northwind/api/pull/1866 comments",
      worktrees,
      undefined,
      false,
      board,
    );
    expect(prompt).toContain("You are PGN-12.");
    expect(prompt).toContain("- PGN-10: Address review comments");
    expect(prompt).toContain(`call ${handoffToolName}`);
    expect(prompt).toContain("clearly unrelated to this task");
    expect(prompt.indexOf("Repos for this task now")).toBeLessThan(
      prompt.indexOf("You are PGN-12."),
    );
  });

  it("puts the tasks in the first prompt", () => {
    const message: RunTask = {
      _tag: "RunTask",
      taskId: "t",
      identifier: "PGN-12",
      title: "Fix the flaky checkout test",
      brief: "Fix the flaky checkout test",
      repos: [{ repo: "northwind/web", branch: "pogon/pgn-12" }],
      otherTasks: others,
    };
    const prompt = composePrompt(message, worktrees);
    expect(prompt).toContain("- PGN-9: Fix the flaky checkout test");
    expect(prompt).toContain("already owns, don't redo that work here");
    expect(
      composePrompt({ ...message, otherTasks: [] }, worktrees),
    ).not.toContain(handoffToolName);
    expect(
      composePrompt(
        { ...message, otherTasks: [], followUp: "Also the export" },
        worktrees,
      ),
    ).toContain("clearly unrelated to this task");
  });
});

describe("handoff tool", () => {
  it("runs without a permission prompt", () => {
    expect(allowedTools).toContain(handoffToolName);
  });

  it("stays out of the work log", () => {
    const line = JSON.stringify({
      type: "assistant",
      message: {
        content: [
          {
            type: "tool_use",
            name: handoffToolName,
            input: { task: "PGN-10", message: "x" },
          },
        ],
      },
    });
    expect(parseStreamLine(line, worktrees)).toEqual([]);
  });
});
