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
import { Effect, Exit } from "effect";
import { afterAll, describe, expect, it } from "vite-plus/test";
import type { PrivateRoot } from "./private-dir";
import {
  clearRunFiles,
  closeRunFiles,
  openRunFiles,
  processAlive,
  runDirOwner,
  runFiles,
} from "./run-files";

const root = mkdtempSync(join(tmpdir(), "pogon-run-files-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let count = 0;
function place(): PrivateRoot {
  count += 1;
  return { base: join(root, `case-${count}`), parts: ["pogon-run"] };
}

const modeOf = (path: string) => lstatSync(path).mode & 0o777;

describe("a run's private files", () => {
  it("writes each file only its owner can read, in a folder only its owner can open", async () => {
    const at = place();
    const dir = await openRunFiles(
      { "mcp.json": '{"mcpServers":{}}', "settings.json": "{}" },
      at,
    );
    expect(dir.startsWith(join(at.base, "pogon-run", `${process.pid}-`))).toBe(
      true,
    );
    expect(modeOf(join(at.base, "pogon-run"))).toBe(0o700);
    expect(modeOf(dir)).toBe(0o700);
    expect(modeOf(join(dir, "mcp.json"))).toBe(0o600);
    expect(modeOf(join(dir, "settings.json"))).toBe(0o600);
    expect(readFileSync(join(dir, "mcp.json"), "utf8")).toBe(
      '{"mcpServers":{}}',
    );
    await closeRunFiles(dir);
    expect(existsSync(dir)).toBe(false);
  });

  it("gives every run a folder of its own", async () => {
    const at = place();
    const first = await openRunFiles({ "a.json": "1" }, at);
    const second = await openRunFiles({ "a.json": "2" }, at);
    expect(first).not.toBe(second);
  });

  it("won't write into a folder someone planted as a link", async () => {
    const at = place();
    const elsewhere = join(root, `elsewhere-${count}`);
    mkdirSync(elsewhere, { mode: 0o700 });
    mkdirSync(at.base, { mode: 0o700 });
    symlinkSync(elsewhere, join(at.base, "pogon-run"));
    await expect(openRunFiles({ "mcp.json": "{}" }, at)).rejects.toThrow();
  });

  it("removes the files when the run ends, however it ends", async () => {
    const at = place();
    let seen = "";
    const exit = await Effect.runPromiseExit(
      Effect.scoped(
        Effect.gen(function* () {
          seen = yield* runFiles({ "mcp.json": "{}" }, at);
          expect(existsSync(join(seen, "mcp.json"))).toBe(true);
          return yield* Effect.fail("stopped");
        }),
      ),
    );
    expect(Exit.isFailure(exit)).toBe(true);
    expect(seen).not.toBe("");
    expect(existsSync(seen)).toBe(false);
  });

  it("clears what a runner that is gone left behind, and keeps a live one's", async () => {
    const at = place();
    const base = join(at.base, "pogon-run");
    mkdirSync(join(base, "111-gone"), { recursive: true });
    mkdirSync(join(base, "222-live"), { recursive: true });
    mkdirSync(join(base, `${process.pid}-old`), { recursive: true });
    mkdirSync(join(base, "stray"), { recursive: true });
    await clearRunFiles(at, (pid) => pid === 222);
    expect(existsSync(join(base, "111-gone"))).toBe(false);
    expect(existsSync(join(base, "222-live"))).toBe(true);
    expect(existsSync(join(base, `${process.pid}-old`))).toBe(false);
    expect(existsSync(join(base, "stray"))).toBe(false);
    await clearRunFiles(place());
  });

  it("reads the runner that owns a folder from its name", () => {
    expect(runDirOwner("4242-0b5e")).toBe(4242);
    expect(runDirOwner("stray")).toBeUndefined();
    expect(runDirOwner("0-x")).toBeUndefined();
    expect(processAlive(process.pid)).toBe(true);
  });
});
