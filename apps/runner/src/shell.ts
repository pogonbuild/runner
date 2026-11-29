import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { userInfo } from "node:os";
import { maxShellOutput, outputTail, shellTimeoutMs } from "@pogon/protocol";
import { Effect, Exit, Fiber, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

type Env = Readonly<Record<string, string | undefined>>;

const hiddenNames = new Set(["GH_TOKEN", "GITHUB_TOKEN"]);
const hiddenPrefixes = ["ANTHROPIC_", "CLAUDE_", "POGON_"];
const secretName = /TOKEN|KEY|SECRET|PASSWORD|AUTH|CREDENTIAL/;
const minSecretLength = 8;
const mask = "***";

export function cleanOutput(raw: string) {
  const kept: string[] = [];
  let start = 0;
  let index = 0;
  while (index < raw.length) {
    const code = raw.charCodeAt(index);
    if (code >= 32 || code === 9 || code === 10 || code === 13) {
      index += 1;
      continue;
    }
    kept.push(raw.slice(start, index));
    if (code === 27) {
      const next = raw[index + 1];
      let end = index + 2;
      if (next === "[") {
        while (end < raw.length) {
          const byte = raw.charCodeAt(end);
          if (byte >= 0x40 && byte <= 0x7e) break;
          end += 1;
        }
        end += 1;
      } else if (next === "]") {
        while (end < raw.length) {
          if (raw.charCodeAt(end) === 7) {
            end += 1;
            break;
          }
          if (raw.charCodeAt(end) === 27 && raw[end + 1] === "\\") {
            end += 2;
            break;
          }
          end += 1;
        }
      }
      index = end;
    } else {
      index += 1;
    }
    start = index;
  }
  kept.push(raw.slice(start));
  return kept
    .join("")
    .replace(/\r+\n/g, "\n")
    .split("\n")
    .map((line) => line.slice(line.lastIndexOf("\r") + 1))
    .join("\n");
}

export function secretValues(values: ReadonlyArray<string>) {
  const secrets = new Set<string>();
  for (const value of values) {
    const trimmed = value.trim();
    if (trimmed.length >= minSecretLength) secrets.add(trimmed);
    for (const line of trimmed.split("\n")) {
      if (line.trim().length >= minSecretLength) secrets.add(line.trim());
    }
  }
  return [...secrets].sort((a, b) => b.length - a.length);
}

export function maskSecrets(text: string, secrets: ReadonlyArray<string>) {
  let masked = text;
  for (const secret of secrets) masked = masked.split(secret).join(mask);
  return masked;
}

function prefixAtEnd(text: string, secret: string) {
  const from = Math.max(0, text.length - secret.length + 1);
  for (let at = from; at < text.length; at++) {
    if (
      text.charCodeAt(at) === secret.charCodeAt(0) &&
      secret.startsWith(text.slice(at))
    ) {
      return text.length - at;
    }
  }
  return 0;
}

export function heldBack(text: string, secrets: ReadonlyArray<string>) {
  let hold = 0;
  for (const secret of secrets)
    hold = Math.max(hold, prefixAtEnd(text, secret));
  return hold;
}

export function shellEnv(base: Env, local: boolean) {
  const env: Record<string, string> = {};
  const hidden: string[] = [];
  for (const [name, value] of Object.entries(base)) {
    if (value === undefined) continue;
    if (
      hiddenNames.has(name) ||
      hiddenPrefixes.some((prefix) => name.startsWith(prefix))
    ) {
      if (secretName.test(name)) hidden.push(value);
      continue;
    }
    env[name] = value;
  }
  if (local) env.GIT_TERMINAL_PROMPT = "0";
  return { env, secrets: secretValues(hidden) };
}

export function passwdShell(passwd: string, username: string) {
  const line = passwd
    .split("\n")
    .find((entry) => entry.startsWith(`${username}:`));
  const shell = line?.split(":")[6]?.trim();
  return shell?.startsWith("/") ? shell : null;
}

export function directoryShell(output: string) {
  const shell = /UserShell:\s*(\S+)/.exec(output)?.[1];
  return shell?.startsWith("/") ? shell : null;
}

function readAccountShell() {
  try {
    const { username } = userInfo();
    if (process.platform === "darwin") {
      return directoryShell(
        execFileSync(
          "dscl",
          [".", "-read", `/Users/${username}`, "UserShell"],
          {
            encoding: "utf8",
            timeout: 2_000,
          },
        ),
      );
    }
    if (process.platform === "win32") return null;
    return passwdShell(readFileSync("/etc/passwd", "utf8"), username);
  } catch {
    return null;
  }
}

let knownShell: string | null | undefined;

export function accountShell() {
  if (knownShell === undefined) knownShell = readAccountShell();
  return knownShell;
}

export function shellCandidates(
  command: string,
  env: Env,
  platform: NodeJS.Platform = process.platform,
  fallbackShell: string | null = accountShell(),
) {
  if (platform === "win32") {
    return [
      { bin: env.ComSpec || "cmd.exe", args: ["/d", "/s", "/c", command] },
    ];
  }
  const plain = { bin: "/bin/sh", args: ["-c", command] };
  const login = env.SHELL?.trim() || fallbackShell?.trim();
  return login?.startsWith("/")
    ? [{ bin: login, args: ["-lc", command] }, plain]
    : [plain];
}

export type ShellSnapshot = { output: string; truncated: boolean };

export type ShellOutcome = ShellSnapshot & {
  exitCode?: number;
  timedOut?: boolean;
  stopped?: boolean;
  error?: string;
};

export type ShellOptions = {
  readonly command: string;
  readonly cwd: string;
  readonly env: Env;
  readonly secrets: ReadonlyArray<string>;
  readonly onOutput: (snapshot: ShellSnapshot) => Effect.Effect<void>;
  readonly stop?: Effect.Effect<void>;
  readonly timeout?: number;
  readonly maxOutput?: number;
  readonly flushEvery?: number;
};

function outputBuffer(secrets: ReadonlyArray<string>, max: number) {
  const keep = max * 2;
  let raw = "";
  let dropped = false;
  return {
    push(chunk: string) {
      raw += chunk;
      if (raw.length > keep + max) {
        raw = raw.slice(raw.length - keep);
        dropped = true;
      }
    },
    snapshot(final: boolean): ShellSnapshot {
      const clean = maskSecrets(cleanOutput(raw), secrets);
      const visible = final
        ? clean
        : clean.slice(0, clean.length - heldBack(clean, secrets));
      const tail = outputTail(visible, max);
      return { output: tail.text, truncated: tail.truncated || dropped };
    },
  };
}

type Ending =
  | { exitCode: number }
  | { error: string }
  | { timedOut: true }
  | { stopped: true };

export const runShell = Effect.fnUntraced(function* (options: ShellOptions) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const buffer = outputBuffer(
    options.secrets,
    options.maxOutput ?? maxShellOutput,
  );
  let sent = "";
  const flush = Effect.suspend(() => {
    const snapshot = buffer.snapshot(false);
    if (snapshot.output === sent) return Effect.void;
    sent = snapshot.output;
    return options.onOutput(snapshot);
  });
  const spawn = Effect.gen(function* () {
    let failure: unknown = null;
    for (const candidate of shellCandidates(options.command, options.env)) {
      const exit = yield* Effect.exit(
        spawner.spawn(
          ChildProcess.make(candidate.bin, candidate.args, {
            cwd: options.cwd,
            env: options.env,
            extendEnv: false,
            stdin: "ignore",
            forceKillAfter: "2 seconds",
          }),
        ),
      );
      if (Exit.isSuccess(exit)) return exit.value;
      failure = Exit.findErrorOption(exit);
    }
    return yield* Effect.fail(failure);
  });
  const exec = Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawn;
      const reader = yield* Stream.decodeText(handle.all).pipe(
        Stream.runForEach((chunk) => Effect.sync(() => buffer.push(chunk))),
        Effect.forkChild,
      );
      yield* Effect.forever(
        Effect.sleep(options.flushEvery ?? 300).pipe(Effect.andThen(flush)),
      ).pipe(Effect.forkChild);
      const ending = yield* handle.exitCode.pipe(
        Effect.map((code): Ending => ({ exitCode: Number(code) })),
        Effect.orElseSucceed((): Ending => ({
          error: "The command was ended by a signal.",
        })),
      );
      yield* Fiber.join(reader).pipe(
        Effect.timeoutOption("1 second"),
        Effect.ignore,
      );
      return ending;
    }),
  );
  const ending = yield* Effect.raceFirst(
    Effect.raceFirst(
      exec,
      Effect.sleep(options.timeout ?? shellTimeoutMs).pipe(
        Effect.as<Ending>({ timedOut: true }),
      ),
    ),
    (options.stop ?? Effect.never).pipe(Effect.as<Ending>({ stopped: true })),
  ).pipe(
    Effect.orElseSucceed((): Ending => ({
      error: "Pogon couldn't start a shell for this command.",
    })),
  );
  const outcome: ShellOutcome = { ...buffer.snapshot(true), ...ending };
  return outcome;
});
