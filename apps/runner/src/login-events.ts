import type { DeviceStarted, WorkspaceRef } from "@pogon/protocol";

export type LoginEvent =
  | { event: "code"; code: string; url: string; expiresIn: number }
  | {
      event: "approved";
      runnerId: string;
      hostname: string;
      workspace: WorkspaceRef;
    }
  | { event: "service"; logFile: string }
  | { event: "error"; message: string };

export function codeEvent(device: DeviceStarted): LoginEvent {
  return {
    event: "code",
    code: device.userCode,
    url: device.verificationUrl,
    expiresIn: device.expiresIn,
  };
}

export function approvedEvent(input: {
  runnerId: string;
  hostname: string;
  workspace: WorkspaceRef;
}): LoginEvent {
  return {
    event: "approved",
    runnerId: input.runnerId,
    hostname: input.hostname,
    workspace: {
      id: input.workspace.id,
      name: input.workspace.name,
      slug: input.workspace.slug,
    },
  };
}

export function loginLine(event: LoginEvent) {
  return JSON.stringify(event);
}
