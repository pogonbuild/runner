import { shellContext, type RunTask } from "@pogon/protocol";
import { describe, expect, it } from "vite-plus/test";
import {
  commandPlan,
  composePrompt,
  devServerLines,
  followUpPrompt,
  shellLines,
} from "./tasks";

const worktrees = [
  { repo: "northwind/api", branch: "pogon/nw-1", path: "/work/tasks/t/api" },
];

const shell = shellContext([
  {
    id: "a",
    command: "git status --short",
    startedAt: 1,
    finishedAt: 2,
    output: " M src/index.ts\n",
    exitCode: 0,
  },
  {
    id: "b",
    command: "npm test",
    startedAt: 3,
    finishedAt: 4,
    output: "1 failing\n",
    exitCode: 1,
  },
  {
    id: "c",
    command: "sleep 600",
    startedAt: 5,
    finishedAt: 6,
    output: "",
    timedOut: true,
  },
  { id: "d", command: "still going", startedAt: 7, output: "" },
]);

describe("followUpPrompt", () => {
  it("includes the shell commands run since the last turn", () => {
    const prompt = followUpPrompt("Fix the failing test", worktrees, shell);
    expect(prompt).toContain("Fix the failing test");
    expect(prompt).toContain(
      "Since your last turn, the reviewer ran these shell commands",
    );
    expect(prompt).toContain(
      '<shell_command exit_code="0">\n$ git status --short',
    );
    expect(prompt).toContain(" M src/index.ts");
    expect(prompt).toContain('<shell_command exit_code="1">\n$ npm test');
    expect(prompt).toContain("1 failing");
    expect(prompt).toContain('<shell_command status="timed out">');
    expect(prompt).toContain("(no output)");
    expect(prompt).not.toContain("still going");
    expect(prompt.indexOf("Fix the failing test")).toBeLessThan(
      prompt.indexOf("<shell_command"),
    );
    expect(prompt.indexOf("<shell_command")).toBeLessThan(
      prompt.indexOf("Repos for this task now"),
    );
  });

  it("leaves the block out when nothing ran", () => {
    expect(followUpPrompt("Rename it", worktrees)).not.toContain(
      "shell command",
    );
    expect(shellLines([])).toEqual([]);
  });

  it("keeps the newest commands when the block gets long", () => {
    const long = Array.from({ length: 8 }, (_, index) => ({
      command: `cat log-${index}.txt`,
      output: "x".repeat(7_000),
      exitCode: 0,
    }));
    const text = shellLines(long).join("\n");
    expect(text).toContain("cat log-7.txt");
    expect(text).not.toContain("cat log-0.txt");
    expect(text.length).toBeLessThan(30_000);
  });

  it("marks output that was trimmed", () => {
    const text = shellLines([
      { command: "seq 1 100000", output: "99999\n100000\n", truncated: true },
    ]).join("\n");
    expect(text).toContain("this shell command");
    expect(text).toContain("<output trimmed_to_the_end>");
    expect(text).toContain('exit_code="unknown"');
  });
});

describe("composePrompt", () => {
  it("adds the shell commands to a follow-up that starts a fresh session", () => {
    const message: RunTask = {
      _tag: "RunTask",
      taskId: "t",
      identifier: "NW-1",
      title: "Fix the build",
      brief: "NW-1: Fix the build",
      repos: [{ repo: "northwind/api", branch: "pogon/nw-1" }],
      followUp: "Try again",
      shell,
    };
    const prompt = composePrompt(message, worktrees);
    expect(prompt).toContain("Try again");
    expect(prompt).toContain("$ npm test");
  });
});

describe("devServerLines", () => {
  it("tells Claude about the running preview so it reuses the server", () => {
    const devServer = {
      url: "http://localhost:5174/",
      command: "pnpm run dev",
    };
    const prompt = followUpPrompt(
      "Make the header sticky",
      worktrees,
      undefined,
      false,
      undefined,
      true,
      devServer,
    );
    expect(prompt).toContain("`pnpm run dev`");
    expect(prompt).toContain("http://localhost:5174/");
    expect(prompt).toContain("instead of starting another server");
  });

  it("says nothing without a running preview", () => {
    expect(devServerLines(undefined)).toEqual([]);
  });

  it("says when Pogon took over Claude's own server", () => {
    const [line] = devServerLines({
      url: "http://localhost:3010/",
      command: "pnpm next dev -p 3010",
      adopted: true,
    });
    expect(line).toContain(
      "Pogon took over the dev server you had left running",
    );
    expect(line).toContain("`pnpm next dev -p 3010`");
    expect(line).toContain("http://localhost:3010/");
    expect(line).toContain("don't stop it");
    expect(followUpPrompt("Rename it", worktrees)).not.toContain("Preview tab");
  });
});

describe("commandPlan", () => {
  const task: RunTask = {
    _tag: "RunTask",
    taskId: "t",
    identifier: "NW-2",
    title: "Audit",
    brief: "/invoice-audit INV-42",
    repos: [{ repo: "northwind/api", branch: "pogon/nw-2" }],
  };
  const slash = { kind: "slash", builtin: false } as const;
  const builtin = { kind: "slash", builtin: true } as const;

  it("wraps plain text as before", () => {
    expect(commandPlan(task, null)).toEqual({ kind: "wrap", message: task });
  });

  it("sends a follow-up command verbatim on a resumed session", () => {
    expect(
      commandPlan(
        { ...task, resume: "s1", followUp: " /compact keep tax " },
        builtin,
      ),
    ).toEqual({ kind: "alone", text: "/compact keep tax" });
  });

  it("puts a new task's command after Pogon's instructions", () => {
    const plan = commandPlan(task, slash);
    expect(plan).toEqual({
      kind: "last",
      message: { ...task, brief: "" },
      command: "/invoice-audit INV-42",
    });
    if (plan.kind !== "last") return;
    const lead = composePrompt(plan.message, worktrees).trim();
    expect(lead).not.toContain("/invoice-audit");
    expect(lead).toContain("Repos for this task");
  });

  it("opens the message with a built-in, which only runs at the start", () => {
    expect(commandPlan({ ...task, brief: "/init" }, builtin)).toEqual({
      kind: "alone",
      text: "/init",
    });
  });

  it("swaps a Codex prompt for its text and wraps it", () => {
    const prompt = { kind: "prompt", text: "Close October." } as const;
    expect(
      commandPlan({ ...task, brief: "/prompts:close-month October" }, prompt),
    ).toEqual({
      kind: "wrap",
      message: { ...task, brief: "Close October." },
    });
    expect(
      commandPlan(
        { ...task, resume: "s1", followUp: "/prompts:close-month" },
        prompt,
      ),
    ).toEqual({
      kind: "wrap",
      message: { ...task, resume: "s1", followUp: "Close October." },
    });
  });

  it("leaves flow steps alone", () => {
    const step = { ...task, step: { kind: "review" } } as unknown as RunTask;
    expect(commandPlan(step, slash)).toEqual({ kind: "wrap", message: step });
  });
});
