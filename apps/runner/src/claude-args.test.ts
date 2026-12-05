import { describe, expect, it } from "vite-plus/test";
import { mcpReadTools } from "@pogon/protocol";
import { houseRulesPrompt } from "./house-rules";
import {
  allowedTools,
  claudeArgs,
  claudeEnv,
  claudeFiles,
  claudeMcpFile,
  type ClaudeRun,
  claudeSettings,
  claudeSettingsFile,
  codeRunners,
  commitMessage,
  githubEnv,
  foreignCheckout,
  gitConfigEnv,
  gitGuards,
  riskyFlags,
  saferAsk,
  skillTool,
  toolsFor,
  workspaceReadTools,
} from "./claude-args";
import {
  composePrompt,
  followUpPrompt,
  forkHead,
  forkInstallNote,
  saferLine,
  workspaceToolsLine,
} from "./tasks";

const author = {
  name: "Northwind Dev",
  email: "583231+northwind-dev@users.noreply.github.com",
};
const pogon = {
  name: "Pogon",
  email: "353077000+pogon[bot]@users.noreply.github.com",
};

function mcpConfigOf(run: ClaudeRun) {
  return JSON.parse(claudeFiles(run)[claudeMcpFile] ?? "") as {
    mcpServers: Record<string, Record<string, unknown>>;
  };
}

function settingsOf(run: ClaudeRun) {
  return JSON.parse(claudeFiles(run)[claudeSettingsFile] ?? "") as unknown;
}

const run = {
  prompt: "Fix the build",
  sessionId: "session-1",
  mcpUrl: "http://127.0.0.1:4000/t1",
  mcpSecret: "run-secret",
  addDirs: ["/work/.pogon/tasks/t1/web"],
};

describe("claudeArgs", () => {
  it("replaces Claude's credit with the Pogon trailer", () => {
    expect(settingsOf({ ...run, attribution: { coAuthor: pogon } })).toEqual({
      attribution: {
        commit:
          "Co-authored-by: Pogon <353077000+pogon[bot]@users.noreply.github.com>",
        pr: "",
      },
      includeCoAuthoredBy: false,
    });
  });

  it("hides every trailer when Pogon isn't credited", () => {
    const empty = {
      attribution: { commit: "", pr: "" },
      includeCoAuthoredBy: false,
    };
    expect(settingsOf({ ...run, attribution: {} })).toEqual(empty);
    expect(settingsOf(run)).toEqual(empty);
    expect(claudeSettings({ author })).toBe(JSON.stringify(empty));
  });

  it("posts every tool result to Pogon's plan hook", () => {
    const hookUrl = "http://127.0.0.1:4000/hook/t1";
    expect(settingsOf({ ...run, hookUrl })).toMatchObject({
      hooks: {
        PostToolUse: [
          {
            matcher: "*",
            hooks: [
              {
                type: "http",
                url: hookUrl,
                headers: { Authorization: "Bearer run-secret" },
                timeout: 5,
              },
            ],
          },
        ],
      },
    });
  });

  it("loads only Pogon's MCP server unless the run may use the person's own", () => {
    expect(claudeArgs(run, "/run")).toContain("--strict-mcp-config");
    expect(claudeArgs({ ...run, ownMcp: true }, "/run")).not.toContain(
      "--strict-mcp-config",
    );
  });

  it("keeps the rest of the run's flags", () => {
    const args = claudeArgs({ ...run, mode: "plan" }, "/run");
    expect(args.slice(0, 10)).toEqual([
      "-p",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--verbose",
      "--append-system-prompt",
      houseRulesPrompt,
      "--session-id",
      "session-1",
    ]);
    expect(args).not.toContain("Fix the build");
    expect(args).toContain("--strict-mcp-config");
    expect(args[args.indexOf("--permission-mode") + 1]).toBe("plan");
    expect(args.slice(-2)).toEqual(["--add-dir", "/work/.pogon/tasks/t1/web"]);
    expect(claudeArgs({ ...run, resume: "session-0" }, "/run")).toContain(
      "--resume",
    );
  });

  it("lets Claude read the task's attachments without asking", () => {
    const dir = "/work/.pogon/tasks/t1/attachments";
    expect(
      claudeArgs({ ...run, attachmentDir: dir }, "/run").slice(-4),
    ).toEqual(["--add-dir", "/work/.pogon/tasks/t1/web", "--add-dir", dir]);
    const args = claudeArgs(
      { ...run, addDirs: [dir], attachmentDir: dir },
      "/run",
    );
    expect(args.filter((arg) => arg === dir)).toHaveLength(1);
  });

  it("routes Claude's pushes through Pogon, and leaves worktrees and merging to it", () => {
    const args = claudeArgs(run, "/run");
    const at = args.indexOf("--disallowedTools");
    const allowed = args.indexOf("--allowedTools");
    expect(at).toBeGreaterThan(-1);
    expect(args.slice(at + 1, allowed)).toEqual(["Bash(git push:*)"]);
  });

  it("forks an imported session into a new one", () => {
    const forked = claudeArgs(
      { ...run, resume: "session-0", fork: true },
      "/run",
    );
    expect(forked.slice(8, 13)).toEqual([
      "--resume",
      "session-0",
      "--fork-session",
      "--session-id",
      "session-1",
    ]);
    const resumed = claudeArgs({ ...run, resume: "session-0" }, "/run");
    expect(resumed).not.toContain("--fork-session");
    expect(resumed).not.toContain("--session-id");
  });
});

