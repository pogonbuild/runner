import {
  DevicePoll,
  DeviceResult,
  type DeviceStart,
  DeviceStarted,
  RunnerIdentity,
} from "@pogon/protocol";
import { Effect, Option, Schema } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { CliFailure, RunnerRevoked, ServerUnreachable } from "./errors";

const ErrorBody = Schema.Struct({ error: Schema.String });
const decodeErrorBody = Schema.decodeUnknownOption(ErrorBody);
const SignedOut = Schema.Struct({ ok: Schema.Boolean });

export const requestTimeout = "20 seconds";

const execute = Effect.fnUntraced(function* <S extends Schema.Constraint>(
  server: string,
  request: HttpClientRequest.HttpClientRequest,
  schema: S,
) {
  const client = yield* HttpClient.HttpClient;
  const response = yield* client
    .execute(request.pipe(HttpClientRequest.acceptJson))
    .pipe(
      Effect.timeout(requestTimeout),
      Effect.mapError(() => new ServerUnreachable({ server })),
    );
  if (response.status === 401) return yield* new RunnerRevoked();
  if (response.status >= 400) {
    const body = yield* response.json.pipe(Effect.option);
    const message = Option.flatMap(body, decodeErrorBody).pipe(
      Option.map((decoded) => decoded.error),
      Option.getOrElse(() => `${server} answered ${response.status}.`),
    );
    return yield* new CliFailure({ message });
  }
  return yield* HttpClientResponse.schemaBodyJson(schema)(response).pipe(
    Effect.mapError(
      () =>
        new CliFailure({
          message: `${server} sent an answer this pogon does not understand. Update pogon and try again.`,
        }),
    ),
  );
});

export const startDevice = (server: string, body: DeviceStart) =>
  execute(
    server,
    HttpClientRequest.post(`${server}/api/runner/device`).pipe(
      HttpClientRequest.bodyJsonUnsafe(body),
    ),
    DeviceStarted,
  );

export const pollDevice = (server: string, deviceCode: string) =>
  execute(
    server,
    HttpClientRequest.post(`${server}/api/runner/token`).pipe(
      HttpClientRequest.bodyJsonUnsafe(
        Schema.encodeSync(DevicePoll)({ deviceCode }),
      ),
    ),
    DeviceResult,
  );

export const whoami = (server: string, token: string) =>
  execute(
    server,
    HttpClientRequest.get(`${server}/api/runner/me`).pipe(
      HttpClientRequest.bearerToken(token),
    ),
    RunnerIdentity,
  );

export const signOut = (server: string, token: string) =>
  execute(
    server,
    HttpClientRequest.post(`${server}/api/runner/logout`).pipe(
      HttpClientRequest.bearerToken(token),
    ),
    SignedOut,
  );
