import { tmpdir } from "node:os";
import type { AgentCommand } from "@pogon/protocol";
import { type Duration, Effect, Option, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import pkg from "../../package.json" with { type: "json" };
import { type CodexBinary, findCodex } from "./binary";
import { type CodexModel, listModels } from "./models";
import { appServer, type Connect, initialize, unsupported } from "./rpc";
import { listSkills } from "./skills";

export type CodexProbe = {
  readonly id: "codex";
  readonly path: string;
  readonly version: string;
  readonly signedIn: boolean;
  readonly account?: string;
  readonly plan?: string;
  readonly models: ReadonlyArray<CodexModel>;
  readonly skills?: ReadonlyArray<AgentCommand>;
};

const AccountResponse = Schema.Struct({
  account: Schema.NullOr(
    Schema.Struct({
      type: Schema.String,
      planType: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
  requiresOpenaiAuth: Schema.optional(Schema.Boolean),
});

export const loginStatus = (path: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const code = yield* spawner.exitCode(
      ChildProcess.make(path, ["login", "status"], {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
        forceKillAfter: "1 second",
      }),
    );
    return Number(code) === 0;
  }).pipe(
    Effect.timeoutOption("10 seconds"),
    Effect.map(Option.getOrElse(() => false)),
    Effect.catch(() => Effect.succeed(false)),
  );

export const readAccount = <R>(
  connect: Connect<R>,
  timeout: Duration.Input,
  cwd = tmpdir(),
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const { rpc } = yield* connect({
        notification: () => Effect.void,
        request: (request) => Effect.succeed(unsupported(request.method)),
      });
      yield* initialize(rpc, pkg.version);
      const found = yield* rpc.call(
        "account/read",
        { refreshToken: false },
        AccountResponse,
      );
      const models = yield* listModels(rpc).pipe(
        Effect.orElseSucceed((): ReadonlyArray<CodexModel> => []),
      );
      const skills = yield* listSkills(rpc, cwd);
      const plan = found.account?.planType?.trim();
      return {
        signedIn: found.account !== null || found.requiresOpenaiAuth === false,
        ...(found.account ? { account: found.account.type } : {}),
        ...(plan ? { plan } : {}),
        models,
        skills,
      };
    }),
  ).pipe(
    Effect.timeoutOption(timeout),
    Effect.map(Option.getOrNull),
    Effect.catch(() => Effect.succeed(null)),
  );

export const probeCodex = (
  options: {
    readonly binary?: CodexBinary | null;
    readonly env?: Readonly<Record<string, string | undefined>>;
    readonly timeout?: Duration.Input;
  } = {},
) =>
  Effect.gen(function* () {
    const env = options.env ?? process.env;
    const binary =
      options.binary === undefined ? yield* findCodex({ env }) : options.binary;
    if (!binary) return null;
    const cwd = tmpdir();
    const live = yield* readAccount(
      appServer({ path: binary.path, cwd, env }),
      options.timeout ?? "15 seconds",
      cwd,
    );
    const status = live ?? {
      signedIn: yield* loginStatus(binary.path),
      models: [],
    };
    const probe: CodexProbe = {
      id: "codex",
      path: binary.path,
      version: binary.version,
      ...status,
    };
    return probe;
  });
