import { Effect, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

export class TaskError extends Schema.TaggedError<TaskError>()("TaskError", {
  message: Schema.String,
}) {}

export type GitEnv = Readonly<Record<string, string>> | undefined;

type Output = { code: number; stdout: string; stderr: string };

export const run = Effect.fnUntraced(function* (
  bin: string,
  args: ReadonlyArray<string>,
  cwd?: string,
  env?: GitEnv,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make(bin, [...args], {
          cwd,
          stdin: "ignore",
          ...(env ? { env, extendEnv: true } : {}),
        }),
      );
      const [stdout, stderr, code] = yield* Effect.all(
        [
          Stream.mkString(Stream.decodeText(handle.stdout)),
          Stream.mkString(Stream.decodeText(handle.stderr)),
          handle.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      return { code: Number(code), stdout, stderr } satisfies Output;
    }),
  ).pipe(
    Effect.mapError(
      (error) => new TaskError({ message: `${bin} failed: ${String(error)}` }),
    ),
  );
});

export const runBytes = (args: ReadonlyArray<string>, cwd: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make("git", [...args], { cwd, stdin: "ignore" }),
        );
        const chunks: Uint8Array[] = [];
        const [, , code] = yield* Effect.all(
          [
            handle.stdout.pipe(
              Stream.runForEach((chunk) =>
                Effect.sync(() => chunks.push(chunk)),
              ),
            ),
            Stream.runDrain(handle.stderr),
            handle.exitCode,
          ],
          { concurrency: "unbounded" },
        );
        if (Number(code) !== 0) return null;
        const bytes = new Uint8Array(
          chunks.reduce((sum, chunk) => sum + chunk.length, 0),
        );
        let at = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, at);
          at += chunk.length;
        }
        return bytes;
      }),
    );
  }).pipe(Effect.orElseSucceed(() => null));

const denied =
  /could not read Username|Authentication failed|Repository not found|terminal prompts disabled/i;

export const git = Effect.fnUntraced(function* (
  args: ReadonlyArray<string>,
  cwd?: string,
  env?: GitEnv,
) {
  const output = yield* run("git", args, cwd, env);
  if (output.code !== 0) {
    const detail = output.stderr.trim() || output.stdout.trim();
    return yield* new TaskError({
      message: `git ${args[0]} failed: ${
        denied.test(detail)
          ? "GitHub refused access to the repo. Install the Pogon GitHub App on the repo's owner, or on a Mac, sign git in to github.com."
          : detail
      }`,
    });
  }
  return output.stdout.trim();
});

export const gitOk = (args: ReadonlyArray<string>, cwd: string) =>
  run("git", args, cwd).pipe(
    Effect.map((output) => output.code === 0),
    Effect.orElseSucceed(() => false),
  );

export const gitValue = (args: ReadonlyArray<string>, cwd: string) =>
  run("git", args, cwd).pipe(
    Effect.map((output) =>
      output.code === 0 && output.stdout.trim() ? output.stdout.trim() : null,
    ),
    Effect.orElseSucceed(() => null),
  );
