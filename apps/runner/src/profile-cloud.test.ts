import { execFileSync } from "node:child_process";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  allProfileItems,
  type CloudMemory,
  type CloudProfile,
} from "@pogon/protocol";
import { Effect, Redacted } from "effect";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { claudeArgs, claudeEnv } from "./claude-args";
import { memoryFolder } from "./claude-context";
import {
  applyCloudProfile,
  cloudSetup,
  cloudVariables,
  finishCloudSetup,
  mcpServers,
  setupManifest,
  setupUnavailable,
  newSetupNote,
} from "./profile-cloud";

let root = "";
let claudeDir = "";
let envRoot = "";
let clone = "";
let taskFolder = "";
let tree = "";

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "pogon-cloud-")));
  claudeDir = join(root, "home", ".claude");
  envRoot = join(root, "shm", "pogon-env");
  clone = join(root, "work", "northwind", "api");
  taskFolder = join(root, "work", ".pogon", "tasks", "t1");
  tree = join(taskFolder, "api");
  await mkdir(join(clone, "apps", "web"), { recursive: true });
  git(clone, "init", "-q", "-b", "main");
  git(clone, "config", "user.email", "agent@pogon.build");
  git(clone, "config", "user.name", "Pogon");
  await writeFile(join(clone, ".gitignore"), ".env\n");
  await writeFile(join(clone, "apps", "web", "page.tsx"), "export {};\n");
  git(clone, "add", ".");
  git(clone, "commit", "-q", "-m", "init");
  await mkdir(taskFolder, { recursive: true });
  git(clone, "worktree", "add", "-q", tree);
});

afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

const items = allProfileItems;

function profile(overrides: Partial<CloudProfile> = {}): CloudProfile {
  return {
    enabled: true,
    items,
    files: [
      { kind: "instructions", path: "CLAUDE.md", content: "# Andrew\n" },
      { kind: "skill", path: "review/SKILL.md", content: "# Review\n" },
      {
        kind: "skill",
        path: "review/scripts/check.sh",
        content: "#!/bin/sh\necho ok\n",
      },
      { kind: "agent", path: "reviewer.md", content: "Review.\n" },
      { kind: "command", path: "ship/deploy.md", content: "Deploy.\n" },
      {
        kind: "instructions",
        repo: "northwind/api",
        path: "CLAUDE.md",
        content: "All projects.\n",
      },
      {
        kind: "instructions",
        repo: "northwind/api",
        path: "CLAUDE.local.md",
        content: "Local notes.\n",
      },
      {
        kind: "memory",
        repo: "northwind/api",
        path: "MEMORY.md",
        content: "- [Tests](tests.md): run vp test\n",
      },
      {
        kind: "memory",
        repo: "northwind/api",
        path: "tests.md",
        content: "Run vp test.\n",
      },
      {
        kind: "env",
        repo: "northwind/api",
        path: ".env",
        content: "API_URL=https://api.northwind.dev\n",
      },
      {
        kind: "env",
        repo: "northwind/api",
        path: "apps/web/.env.local",
        content: "STRIPE_SECRET_KEY=sk_test_northwind\n",
      },
      {
        kind: "mcp",
        path: "linear",
        content: JSON.stringify({
          type: "http",
          url: "https://mcp.linear.app/mcp",
          headers: { Authorization: "Bearer lin" },
        }),
      },
      {
        kind: "mcp",
        path: "context7",
        content: JSON.stringify({ type: "stdio", command: "npx", args: ["x"] }),
      },
      {
        kind: "mcp",
        path: "fetch",
        content: JSON.stringify({ type: "stdio", command: "uvx", args: ["x"] }),
      },
      {
        kind: "mcp",
        repo: "northwind/web",
        path: "elsewhere",
        content: JSON.stringify({ type: "http", url: "https://x.dev" }),
      },
    ],
    variables: [
      { name: "AWS_ACCESS_KEY_ID", value: Redacted.make("AKIA_ALL") },
      {
        name: "AWS_ACCESS_KEY_ID",
        value: Redacted.make("AKIA_API"),
        repo: "northwind/api",
      },
      { name: "TOKEN", value: Redacted.make("web"), repo: "northwind/web" },
      { name: "PATH", value: Redacted.make("/evil") },
    ],
    ...overrides,
  };
}

const which = (command: string) => (command === "npx" ? "/usr/bin/npx" : null);

function apply(value: CloudProfile | null) {
  return applyCloudProfile({
    profile: value,
    taskId: "t1",
    taskFolder,
    trees: [{ repo: "northwind/api", path: tree }],
    claudeDir,
    envRoot,
    which,
  });
}

