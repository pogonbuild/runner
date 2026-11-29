import { join } from "node:path";
import * as BunChildProcessSpawner from "@effect/platform-bun/BunChildProcessSpawner";
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import * as BunPath from "@effect/platform-bun/BunPath";
import { Effect, Layer } from "effect";
import { afterAll, describe, expect, it } from "vite-plus/test";
import {
  claudeCommandsFrom,
  claudeFileCommands,
  probeClaudeCommands,
} from "./claude-commands";
import { controlArgs } from "./claude-control";
import { makeFakeClaude } from "./fake-claude";
import initialize from "./fixtures/claude-initialize.json" with { type: "json" };
import { claudePaths } from "./profile";
import { makeTree } from "./test-tree";

const services = BunChildProcessSpawner.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
);

const fake = makeFakeClaude();
afterAll(fake.remove);

describe("claudeCommandsFrom", () => {
  const list = claudeCommandsFrom(initialize);

  it("keeps names, one-line descriptions and argument hints with their source", () => {
    expect(list?.commands).toEqual([
      {
        name: "release-notes",
        description:
          "Write the changelog for a release from the merged pull requests.",
        source: "user",
      },
      {
        name: "invoice-audit",
        description:
          "Check invoice totals, tax lines and rounding against the ledger. Use before a billing release.",
        hint: "[invoice id]",
        source: "project",
      },
      {
        name: "oh-my-claude:prime",
        description:
          "Prime context for fresh session: /prime [task hint] [--quick] [--verbose]",
        hint: "[task hint] [--quick] [--verbose]",
        source: "plugin",
      },
      {
        name: "pr-review-toolkit:review-pr",
        description: "Comprehensive PR review using specialized agents",
        hint: "[review-aspects]",
        source: "plugin",
      },
      {
        name: "deep-research",
        description:
          "Deep research harness, fan-out web searches and a cited report.",
        source: "builtin",
      },
      {
        name: "code-review",
        description:
          "Review the current diff, or a PR number, branch or path target",
        hint: "[low|medium|high] [<pr#>|<branch>]",
        source: "builtin",
      },
      {
        name: "compact",
        description: "Free up context by summarizing the conversation so far",
        hint: "<optional custom summarization instructions>",
        source: "builtin",
      },
      {
        name: "pdf",
        description:
          "Use this skill whenever the user wants to do anything with PDF files.",
        source: "user",
      },
    ]);
  });

  it("leaves out built-ins that do nothing in a Pogon run", () => {
    const names = list?.commands.map((command) => command.name) ?? [];
    for (const hidden of [
      "clear",
      "model",
      "agents",
      "__remote-workflow",
      "extra-usage",
    ]) {
      expect(names).not.toContain(hidden);
    }
    expect(list?.aliases.get("reset")).toBeUndefined();
  });

  it("resolves aliases to the command they stand for", () => {
    expect(list?.aliases.get("review")).toBe("code-review");
    expect(list?.aliases.get("review-pr")).toBe("pr-review-toolkit:review-pr");
    expect(list?.aliases.get("compact")).toBe("compact");
  });

  it("never carries the account the CLI reports", () => {
    expect(JSON.stringify(list?.commands)).not.toContain("sundial.example");
  });

  it("reads nothing from a body without a command list", () => {
    expect(claudeCommandsFrom({ models: [] })).toBeNull();
    expect(claudeCommandsFrom(null)).toBeNull();
  });
});

const probe = (
  env: Record<string, string | undefined>,
  options: { bin?: string; timeout?: number } = {},
) =>
  Effect.runPromise(
    probeClaudeCommands({
      bin: options.bin ?? fake.bin,
      env,
      cwd: fake.dir,
      timeout: options.timeout ?? 5_000,
    }).pipe(Effect.provide(services)),
  );

describe("probeClaudeCommands", () => {
  it("asks the CLI's initialize request and sends no prompt", async () => {
    fake.reset();
    const found = await probe(fake.env({ initialize: { ok: initialize } }));
    expect(found.kind).toBe("listed");
    const calls = fake.calls();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.request).toEqual({ subtype: "initialize" });
    expect(calls[0]?.apiKey).toBe(false);
    expect(calls[0]?.argv).toEqual(expect.arrayContaining([...controlArgs]));
  });

  it("tells a CLI without a list apart from a missing or silent one", async () => {
    expect(
      await probe(fake.env({ initialize: { ok: { commands: [] } } })),
    ).toEqual({ kind: "unlisted" });
    expect(await probe(fake.env({}))).toEqual({ kind: "unlisted" });
    expect(await probe(fake.env({}, "hang"), { timeout: 300 })).toEqual({
      kind: "slow",
    });
    expect(
      await probe(fake.env({}), { bin: join(fake.dir, "missing-claude") }),
    ).toEqual({ kind: "missing" });
  });
});

describe("claudeFileCommands", () => {
  const tree = makeTree({
    ".claude/skills/invoice-pdf/SKILL.md":
      "---\nname: invoice-pdf\ndescription: >\n  Render an invoice\n  as a PDF\nargument-hint: <invoice>\n---\n# Invoice PDF\n",
    ".claude/skills/background/SKILL.md":
      "---\ndescription: Only for the agent\nuser-invocable: false\n---\n",
    ".claude/commands/deploy.md":
      '---\ndescription: "Deploy the site"\nargument-hint: [env]\n---\nDeploy $ARGUMENTS\n',
    ".claude/commands/notes/standup.md": "# Write the standup notes\n\nBody",
    ".claude/settings.json": JSON.stringify({
      enabledPlugins: { "ledger@sundial": true, "off@sundial": false },
      env: { SECRET: "never read" },
    }),
    ".claude/plugins/installed_plugins.json": JSON.stringify({
      plugins: {
        "ledger@sundial": [{ installPath: "PLUGIN" }],
        "off@sundial": [{ installPath: "OFF" }],
      },
    }),
    "plugin/commands/close-month.md":
      "---\ndescription: Close the books for the month\n---\n",
    "plugin/skills/reconcile/SKILL.md":
      "---\nname: reconcile\ndescription: Reconcile payouts\n---\n",
    "off/commands/hidden.md": "---\ndescription: Disabled plugin\n---\n",
  });
  tree.write({
    ".claude/plugins/installed_plugins.json": JSON.stringify({
      plugins: {
        "ledger@sundial": [{ installPath: tree.path("plugin") }],
        "off@sundial": [{ installPath: tree.path("off") }],
      },
    }),
  });
  afterAll(tree.remove);

  it("reads user skills, commands and enabled plugins when the CLI gives no list", async () => {
    const found = await claudeFileCommands(
      claudePaths({ CLAUDE_CONFIG_DIR: tree.path(".claude") }, tree.root),
    );
    expect(found.commands).toEqual([
      {
        name: "invoice-pdf",
        description: "Render an invoice as a PDF",
        hint: "<invoice>",
        source: "user",
      },
      {
        name: "deploy",
        description: "Deploy the site",
        hint: "[env]",
        source: "user",
      },
      {
        name: "standup",
        description: "Write the standup notes",
        source: "user",
      },
      {
        name: "ledger:close-month",
        description: "Close the books for the month",
        source: "plugin",
      },
      {
        name: "ledger:reconcile",
        description: "Reconcile payouts",
        source: "plugin",
      },
      expect.objectContaining({ name: "compact", source: "builtin" }),
      expect.objectContaining({ name: "init", source: "builtin" }),
    ]);
    expect(JSON.stringify(found.commands)).not.toContain("never read");
  });
});
