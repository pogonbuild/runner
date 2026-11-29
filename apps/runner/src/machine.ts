import { readFile } from "node:fs/promises";
import { arch, hostname, release } from "node:os";
import { Effect, Option, String } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

export function runsCompiled(script = process.argv[1]) {
  return !script || script.startsWith("/$bunfs");
}

export const commandOutput = Effect.fnUntraced(function* (
  bin: string,
  args: ReadonlyArray<string>,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* spawner
    .string(ChildProcess.make(bin, [...args]))
    .pipe(
      Effect.map(String.trim),
      Effect.option,
      Effect.map(Option.filter(String.isNonEmpty)),
    );
});

export const claudeVersion = commandOutput("claude", ["--version"]).pipe(
  Effect.map(
    Option.flatMap((output) =>
      Option.fromNullishOr(output.match(/\d+\.\d+\.\d+/)?.[0]),
    ),
  ),
);

export function osReleaseName(text: string) {
  const line = /^PRETTY_NAME=(.*)$/m.exec(text)?.[1]?.trim();
  if (!line) return null;
  return line.replace(/^(["'])(.*)\1$/, "$2").trim() || null;
}

const osLabel = Effect.gen(function* () {
  if (process.platform === "linux") {
    const name = yield* Effect.promise(() =>
      readFile("/etc/os-release", "utf8").catch(() => ""),
    );
    return osReleaseName(name) ?? `Linux ${release()}`;
  }
  if (process.platform !== "darwin") return `${process.platform} ${release()}`;
  const version = yield* commandOutput("sw_vers", ["-productVersion"]);
  return Option.match(version, {
    onNone: () => "macOS",
    onSome: (value) => `macOS ${value}`,
  });
});

export const machineBasics = Effect.gen(function* () {
  return {
    hostname: hostname().replace(/\.local$/, ""),
    os: yield* osLabel,
    arch: arch(),
  };
});

export const machine = Effect.gen(function* () {
  return {
    ...(yield* machineBasics),
    claudeVersion: Option.getOrUndefined(yield* claudeVersion),
  };
});

export const gitRoot = (path: string) =>
  commandOutput("git", ["-C", path, "rev-parse", "--show-toplevel"]);

export const gitOrigin = (root: string) =>
  commandOutput("git", ["-C", root, "remote", "get-url", "origin"]);

const remotePatterns = [
  /^git@github\.com:([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/,
  /^(?:https|ssh|git):\/\/(?:[^@/]+@)?github\.com(?::\d+)?\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/,
];

export function parseGitHubRemote(url: string) {
  for (const pattern of remotePatterns) {
    const match = url.trim().match(pattern);
    if (match?.[1] && match[2]) return Option.some(`${match[1]}/${match[2]}`);
  }
  return Option.none<string>();
}

export const openInBrowser = Effect.fnUntraced(function* (url: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const opener = process.platform === "darwin" ? "open" : "xdg-open";
  yield* spawner.exitCode(ChildProcess.make(opener, [url])).pipe(Effect.ignore);
});