describe("cloud setup", () => {
  it("writes instructions, tools, memory, MCP servers and variables", async () => {
    const setup = await apply(profile());
    expect(await readFile(join(claudeDir, "CLAUDE.md"), "utf8")).toBe(
      "# Andrew\n",
    );
    expect(
      await readFile(join(claudeDir, "skills", "review", "SKILL.md"), "utf8"),
    ).toBe("# Review\n");
    const script = await stat(
      join(claudeDir, "skills", "review", "scripts", "check.sh"),
    );
    expect(script.mode & 0o111).not.toBe(0);
    expect(
      await readFile(join(claudeDir, "agents", "reviewer.md"), "utf8"),
    ).toBe("Review.\n");
    expect(await readFile(join(taskFolder, "CLAUDE.md"), "utf8")).toBe(
      "All projects.\n",
    );
    expect(await readFile(join(taskFolder, "CLAUDE.local.md"), "utf8")).toBe(
      "Local notes.\n",
    );
    const folder = memoryFolder(join(claudeDir, "projects"), clone);
    expect(setup.memory?.folder).toBe(folder);
    expect(await readFile(join(folder ?? "", "tests.md"), "utf8")).toBe(
      "Run vp test.\n",
    );
    expect(setup.variables).toEqual({ AWS_ACCESS_KEY_ID: "AKIA_API" });
    expect(setup.secrets).toEqual([
      { name: "AWS_ACCESS_KEY_ID", value: "AKIA_API" },
      { name: "API_URL", value: "https://api.northwind.dev" },
      { name: "STRIPE_SECRET_KEY", value: "sk_test_northwind" },
    ]);
    expect(setup.connectors).toBe(true);
    const mcp = JSON.parse(await readFile(setup.mcpFile ?? "", "utf8"));
    expect(Object.keys(mcp.mcpServers).toSorted()).toEqual([
      "context7",
      "linear",
    ]);
    expect(setup.note).toContain("Using your Mac's setup:");
    expect(setup.note).toContain("2 memories");
    expect(setup.note).toContain("2 .env files");
    expect(setup.note).toContain("fetch can't start on the cloud machine");
    await finishCloudSetup(setup);
  });

  it("keeps .env files in memory-backed storage, linked and ignored, and removes them after", async () => {
    const setup = await apply(profile());
    const link = join(tree, "apps", "web", ".env.local");
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    const target = await readlink(link);
    expect(target.startsWith(join(envRoot, "t1"))).toBe(true);
    expect((await stat(target)).mode & 0o777).toBe(0o600);
    expect(await readFile(link, "utf8")).toBe(
      "STRIPE_SECRET_KEY=sk_test_northwind\n",
    );
    expect(git(tree, "status", "--porcelain")).toBe("");
    const memories: CloudMemory[] = [];
    await finishCloudSetup(setup, async (memory) => {
      memories.push(memory);
    });
    expect(await lstat(link).catch(() => null)).toBe(null);
    expect(await lstat(join(tree, ".env")).catch(() => null)).toBe(null);
    expect(await stat(join(envRoot, "t1")).catch(() => null)).toBe(null);
    expect(memories).toEqual([]);
  });

  it("sends back what Claude learned, with the version it started from", async () => {
    const setup = await apply(profile());
    const folder = setup.memory?.folder ?? "";
    await writeFile(join(folder, "tests.md"), "Run vp test.\nSeed first.\n");
    await writeFile(join(folder, "deploys.md"), "Never on Fridays.\n");
    const memories: CloudMemory[] = [];
    const sent = await finishCloudSetup(setup, async (memory) => {
      memories.push(memory);
    });
    expect(sent).toBe(2);
    expect(memories[0]?.task).toBe("t1");
    expect(memories[0]?.repo).toBe("northwind/api");
    const byPath = Object.fromEntries(
      (memories[0]?.files ?? []).map((entry) => [entry.path, entry]),
    );
    expect(byPath["tests.md"]?.content).toBe("Run vp test.\nSeed first.\n");
    expect(byPath["tests.md"]?.base).toMatch(/^[0-9a-f]{64}$/);
    expect(byPath["deploys.md"]?.base).toBe(undefined);
    expect(byPath["MEMORY.md"]).toBe(undefined);
  });

  it("removes what it wrote once the switch goes off", async () => {
    await apply(profile());
    const off = await apply({ ...profile(), enabled: false });
    expect(off.connectors).toBe(false);
    expect(off.variables).toEqual({});
    expect(await stat(join(claudeDir, "CLAUDE.md")).catch(() => null)).toBe(
      null,
    );
    expect(await stat(join(claudeDir, "skills")).catch(() => null)).toBe(null);
    expect(await stat(join(claudeDir, setupManifest)).catch(() => null)).toBe(
      null,
    );
    expect(await stat(join(taskFolder, "CLAUDE.md")).catch(() => null)).toBe(
      null,
    );
  });

  it("leaves the tools out when only that switch is off", async () => {
    const setup = await apply(
      profile({ items: { ...items, tools: false, env: false, mcp: false } }),
    );
    expect(await stat(join(claudeDir, "skills")).catch(() => null)).toBe(null);
    expect(await readFile(join(claudeDir, "CLAUDE.md"), "utf8")).toBe(
      "# Andrew\n",
    );
    expect(setup.links).toEqual([]);
    expect(setup.variables).toEqual({});
    expect(setup.mcpFile).toBe(undefined);
    expect(setup.connectors).toBe(false);
    await finishCloudSetup(setup);
  });

  it("never overwrites a real file in the worktree", async () => {
    await writeFile(join(tree, ".env"), "MINE=1\n");
    const setup = await apply(profile());
    expect(await readFile(join(tree, ".env"), "utf8")).toBe("MINE=1\n");
    await finishCloudSetup(setup);
    expect(await readFile(join(tree, ".env"), "utf8")).toBe("MINE=1\n");
    await rm(join(tree, ".env"));
  });

  it("leaves the machine alone when the setup can't be loaded", async () => {
    await apply(profile());
    vi.stubGlobal("fetch", async () => new Response("down", { status: 502 }));
    const result = await Effect.runPromise(
      cloudSetup(
        { url: "http://pogon.internal", token: "machine" },
        {
          taskId: "t1",
          taskFolder,
          trees: [{ repo: "northwind/api", path: tree }],
          claudeDir,
          envRoot,
          which,
        },
      ),
    );
    vi.unstubAllGlobals();
    expect(result).toEqual({ note: setupUnavailable });
    expect(await readFile(join(claudeDir, "CLAUDE.md"), "utf8")).toBe(
      "# Andrew\n",
    );
  });
});

