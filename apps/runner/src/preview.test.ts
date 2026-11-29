import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import * as BunPath from "@effect/platform-bun/BunPath";
import { Effect, Layer } from "effect";
import { afterAll, describe, expect, it } from "vite-plus/test";
import {
  devCommand,
  findDevCommand,
  freePort,
  listening,
  previewUrls,
} from "./preview";

const services = Layer.mergeAll(BunFileSystem.layer, BunPath.layer);
const root = mkdtempSync(join(tmpdir(), "pogon-preview-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function tree(name: string, files: Record<string, string>) {
  const dir = join(root, name);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(join(dir, file, ".."), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  return dir;
}

const find = (dir: string) =>
  Effect.runPromise(findDevCommand(dir).pipe(Effect.provide(services)));

describe("previewUrls", () => {
  it("reads the local URL a dev server prints", () => {
    expect(
      previewUrls(
        "  VITE v7.1.2  ready in 312 ms\n\n  ➜  Local:   http://localhost:5174/\n  ➜  Network: http://192.168.1.20:5174/\n",
      ),
    ).toEqual(["http://localhost:5174/"]);
  });

  it("maps every loopback host to localhost and keeps the base path", () => {
    expect(
      previewUrls(
        "Ready on http://127.0.0.1:8787\nserving http://0.0.0.0:3000/app/.\nalso http://[::1]:6006/",
      ),
    ).toEqual([
      "http://localhost:8787/",
      "http://localhost:3000/app/",
      "http://localhost:6006/",
    ]);
  });

  it("keeps the first URL per origin and the ones found before", () => {
    expect(
      previewUrls("http://localhost:3000/docs and http://localhost:4000", [
        "http://localhost:3000/",
      ]),
    ).toEqual(["http://localhost:3000/", "http://localhost:4000/"]);
  });

  it("skips URLs without a port, other hosts and websockets", () => {
    expect(
      previewUrls(
        "see http://localhost/docs, https://example.com:443/ and ws://127.0.0.1:9229/abc",
      ),
    ).toEqual([]);
  });
});

describe("devCommand", () => {
  it("runs the dev script with the repo's package manager", () => {
    const manifest = { scripts: { dev: "vite", build: "vite build" } };
    expect(devCommand(manifest, ["pnpm-lock.yaml"])).toBe("pnpm run dev");
    expect(devCommand(manifest, ["bun.lock"])).toBe("bun run dev");
    expect(devCommand(manifest, ["yarn.lock"])).toBe("yarn run dev");
    expect(devCommand(manifest, [])).toBe("npm run dev");
  });

  it("prefers the declared package manager", () => {
    expect(
      devCommand(
        { packageManager: "pnpm@10.4.1", scripts: { start: "next dev" } },
        ["yarn.lock"],
      ),
    ).toBe("pnpm run start");
  });

  it("falls back to bin/dev and gives up without either", () => {
    expect(devCommand(null, ["bin/dev"])).toBe("bin/dev");
    expect(devCommand({ scripts: { build: "tsc", dev: " " } }, [])).toBeNull();
    expect(devCommand("not a manifest", [])).toBeNull();
  });
});

describe("findDevCommand", () => {
  it("reads the worktree's manifest and lockfile", async () => {
    const dir = tree("app", {
      "package.json": JSON.stringify({ scripts: { dev: "vite" } }),
      "pnpm-lock.yaml": "",
    });
    expect(await find(dir)).toBe("pnpm run dev");
  });

  it("survives a broken manifest and finds bin/dev", async () => {
    const dir = tree("rails", { "package.json": "{ nope", "bin/dev": "" });
    expect(await find(dir)).toBe("bin/dev");
    expect(await find(join(root, "missing"))).toBeNull();
  });
});

describe("ports", () => {
  it("finds a free port and sees when something listens on it", async () => {
    const port = await Effect.runPromise(freePort);
    expect(port).toBeGreaterThan(0);
    expect(await Effect.runPromise(listening(port!))).toBe(false);
    const server = createServer();
    await new Promise<void>((resolve) =>
      server.listen(port!, "127.0.0.1", resolve),
    );
    try {
      expect(await Effect.runPromise(listening(port!))).toBe(true);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
