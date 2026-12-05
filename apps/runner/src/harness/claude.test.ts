import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as BunChildProcessSpawner from "@effect/platform-bun/BunChildProcessSpawner";
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import * as BunPath from "@effect/platform-bun/BunPath";
import type { ClaudeModel, RunTask, StepCall } from "@pogon/protocol";
import { Effect, type FileSystem, Layer } from "effect";
import { afterAll, describe, expect, it } from "vite-plus/test";
import { browserState } from "../browser";
import {
  claudeArgs,
  claudeEnv,
  claudeFiles,
  type ClaudeRun,
} from "../claude-args";
import { readOnlyStep } from "../flow-steps";
import {
  claudeEnvOf,
  claudeHarness,
  claudeInbox,
  claudeInfo,
  claudeOutcome,
  claudeRunOf,
  claudeSessionId,
  claudeSignInHints,
} from "./claude";
import type { HarnessSink } from "./harness";
import { useHarnessSettings } from "./settings";
import { runSpec, type SpecContext } from "./spec";

const base: RunTask = {
  _tag: "RunTask",
  taskId: "t1",
  identifier: "NW-1",
  title: "Fix the export",
  brief: "Fix the export",
  repos: [],
};

const context: SpecContext = {
  prompt: "Fix the export",
  cwd: "/work/.pogon/tasks/t1/web",
  worktrees: [
    { repo: "northwind/web", branch: "pogon/fix", path: "/work/t1/web" },
  ],
  addDirs: ["/work/.pogon/tasks/t1/api"],
  attachments: [],
  place: "local",
  mcpUrl: "http://127.0.0.1:4000/mcp/t1",
  mcpSecret: "run-secret",
  hookUrl: "http://127.0.0.1:4000/hook/t1",
  ownMcp: true,
  foreignCode: false,
  env: { base: { PATH: "/usr/bin", ANTHROPIC_API_KEY: "sk-nope" } },
};

const step = (kind: StepCall["kind"]): StepCall => ({
  step: kind,
  kind,
  cause: "start",
  round: 1,
  rounds: 2,
  fresh: kind !== "build",
  report: kind !== "build",
  flow: "f1",
  kinds: ["plan", "build", "review", "test", "pull_request"],
  at: 1,
});

function inlineRun(
  message: RunTask,
  given: SpecContext,
  sessionId: string,
): ClaudeRun {
  const safer = message.trust === "untrusted";
  return {
    prompt: given.prompt,
    sessionId,
    ...(message.merge ? { merges: true } : {}),
    ...(message.schedules ? { schedules: true } : {}),
    ...(message.resume ? { resume: message.resume } : {}),
    ...(message.resume && message.fork ? { fork: true } : {}),
    ...(message.step?.kind === "plan"
      ? { mode: "plan" as const }
      : message.mode
        ? { mode: message.mode }
        : {}),
    ...(readOnlyStep(message.step) ? { readOnly: true } : {}),
    mcpUrl: given.mcpUrl,
    mcpSecret: given.mcpSecret,
    hookUrl: given.hookUrl,
    ownMcp: given.ownMcp,
    ...(given.mcpFile ? { mcpFiles: [given.mcpFile] } : {}),
    ...(safer ? { safer: true } : {}),
    ...(given.foreignCode ? { foreignCode: true } : {}),
    addDirs: given.addDirs,
    ...(message.attribution ? { attribution: message.attribution } : {}),
    ...(message.effort ? { effort: message.effort } : {}),
    ...(message.model ? { model: message.model as ClaudeModel } : {}),
    ...(message.budget ? { budget: message.budget } : {}),
    ...(given.memory ? { memory: given.memory } : {}),
    ...(given.browser ? { browser: given.browser.server } : {}),
    ...(given.workspace ? { workspace: given.workspace } : {}),
  };
}

