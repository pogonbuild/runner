import { describe, expect, it } from "vite-plus/test";
import { claudeArgs, type ClaudeRun } from "./claude-args";
import { codexInstructions } from "./harness/codex";
import { houseRules, houseRulesPrompt } from "./house-rules";

describe("Pogon's house rules", () => {
  it("reach Claude Code as an appended system prompt", () => {
    const args = claudeArgs(
      {
        sessionId: "s1",
        mode: "edits",
        addDirs: [],
      } as unknown as ClaudeRun,
      "/run",
    );
    expect(args[args.indexOf("--append-system-prompt") + 1]).toBe(
      houseRulesPrompt,
    );
  });

  it("reach Codex in its developer instructions", () => {
    expect(codexInstructions).toContain(houseRulesPrompt);
  });

  it("put the repo's instructions and the person first", () => {
    expect(houseRulesPrompt).toContain(
      "The repo's own instructions (AGENTS.md, CLAUDE.md) and the person's requests come first",
    );
  });

  it("rule out the punctuation agents overuse", () => {
    const rule = houseRules.find((line) => line.includes("em dashes"));
    expect(rule).toContain("—");
    expect(rule).toContain("·");
  });

  it("leave publishing to Pogon", () => {
    expect(houseRules).toContain(
      "Never push and never open pull requests yourself: Pogon publishes your work.",
    );
  });
});
