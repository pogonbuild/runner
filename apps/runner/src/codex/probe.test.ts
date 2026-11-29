import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as BunChildProcessSpawner from "@effect/platform-bun/BunChildProcessSpawner";
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import * as BunPath from "@effect/platform-bun/BunPath";
import { Effect, Layer } from "effect";
import { afterAll, describe, expect, it } from "vite-plus/test";
import { codexCandidates, codexVersionOf, findCodex } from "./binary";
import { codexEffort, codexModels, pogonEffort } from "./models";
import { probeCodex } from "./probe";
import { spawnTimeout } from "../test-git";

const services = BunChildProcessSpawner.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
);

const astra = {
  id: "gpt-6-astra",
  model: "gpt-6-astra",
  upgrade: null,
  upgradeInfo: null,
  availabilityNux: null,
  displayName: "GPT-6-Astra",
  description: "Frontier agentic coding model.",
  modelSpecialty: null,
  hidden: false,
  supportedReasoningEfforts: [
    {
      reasoningEffort: "low",
      description: "Fast responses with lighter reasoning",
    },
    {
      reasoningEffort: "medium",
      description: "Balances speed and reasoning depth",
    },
    { reasoningEffort: "high", description: "Greater reasoning depth" },
    { reasoningEffort: "xhigh", description: "Extra high reasoning depth" },
    { reasoningEffort: "max", description: "Maximum reasoning depth" },
    {
      reasoningEffort: "ultra",
      description: "Maximum reasoning with automatic task delegation",
    },
  ],
  defaultReasoningEffort: "low",
  inputModalities: ["text", "image"],
  supportsPersonality: false,
  multiAgentVersion: "v2",
  additionalSpeedTiers: ["fast"],
  serviceTiers: [
    { id: "priority", name: "Fast", description: "2x speed, increased usage" },
  ],
  defaultServiceTier: null,
  availableAccessPrograms: { cyber: ["standard"] },
  isDefault: true,
};

const luna = {
  ...astra,
  id: "gpt-6-luna",
  model: "gpt-6-luna",
  displayName: "GPT-6-Luna",
  supportedReasoningEfforts: astra.supportedReasoningEfforts.slice(0, 5),
  defaultReasoningEffort: "medium",
  isDefault: false,
};

const reserve = {
  ...luna,
  id: "gpt-reserve",
  model: "gpt-reserve",
  hidden: true,
};

