import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as BunChildProcessSpawner from "@effect/platform-bun/BunChildProcessSpawner";
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import * as BunPath from "@effect/platform-bun/BunPath";
import { cliChecksumLine } from "@pogon/protocol";
import { Cause, Effect, Exit, Layer } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { afterAll, describe, expect, it } from "vite-plus/test";
import { bundledWithApp, compareVersions, upgrade } from "./upgrade";

const services = BunChildProcessSpawner.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
);

const root = mkdtempSync(join(tmpdir(), "pogon-upgrade-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const base = "https://downloads.test/download/cli";
const oldBinary = "#!/bin/sh\necho 'pogon v0.1.8'\n";
const script = (version: string) => `#!/bin/sh\necho 'pogon v${version}'\n`;
const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

function release(
  version: string,
  binary = script(version),
  checksum = sha256(binary),
) {
  return {
    [`${base}/latest`]: `${version}\n`,
    [`${base}/${version}/darwin-arm64`]: binary,
    [`${base}/${version}/darwin-arm64.sha256`]: cliChecksumLine(
      checksum,
      "darwin-arm64",
    ),
  };
}

let folders = 0;

function run(files: Record<string, string>, current = "0.1.8") {
  const folder = join(root, String((folders += 1)));
  mkdirSync(folder);
  const target = join(folder, "pogon");
  writeFileSync(target, oldBinary, { mode: 0o755 });
  const requested: Array<string> = [];
  const client = HttpClient.make((request, url) => {
    requested.push(url.pathname);
    const body = files[url.toString()];
    return Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        body === undefined
          ? new Response("Pogon 0.1.9 has no CLI for darwin-arm64.", {
              status: 404,
              headers: { "content-type": "text/plain; charset=utf-8" },
            })
          : new Response(body),
      ),
    );
  });
  const exit = Effect.runPromiseExit(
    upgrade({ base, current, platform: "darwin-arm64", target }).pipe(
      Effect.provide(
        Layer.mergeAll(services, Layer.succeed(HttpClient.HttpClient, client)),
      ),
    ),
  );
  return { exit, target, folder, requested };
}

function failure(exit: Exit.Exit<unknown, { message: string }>) {
  if (Exit.isSuccess(exit)) throw new Error("Expected the upgrade to fail");
  return Cause.squash(exit.cause) as { message: string };
}

describe("compareVersions", () => {
  it("compares each part as a number", () => {
    expect(compareVersions("0.1.10", "0.1.9")).toBe(1);
    expect(compareVersions("0.1.9", "0.2.0")).toBe(-1);
    expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
  });
});

describe("bundledWithApp", () => {
  it("knows the runner inside the desktop app", () => {
    expect(
      bundledWithApp("/Applications/Pogon.app/Contents/Resources/bin/pogon"),
    ).toBe(true);
    expect(bundledWithApp("/opt/Pogon/resources/bin/pogon")).toBe(true);
    expect(bundledWithApp("/Users/dev/.pogon/bin/pogon")).toBe(false);
    expect(bundledWithApp("/usr/local/bin/pogon")).toBe(false);
  });
});

describe("upgrade", () => {
  it("leaves the latest version alone", async () => {
    const { exit, target, requested } = run(release("0.1.8"));
    expect(await exit).toEqual(
      Exit.succeed({ _tag: "Current", version: "0.1.8" }),
    );
    expect(requested).toEqual(["/download/cli/latest"]);
    expect(readFileSync(target, "utf8")).toBe(oldBinary);
  });

  it("does not go back to an older release", async () => {
    const { exit } = run(release("0.1.8"), "0.2.0");
    expect(await exit).toEqual(
      Exit.succeed({ _tag: "Ahead", version: "0.2.0", latest: "0.1.8" }),
    );
  });

  it("replaces the binary with the verified latest one", async () => {
    const { exit, target, folder } = run(release("0.1.9"));
    expect(await exit).toEqual(
      Exit.succeed({ _tag: "Upgraded", from: "0.1.8", to: "0.1.9" }),
    );
    expect(readFileSync(target, "utf8")).toBe(script("0.1.9"));
    expect(statSync(target).mode & 0o777).toBe(0o755);
    expect(readdirSync(folder)).toEqual(["pogon"]);
  });

  it("keeps the old binary when the checksum doesn't match", async () => {
    const { exit, target, folder } = run(
      release("0.1.9", script("0.1.9"), sha256("something else")),
    );
    expect(failure(await exit).message).toContain("doesn't match its checksum");
    expect(readFileSync(target, "utf8")).toBe(oldBinary);
    expect(readdirSync(folder)).toEqual(["pogon"]);
  });

  it("keeps the old binary when the new one doesn't run", async () => {
    const { exit, target, folder } = run(release("0.1.9", script("0.0.1")));
    expect(failure(await exit).message).toContain("doesn't run");
    expect(readFileSync(target, "utf8")).toBe(oldBinary);
    expect(readdirSync(folder)).toEqual(["pogon"]);
  });

  it("passes on the server's explanation", async () => {
    const { exit } = run({ [`${base}/latest`]: "0.1.9\n" });
    expect(failure(await exit).message).toBe(
      "Pogon 0.1.9 has no CLI for darwin-arm64.",
    );
  });
});
