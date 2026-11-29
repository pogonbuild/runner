import { describe, expect, it } from "vite-plus/test";
import { allowedTools, claudeArgs } from "./claude-args";
import { mcpTools } from "./mcp";
import { scheduleDisallowed, scheduleLine, scheduleToolName } from "./schedule";
import { composePrompt, followUpPrompt } from "./tasks";

const message = {
  _tag: "RunTask" as const,
  taskId: "t1",
  identifier: "PGN-12",
  title: "Radar review",
  brief: "Review the Radar queue.",
  repos: [],
};

describe("the schedule tool", () => {
  it("is offered only when the room keeps schedules, and needs no permission prompt", () => {
    const names = (schedules: boolean) =>
      mcpTools(false, "any", false, false, false, schedules).map(
        (tool) => tool.name,
      );
    expect(names(true)).toContain("schedule");
    expect(names(false)).not.toContain("schedule");
    expect(allowedTools).toContain(scheduleToolName);
  });

  it("tells Claude that Pogon owns schedules, in new runs and follow-ups", () => {
    expect(composePrompt({ ...message, schedules: true }, [])).toContain(
      scheduleLine,
    );
    expect(composePrompt(message, [])).not.toContain(scheduleLine);
    expect(
      followUpPrompt("Do this every morning", [], undefined, false, {
        identifier: "PGN-12",
        others: [],
        schedules: true,
      }),
    ).toContain(scheduleLine);
  });

  it("keeps Claude Code's own cron tools away when Pogon schedules", () => {
    const base = {
      prompt: "p",
      sessionId: "s",
      mcpUrl: "http://127.0.0.1:1/t",
      mcpSecret: "run-secret",
      addDirs: [],
    };
    const blocked = (args: ReadonlyArray<string>) =>
      args.slice(
        args.indexOf("--disallowedTools") + 1,
        args.indexOf("--allowedTools"),
      );
    expect(blocked(claudeArgs({ ...base, schedules: true }, "/run"))).toEqual(
      expect.arrayContaining(scheduleDisallowed),
    );
    expect(blocked(claudeArgs(base, "/run"))).not.toContain("CronCreate");
  });
});