const dir = mkdtempSync(join(tmpdir(), "pogon-codex-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const working = join(dir, "good");
const broken = join(dir, "bad");
mkdirSync(working);
mkdirSync(broken);
const fakeCodex = join(working, "codex");
const brokenCodex = join(broken, "codex");

writeFileSync(
  fakeCodex,
  `#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === "--version") {
  process.stdout.write("codex-cli 0.155.0-alpha.9\\n");
  process.exit(0);
}
if (args[0] === "login" && args[1] === "status") {
  process.exit(process.env.FAKE_SIGNED_OUT ? 1 : 0);
}
if (args[0] !== "app-server") process.exit(2);
const models = ${JSON.stringify({ first: [astra, reserve], second: [luna] })};
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let end;
  while ((end = buffer.indexOf("\\n")) >= 0) {
    const message = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    if (process.env.FAKE_MODE === "hang" || message.id === undefined) continue;
    if ("jsonrpc" in message) {
      send({ id: message.id, error: { code: -32600, message: "unexpected jsonrpc field" } });
    } else if (message.method === "initialize") {
      send({ method: "remoteControl/status/changed", params: { status: "disabled" } });
      send({
        id: message.id,
        result: {
          userAgent: message.params.clientInfo.name + "/0.155.0-alpha.9 (Mac OS 27.2.0; arm64)",
          codexHome: "/tmp/codex-home",
          platformFamily: "unix",
          platformOs: "macos",
        },
      });
    } else if (message.method === "account/read") {
      send({
        id: message.id,
        result: process.env.FAKE_SIGNED_OUT
          ? { account: null, requiresOpenaiAuth: true, workspaceRouting: null }
          : {
              account: { type: "chatgpt", email: "andrew@northwind.dev", planType: "plus" },
              requiresOpenaiAuth: true,
              workspaceRouting: null,
            },
      });
    } else if (message.method === "skills/list") {
      send({
        id: message.id,
        result: {
          data: [
            {
              cwd: message.params.cwds[0],
              errors: [],
              skills: [
                { name: "invoice-pdf", description: "Render an invoice as a PDF, with totals and tax lines", shortDescription: "Render an invoice PDF", path: "/home/.codex/skills/invoice-pdf/SKILL.md", scope: "user", enabled: true, pluginId: null },
                { name: "skill-creator", description: "Create or update a skill", path: "/home/.codex/skills/.system/skill-creator/SKILL.md", scope: "system", enabled: true, pluginId: null },
                { name: "retired", description: "Turned off", path: "/home/.codex/skills/retired/SKILL.md", scope: "user", enabled: false, pluginId: null },
              ],
            },
          ],
        },
      });
    } else if (message.method === "model/list") {
      send({
        id: message.id,
        result: message.params.cursor === "page-2"
          ? { data: models.second, nextCursor: null }
          : { data: models.first, nextCursor: "page-2" },
      });
    } else {
      send({ id: message.id, error: { code: -32600, message: "unknown method" } });
    }
  }
});
process.stdin.on("end", () => process.exit(0));
setInterval(() => {}, 1000);
`,
);
chmodSync(fakeCodex, 0o755);
writeFileSync(brokenCodex, "#!/bin/sh\nexit 1\n");
chmodSync(brokenCodex, 0o755);

const run = <A, E>(
  effect: Effect.Effect<A, E, Layer.Success<typeof services>>,
) => Effect.runPromise(effect.pipe(Effect.provide(services)));

const binary = { path: fakeCodex, version: "0.155.0-alpha.9" };

describe("findCodex", { timeout: spawnTimeout }, () => {
  it("lists the pinned path, then PATH, then the app bundles", () => {
    expect(
      codexCandidates({
        env: {
          POGON_CODEX_PATH: "/opt/codex",
          PATH: "/usr/local/bin:/opt/codex-dir",
        },
        home: "/Users/test",
        platform: "darwin",
      }),
    ).toEqual([
      "/opt/codex",
      "/usr/local/bin/codex",
      "/opt/codex-dir/codex",
      "/Applications/ChatGPT.app/Contents/Resources/codex",
      "/Applications/Codex.app/Contents/Resources/codex",
      "/Users/test/.codex/plugins/.plugin-appserver/codex",
    ]);
    expect(codexVersionOf("codex-cli 0.155.0-alpha.9\n")).toBe(
      "0.155.0-alpha.9",
    );
    expect(codexVersionOf("codex-cli 0.112.0")).toBe("0.112.0");
    expect(codexVersionOf("spawn ENOENT")).toBeNull();
  });

  it("skips a codex whose --version fails and takes the next working one", async () => {
    expect(
      await run(
        findCodex({
          env: { PATH: `${broken}:${working}` },
          home: dir,
          bundles: [],
        }),
      ),
    ).toEqual(binary);
    expect(
      await run(
        findCodex({
          env: { POGON_CODEX_PATH: fakeCodex, PATH: broken },
          home: dir,
          bundles: [],
        }),
      ),
    ).toEqual(binary);
    expect(
      await run(findCodex({ env: { PATH: broken }, home: dir, bundles: [] })),
    ).toBeNull();
  });
});

describe("probeCodex", { timeout: spawnTimeout }, () => {
  it("reports the version, the account without its email and the visible models", async () => {
    const probe = await run(probeCodex({ binary, env: {} }));
    expect(probe).toEqual({
      id: "codex",
      path: fakeCodex,
      version: "0.155.0-alpha.9",
      signedIn: true,
      account: "chatgpt",
      plan: "plus",
      models: [
        {
          id: "gpt-6-astra",
          label: "GPT-6-Astra",
          efforts: [
            {
              id: "low",
              effort: "low",
              description: "Fast responses with lighter reasoning",
            },
            {
              id: "medium",
              effort: "medium",
              description: "Balances speed and reasoning depth",
            },
            {
              id: "high",
              effort: "high",
              description: "Greater reasoning depth",
            },
            {
              id: "xhigh",
              effort: "xhigh",
              description: "Extra high reasoning depth",
            },
            {
              id: "max",
              effort: "max",
              description: "Maximum reasoning depth",
            },
            {
              id: "ultra",
              effort: "ultracode",
              description: "Maximum reasoning with automatic task delegation",
            },
          ],
          defaultEffort: "low",
          isDefault: true,
        },
        expect.objectContaining({
          id: "gpt-6-luna",
          label: "GPT-6-Luna",
          isDefault: false,
        }),
      ],
      skills: [
        {
          name: "invoice-pdf",
          description: "Render an invoice PDF",
          source: "user",
          skill: true,
        },
        {
          name: "skill-creator",
          description: "Create or update a skill",
          source: "builtin",
          skill: true,
        },
      ],
    });
    expect(JSON.stringify(probe)).not.toContain("northwind.dev");
  });

  it("reports a signed-out Codex", async () => {
    const probe = await run(
      probeCodex({ binary, env: { FAKE_SIGNED_OUT: "1" } }),
    );
    expect(probe).toMatchObject({ signedIn: false });
    expect(probe).not.toHaveProperty("account");
  });

  it("falls back to codex login status when the app-server doesn't answer", async () => {
    const probe = await run(
      probeCodex({ binary, env: { FAKE_MODE: "hang" }, timeout: "500 millis" }),
    );
    expect(probe).toEqual({
      id: "codex",
      path: fakeCodex,
      version: "0.155.0-alpha.9",
      signedIn: true,
      models: [],
    });
  });

  it("returns null when Codex isn't installed", async () => {
    expect(await run(probeCodex({ binary: null }))).toBeNull();
  });
});

describe("codexModels", () => {
  it("hides hidden models and maps efforts onto Pogon's", () => {
    expect(codexModels([reserve, { id: 4 }]).map((model) => model.id)).toEqual(
      [],
    );
    expect(pogonEffort("ultra")).toBe("ultracode");
    expect(pogonEffort("xhigh")).toBe("xhigh");
    expect(pogonEffort("minimal")).toBeNull();
    expect(
      codexEffort("ultracode", [
        "low",
        "medium",
        "high",
        "xhigh",
        "max",
        "ultra",
      ]),
    ).toBe("ultra");
    expect(
      codexEffort("ultracode", ["low", "medium", "high", "xhigh", "max"]),
    ).toBe("max");
    expect(codexEffort("xhigh", ["low", "medium", "high"])).toBe("high");
    expect(codexEffort("high")).toBe("high");
  });
});
