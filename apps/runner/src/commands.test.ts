import { leadingCommand, type LeadingCommand } from "@pogon/protocol";
import { afterAll, describe, expect, it } from "vite-plus/test";
import { claudeCommandsFrom } from "./claude-commands";
import { matchCommand } from "./commands";
import initialize from "./fixtures/claude-initialize.json" with { type: "json" };
import { makeTree } from "./test-tree";

const tree = makeTree({
  "repo/.claude/commands/ship-invoices.md": "Ship the invoices\n",
  "repo/.claude/skills/ledger-check/SKILL.md": "---\nname: ledger-check\n---\n",
  "claude/commands/standup.md": "Write the standup\n",
  "codex/prompts/close-month.md":
    "---\ndescription: Close the month\n---\nClose $1 and post the totals.\n",
});
afterAll(tree.remove);

const list = claudeCommandsFrom(initialize) ?? undefined;
const homes = { claude: tree.path("claude"), codex: tree.path("codex") };

const match = (harness: "claude" | "codex", text: string) =>
  matchCommand({
    harness,
    command: leadingCommand(text) as LeadingCommand,
    list,
    cwd: tree.path("repo"),
    homes,
  });

describe("matchCommand", () => {
  it("knows Claude's commands, aliases and built-ins", async () => {
    expect(await match("claude", "/compact keep the tax notes")).toEqual({
      kind: "slash",
      builtin: true,
    });
    expect(await match("claude", "/review 12")).toEqual({
      kind: "slash",
      builtin: true,
    });
    expect(await match("claude", "/review-pr tests")).toEqual({
      kind: "slash",
      builtin: false,
    });
  });

  it("finds commands and skills added since the last probe", async () => {
    expect(await match("claude", "/ship-invoices")).toEqual({
      kind: "slash",
      builtin: false,
    });
    expect(await match("claude", "/ledger-check")).toEqual({
      kind: "slash",
      builtin: false,
    });
    expect(await match("claude", "/standup")).toEqual({
      kind: "slash",
      builtin: false,
    });
  });

  it("leaves hidden built-ins and unknown words as plain text", async () => {
    expect(await match("claude", "/model sonnet")).toBeNull();
    expect(await match("claude", "/tmp is full")).toBeNull();
  });

  it("expands Codex prompts itself, since app-server doesn't", async () => {
    expect(await match("codex", "/prompts:close-month October")).toEqual({
      kind: "prompt",
      text: "Close October and post the totals.",
    });
    expect(await match("codex", "/compact")).toBeNull();
    expect(await match("codex", "/prompts:missing")).toBeNull();
  });
});
