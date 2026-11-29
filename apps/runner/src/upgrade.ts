import { createHash } from "node:crypto";
import {
  type CliPlatform,
  isCliVersion,
  parseCliChecksum,
} from "@pogon/protocol";
import { Effect, FileSystem, Option, Path } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { CliFailure } from "./errors";
import { commandOutput } from "./machine";

export const downloadBase = "https://app.pogon.build/download/cli";

export function bundledWithApp(executable: string) {
  return /\.app\/Contents\/Resources\/bin\/pogon$|[/\\]resources[/\\]bin[/\\]pogon(\.exe)?$/.test(
    executable,
  );
}

export function compareVersions(a: string, b: string) {
  const left = a.split(".").map(Number);
  const right = b.split(".").map(Number);
  for (let index = 0; index < 3; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return Math.sign(difference);
  }
  return 0;
}

const unreachable = (url: string) =>
  new CliFailure({
    message: `Could not reach ${new URL(url).origin}. Check your connection and try again.`,
  });

const download = Effect.fnUntraced(function* (url: string) {
  const client = yield* HttpClient.HttpClient;
  const response = yield* client
    .execute(HttpClientRequest.get(url))
    .pipe(Effect.mapError(() => unreachable(url)));
  if (response.status >= 400) {
    const plain = (response.headers["content-type"] ?? "").startsWith(
      "text/plain",
    );
    const body = plain
      ? (yield* response.text.pipe(Effect.orElseSucceed(() => ""))).trim()
      : "";
    return yield* new CliFailure({
      message:
        body && body.length < 300
          ? body
          : `${url} answered ${response.status}.`,
    });
  }
  return response;
});

export const latestVersion = Effect.fnUntraced(function* (base: string) {
  const response = yield* download(`${base}/latest`);
  const version = (yield* response.text.pipe(
    Effect.mapError(() => unreachable(base)),
  )).trim();
  if (!isCliVersion(version)) {
    return yield* new CliFailure({
      message: `${base}/latest did not answer with a version.`,
    });
  }
  return version;
});

export const installCli = Effect.fn("installCli")(function* (input: {
  readonly base: string;
  readonly version: string;
  readonly platform: CliPlatform;
  readonly target: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const url = `${input.base}/${input.version}/${input.platform}`;
  const binary = new Uint8Array(
    yield* (yield* download(url)).arrayBuffer.pipe(
      Effect.mapError(() => unreachable(url)),
    ),
  );
  const expected = parseCliChecksum(
    yield* (yield* download(`${url}.sha256`)).text.pipe(
      Effect.mapError(() => unreachable(url)),
    ),
  );
  const actual = createHash("sha256").update(binary).digest("hex");
  if (actual !== expected) {
    return yield* new CliFailure({
      message:
        "The download doesn't match its checksum, so pogon wasn't changed. Try again.",
    });
  }
  const folder = path.dirname(input.target);
  const staged = path.join(folder, `.pogon-${input.version}-${process.pid}`);
  yield* Effect.gen(function* () {
    yield* fs.writeFile(staged, binary, { mode: 0o755 }).pipe(
      Effect.andThen(fs.chmod(staged, 0o755)),
      Effect.mapError(
        () =>
          new CliFailure({
            message: `Could not write to ${folder}. Install pogon again with the install script, or upgrade as the user that owns ${input.target}.`,
          }),
      ),
    );
    const runs = yield* commandOutput(staged, ["--version"]);
    if (Option.isNone(runs) || !runs.value.includes(input.version)) {
      return yield* new CliFailure({
        message: `pogon ${input.version} downloaded, but it doesn't run on this machine, so pogon wasn't changed.`,
      });
    }
    yield* fs.rename(staged, input.target).pipe(
      Effect.mapError(
        () =>
          new CliFailure({
            message: `Could not replace ${input.target}.`,
          }),
      ),
    );
  }).pipe(Effect.onError(() => fs.remove(staged).pipe(Effect.ignore)));
});

export type UpgradeResult =
  | { readonly _tag: "Current"; readonly version: string }
  | {
      readonly _tag: "Ahead";
      readonly version: string;
      readonly latest: string;
    }
  | { readonly _tag: "Upgraded"; readonly from: string; readonly to: string };

export const upgrade = Effect.fn("upgrade")(function* (input: {
  readonly base: string;
  readonly current: string;
  readonly platform: CliPlatform;
  readonly target: string;
}) {
  const latest = yield* latestVersion(input.base);
  const order = compareVersions(input.current, latest);
  if (order === 0) {
    return { _tag: "Current", version: latest } satisfies UpgradeResult;
  }
  if (order > 0) {
    return {
      _tag: "Ahead",
      version: input.current,
      latest,
    } satisfies UpgradeResult;
  }
  yield* installCli({ ...input, version: latest });
  return {
    _tag: "Upgraded",
    from: input.current,
    to: latest,
  } satisfies UpgradeResult;
});
