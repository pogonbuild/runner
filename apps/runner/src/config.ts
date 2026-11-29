import { homedir } from "node:os";
import { WorkspaceRef } from "@pogon/protocol";
import { Config, Effect, FileSystem, Option, Path, Schema } from "effect";
import { CliFailure, NotLoggedIn } from "./errors";

export const RepoLink = Schema.Struct({
  repo: Schema.String,
  path: Schema.String,
});
export type RepoLink = typeof RepoLink.Type;

export const RunnerAuth = Schema.Struct({
  token: Schema.String,
  runnerId: Schema.String,
  hostname: Schema.String,
  workspace: WorkspaceRef,
});
export type RunnerAuth = typeof RunnerAuth.Type;

export const RunnerConfig = Schema.Struct({
  server: Schema.String,
  slots: Schema.optional(Schema.Int),
  auth: Schema.optional(RunnerAuth),
  repos: Schema.Array(RepoLink),
  roots: Schema.optional(Schema.Array(Schema.String)),
});
export type RunnerConfig = typeof RunnerConfig.Type;
export type LoggedIn = RunnerConfig & { readonly auth: RunnerAuth };

const ConfigJson = Schema.fromJsonString(RunnerConfig);

export const defaultServer = "https://app.pogon.build";

const localHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function normalizeServer(input: string) {
  const url = URL.parse(input);
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) {
    return Option.none();
  }
  if (url.protocol === "http:" && !localHosts.has(url.hostname)) {
    return Option.none();
  }
  return Option.some(url.origin);
}

export const configFile = Effect.gen(function* () {
  const path = yield* Path.Path;
  const base = yield* Config.String("POGON_CONFIG_HOME").pipe(
    Config.orElse(() => Config.String("XDG_CONFIG_HOME")),
    Config.withDefault(path.join(homedir(), ".config")),
  );
  return path.join(base, "pogon", "config.json");
});

export const loadConfig = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const file = yield* configFile;
  if (!(yield* fs.exists(file))) return Option.none<RunnerConfig>();
  const text = yield* fs.readFileString(file);
  const config = yield* Schema.decodeUnknownEffect(ConfigJson)(text).pipe(
    Effect.mapError(
      () =>
        new CliFailure({
          message: `${file} is not a valid Pogon config. Delete it and run pogon login.`,
        }),
    ),
  );
  return Option.some(config);
});

export const saveConfig = Effect.fn("saveConfig")(function* (
  config: RunnerConfig,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = yield* configFile;
  yield* fs.makeDirectory(path.dirname(file), { recursive: true, mode: 0o700 });
  yield* fs.writeFileString(
    file,
    `${JSON.stringify(Schema.encodeSync(RunnerConfig)(config), null, 2)}\n`,
    { mode: 0o600 },
  );
  yield* fs.chmod(file, 0o600);
});

export const requireLogin = Effect.gen(function* () {
  const config = yield* loadConfig;
  if (Option.isNone(config) || !config.value.auth) {
    return yield* new NotLoggedIn();
  }
  const loggedIn: LoggedIn = { ...config.value, auth: config.value.auth };
  return loggedIn;
});