const cases: ReadonlyArray<[string, RunTask, SpecContext]> = [
  ["a fresh run", { ...base, model: "claude-opus-5-5" }, context],
  [
    "a follow-up that resumes",
    {
      ...base,
      resume: "s0",
      followUp: "Also fix the import",
      mode: "ask",
      effort: "high",
    },
    context,
  ],
  [
    "an imported session that forks",
    { ...base, resume: "s0", fork: true, model: "claude-sonnet-5-5" },
    { ...context, memory: "/Users/a/.claude/projects/web/memory" },
  ],
  [
    "a plan step with a budget",
    { ...base, step: step("plan"), mode: "auto", budget: 2.5 },
    context,
  ],
  [
    "a review step on Ultracode",
    {
      ...base,
      step: step("review"),
      effort: "ultracode",
      merge: true,
      schedules: true,
    },
    context,
  ],
  [
    "an untrusted cloud run on fork code",
    {
      ...base,
      trust: "untrusted",
      mode: "auto",
      attribution: {
        author: { name: "Northwind Dev", email: "dev@northwind.example" },
      },
    },
    {
      ...context,
      place: "machine",
      ownMcp: false,
      mcpFile: "/dev/shm/pogon-mcp.json",
      foreignCode: true,
      workspace: { url: "https://app.pogon.build/mcp", token: "tok" },
      browser: {
        server: { type: "stdio", command: "npx", args: ["browser"], env: {} },
        pages: browserState(),
      },
      env: {
        base: { PATH: "/usr/bin", GIT_CONFIG_COUNT: "1" },
        variables: { API_URL: "https://api.northwind.example" },
        githubConfig: "/dev/shm/pogon-gh/t1",
      },
    },
  ],
];

