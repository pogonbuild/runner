import { accessSync, constants, realpathSync } from "node:fs";
import { delimiter, join } from "node:path";
import type { Harness as HarnessId, HarnessUpdater } from "@pogon/protocol";
import { Effect, Fiber, Option, Ref, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const packages: Readonly<Record<HarnessId, string>> = {
  claude: "@anthropic-ai/claude-code",
  codex: "@openai/codex",
};

const latestFor = 60 * 60_000;
const latestCache = new Map<
  HarnessId,
  { at: number; version: string | null }
>();

export const latestVersion = (id: HarnessId) =>
  Effect.gen(function* () {
    const cached = latestCache.get(id);
    const now = Date.now();
    if (cached && now - cached.at < latestFor) return cached.version;
    const version = yield* Effect.tryPromise({
      try: async (signal) => {
        const response = await fetch(
          `https://registry.npmjs.org/${packages[id]}/latest`,
          { signal, headers: { accept: "application/json" } },
        );
        if (!response.ok) return null;
        const body = (await response.json()) as { version?: unknown };
        return typeof body.version === "string" ? body.version : null;
      },
      catch: () => null,
    }).pipe(
      Effect.timeoutOption("5 seconds"),
      Effect.map(Option.getOrNull),
      Effect.orElseSucceed(() => null),
    );
    latestCache.set(id, { at: now, version });
    return version;
  });

export function onPath(
  bin: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
) {
  const candidates = bin.includes("/")
    ? [bin]
    : (env.PATH ?? "")
        .split(delimiter)
        .filter(Boolean)
        .map((dir) => join(dir, bin));
  for (const candidate of candidates) {
    try {
      accessSync(candidate, constants.X_OK);
      return realpathSync(candidate);
    } catch {}
  }
  return null;
}

export function updaterFor(
  id: HarnessId,
  path: string | null,
): HarnessUpdater | undefined {
  if (!path) return undefined;
  if (path.includes("ChatGPT.app") || path.includes("/.codex/plugins/")) {
    return "app";
  }
  if (
    path.includes("/Cellar/") ||
    path.includes("/Caskroom/") ||
    path.includes("/homebrew/")
  ) {
    return "brew";
  }
  if (id === "claude") return "self";
  if (path.includes("/node_modules/")) return "npm";
  return undefined;
}

export function updateCommand(
  id: HarnessId,
  updater: HarnessUpdater | undefined,
  bin: string,
): ReadonlyArray<string> | null {
  switch (updater) {
    case "self":
      return [bin, "update"];
    case "npm":
      return ["npm", "install", "-g", `${packages[id]}@latest`];
    case "brew":
      return id === "claude"
        ? ["brew", "upgrade", "--cask", "claude-code"]
        : ["brew", "upgrade", "codex"];
    default:
      return null;
  }
}

export function newerVersion(current: string | undefined, latest: string) {
  if (!current) return false;
  const parts = (value: string) =>
    (value.match(/\d+(\.\d+)*/)?.[0] ?? "0").split(".").map(Number);
  const left = parts(current);
  const right = parts(latest);
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const a = left[index] ?? 0;
    const b = right[index] ?? 0;
    if (a !== b) return b > a;
  }
  return false;
}

export const runUpdate = (argv: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const [bin, ...args] = argv;
      if (!bin) return { ok: false, message: "No update command." };
      const handle = yield* spawner.spawn(
        ChildProcess.make(bin, args, {
          stdin: "ignore",
          forceKillAfter: "5 seconds",
        }),
      );
      const text = yield* Ref.make("");
      const output = yield* Stream.decodeText(
        Stream.merge(handle.stdout, handle.stderr),
      ).pipe(
        Stream.runForEach((chunk) =>
          Ref.update(text, (seen) => (seen + chunk).slice(-2000)),
        ),
        Effect.forkChild,
      );
      const code = Number(yield* handle.exitCode);
      yield* Fiber.join(output).pipe(Effect.ignore);
      const tail = (yield* Ref.get(text))
        .trim()
        .split("\n")
        .slice(-2)
        .join(" ")
        .slice(0, 400);
      return code === 0
        ? { ok: true }
        : { ok: false, message: tail || `The update exited with ${code}.` };
    }),
  ).pipe(
    Effect.timeoutOption("10 minutes"),
    Effect.map(
      Option.getOrElse(() => ({
        ok: false,
        message: "The update took longer than 10 minutes.",
      })),
    ),
    Effect.catch((error) =>
      Effect.succeed({ ok: false, message: String(error).slice(0, 400) }),
    ),
  );
