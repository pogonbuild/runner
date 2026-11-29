import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { type Duration, Effect, FileSystem, Option } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

export type CodexBinary = { readonly path: string; readonly version: string };

export const codexPathEnv = "POGON_CODEX_PATH";

export function codexBundlePaths(home: string) {
  return [
    "/Applications/ChatGPT.app/Contents/Resources/codex",
    "/Applications/Codex.app/Contents/Resources/codex",
    join(home, ".codex/plugins/.plugin-appserver/codex"),
  ];
}

export function codexVersionOf(output: string) {
  return /\b(\d+\.\d+\.\d+(?:-[\w.]+)?)\b/.exec(output)?.[1] ?? null;
}

export function codexCandidates(options: {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly home: string;
  readonly platform?: NodeJS.Platform;
  readonly bundles?: ReadonlyArray<string>;
}) {
  const name = options.platform === "win32" ? "codex.exe" : "codex";
  const pinned = options.env[codexPathEnv]?.trim();
  const onPath = (options.env.PATH ?? "")
    .split(delimiter)
    .filter((dir) => dir.trim())
    .map((dir) => join(dir, name));
  return [
    ...new Set([
      ...(pinned ? [pinned] : []),
      ...onPath,
      ...(options.bundles ?? codexBundlePaths(options.home)),
    ]),
  ];
}

export const codexVersion = (
  path: string,
  timeout: Duration.Input = "5 seconds",
) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    return yield* spawner.string(
      ChildProcess.make(path, ["--version"], {
        stdin: "ignore",
        stderr: "ignore",
        forceKillAfter: "1 second",
      }),
    );
  }).pipe(
    Effect.map(codexVersionOf),
    Effect.timeoutOption(timeout),
    Effect.map(Option.getOrNull),
    Effect.catch(() => Effect.succeed(null)),
  );

export const findCodex = (
  options: {
    readonly env?: Readonly<Record<string, string | undefined>>;
    readonly home?: string;
    readonly bundles?: ReadonlyArray<string>;
  } = {},
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const candidates = codexCandidates({
      env: options.env ?? process.env,
      home: options.home ?? homedir(),
      platform: process.platform,
      ...(options.bundles ? { bundles: options.bundles } : {}),
    });
    for (const path of candidates) {
      const present = yield* fs
        .exists(path)
        .pipe(Effect.orElseSucceed(() => false));
      if (!present) continue;
      const version = yield* codexVersion(path);
      if (version) return { path, version } satisfies CodexBinary;
    }
    return null;
  });