describe("the Claude harness", () => {
  for (const [name, message, given] of cases) {
    it(`builds the same claude command as before for ${name}`, () => {
      const spec = runSpec(message, given);
      const before = inlineRun(message, given, "s1");
      const after = claudeRunOf(spec, "s1");
      expect(after).toEqual(before);
      expect(claudeArgs(after, "/run")).toEqual(claudeArgs(before, "/run"));
      expect(claudeFiles(after)).toEqual(claudeFiles(before));
      expect(claudeEnvOf(spec)).toEqual(
        claudeEnv(
          given.env.base,
          message.attribution,
          given.env.githubConfig,
          given.env.variables,
          {
            safer: message.trust === "untrusted",
            foreignCode: given.foreignCode,
          },
        ),
      );
    });
  }

  it("falls back to the default Claude model for a model it doesn't know", () => {
    const spec = runSpec({ ...base, model: "gpt-6-sol" }, context);
    expect(claudeRunOf(spec, "s1").model).toBe("claude-opus-5-5");
    expect(claudeRunOf(runSpec(base, context), "s1")).not.toHaveProperty(
      "model",
    );
  });

  it("resumes the session it was given unless it forks it", () => {
    expect(claudeSessionId({ resume: "s0" })).toBe("s0");
    expect(claudeSessionId({ resume: "s0", fork: true })).not.toBe("s0");
    expect(claudeSessionId({})).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("keeps the usage limit's reset time on a failed turn", () => {
    const local = { place: "local" as const };
    const limited = {
      ok: false,
      summary: "You've hit your session limit",
    };
    expect(claudeOutcome(limited, "", local, 1_764_420_000_000)).toEqual({
      ...limited,
      limitResetsAt: 1_764_420_000_000,
    });
    expect(
      claudeOutcome(
        { ok: true, summary: "Done." },
        "",
        local,
        1_764_420_000_000,
      ),
    ).toEqual({ ok: true, summary: "Done." });
    expect(claudeOutcome(limited, "", local)).toEqual(limited);
  });

  it("reads how a run ended", () => {
    const local = { place: "local" as const };
    expect(claudeOutcome({ ok: true, summary: "Done." }, "", local)).toEqual({
      ok: true,
      summary: "Done.",
    });
    expect(
      claudeOutcome(
        { ok: false, summary: "No conversation found with session ID: s0" },
        "",
        { ...local, resume: "s0" },
      ),
    ).toEqual({ ok: false, summary: "", missingSession: true });
    expect(
      claudeOutcome(null, "Invalid API key. Please run /login", {
        place: "machine",
      }),
    ).toEqual({
      ok: false,
      summary: claudeSignInHints.machine,
      signedOut: true,
    });
    expect(
      claudeOutcome(
        { ok: false, summary: "", overBudget: true, cost: 2.6 },
        "",
        local,
      ),
    ).toMatchObject({
      ok: false,
      summary: "Stopped at this step's budget.",
      overBudget: true,
    });
    expect(claudeOutcome(null, "a\nb\nc\nd", local)).toEqual({
      ok: false,
      summary: "Claude Code stopped: b c d",
    });
    expect(claudeOutcome(null, "", local).summary).toBe(
      "Claude Code stopped without a result.",
    );
  });

  it("describes itself with its models and capabilities", () => {
    const info = claudeInfo("2.1.327");
    expect(info).toMatchObject({ id: "claude", version: "2.1.327" });
    expect(info.models?.some((model) => model.isDefault)).toBe(true);
    expect(info.features).toContain("backgroundWork");
    expect(info.features).not.toContain("steer");
  });
});

function png(width: number, height: number) {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

describe("Claude's attachments", () => {
  const root = mkdtempSync(join(tmpdir(), "pogon-claude-inbox-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const run = <A>(effect: Effect.Effect<A, never, FileSystem.FileSystem>) =>
    Effect.runPromise(effect.pipe(Effect.provide(BunFileSystem.layer)));

  it("passes the attachments folder to Claude", () => {
    const dir = "/work/.pogon/tasks/t1/attachments";
    const spec = runSpec(base, { ...context, attachmentDir: dir });
    expect(claudeRunOf(spec, "s1").attachmentDir).toBe(dir);
    expect(claudeArgs(claudeRunOf(spec, "s1"), "/run").slice(-2)).toEqual([
      "--add-dir",
      dir,
    ]);
  });

  it("sends attached images inline and keeps the session's budget across restarts", async () => {
    const dir = join(root, "NW-12", "attachments");
    mkdirSync(dir, { recursive: true });
    const shot = png(800, 600);
    writeFileSync(join(dir, "ab-shot.png"), shot);
    writeFileSync(join(dir, "cd-notes.txt"), "notes");
    const text = `Match this\n\nAttached files:\n- ${dir}/ab-shot.png\n- ${dir}/cd-notes.txt`;
    const cost = {
      pages: 0,
      bytes: 4 * Math.ceil(shot.length / 3) + 128,
      images: 1,
    };
    const inbox = await run(claudeInbox({ attachmentDir: dir }, "s1"));
    const first = await run(inbox.content(text));
    expect(first.cost).toEqual(cost);
    expect(first.content).toEqual([
      {
        type: "image",
        source: {
          type: "base64",
          media_type: "image/png",
          data: Buffer.from(shot).toString("base64"),
        },
      },
      { type: "text", text },
    ]);
    expect(await run(inbox.content("No files this time"))).toEqual({
      content: "No files this time",
      cost: { pages: 0, bytes: 0, images: 0 },
    });
    const file = join(root, "NW-12", ".pogon-attachment-budget.json");
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ s1: cost });

    const resumed = await run(
      claudeInbox({ attachmentDir: dir, resume: "s1" }, "s1"),
    );
    await run(resumed.content(text));
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      s1: { pages: 0, bytes: cost.bytes * 2, images: 2 },
    });
    await run(resumed.refund(cost));
    expect(JSON.parse(readFileSync(file, "utf8")).s1).toEqual(cost);

    const forked = await run(
      claudeInbox({ attachmentDir: dir, resume: "s1" }, "s2"),
    );
    await run(forked.compacting);
    await run(forked.content(text));
    await run(forked.compacted(true));
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      s1: cost,
      s2: cost,
    });

    const fresh = await run(claudeInbox({ attachmentDir: dir }, "s3"));
    await run(fresh.content(text));
    expect(JSON.parse(readFileSync(file, "utf8")).s3).toEqual(cost);
    await run(fresh.compacted(false));
    await run(fresh.compacted(true));
    expect(JSON.parse(readFileSync(file, "utf8")).s3).toEqual({
      pages: 0,
      bytes: 0,
      images: 0,
    });
  });

  it("never inlines files from outside the task's attachments", async () => {
    const dir = join(root, "NW-13", "attachments");
    const outside = join(root, "elsewhere.png");
    writeFileSync(outside, png(10, 10));
    const inbox = await run(claudeInbox({ attachmentDir: dir }, "s1"));
    const text = `Look\n\nAttached files:\n- ${outside}`;
    expect((await run(inbox.content(text))).content).toBe(text);
  });
});