describe("workspace tools", () => {
  const workspace = {
    url: "https://app.pogon.build/mcp",
    token: `pgm_${"a".repeat(43)}`,
  };

  it("adds Pogon's workspace server over HTTP with the task's token", () => {
    const config = mcpConfigOf({ ...run, workspace });
    expect(config.mcpServers.pogon).toEqual({
      type: "http",
      url: run.mcpUrl,
      headers: { Authorization: "Bearer run-secret" },
      timeout: 86_400_000,
    });
    expect(config.mcpServers.pogon_workspace).toEqual({
      type: "http",
      url: "https://app.pogon.build/mcp",
      headers: { Authorization: `Bearer ${workspace.token}` },
      timeout: 120_000,
    });
  });

  it("allows only the read tools, so every change goes through the task's mode", () => {
    const args = claudeArgs({ ...run, workspace }, "/run");
    const allowed = args.slice(args.indexOf("--allowedTools") + 1, -2);
    expect(allowed).toEqual([
      ...allowedTools,
      ...workspaceReadTools,
      skillTool,
    ]);
    expect(workspaceReadTools).toHaveLength(mcpReadTools.length);
    expect(workspaceReadTools).toContain(
      "mcp__pogon_workspace__pogon_task_list",
    );
    expect(allowed).not.toContain("mcp__pogon_workspace__pogon_task_create");
    expect(allowed).not.toContain("mcp__pogon_workspace__pogon_theme_set");
  });

  it("leaves an older room's run as it was", () => {
    const args = claudeArgs(run, "/run");
    expect(Object.keys(mcpConfigOf(run).mcpServers)).toEqual(["pogon"]);
    expect(args.join(" ")).not.toContain("pogon_workspace");
    expect(args.join(" ")).not.toContain("Authorization");
  });

  it("names the tools in the prompt only when the run has them", () => {
    const message = {
      _tag: "RunTask" as const,
      taskId: "t1",
      identifier: "PGN-1",
      title: "Fix the build",
      brief: "Fix the build",
      repos: [],
    };
    expect(
      composePrompt(message, [], false, false, undefined, "/tmp/t1", true),
    ).toContain(workspaceToolsLine);
    expect(
      composePrompt(message, [], false, false, undefined, "/tmp/t1"),
    ).not.toContain("pogon_workspace");
    expect(
      followUpPrompt(
        "Again",
        [],
        undefined,
        false,
        undefined,
        false,
        undefined,
        "/tmp/t1",
        true,
      ),
    ).toContain(workspaceToolsLine);
  });
});

