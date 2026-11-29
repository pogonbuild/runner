import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  allProfileItems,
  type ProfileMemory,
  type ProfileUpload,
  type ProfileUploaded,
  profileLimits,
} from "@pogon/protocol";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { memoryFolder } from "./claude-context";
import {
  applyPulledMemory,
  capFiles,
  claudePaths,
  envListing,
  loadSyncState,
  makeProfileSync,
  memoryKey,
  pickMcpServers,
  readProfile,
  sha256,
  syncableServer,
} from "./profile";
import { spawnTimeout } from "./test-git";

const credential = "sk-ant-oat01-NORTHWIND-SECRET";
const accountEmail = "andrew.ackerman@northwind.test";

let root = "";
let home = "";
let checkout = "";
let memory = "";
let sundial = "";
const sundialSecret = "SUNDIAL_SECRET=sd_live_do_not_sync";
const productionSecret = "prod-northwind-do-not-sync";
const productionEnv = `DATABASE_URL=postgres://app:${productionSecret}@db.northwind.dev/app\nSTRIPE_SECRET_KEY=sk_live_northwind\n`;

async function put(path: string, content: string | Uint8Array) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
}

function git(cwd: string, ...args: string[]) {
  execFileSync("git", args, { cwd, stdio: "ignore" });
}

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "pogon-profile-")));
  home = join(root, "home");
  const claude = join(home, ".claude");
  await put(join(claude, "CLAUDE.md"), "# Andrew\nNo comments.\n");
  await put(
    join(claude, ".credentials.json"),
    JSON.stringify({ claudeAiOauth: { accessToken: credential } }),
  );
  await put(join(claude, "skills", "review", "SKILL.md"), "# Review\n");
  await put(
    join(claude, "skills", "review", "scripts", "check.sh"),
    "#!/bin/sh\necho ok\n",
  );
  await put(
    join(claude, "skills", "review", "logo.png"),
    new Uint8Array([0x89, 0x50, 0x00, 0x47]),
  );
  await put(join(claude, "skills", "review", ".env"), `KEY=${credential}\n`);
  await put(
    join(claude, "skills", "review", "node_modules", "x", "index.js"),
    "x",
  );
  await symlink(
    join(claude, ".credentials.json"),
    join(claude, "skills", "review", "token.json"),
  );
  await symlink(
    join(home, ".claude.json"),
    join(claude, "skills", "review", "config.md"),
  );
  await put(join(claude, "agents", "reviewer.md"), "Review carefully.\n");
  await put(join(claude, "agents", "notes.txt"), "not an agent\n");
  await put(join(claude, "commands", "ship", "deploy.md"), "Deploy it.\n");

  checkout = join(home, "projects", "api");
  await mkdir(checkout, { recursive: true });
  git(checkout, "init", "-q");
  git(
    checkout,
    "remote",
    "add",
    "origin",
    "https://github.com/northwind/api.git",
  );
  await put(
    join(checkout, ".gitignore"),
    ".env\n.env.*\nCLAUDE.local.md\nnode_modules\n",
  );
  await put(join(checkout, ".env"), "API_URL=https://api.northwind.dev\n");
  await put(
    join(checkout, "apps", "web", ".env.local"),
    "STRIPE_SECRET_KEY=sk_test_northwind\n",
  );
  await put(join(checkout, ".env.production"), productionEnv);
  await put(join(checkout, "CLAUDE.local.md"), "Local notes.\n");
  await put(join(home, "projects", "CLAUDE.md"), "All projects.\n");

  sundial = join(home, "projects", "sundial");
  await mkdir(sundial, { recursive: true });
  git(sundial, "init", "-q");
  await put(join(sundial, ".gitignore"), ".env\nCLAUDE.local.md\n");
  await put(join(sundial, ".env"), `${sundialSecret}\n`);
  await put(join(sundial, "CLAUDE.local.md"), "Sundial notes.\n");
  await put(
    join(memoryFolder(join(claude, "projects"), sundial) ?? "", "sundial.md"),
    "Sundial memory.\n",
  );

  memory = memoryFolder(join(claude, "projects"), checkout) ?? "";
  await put(join(memory, "MEMORY.md"), "- [Tests](tests.md): run vp test\n");
  await put(join(memory, "tests.md"), "Run vp test.\n");

  await put(
    join(home, ".claude.json"),
    JSON.stringify({
      oauthAccount: { emailAddress: accountEmail, accountUuid: "u1" },
      primaryApiKey: credential,
      mcpServers: {
        linear: {
          type: "http",
          url: "https://mcp.linear.app/mcp",
          headers: { Authorization: "Bearer lin_api_northwind" },
        },
        context7: {
          type: "stdio",
          command: "/opt/homebrew/bin/npx",
          args: ["-y", "@upstash/context7-mcp"],
          env: { CONTEXT7_KEY: "c7" },
        },
        mine: { command: "/Users/andrew/bin/server", args: [] },
        local: { type: "http", url: "http://localhost:3845/mcp" },
        pogon: { type: "http", url: "https://pogon.example/mcp" },
        files: {
          command: "npx",
          args: ["-y", "@modelcontextprotocol/server-filesystem", home],
        },
      },
      projects: {
        [checkout]: {
          allowedTools: ["Bash"],
          history: [{ display: credential }],
          mcpServers: {
            sentry: { type: "sse", url: "https://mcp.sentry.dev/sse" },
          },
        },
        [sundial]: {
          mcpServers: {
            sundial: { type: "http", url: "https://mcp.sundial.app/mcp" },
          },
        },
      },
    }),
  );
});

afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true });
}, spawnTimeout);

function paths() {
  return claudePaths({}, home);
}

const links = () => [
  { repo: "northwind/api", path: checkout },
  { repo: "sundial/sundial", path: sundial },
];

const workspace: ReadonlySet<string> = new Set(["northwind/api"]);

describe("readProfile", () => {
  it("reads what the cloud needs and never credentials", async () => {
    const snapshot = await readProfile({
      links: links(),
      repos: workspace,
      paths: paths(),
      items: allProfileItems,
    });
    const all = JSON.stringify(snapshot);
    expect(all).not.toContain(credential);
    expect(all).not.toContain(accountEmail);
    expect(all).not.toContain("oauthAccount");
    expect(all).not.toContain("allowedTools");
    const names = snapshot.files.map(
      (file) => `${file.kind}:${file.repo ?? ""}:${file.path}`,
    );
    expect(names.toSorted()).toEqual(
      [
        "instructions::CLAUDE.md",
        "skill::review/SKILL.md",
        "skill::review/scripts/check.sh",
        "agent::reviewer.md",
        "command::ship/deploy.md",
        "mcp::linear",
        "mcp::context7",
        "instructions:northwind/api:CLAUDE.md",
        "instructions:northwind/api:CLAUDE.local.md",
        "memory:northwind/api:MEMORY.md",
        "memory:northwind/api:tests.md",
        "env:northwind/api:.env",
        "env:northwind/api:apps/web/.env.local",
        "mcp:northwind/api:sentry",
      ].toSorted(),
    );
    expect(snapshot.repos).toEqual(["northwind/api"]);
    expect(all).not.toContain(productionSecret);
    expect(all).not.toContain("sk_live_northwind");
    expect(snapshot.held).toEqual([
      {
        repo: "northwind/api",
        path: ".env.production",
        names: ["DATABASE_URL", "STRIPE_SECRET_KEY"],
        fingerprint: sha256(productionEnv),
      },
    ]);
    const linear = snapshot.files.find((file) => file.path === "linear");
    expect(JSON.parse(linear?.content ?? "{}")).toMatchObject({
      headers: { Authorization: "Bearer lin_api_northwind" },
    });
    const context7 = snapshot.files.find((file) => file.path === "context7");
    expect(JSON.parse(context7?.content ?? "{}")).toMatchObject({
      command: "npx",
    });
  });

  it("reads nothing for a switch that's off", async () => {
    const snapshot = await readProfile({
      links: links(),
      repos: workspace,
      paths: paths(),
      items: { instructions: false, tools: false, mcp: false, env: true },
    });
    expect(new Set(snapshot.files.map((file) => file.kind))).toEqual(
      new Set(["env"]),
    );
    const none = await readProfile({
      links: links(),
      repos: workspace,
      paths: paths(),
      items: { instructions: true, tools: false, mcp: false, env: false },
    });
    expect(none.files.some((file) => file.kind === "env")).toBe(false);
  });

  it("skips links without a checkout", async () => {
    const snapshot = await readProfile({
      links: [{ repo: "northwind/web", path: join(root, "missing") }],
      repos: new Set(["northwind/web"]),
      paths: paths(),
      items: { instructions: true, tools: false, mcp: false, env: true },
    });
    expect(snapshot.repos).toEqual([]);
  });

  it("reads nothing from a checkout outside the workspace", async () => {
    const scoped = await readProfile({
      links: links(),
      repos: workspace,
      paths: paths(),
      items: allProfileItems,
    });
    const all = JSON.stringify(scoped);
    expect(scoped.repos).toEqual(["northwind/api"]);
    expect(all).not.toContain("sundial");
    expect(all).not.toContain("Sundial");
    expect(all).not.toContain(sundialSecret);
    const none = await readProfile({
      links: links(),
      repos: new Set(),
      paths: paths(),
      items: allProfileItems,
    });
    expect(none.repos).toEqual([]);
    expect(none.files.some((file) => file.repo !== undefined)).toBe(false);
    expect(none.files.some((file) => file.path === "CLAUDE.md")).toBe(true);
  });
});

