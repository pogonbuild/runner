import { createConnection, createServer } from "node:net";
import { maxPreviewUrls } from "@pogon/protocol";
import { Effect, FileSystem, Path } from "effect";

const loopbackUrl =
  /\b(https?):\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(?::(\d{2,5}))(\/[^\s"'<>`)\]]*)?/gi;
const devScripts = ["dev", "develop", "start", "serve"];
const managers = ["pnpm", "bun", "yarn", "npm"];
const markers = [
  "pnpm-lock.yaml",
  "bun.lock",
  "bun.lockb",
  "yarn.lock",
  "bin/dev",
];

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function previewUrls(text: string, known: ReadonlyArray<string> = []) {
  const urls = [...known];
  const origins = new Set(urls.map((url) => new URL(url).origin));
  for (const match of text.matchAll(loopbackUrl)) {
    if (urls.length >= maxPreviewUrls) break;
    const [, scheme = "http", port = "", path = "/"] = match;
    const number = Number(port);
    if (!Number.isInteger(number) || number < 1 || number > 65_535) continue;
    const origin = `${scheme.toLowerCase()}://localhost:${number}`;
    if (origins.has(origin)) continue;
    origins.add(origin);
    urls.push(`${origin}${path.replace(/[.,;:!?]+$/, "") || "/"}`);
  }
  return urls;
}

function packageManager(
  manifest: Record<string, unknown> | null,
  present: ReadonlyArray<string>,
) {
  const declared =
    typeof manifest?.packageManager === "string"
      ? (manifest.packageManager.split("@")[0] ?? "")
      : "";
  if (managers.includes(declared)) return declared;
  if (present.includes("pnpm-lock.yaml")) return "pnpm";
  if (present.includes("bun.lock") || present.includes("bun.lockb")) {
    return "bun";
  }
  if (present.includes("yarn.lock")) return "yarn";
  return "npm";
}

function parseManifest(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function devCommand(manifest: unknown, present: ReadonlyArray<string>) {
  const parsed = record(manifest);
  const scripts = record(parsed?.scripts);
  const script = devScripts.find((name) => {
    const value = scripts?.[name];
    return typeof value === "string" && value.trim().length > 0;
  });
  if (script) return `${packageManager(parsed, present)} run ${script}`;
  if (present.includes("bin/dev")) return "bin/dev";
  return null;
}

export const findDevCommand = Effect.fnUntraced(function* (tree: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const manifest = yield* fs
    .readFileString(path.join(tree, "package.json"))
    .pipe(
      Effect.map(parseManifest),
      Effect.orElseSucceed((): unknown => null),
    );
  const present: string[] = [];
  for (const marker of markers) {
    const found = yield* fs
      .exists(path.join(tree, marker))
      .pipe(Effect.orElseSucceed(() => false));
    if (found) present.push(marker);
  }
  return devCommand(manifest, present);
});

export const freePort = Effect.promise(
  () =>
    new Promise<number | null>((resolve) => {
      const server = createServer();
      server.unref();
      server.once("error", () => resolve(null));
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        const port = typeof address === "object" && address ? address.port : 0;
        server.close(() => resolve(port > 0 ? port : null));
      });
    }),
);

export const listening = (port: number) =>
  Effect.promise(
    () =>
      new Promise<boolean>((resolve) => {
        const socket = createConnection({ port, host: "127.0.0.1" });
        const done = (open: boolean) => {
          socket.destroy();
          resolve(open);
        };
        socket.setTimeout(500, () => done(false));
        socket.once("connect", () => done(true));
        socket.once("error", () => done(false));
      }),
  );