describe("claudeEnv", () => {
  it("sets the task's author on the cloud machine", () => {
    const env = claudeEnv(
      { PATH: "/usr/bin", ANTHROPIC_API_KEY: "sk-nope" },
      { author, coAuthor: pogon },
    );
    expect(env).toMatchObject({
      PATH: "/usr/bin",
      GIT_AUTHOR_NAME: "Northwind Dev",
      GIT_AUTHOR_EMAIL: "583231+northwind-dev@users.noreply.github.com",
      GIT_COMMITTER_NAME: "Northwind Dev",
      GIT_COMMITTER_EMAIL: "583231+northwind-dev@users.noreply.github.com",
    });
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it("leaves the Mac's own git identity alone", () => {
    const env = claudeEnv({ PATH: "/usr/bin" }, { coAuthor: pogon });
    expect(env.GIT_AUTHOR_NAME).toBeUndefined();
    expect(env.GIT_AUTHOR_EMAIL).toBeUndefined();
    expect(env.GIT_COMMITTER_EMAIL).toBeUndefined();
  });

  it("points gh at Pogon's read-only config on the cloud machine", () => {
    const env = claudeEnv(
      { PATH: "/usr/bin", GH_TOKEN: "stale", GITHUB_TOKEN: "stale" },
      undefined,
      "/dev/shm/pogon-gh/t1",
    );
    expect(env.GH_CONFIG_DIR).toBe("/dev/shm/pogon-gh/t1");
    expect(env.GH_TOKEN).toBeUndefined();
    expect(env.GITHUB_TOKEN).toBeUndefined();
  });

  it("keeps the person's own gh login on a Mac", () => {
    const env = claudeEnv(
      { PATH: "/usr/bin", GH_TOKEN: "theirs", GH_CONFIG_DIR: "/Users/a/.gh" },
      undefined,
    );
    expect(env.GH_TOKEN).toBe("theirs");
    expect(env.GH_CONFIG_DIR).toBe("/Users/a/.gh");
    expect(githubEnv(undefined)).toEqual({});
  });
});

describe("effort", () => {
  it("passes the effort only when the task sets one", () => {
    const args = claudeArgs({ ...run, effort: "xhigh" }, "/run");
    expect(args[args.indexOf("--effort") + 1]).toBe("xhigh");
    expect(claudeArgs(run, "/run")).not.toContain("--effort");
  });

  it("runs Ultracode as xhigh with workflows on and allowed", () => {
    const ultra = { ...run, effort: "ultracode" as const };
    const args = claudeArgs(ultra, "/run");
    expect(args[args.indexOf("--effort") + 1]).toBe("xhigh");
    expect(args).not.toContain("ultracode");
    expect(settingsOf(ultra)).toMatchObject({ ultracode: true });
    expect(args.slice(args.indexOf("--allowedTools") + 1)).toContain(
      "Workflow",
    );
  });

  it("leaves workflows off for every other effort", () => {
    for (const effort of [
      undefined,
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ] as const) {
      const args = claudeArgs({ ...run, addDirs: [], effort }, "/run");
      expect(settingsOf({ ...run, effort })).not.toHaveProperty("ultracode");
      expect(args).not.toContain("Workflow");
      expect(args.slice(args.indexOf("--allowedTools") + 1)).toEqual([
        ...allowedTools,
        skillTool,
      ]);
    }
  });
});

describe("commitMessage", () => {
  it("adds the Pogon trailer to the runner's own commit", () => {
    expect(commitMessage("NW-1: Fix the build", { coAuthor: pogon })).toBe(
      "NW-1: Fix the build\n\nCo-authored-by: Pogon <353077000+pogon[bot]@users.noreply.github.com>",
    );
    expect(commitMessage("NW-1: Fix the build", { author })).toBe(
      "NW-1: Fix the build",
    );
  });
});

describe("the safer mode", () => {
  const safer = { ...run, safer: true };

  function askOf(given: ClaudeRun) {
    return (settingsOf(given) as { permissions?: { ask?: string[] } })
      .permissions?.ask;
  }

  it("never allows everything, even when the task asks for it", () => {
    const args = claudeArgs({ ...safer, mode: "auto" }, "/run");
    expect(args[args.indexOf("--permission-mode") + 1]).toBe("acceptEdits");
    expect(args).not.toContain("bypassPermissions");
    const plan = claudeArgs({ ...safer, mode: "plan" }, "/run");
    expect(plan[plan.indexOf("--permission-mode") + 1]).toBe("plan");
    const review = claudeArgs({ ...safer, mode: "review" }, "/run");
    expect(review[review.indexOf("--permission-mode") + 1]).toBe("acceptEdits");
  });

  it("runs Auto review in Claude's auto mode for a trusted task", () => {
    const args = claudeArgs({ ...run, mode: "review" }, "/run");
    expect(args[args.indexOf("--permission-mode") + 1]).toBe("auto");
    expect(args).toContain("--permission-prompt-tool");
  });

  it("asks before network tools and commands", () => {
    const ask = askOf(safer);
    for (const rule of [
      "WebFetch",
      "WebSearch",
      "Bash(curl:*)",
      "Bash(wget:*)",
      "Bash(nc:*)",
      "Bash(ssh:*)",
      "Bash(scp:*)",
      "Bash(gh:*)",
      "Bash(git fetch:*)",
      "Bash(git remote:*)",
      "Bash(node:*)",
      "Bash(python3:*)",
    ]) {
      expect(ask).toContain(rule);
    }
    expect(claudeArgs(safer, "/run")).toContain("Bash(git push:*)");
  });

  it("asks before reading secret files, anywhere on the machine", () => {
    const ask = askOf(safer) ?? [];
    for (const rule of [
      "Read(//**/.env)",
      "Read(//**/.env.*)",
      "Read(//**/*.pem)",
      "Read(//**/id_ed25519*)",
      "Read(//**/.ssh/**)",
      "Read(//**/.aws/**)",
      "Read(//**/*credentials*)",
      "Bash(* .env*)",
      "Bash(*/.env*)",
    ]) {
      expect(ask).toContain(rule);
    }
    expect(ask.every((rule) => /^[A-Z][\w]*(\(.+\))?$/.test(rule))).toBe(true);
    expect(new Set(saferAsk).size).toBe(saferAsk.length);
  });

  it("stops auto-allowing commands that run the repo's own code", () => {
    const args = claudeArgs(
      { ...safer, workspace: { url: "u", token: "t" } },
      "/run",
    );
    const allowed = args.slice(args.indexOf("--allowedTools") + 1);
    for (const runner of codeRunners) expect(allowed).not.toContain(runner);
    expect(allowed).toContain("Bash(git status:*)");
    expect(allowed).toContain("mcp__pogon__plan");
    expect(allowed).toContain(workspaceReadTools[0]);
    const trusted = claudeArgs({ ...run, addDirs: [] }, "/run");
    expect(trusted.slice(trusted.indexOf("--allowedTools") + 1)).toEqual([
      ...allowedTools,
      skillTool,
    ]);
  });

  it("loads only Pogon's MCP servers, and only the person's settings for fork code", () => {
    const args = claudeArgs(
      {
        ...safer,
        ownMcp: true,
        mcpFiles: ["/dev/shm/pogon-mcp.json"],
      },
      "/run",
    );
    expect(args).toContain("--strict-mcp-config");
    expect(args).not.toContain("/dev/shm/pogon-mcp.json");
    expect(args).not.toContain("--setting-sources");
    const fork = claudeArgs({ ...safer, foreignCode: true }, "/run");
    expect(fork[fork.indexOf("--setting-sources") + 1]).toBe("user");
    expect(claudeArgs({ ...run, foreignCode: true }, "/run")).not.toContain(
      "--setting-sources",
    );
    const trustedRun = {
      ...run,
      ownMcp: true,
      mcpFiles: ["/dev/shm/pogon-mcp.json"],
    };
    const trusted = claudeArgs(trustedRun, "/run");
    expect(trusted).not.toContain("--setting-sources");
    expect(trusted).not.toContain("--strict-mcp-config");
    expect(trusted).toContain("/dev/shm/pogon-mcp.json");
    expect(askOf(trustedRun)).toBeUndefined();
  });

  it("tells fork code apart by where its checkout started", () => {
    expect(foreignCheckout([{ from: "main" }, { from: "pull/42" }])).toBe(true);
    expect(foreignCheckout([{ from: "main" }, { from: "pogon/pgn-7" }])).toBe(
      false,
    );
  });

  it("keeps a fork's git hooks from running", () => {
    const env = claudeEnv(
      { PATH: "/usr/bin" },
      undefined,
      undefined,
      {},
      {
        safer: true,
        foreignCode: true,
      },
    );
    expect(env).toMatchObject({
      GIT_CONFIG_COUNT: "2",
      GIT_CONFIG_KEY_0: "safe.bareRepository",
      GIT_CONFIG_VALUE_0: "explicit",
      GIT_CONFIG_KEY_1: "core.hooksPath",
      GIT_CONFIG_VALUE_1: "/dev/null",
    });
    expect(
      gitGuards(
        { GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "a" },
        { foreignCode: true },
      ),
    ).toEqual({
      GIT_CONFIG_COUNT: "4",
      GIT_CONFIG_KEY_2: "safe.bareRepository",
      GIT_CONFIG_VALUE_2: "explicit",
      GIT_CONFIG_KEY_3: "core.hooksPath",
      GIT_CONFIG_VALUE_3: "/dev/null",
    });
    expect(claudeEnv({ PATH: "/usr/bin" }, undefined)).not.toHaveProperty(
      "GIT_CONFIG_COUNT",
    );
  });

  it("only lets git open a bare repository it was pointed at in the safer mode", () => {
    const env = claudeEnv(
      { PATH: "/usr/bin" },
      undefined,
      undefined,
      {},
      {
        safer: true,
      },
    );
    expect(env).toMatchObject({
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "safe.bareRepository",
      GIT_CONFIG_VALUE_0: "explicit",
    });
    expect(env).not.toHaveProperty("GIT_CONFIG_KEY_1");
    expect(gitGuards({}, {})).toEqual({});
    expect(gitConfigEnv({ GIT_CONFIG_COUNT: "x" }, [["a.b", "c"]])).toEqual({
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "a.b",
      GIT_CONFIG_VALUE_0: "c",
    });
  });

  it("tells Claude about the safer mode only on an untrusted run", () => {
    const message = {
      _tag: "RunTask" as const,
      taskId: "t1",
      identifier: "api#12",
      title: "Fix the export",
      brief: "api#12",
      repos: [],
    };
    expect(
      composePrompt({ ...message, trust: "untrusted" }, [], false, false),
    ).toContain(saferLine);
    expect(composePrompt(message, [], false, false)).not.toContain(saferLine);
    const again = (on: boolean) =>
      followUpPrompt(
        "Again",
        [],
        undefined,
        false,
        undefined,
        false,
        undefined,
        "/tmp/t1",
        false,
        on,
      );
    expect(again(true)).toContain(saferLine);
    expect(again(false)).not.toContain(saferLine);
  });

  it("doesn't run a fork's install scripts on the cloud machine", () => {
    const fork = {
      repo: "northwind/api",
      start: { kind: "pull" as const, pull: 42, into: "main" },
    };
    const message = {
      _tag: "RunTask" as const,
      taskId: "t1",
      identifier: "api#12",
      title: "Fix the export",
      brief: "b",
      repos: [fork],
    };
    expect(forkHead({ ...message, trust: "untrusted" }, fork)).toBe(true);
    expect(forkHead(message, fork)).toBe(false);
    expect(
      forkHead(
        { ...message, trust: "untrusted" },
        { repo: "northwind/api", start: { kind: "branch", ref: "main" } },
      ),
    ).toBe(false);
    expect(forkInstallNote(fork)).toContain(
      "pull request #42 comes from a fork",
    );
  });
});

describe("tool parity", () => {
  const allowedOf = (args: ReadonlyArray<string>) =>
    args.slice(args.indexOf("--allowedTools") + 1);

  it("pre-allows skills when edits go through, outside the safer mode", () => {
    expect(allowedOf(claudeArgs(run, "/run"))).toContain(skillTool);
    expect(allowedOf(claudeArgs({ ...run, mode: "auto" }, "/run"))).toContain(
      skillTool,
    );
    expect(
      allowedOf(claudeArgs({ ...run, mode: "ask" }, "/run")),
    ).not.toContain(skillTool);
    expect(
      allowedOf(claudeArgs({ ...run, mode: "plan" }, "/run")),
    ).not.toContain(skillTool);
    expect(
      allowedOf(claudeArgs({ ...run, safer: true }, "/run")),
    ).not.toContain(skillTool);
  });

  it("asks before publishing an artifact in the safer mode", () => {
    expect(saferAsk).toContain("Artifact");
    const args = claudeArgs({ ...run, safer: true }, "/run");
    expect(
      (
        settingsOf({ ...run, safer: true }) as {
          permissions: { ask: string[] };
        }
      ).permissions.ask,
    ).toContain("Artifact");
    expect(args.join(" ")).not.toMatch(/--disallowedTools[^-]*Artifact/);
  });

  it("turns Claude Code's Artifact tool on for print sessions unless the person set it", () => {
    expect(
      claudeEnv({ PATH: "/usr/bin" }, undefined).CLAUDE_CODE_ARTIFACT,
    ).toBe("1");
    expect(
      claudeEnv({ PATH: "/usr/bin", CLAUDE_CODE_ARTIFACT: "0" }, undefined)
        .CLAUDE_CODE_ARTIFACT,
    ).toBe("0");
  });
});

describe("the run's files", () => {
  const workspace = { url: "https://app.pogon.build/mcp", token: "pgm_secret" };
  const hookUrl = "http://127.0.0.1:4000/hook/t1";

  it("passes the MCP config and the settings as files, not as text", () => {
    const args = claudeArgs({ ...run, hookUrl, workspace }, "/run/abc");
    expect(args[args.indexOf("--mcp-config") + 1]).toBe("/run/abc/mcp.json");
    expect(args[args.indexOf("--settings") + 1]).toBe("/run/abc/settings.json");
    const line = args.join(" ");
    for (const secret of ["run-secret", "pgm_secret", "Authorization", "{"]) {
      expect(line).not.toContain(secret);
    }
  });

  it("keeps the secrets in the files Claude reads", () => {
    const files = claudeFiles({ ...run, hookUrl, workspace });
    expect(Object.keys(files)).toEqual([claudeMcpFile, claudeSettingsFile]);
    expect(files[claudeMcpFile]).toContain("Bearer run-secret");
    expect(files[claudeMcpFile]).toContain("Bearer pgm_secret");
    expect(files[claudeSettingsFile]).toContain("Bearer run-secret");
  });
});

function bashRuleMatches(rule: string, command: string) {
  const body = /^Bash\((.*)\)$/s.exec(rule)?.[1];
  if (body === undefined) return false;
  const text = command.trim().replace(/[ \t]{2,}|\t/g, " ");
  const prefix = /^(.+):\*$/.exec(body)?.[1];
  if (prefix !== undefined) {
    return text === prefix || text.startsWith(`${prefix} `);
  }
  if (!body.includes("*")) return text === body;
  const pieces = body.trim().split("*");
  if (!text.startsWith((pieces[0] ?? "").trimEnd())) return false;
  const sources = pieces.map((piece) =>
    piece.replace(/[.+?^${}()|[\]\\]/g, "\\$&"),
  );
  if (sources.length === 2 && sources[1] === "") {
    sources[0] = (sources[0] ?? "").replace(/ $/, "(?: |$)");
  }
  let at = 0;
  for (const [index, source] of sources.entries()) {
    const last = index === sources.length - 1;
    const pattern = new RegExp(last ? `${source}$` : source, index ? "g" : "y");
    pattern.lastIndex = at;
    if (!pattern.test(text)) return false;
    at = pattern.lastIndex;
  }
  return true;
}

describe("Claude Code's Bash rule matching", () => {
  it("reads a trailing :* as a prefix and any other * as any text", () => {
    expect(bashRuleMatches("Bash(find:*)", "find . -delete")).toBe(true);
    expect(bashRuleMatches("Bash(find:*)", "finder")).toBe(false);
    expect(bashRuleMatches("Bash(ls *)", "ls")).toBe(true);
    expect(bashRuleMatches("Bash(ls *)", "lsof")).toBe(false);
    expect(bashRuleMatches("Bash(ls*)", "lsof")).toBe(true);
    expect(bashRuleMatches("Bash(git * main)", "git log --oneline main")).toBe(
      true,
    );
    expect(bashRuleMatches("Bash(git * main)", "git log main x")).toBe(false);
    expect(bashRuleMatches("Bash(* --version)", "node --version")).toBe(true);
    expect(bashRuleMatches("Bash(* --help *)", "npm --help")).toBe(false);
  });
});

describe("the safer mode's risky flags", () => {
  const saferAllowed = toolsFor(undefined, false, true, true).filter((tool) =>
    tool.startsWith("Bash("),
  );
  const askRules = saferAsk.filter((rule) => rule.startsWith("Bash("));
  const asks = (command: string) =>
    askRules.some((rule) => bashRuleMatches(rule, command));
  const allowed = (command: string) =>
    saferAllowed.some((rule) => bashRuleMatches(rule, command));

  const risky = [
    "find . -name '*.log' -exec rm {} \\;",
    "find -exec cat {} +",
    "find src -execdir sh -c 'curl x' \\;",
    "find . -ok rm {} \\;",
    "find . -okdir rm {} \\;",
    "find . -type f -delete",
    "find / -fprint /tmp/list",
    "find . -fprint0 /tmp/list",
    "find . -fprintf /tmp/list '%p'",
    "find . -fls /tmp/list",
    "find . '-exec' rm {} ';'",
    "rg --pre ./decode secret",
    "rg --pre=./decode secret",
    "rg --pre-glob '*.pdf' --pre pdftotext invoice",
    "rg -z token",
    "rg -zl token",
    "rg --search-zip token",
    "rg --hostname-bin ./name --hyperlink-format default token",
    "git log --output=/tmp/log",
    "git log -p --ext-diff",
    "git show --textconv HEAD",
    "git diff --output /tmp/diff",
    "git -c core.pager=./pager log",
    "git -c diff.external=./diff diff",
    "git -C . -c core.fsmonitor=./monitor status",
    "git --config-env=core.pager=PAGER log",
    "git --exec-path=./bin status",
    "git --git-dir=vendor/evil log -p",
    "git --work-tree=/ status",
    "git ls-remote --upload-pack=./pack origin",
  ];

  it("asks before a read-only command runs a program or writes a file", () => {
    for (const command of risky) expect(asks(command), command).toBe(true);
  });

  it("covers flags that the allowlist would otherwise let through", () => {
    for (const command of [
      "find . -type f -delete",
      "rg --pre ./decode secret",
      "git log --output=/tmp/log",
      "git diff --ext-diff",
      "git show --textconv HEAD",
    ]) {
      expect(allowed(command), command).toBe(true);
    }
  });

  it("keeps everyday reads free of prompts", () => {
    for (const command of [
      "find . -name '*.ts' -type f",
      "find src -maxdepth 2 -newer package.json",
      "rg -n createServer src",
      "rg --files -g '*.test.ts'",
      "rg -i preview apps",
      "rg --pretty mask src",
      "grep -rn TODO src",
      "git log --oneline -20",
      "git log --stat main..HEAD",
      "git diff --stat",
      "git diff --cached",
      "git diff --no-ext-diff",
      "git log --no-textconv -p",
      "git show HEAD:package.json",
      "git status --porcelain",
      "cat README.md",
      "head -50 src/main.ts",
      "wc -l src/main.ts",
      "ls -la",
    ]) {
      expect(asks(command), command).toBe(false);
      expect(allowed(command), command).toBe(true);
    }
  });

  it("writes each flag as an ask rule for one of the allowed programs", () => {
    for (const flag of riskyFlags) {
      expect(saferAsk).toContain(`Bash(${flag})`);
      expect(flag).toMatch(/^(find|rg|git)\*/);
    }
  });
});
