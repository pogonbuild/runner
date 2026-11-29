import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import * as BunPath from "@effect/platform-bun/BunPath";
import { Effect, Exit, Layer, Redacted } from "effect";
import { afterAll, describe, expect, it } from "vite-plus/test";
import {
  githubConfigDir,
  githubConfigRoot,
  writeGitHubConfig,
} from "./github-auth";
import { rootPath } from "./private-dir";

const root = mkdtempSync(join(tmpdir(), "pogon-gh-test-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const services = Layer.mergeAll(BunFileSystem.layer, BunPath.layer);
const access = { token: Redacted.make("ghs_test"), expiresAt: 1 };
const modeOf = (path: string) => lstatSync(path).mode & 0o777;

describe("the gh token folder", () => {
  it("sits in the private root, one folder per task", () => {
    expect(githubConfigDir("t1")).toBe(join(rootPath(githubConfigRoot), "t1"));
    expect(rootPath(githubConfigRoot).startsWith("/dev/shm")).toBe(false);
  });

  it("writes the token where only its owner can read it", async () => {
    const at = { base: join(root, "cache"), parts: ["pogon", "gh"] };
    const dir = await Effect.runPromise(
      writeGitHubConfig("t1", access, at).pipe(Effect.provide(services)),
    );
    expect(dir).toBe(join(root, "cache", "pogon", "gh", "t1"));
    expect(modeOf(join(root, "cache", "pogon"))).toBe(0o700);
    expect(modeOf(join(root, "cache", "pogon", "gh"))).toBe(0o700);
    expect(modeOf(dir)).toBe(0o700);
    expect(modeOf(join(dir, "hosts.yml"))).toBe(0o600);
    expect(readFileSync(join(dir, "hosts.yml"), "utf8")).toContain("ghs_test");
  });

  it("won't write the token through a folder someone planted as a link", async () => {
    const base = join(root, "shared");
    const planted = join(root, "planted");
    mkdirSync(base, { recursive: true });
    mkdirSync(planted, { mode: 0o777 });
    symlinkSync(planted, join(base, "pogon-gh"));
    const exit = await Effect.runPromiseExit(
      writeGitHubConfig("t1", access, { base, parts: ["pogon-gh"] }).pipe(
        Effect.provide(services),
      ),
    );
    expect(Exit.isFailure(exit)).toBe(true);
    expect(existsSync(join(planted, "t1"))).toBe(false);
  });
});