describe("the setup line in the thread", () => {
  it("shows once per task, and again only when the setup changes", async () => {
    const folder = join(root, "setup-note-task");
    const first = "Using your Mac's setup: 2 memories.";
    const show = (note: string | undefined) =>
      Effect.runPromise(newSetupNote(folder, note));
    expect(await show(first)).toBe(first);
    expect(await show(first)).toBeUndefined();
    const changed = "Using your Mac's setup: 3 memories.";
    expect(await show(changed)).toBe(changed);
    expect(await show(setupUnavailable)).toBe(setupUnavailable);
    expect(await show(setupUnavailable)).toBe(setupUnavailable);
    expect(await show(undefined)).toBeUndefined();
  });
});

describe("cloud MCP servers and variables", () => {
  it("skips servers for other repos and commands the machine lacks", () => {
    const { servers, skipped } = mcpServers(
      profile(),
      ["northwind/api"],
      which,
    );
    expect(Object.keys(servers).toSorted()).toEqual(["context7", "linear"]);
    expect(skipped).toEqual(["fetch"]);
  });

  it("lets a repo's variable win and drops names Pogon sets", () => {
    expect(
      cloudVariables(profile(), ["northwind/api", "northwind/web"]),
    ).toEqual({ AWS_ACCESS_KEY_ID: "AKIA_API", TOKEN: "web" });
  });

  it("passes the MCP file and drops --strict-mcp-config for connectors", () => {
    const base = {
      prompt: "p",
      sessionId: "s",
      mcpUrl: "http://127.0.0.1:1/mcp",
      mcpSecret: "run-secret",
      addDirs: [],
    };
    const args = claudeArgs(
      {
        ...base,
        ownMcp: true,
        mcpFiles: ["/dev/shm/pogon-env/t1/mcp.json"],
      },
      "/run",
    );
    const at = args.indexOf("--mcp-config");
    expect(args[at + 2]).toBe("/dev/shm/pogon-env/t1/mcp.json");
    expect(args).not.toContain("--strict-mcp-config");
    expect(claudeArgs(base, "/run")).toContain("--strict-mcp-config");
  });

  it("gives Claude the variables without letting them replace Pogon's", () => {
    const env = claudeEnv({ HOME: "/home/node" }, undefined, "/dev/shm/gh", {
      AWS_ACCESS_KEY_ID: "AKIA",
    });
    expect(env.AWS_ACCESS_KEY_ID).toBe("AKIA");
    expect(env.GH_CONFIG_DIR).toBe("/dev/shm/gh");
    expect(env.ANTHROPIC_API_KEY).toBe(undefined);
  });
});