describe("MCP servers", () => {
  it("keeps remote and npx, bunx or uvx servers", () => {
    expect(
      syncableServer("linear", { type: "http", url: "https://x.dev" }, home),
    ).toEqual({ type: "http", url: "https://x.dev" });
    expect(
      syncableServer("tools", { command: "bunx", args: ["tools-mcp"] }, home),
    ).toEqual({ type: "stdio", command: "bunx", args: ["tools-mcp"] });
    expect(
      syncableServer(
        "py",
        { command: "/usr/local/bin/uvx", args: ["x"] },
        home,
      ),
    ).toMatchObject({ command: "uvx" });
  });

  it("drops servers that only work on this Mac", () => {
    expect(
      syncableServer("a", { command: "/Users/andrew/bin/server" }, home),
    ).toBe(null);
    expect(syncableServer("b", { command: "node", args: ["x.js"] }, home)).toBe(
      null,
    );
    expect(
      syncableServer(
        "c",
        { type: "http", url: "http://127.0.0.1:9/mcp" },
        home,
      ),
    ).toBe(null);
    expect(
      syncableServer("d", { command: "npx", args: ["x", "~/notes"] }, home),
    ).toBe(null);
    expect(
      syncableServer("pogon", { type: "http", url: "https://x.dev" }, home),
    ).toBe(null);
    expect(
      syncableServer("bad name", { type: "http", url: "https://x" }, home),
    ).toBe(null);
  });

  it("picks only mcpServers out of ~/.claude.json", () => {
    const picked = pickMcpServers({
      oauthAccount: { emailAddress: accountEmail },
      mcpServers: { a: {} },
      projects: { "/p": { mcpServers: { b: {} }, history: ["x"] }, "/q": {} },
    });
    expect(picked).toEqual({ user: { a: {} }, projects: { "/p": { b: {} } } });
  });
});

describe("caps", () => {
  it("lists .env files from git's ignored files", () => {
    expect(
      envListing(
        ".env\0node_modules/\0apps/web/.env.local\0dist/\0notes.txt\0.envrc\0",
      ),
    ).toEqual([".env", "apps/web/.env.local"]);
  });

  it("drops the lowest priority files once the total is reached", () => {
    const big = "x".repeat(profileLimits.file);
    const files = [
      ...Array.from({ length: 16 }, (_, index) => ({
        kind: "skill" as const,
        path: `s${index}/SKILL.md`,
        content: big,
      })),
      { kind: "instructions" as const, path: "CLAUDE.md", content: "x" },
      {
        kind: "memory" as const,
        repo: "northwind/api",
        path: "MEMORY.md",
        content: big,
      },
    ];
    const { kept, dropped } = capFiles(files);
    expect(kept.slice(0, 2).map((file) => file.kind)).toEqual([
      "instructions",
      "memory",
    ]);
    expect(dropped.length).toBe(2);
    expect(dropped.every((file) => file.kind === "skill")).toBe(true);
  });
});

