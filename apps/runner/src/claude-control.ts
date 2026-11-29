import { tmpdir } from "node:os";
import { type Duration, Effect, Option, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

export const controlArgs = [
  "--input-format",
  "stream-json",
  "--output-format",
  "stream-json",
  "--verbose",
  "--no-session-persistence",
  "--strict-mcp-config",
  "--mcp-config",
  JSON.stringify({ mcpServers: {} }),
  "--settings",
  JSON.stringify({ disableAllHooks: true }),
] as const;

export function controlEnv(
  base: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
  return {
    ...base,
    ANTHROPIC_API_KEY: undefined,
    ENABLE_CLAUDEAI_MCP_SERVERS: "false",
    CLAUDE_CODE_AUTO_CONNECT_IDE: "0",
    CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL: "1",
  };
}

export function controlRequest(
  requestId: string,
  request: Readonly<Record<string, unknown>>,
) {
  return `${JSON.stringify({
    type: "control_request",
    request_id: requestId,
    request,
  })}\n`;
}

const ControlResponse = Schema.Struct({
  type: Schema.Literal("control_response"),
  response: Schema.Struct({
    subtype: Schema.String,
    request_id: Schema.String,
    response: Schema.optional(Schema.Unknown),
    error: Schema.optional(Schema.Unknown),
  }),
});
const decodeControl = Schema.decodeUnknownOption(
  Schema.fromJsonString(ControlResponse),
);

export type ControlReply =
  | { readonly ok: true; readonly body: unknown }
  | { readonly ok: false; readonly error: string };

export function controlReply(
  line: string,
  requestId: string,
): Option.Option<ControlReply> {
  if (!line.includes('"control_response"')) return Option.none();
  return Option.flatMap(decodeControl(line), ({ response }) => {
    if (response.request_id !== requestId) return Option.none();
    if (response.subtype === "success") {
      return Option.some<ControlReply>({ ok: true, body: response.response });
    }
    return Option.some<ControlReply>({
      ok: false,
      error: typeof response.error === "string" ? response.error : "",
    });
  });
}

export type ControlOptions = {
  readonly bin?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly cwd?: string;
  readonly timeout?: Duration.Input;
};

export type ControlOutcome =
  | { readonly kind: "reply"; readonly reply: ControlReply }
  | { readonly kind: "silent" }
  | { readonly kind: "missing" }
  | { readonly kind: "slow" };

const encoder = new TextEncoder();

export const askClaude = (
  request: Readonly<Record<string, unknown>>,
  options: ControlOptions = {},
) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const requestId = crypto.randomUUID();
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make(options.bin ?? "claude", [...controlArgs], {
            cwd: options.cwd ?? tmpdir(),
            env: controlEnv(options.env ?? process.env),
            extendEnv: false,
            stdin: {
              stream: Stream.make(
                encoder.encode(controlRequest(requestId, request)),
              ),
              endOnDone: false,
            },
            stderr: "ignore",
            forceKillAfter: "2 seconds",
          }),
        );
        return yield* Stream.decodeText(handle.stdout).pipe(
          Stream.splitLines,
          Stream.map((line) => controlReply(line, requestId)),
          Stream.filter(Option.isSome),
          Stream.map((found): ControlOutcome => ({
            kind: "reply",
            reply: found.value,
          })),
          Stream.runHead,
          Effect.map(
            Option.getOrElse((): ControlOutcome => ({ kind: "silent" })),
          ),
        );
      }),
    ).pipe(
      Effect.catch(() => Effect.succeed<ControlOutcome>({ kind: "missing" })),
      Effect.timeoutOption(options.timeout ?? "15 seconds"),
      Effect.map(Option.getOrElse((): ControlOutcome => ({ kind: "slow" }))),
    );
  });
