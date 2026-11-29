import { Schema } from "effect";

export class CliFailure extends Schema.TaggedError<CliFailure>()("CliFailure", {
  message: Schema.String,
}) {}

export class NotLoggedIn extends Schema.TaggedError<NotLoggedIn>()(
  "NotLoggedIn",
  {},
) {
  override get message() {
    return "This machine is not connected to a workspace. Run pogon login first.";
  }
}

export class RunnerRevoked extends Schema.TaggedError<RunnerRevoked>()(
  "RunnerRevoked",
  {},
) {
  override get message() {
    return "This runner was revoked. Run pogon login to connect it again.";
  }
}

export class ServerUnreachable extends Schema.TaggedError<ServerUnreachable>()(
  "ServerUnreachable",
  { server: Schema.String },
) {
  override get message() {
    return `Could not reach ${this.server}. Check your connection and try again.`;
  }
}