describe("memory from the cloud", () => {
  it("writes new files, replaces untouched ones and merges changed ones", async () => {
    const synced = {
      [memoryKey("northwind/api", "tests.md")]: sha256("Run vp test.\n"),
      [memoryKey("northwind/api", "MEMORY.md")]: sha256("old index\n"),
    };
    const { state, written } = await applyPulledMemory({
      changes: [
        {
          repo: "northwind/api",
          path: "tests.md",
          content: "Run vp test.\nSeed first.\n",
          revision: 5,
        },
        {
          repo: "northwind/api",
          path: "MEMORY.md",
          content:
            "- [Tests](tests.md): run the suite\n- [Deploys](deploys.md): never on Fridays\n",
          revision: 6,
        },
        {
          repo: "northwind/api",
          path: "deploys.md",
          content: "Never on Fridays.\n",
          revision: 7,
        },
        {
          repo: "northwind/web",
          path: "nope.md",
          content: "No checkout.\n",
          revision: 8,
        },
      ],
      links: links(),
      paths: paths(),
      state: { cursor: 1, synced },
    });
    expect(written).toBe(3);
    expect(state.cursor).toBe(8);
    expect(await readFile(join(memory, "tests.md"), "utf8")).toBe(
      "Run vp test.\nSeed first.\n",
    );
    expect(await readFile(join(memory, "MEMORY.md"), "utf8")).toBe(
      "- [Tests](tests.md): run vp test\n- [Deploys](deploys.md): never on Fridays\n",
    );
    expect(await readFile(join(memory, "deploys.md"), "utf8")).toBe(
      "Never on Fridays.\n",
    );
    expect(state.synced[memoryKey("northwind/api", "deploys.md")]).toBe(
      sha256("Never on Fridays.\n"),
    );
    expect(state.synced[memoryKey("northwind/web", "nope.md")]).toBe(undefined);
  });
});

