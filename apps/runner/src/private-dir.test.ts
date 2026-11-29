import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vite-plus/test";
import {
  ensurePrivateDir,
  type PrivatePlace,
  privateRoot,
  rootPath,
  UnsafeFolder,
} from "./private-dir";

const root = mkdtempSync(join(tmpdir(), "pogon-private-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const uid = process.getuid?.();
let count = 0;

function fresh() {
  count += 1;
  const dir = join(root, `case-${count}`);
  mkdirSync(dir, { mode: 0o700 });
  return dir;
}

function place(overrides: Partial<PrivatePlace> = {}): PrivatePlace {
  return {
    env: {},
    platform: "linux",
    home: "/home/northwind",
    tmp: "/tmp",
    uid,
    ...overrides,
  };
}

const modeOf = (path: string) => lstatSync(path).mode & 0o777;

describe("where Pogon keeps secrets on disk", () => {
  it("uses the runtime folder on Linux when only this user can open it", () => {
    const runtime = fresh();
    expect(
      privateRoot("gh", place({ env: { XDG_RUNTIME_DIR: runtime } })),
    ).toEqual({ base: runtime, parts: ["pogon", "gh"] });
  });

  it("falls back to the cache folder when the runtime folder is shared, a link or missing", () => {
    const open = fresh();
    chmodSync(open, 0o755);
    const link = join(root, `link-${count}`);
    symlinkSync(fresh(), link);
    for (const runtime of [open, link, "run/user/1000", join(root, "gone")]) {
      expect(
        privateRoot("gh", place({ env: { XDG_RUNTIME_DIR: runtime } })),
      ).toEqual({ base: "/home/northwind/.cache", parts: ["pogon", "gh"] });
    }
    expect(
      privateRoot("env", place({ env: { XDG_CACHE_HOME: "/var/cache/nw" } })),
    ).toEqual({ base: "/var/cache/nw", parts: ["pogon", "env"] });
    expect(
      privateRoot("env", place({ env: { XDG_CACHE_HOME: "cache" } })).base,
    ).toBe("/home/northwind/.cache");
  });

  it("never picks shared memory or the shared temp folder on Linux", () => {
    const where = rootPath(privateRoot("gh", place()));
    expect(where.startsWith("/dev/shm")).toBe(false);
    expect(where.startsWith("/tmp")).toBe(false);
  });

  it("keeps the per-user temp folder on a Mac", () => {
    expect(
      privateRoot(
        "gh",
        place({ platform: "darwin", tmp: "/var/folders/xy/T" }),
      ),
    ).toEqual({ base: "/var/folders/xy/T", parts: ["pogon-gh"] });
  });

  it("makes each folder it owns with mode 700", async () => {
    const base = join(fresh(), "cache");
    const made = await ensurePrivateDir({ base, parts: ["pogon", "gh"] }, "t1");
    expect(made).toBe(join(base, "pogon", "gh", "t1"));
    for (const dir of [
      join(base, "pogon"),
      join(base, "pogon", "gh"),
      join(base, "pogon", "gh", "t1"),
    ]) {
      expect(modeOf(dir)).toBe(0o700);
    }
  });

  it("closes up a folder of its own that others could open", async () => {
    const base = fresh();
    mkdirSync(join(base, "pogon-gh"), { mode: 0o700 });
    chmodSync(join(base, "pogon-gh"), 0o777);
    await ensurePrivateDir({ base, parts: ["pogon-gh"] });
    expect(modeOf(join(base, "pogon-gh"))).toBe(0o700);
  });

  it("refuses a folder someone planted as a link", async () => {
    const base = fresh();
    const elsewhere = fresh();
    symlinkSync(elsewhere, join(base, "pogon-gh"));
    await expect(
      ensurePrivateDir({ base, parts: ["pogon-gh"] }, "t1"),
    ).rejects.toBeInstanceOf(UnsafeFolder);
    expect(lstatSync(elsewhere).isDirectory()).toBe(true);
    expect(() => lstatSync(join(elsewhere, "t1"))).toThrow();
  });

  it("refuses a folder that belongs to another user", async () => {
    const base = fresh();
    mkdirSync(join(base, "pogon-gh"), { mode: 0o700 });
    await expect(
      ensurePrivateDir(
        { base, parts: ["pogon-gh"] },
        undefined,
        (uid ?? 0) + 1,
      ),
    ).rejects.toBeInstanceOf(UnsafeFolder);
  });

  it("only makes plain folder names inside it", async () => {
    const base = fresh();
    for (const child of ["..", ".", "a/b", ""]) {
      await expect(
        ensurePrivateDir({ base, parts: ["pogon-gh"] }, child),
      ).rejects.toBeInstanceOf(UnsafeFolder);
    }
  });
});