const fakeClaude = `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const argv = process.argv.slice(2);
const after = (flag) => argv[argv.indexOf(flag) + 1];
const mode = (file) => fs.statSync(file).mode & 0o777;
const mcp = after("--mcp-config");
const settings = after("--settings");
fs.writeFileSync(process.env.FAKE_LOG, JSON.stringify({
  argv,
  mcp,
  settings,
  dirMode: mode(path.dirname(mcp)),
  mcpMode: mode(mcp),
  settingsMode: mode(settings),
  mcpText: fs.readFileSync(mcp, "utf8"),
  settingsText: fs.readFileSync(settings, "utf8"),
}));
process.stdin.once("data", () => {
  process.stdout.write(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "done" }) + "\\n");
  process.exit(0);
});
`;

describe("a Claude run's secrets", () => {
  const root = mkdtempSync(join(tmpdir(), "pogon-claude-run-"));
  const bin = join(root, "claude");
  const log = join(root, "argv.json");
  writeFileSync(bin, fakeClaude);
  chmodSync(bin, 0o755);
  afterAll(() => {
    useHarnessSettings({});
    rmSync(root, { recursive: true, force: true });
  });
  const services = BunChildProcessSpawner.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
  );
  const sink: HarnessSink = {
    emit: () => Effect.void,
    started: () => Effect.void,
    ask: () => Effect.succeed({ allow: false }),
    question: () => Effect.succeed(null),
  };

  it("hands Claude its MCP config and settings in private files it removes after", async () => {
    useHarnessSettings({ claude: { binary: bin } });
    const spec = runSpec(base, {
      ...context,
      cwd: root,
      workspace: { url: "https://app.pogon.build/mcp", token: "pgm_secret" },
      env: { base: { PATH: process.env.PATH ?? "/usr/bin", FAKE_LOG: log } },
    });
    const outcome = await Effect.runPromise(
      claudeHarness.run(spec, sink).pipe(Effect.provide(services)),
    );
    expect(outcome.ok).toBe(true);
    const seen = JSON.parse(readFileSync(log, "utf8")) as {
      argv: string[];
      mcp: string;
      settings: string;
      dirMode: number;
      mcpMode: number;
      settingsMode: number;
      mcpText: string;
      settingsText: string;
    };
    expect(seen.argv.join(" ")).not.toContain("run-secret");
    expect(seen.argv.join(" ")).not.toContain("pgm_secret");
    expect(seen.dirMode).toBe(0o700);
    expect(seen.mcpMode).toBe(0o600);
    expect(seen.settingsMode).toBe(0o600);
    expect(seen.mcpText).toContain("Bearer run-secret");
    expect(seen.mcpText).toContain("Bearer pgm_secret");
    expect(seen.settingsText).toContain("Bearer run-secret");
    expect(existsSync(seen.mcp)).toBe(false);
    expect(existsSync(seen.settings)).toBe(false);
  });
});