describe("makeProfileSync", { timeout: spawnTimeout }, () => {
  it("pulls first, uploads, and skips an upload when nothing changed", async () => {
    const uploads: ProfileUpload[] = [];
    const asked: number[] = [];
    const stateFile = join(root, "state", "profile-sync.json");
    const sync = makeProfileSync({
      client: {
        memory: async (after): Promise<ProfileMemory> => {
          asked.push(after);
          return after < 9
            ? {
                changes: [
                  {
                    repo: "northwind/api",
                    path: "style.md",
                    content: "No em dashes.\n",
                    revision: 9,
                  },
                ],
                memory: 9,
              }
            : { changes: [], memory: 9 };
        },
        upload: async (upload): Promise<ProfileUploaded> => {
          uploads.push(upload);
          return {
            stored: upload.files.length,
            skipped: [{ repo: "northwind/api", path: "MEMORY.md" }],
            memory: 9,
          };
        },
      },
      hostname: "northwind-mbp",
      stateFile,
      stateKey: "local northwind",
      links: async () => links(),
      paths: paths(),
      log: () => undefined,
    });
    await sync.handle({
      _tag: "ProfileSync",
      enabled: true,
      items: allProfileItems,
      repos: ["northwind/api"],
    });
    expect(asked[0]).toBe(0);
    expect(uploads).toHaveLength(1);
    expect(uploads[0]?.cursor).toBe(9);
    expect(uploads[0]?.repos).toEqual(["northwind/api"]);
    expect(JSON.stringify(uploads[0])).not.toContain(sundialSecret);
    expect(
      uploads[0]?.files.some((file) => file.repo === "sundial/sundial"),
    ).toBe(false);
    expect(uploads[0]?.files.some((file) => file.path === "style.md")).toBe(
      true,
    );
    const state = await loadSyncState(stateFile, "local northwind");
    expect(state.cursor).toBe(9);
    expect(state.synced[memoryKey("northwind/api", "MEMORY.md")]).not.toBe(
      sha256(await readFile(join(memory, "MEMORY.md"), "utf8")),
    );
    expect(await readFile(stateFile, "utf8")).not.toContain("No em dashes");

    await sync.handle({
      _tag: "ProfileSync",
      enabled: true,
      items: allProfileItems,
      repos: ["northwind/api"],
    });
    await sync.settled();
    expect(uploads.length).toBe(2);

    let pulls = 0;
    const quiet = makeProfileSync({
      client: {
        memory: async () => {
          pulls += 1;
          return { changes: [], memory: 9 };
        },
        upload: async (upload) => {
          uploads.push(upload);
          return { stored: 0, skipped: [], memory: 9 };
        },
      },
      hostname: "northwind-mbp",
      stateFile,
      stateKey: "local northwind",
      links: async () => links(),
      paths: paths(),
      log: () => undefined,
      every: 5,
    });
    await quiet.handle({
      _tag: "ProfileSync",
      enabled: true,
      items: allProfileItems,
      repos: ["northwind/api"],
    });
    const count = uploads.length;
    const before = pulls;
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    quiet.start();
    vi.advanceTimersByTime(15);
    quiet.stop();
    vi.useRealTimers();
    await quiet.settled();
    expect(pulls - before).toBe(3);
    expect(uploads.length).toBe(count);
  });

  it("sends no repo's files when Pogon names no workspace repos", async () => {
    const uploads: ProfileUpload[] = [];
    const sync = makeProfileSync({
      client: {
        memory: async () => ({ changes: [], memory: 0 }),
        upload: async (upload) => {
          uploads.push(upload);
          return { stored: 0, skipped: [], memory: 0 };
        },
      },
      hostname: "northwind-mbp",
      stateFile: join(root, "state", "unscoped.json"),
      stateKey: "unscoped",
      links: async () => links(),
      paths: paths(),
      log: () => undefined,
    });
    await sync.handle({
      _tag: "ProfileSync",
      enabled: true,
      items: allProfileItems,
    });
    expect(uploads).toHaveLength(1);
    expect(uploads[0]?.repos).toEqual([]);
    expect(uploads[0]?.files.every((file) => file.repo === undefined)).toBe(
      true,
    );
  });

  it("uploads only names for .env files that are off, and values once on", async () => {
    const uploads: ProfileUpload[] = [];
    const sync = makeProfileSync({
      client: {
        memory: async () => ({ changes: [], memory: 0 }),
        upload: async (upload) => {
          uploads.push(upload);
          return { stored: 0, skipped: [], memory: 0 };
        },
      },
      hostname: "northwind-mbp",
      stateFile: join(root, "state", "switches.json"),
      stateKey: "switches",
      links: async () => links(),
      paths: paths(),
      log: () => undefined,
    });
    const items = { instructions: false, tools: false, mcp: false, env: true };
    await sync.handle({
      _tag: "ProfileSync",
      enabled: true,
      items,
      repos: ["northwind/api"],
    });
    const first = uploads[0];
    expect(JSON.stringify(first)).not.toContain(productionSecret);
    expect(first?.files.map((file) => file.path).toSorted()).toEqual([
      ".env",
      "apps/web/.env.local",
    ]);
    expect(first?.held?.map((file) => file.path)).toEqual([".env.production"]);

    await sync.handle({
      _tag: "ProfileSync",
      enabled: true,
      items,
      repos: ["northwind/api"],
      upload: true,
      envFiles: [
        { repo: "northwind/api", path: ".env.production", on: true },
        { repo: "northwind/api", path: ".env", on: false },
      ],
    });
    await sync.settled();
    const second = uploads[1];
    expect(
      second?.files.find((file) => file.path === ".env.production")?.content,
    ).toBe(productionEnv);
    expect(second?.files.some((file) => file.path === ".env")).toBe(false);
    expect(second?.held).toEqual([
      {
        repo: "northwind/api",
        path: ".env",
        names: ["API_URL"],
        fingerprint: sha256("API_URL=https://api.northwind.dev\n"),
      },
    ]);
    expect(JSON.stringify(second?.held)).not.toContain("api.northwind.dev");
  });

  it("uploads nothing while the switch is off", async () => {
    let calls = 0;
    const sync = makeProfileSync({
      client: {
        memory: async () => {
          calls += 1;
          return { changes: [], memory: 0 };
        },
        upload: async () => {
          calls += 1;
          return { stored: 0, skipped: [], memory: 0 };
        },
      },
      hostname: "northwind-mbp",
      stateFile: join(root, "state", "off.json"),
      stateKey: "off",
      links: async () => links(),
      paths: paths(),
      log: () => undefined,
    });
    await sync.handle({
      _tag: "ProfileSync",
      enabled: false,
      items: allProfileItems,
    });
    expect(calls).toBe(0);
  });
});
