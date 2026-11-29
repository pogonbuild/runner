import { Redacted, Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";
import {
  CloudMemory,
  CloudProfile,
  envFileOn,
  envNames,
  envSwitchKey,
  heldEnvNames,
  isEnvPath,
  isProfilePath,
  mergeMemory,
  profileFileProblem,
  profileItemFor,
  ProfileMemory,
  ProfileUpload,
  ProfileUploaded,
  productionEnvFile,
  pulledMemory,
  reservedVariable,
  RoomMessageJson,
  utf8Length,
  variableProblem,
} from "./index";

describe("profile messages", () => {
  it("round-trips ProfileSync through the room message union", () => {
    const message = {
      _tag: "ProfileSync",
      enabled: true,
      items: { instructions: true, tools: false, mcp: true, env: true },
      repos: ["northwind/api", "northwind/web"],
      upload: true,
      memory: 1_795_000_000_000,
    } as const;
    const json = Schema.encodeSync(RoomMessageJson)(message);
    expect(Schema.decodeUnknownSync(RoomMessageJson)(json)).toEqual(message);
  });

  it("round-trips an upload from a Mac", () => {
    const upload = {
      hostname: "northwind-mbp",
      cursor: 0,
      repos: ["northwind/api"],
      files: [
        { kind: "instructions", path: "CLAUDE.md", content: "# Me\n" },
        {
          kind: "memory",
          repo: "northwind/api",
          path: "MEMORY.md",
          content: "- [Tests](tests.md)\n",
        },
        {
          kind: "env",
          repo: "northwind/api",
          path: ".env.local",
          content: "API_URL=https://api.northwind.dev\n",
        },
      ],
    } as const;
    const encoded = Schema.encodeSync(ProfileUpload)(upload);
    expect(Schema.decodeUnknownSync(ProfileUpload)(encoded)).toEqual(upload);
  });

  it("carries held .env files and their switches without values", () => {
    const upload = {
      hostname: "northwind-mbp",
      cursor: 0,
      repos: ["northwind/api"],
      files: [],
      held: [
        {
          repo: "northwind/api",
          path: ".env.production",
          names: ["DATABASE_URL", "STRIPE_SECRET_KEY"],
          fingerprint: "a".repeat(64),
        },
      ],
    } as const;
    expect(
      Schema.decodeUnknownSync(ProfileUpload)(
        Schema.encodeSync(ProfileUpload)(upload),
      ),
    ).toEqual(upload);
    expect(() =>
      Schema.decodeUnknownSync(ProfileUpload)({
        ...upload,
        held: [{ ...upload.held[0], fingerprint: "nope" }],
      }),
    ).toThrow();
    const sync = {
      _tag: "ProfileSync",
      enabled: true,
      items: { instructions: true, tools: true, mcp: true, env: true },
      envFiles: [{ repo: "northwind/api", path: ".env.production", on: true }],
    } as const;
    expect(
      Schema.decodeUnknownSync(RoomMessageJson)(
        Schema.encodeSync(RoomMessageJson)(sync),
      ),
    ).toEqual(sync);
  });

  it("refuses files over the size cap and bad repo names", () => {
    expect(() =>
      Schema.decodeUnknownSync(ProfileUpload)({
        hostname: "mac",
        cursor: 0,
        repos: [],
        files: [
          { kind: "skill", path: "big/SKILL.md", content: "x".repeat(262_145) },
        ],
      }),
    ).toThrow();
    expect(() =>
      Schema.decodeUnknownSync(ProfileUpload)({
        hostname: "mac",
        cursor: 0,
        repos: ["../etc"],
        files: [],
      }),
    ).toThrow();
  });

  it("keeps variable values redacted once decoded", () => {
    const profile = Schema.decodeUnknownSync(CloudProfile)({
      enabled: true,
      items: { instructions: true, tools: true, mcp: true, env: true },
      files: [],
      variables: [{ name: "AWS_ACCESS_KEY_ID", value: "AKIA123" }],
    });
    const variable = profile.variables[0];
    expect(variable && Redacted.value(variable.value)).toBe("AKIA123");
    expect(String(variable?.value)).not.toContain("AKIA123");
    expect(JSON.stringify(Schema.encodeSync(CloudProfile)(profile))).toContain(
      "AKIA123",
    );
  });

  it("round-trips memory going both ways", () => {
    const back = {
      task: "t1",
      repo: "northwind/api",
      files: [{ path: "tests.md", content: "Use vp test.\n" }],
    };
    expect(Schema.decodeUnknownSync(CloudMemory)(back)).toEqual(back);
    const pulled = {
      changes: [{ ...back.files[0], repo: "northwind/api", revision: 12 }],
      memory: 12,
    };
    expect(Schema.decodeUnknownSync(ProfileMemory)(pulled)).toEqual(pulled);
    expect(
      Schema.decodeUnknownSync(ProfileUploaded)({
        stored: 1,
        skipped: [],
        memory: 12,
      }),
    ).toEqual({ stored: 1, skipped: [], memory: 12 });
  });
});

describe("profile paths", () => {
  it("accepts relative paths and refuses escapes", () => {
    expect(isProfilePath("review/SKILL.md")).toBe(true);
    expect(isProfilePath("a/../b")).toBe(false);
    expect(isProfilePath("/etc/passwd")).toBe(false);
    expect(isProfilePath("a//b")).toBe(false);
    expect(isProfilePath("a\\b")).toBe(false);
  });

  it("turns off .env files whose name looks like production", () => {
    for (const path of [
      ".env.production",
      ".env.prod",
      ".env.production.local",
      ".env.live",
      "apps/api/.env.prod",
      ".env.PROD",
      ".env.prod-eu",
      ".env.live_backup",
    ]) {
      expect(productionEnvFile(path)).toBe(true);
    }
    for (const path of [
      ".env",
      ".env.local",
      ".env.development",
      ".env.preprod",
      ".env.delivery",
      ".env.staging",
      "prod/.env",
      "apps/live/.env.local",
    ]) {
      expect(productionEnvFile(path)).toBe(false);
    }
  });

  it("lets a switch beat the default rule", () => {
    const switches = new Map([
      [envSwitchKey("Northwind/API", ".env.production"), true],
      [envSwitchKey("northwind/api", ".env"), false],
    ]);
    expect(envFileOn(switches, "northwind/api", ".env.production")).toBe(true);
    expect(envFileOn(switches, "northwind/api", ".env")).toBe(false);
    expect(envFileOn(switches, "northwind/api", ".env.prod")).toBe(false);
    expect(envFileOn(switches, "northwind/api", ".env.local")).toBe(true);
  });

  it("only takes .env files as env paths", () => {
    expect(isEnvPath(".env")).toBe(true);
    expect(isEnvPath("apps/web/.env.local")).toBe(true);
    expect(isEnvPath("apps/web/config.json")).toBe(false);
    expect(isEnvPath("../.env")).toBe(false);
  });

  it("checks each kind's repo and path", () => {
    expect(
      profileFileProblem({ kind: "instructions", path: "CLAUDE.md" }),
    ).toBe(null);
    expect(
      profileFileProblem({ kind: "instructions", path: "CLAUDE.local.md" }),
    ).not.toBe(null);
    expect(
      profileFileProblem({
        kind: "instructions",
        repo: "northwind/api",
        path: ".claude/CLAUDE.md",
      }),
    ).toBe(null);
    expect(profileFileProblem({ kind: "memory", path: "MEMORY.md" })).not.toBe(
      null,
    );
    expect(
      profileFileProblem({
        kind: "skill",
        repo: "northwind/api",
        path: "a/SKILL.md",
      }),
    ).not.toBe(null);
    expect(
      profileFileProblem({ kind: "env", repo: "northwind/api", path: "x.txt" }),
    ).not.toBe(null);
    expect(profileFileProblem({ kind: "mcp", path: "linear" })).toBe(null);
    expect(profileFileProblem({ kind: "mcp", path: "a/b" })).not.toBe(null);
  });

  it("maps every kind to its switch", () => {
    expect(profileItemFor("memory")).toBe("instructions");
    expect(profileItemFor("command")).toBe("tools");
    expect(profileItemFor("mcp")).toBe("mcp");
    expect(profileItemFor("variable")).toBe("env");
  });

  it("counts bytes the way the cap does", () => {
    expect(utf8Length("abc")).toBe(3);
    expect(utf8Length("é")).toBe(2);
    expect(utf8Length("€")).toBe(3);
    expect(utf8Length("😀")).toBe(4);
  });
});

describe("variables", () => {
  it("lists the names in an .env file and never the values", () => {
    expect(
      envNames(
        "# comment\nAPI_URL=https://x\nexport TOKEN='abc'\n  SPACED = 1\nAPI_URL=again\nnot a line\n",
      ),
    ).toEqual(["API_URL", "TOKEN", "SPACED"]);
    expect(heldEnvNames(`A=1\n${"B".repeat(200)}=2\n`)).toEqual(["A"]);
  });

  it("refuses names Pogon sets itself", () => {
    expect(variableProblem("AWS_ACCESS_KEY_ID")).toBe(null);
    expect(variableProblem("1BAD")).not.toBe(null);
    expect(variableProblem("PATH")).not.toBe(null);
    expect(reservedVariable("ANTHROPIC_API_KEY")).toBe(true);
    expect(reservedVariable("gh_token")).toBe(true);
    expect(reservedVariable("GIT_AUTHOR_NAME")).toBe(true);
    expect(reservedVariable("STRIPE_SECRET_KEY")).toBe(false);
  });
});

describe("mergeMemory", () => {
  it("keeps the kept side and adds the incoming lines that are new", () => {
    expect(
      mergeMemory(
        "testing.md",
        "Run vp test.\nUse the local Postgres.\n",
        "Run vp test.\nSeed the database first.\n",
      ),
    ).toBe("Run vp test.\nUse the local Postgres.\nSeed the database first.\n");
  });

  it("changes nothing when the incoming lines are already there", () => {
    const kept = "A\nB\n";
    expect(mergeMemory("notes.md", kept, "B\n\nA")).toBe(kept);
  });

  it("adds a newline before appending to a file without one", () => {
    expect(mergeMemory("notes.md", "A", "A\nB")).toBe("A\nB\n");
  });

  it("keeps the kept frontmatter", () => {
    const kept = "---\nname: tests\ndescription: old\n---\nRun vp test.\n";
    const incoming =
      "---\nname: tests\ndescription: new\n---\nRun vp test.\nThen lint.\n";
    expect(mergeMemory("tests.md", kept, incoming)).toBe(`${kept}Then lint.\n`);
  });

  it("merges MEMORY.md index lines by their link", () => {
    const kept =
      "- [Testing](testing.md): run vp test\n- [Style](style.md): no comments\n";
    const incoming =
      "- [Testing](testing.md): run the suite\n- [Deploys](deploys.md): never on Fridays\n";
    expect(mergeMemory("MEMORY.md", kept, incoming)).toBe(
      `${kept}- [Deploys](deploys.md): never on Fridays\n`,
    );
  });
});

describe("pulledMemory", () => {
  it("writes the incoming file when there is no local one", () => {
    expect(
      pulledMemory("a.md", {
        local: null,
        synced: undefined,
        localDigest: null,
        incoming: "new\n",
      }),
    ).toBe("new\n");
  });

  it("replaces a local file that hasn't changed since the last sync", () => {
    expect(
      pulledMemory("a.md", {
        local: "old\n",
        synced: "d1",
        localDigest: "d1",
        incoming: "new\n",
      }),
    ).toBe("new\n");
  });

  it("merges into a local file that changed since the last sync", () => {
    expect(
      pulledMemory("a.md", {
        local: "mine\n",
        synced: "d1",
        localDigest: "d2",
        incoming: "theirs\n",
      }),
    ).toBe("mine\ntheirs\n");
    expect(
      pulledMemory("a.md", {
        local: "mine\n",
        synced: undefined,
        localDigest: "d2",
        incoming: "theirs\n",
      }),
    ).toBe("mine\ntheirs\n");
  });
});
