import type {
  AskedQuestion,
  QuestionAnswer,
  TaskQuestion,
} from "@pogon/protocol";
import { Option, Schema } from "effect";
import {
  type CodexAsk,
  type CodexWorktree,
  clip,
  displayCommand,
  type FileUpdate,
  locate,
} from "./events";
import type { RpcServerRequest } from "./rpc";

export type AskAnswer = {
  readonly allow: boolean;
  readonly always?: boolean;
  readonly message?: string;
};

export type AutoApprove = {
  readonly commands: boolean;
  readonly fileChanges: boolean;
  readonly permissions: boolean;
  readonly elicitations: boolean;
};

export const askEverything: AutoApprove = {
  commands: false,
  fileChanges: false,
  permissions: false,
  elicitations: false,
};

export type Reply = { readonly result: unknown; readonly note?: string };

export type Route =
  | { readonly kind: "reply"; readonly result: unknown }
  | { readonly kind: "error"; readonly code: number; readonly message: string }
  | {
      readonly kind: "ask";
      readonly ask: CodexAsk;
      readonly turnId: string | null;
      readonly reply: (answer: AskAnswer) => Reply;
    }
  | {
      readonly kind: "question";
      readonly question: TaskQuestion;
      readonly turnId: string | null;
      readonly reply: (answers: ReadonlyArray<QuestionAnswer> | null) => Reply;
    };

export type RouteOptions = {
  readonly auto: AutoApprove;
  readonly worktrees?: ReadonlyArray<CodexWorktree>;
  readonly files?: (itemId: string) => ReadonlyArray<FileUpdate>;
  readonly now?: () => number;
};

export const declinedMessage = "The person declined this in Pogon.";

const detailLimit = 20_000;
const descriptionLimit = 200;

const OptionalText = Schema.optional(Schema.NullOr(Schema.String));

const CommandApproval = Schema.Struct({
  turnId: OptionalText,
  itemId: Schema.String,
  approvalId: OptionalText,
  kind: OptionalText,
  command: OptionalText,
  reason: OptionalText,
  commandActions: Schema.optional(
    Schema.NullOr(Schema.Array(Schema.Struct({ command: Schema.String }))),
  ),
  networkApprovalContext: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        host: Schema.String,
        protocol: Schema.optional(Schema.String),
      }),
    ),
  ),
  availableDecisions: Schema.optional(
    Schema.NullOr(Schema.Array(Schema.Unknown)),
  ),
});

const FileApproval = Schema.Struct({
  turnId: OptionalText,
  itemId: Schema.String,
  reason: OptionalText,
  grantRoot: OptionalText,
});

const Paths = Schema.optional(Schema.NullOr(Schema.Array(Schema.String)));

const PermissionsApproval = Schema.Struct({
  turnId: OptionalText,
  itemId: Schema.String,
  reason: OptionalText,
  permissions: Schema.Struct({
    network: Schema.optional(
      Schema.NullOr(
        Schema.Struct({
          enabled: Schema.optional(Schema.NullOr(Schema.Boolean)),
        }),
      ),
    ),
    fileSystem: Schema.optional(
      Schema.NullOr(Schema.Struct({ read: Paths, write: Paths })),
    ),
  }),
});

const RawPermissions = Schema.Struct({
  permissions: Schema.Record(Schema.String, Schema.Unknown),
});

const UserInput = Schema.Struct({
  turnId: OptionalText,
  itemId: Schema.String,
  questions: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      header: OptionalText,
      question: Schema.String,
      isSecret: Schema.optional(Schema.Boolean),
      options: Schema.optional(
        Schema.NullOr(
          Schema.Array(
            Schema.Struct({ label: Schema.String, description: OptionalText }),
          ),
        ),
      ),
    }),
  ),
});

const Elicitation = Schema.Struct({
  turnId: OptionalText,
  serverName: Schema.String,
  mode: Schema.String,
  message: OptionalText,
  requestedSchema: Schema.optional(Schema.Unknown),
});

const ExecApproval = Schema.Struct({
  callId: Schema.String,
  approvalId: OptionalText,
  command: Schema.Array(Schema.String),
  reason: OptionalText,
});

const PatchApproval = Schema.Struct({
  callId: Schema.String,
  fileChanges: Schema.Record(
    Schema.String,
    Schema.Struct({ type: Schema.String }),
  ),
  reason: OptionalText,
  grantRoot: OptionalText,
});

const decodeCommand = Schema.decodeUnknownOption(CommandApproval);
const decodeFile = Schema.decodeUnknownOption(FileApproval);
const decodePermissions = Schema.decodeUnknownOption(PermissionsApproval);
const decodeRawPermissions = Schema.decodeUnknownOption(RawPermissions);
const decodeUserInput = Schema.decodeUnknownOption(UserInput);
const decodeElicitation = Schema.decodeUnknownOption(Elicitation);
const decodeExec = Schema.decodeUnknownOption(ExecApproval);
const decodePatch = Schema.decodeUnknownOption(PatchApproval);

function described(text: string | null | undefined) {
  const value = text?.replace(/\s+/g, " ").trim() ?? "";
  return value ? { description: clip(value, descriptionLimit) } : {};
}

function offered(available: ReadonlyArray<unknown> | null | undefined) {
  return (decision: string) =>
    !available ||
    available.some(
      (entry) =>
        entry === decision ||
        (!!entry && typeof entry === "object" && decision in entry),
    );
}

function noted(answer: AskAnswer) {
  const message = answer.message?.trim();
  return !answer.allow && message ? { note: message } : {};
}

function paths(
  list: ReadonlyArray<string>,
  worktrees: ReadonlyArray<CodexWorktree>,
) {
  const shown = list.slice(0, 20).map((path) => locate(path, worktrees).target);
  const rest = list.length - shown.length;
  return rest > 0 ? `${shown.join(", ")} and ${rest} more` : shown.join(", ");
}

const shellFlags = new Set(["-c", "-lc"]);

function legacyCommand(command: ReadonlyArray<string>) {
  const [shell, flag, script] = command;
  if (command.length === 3 && shell && flag && script && shellFlags.has(flag)) {
    return script.trim();
  }
  return command.join(" ");
}

function reviewDecision(answer: AskAnswer) {
  if (!answer.allow) {
    return {
      denied: { rejection: answer.message?.trim() || declinedMessage },
    };
  }
  return answer.always ? "approved_for_session" : "approved";
}

function required(schema: unknown) {
  if (!schema || typeof schema !== "object" || !("required" in schema)) {
    return 0;
  }
  return Array.isArray(schema.required) ? schema.required.length : 0;
}

const accepted = { action: "accept", content: {}, _meta: null };
const refused = { action: "decline", content: null, _meta: null };

function askId(base: string | null | undefined, request: RpcServerRequest) {
  return base?.trim() || `request-${request.id}`;
}

function commandRoute(
  request: RpcServerRequest,
  options: RouteOptions,
): Route | null {
  const params = Option.getOrNull(decodeCommand(request.params));
  if (!params) return null;
  const network = params.networkApprovalContext;
  const allows = offered(params.availableDecisions);
  const reply = (answer: AskAnswer): Reply => ({
    result: {
      decision: !answer.allow
        ? allows("decline")
          ? "decline"
          : "cancel"
        : answer.always && allows("acceptForSession")
          ? "acceptForSession"
          : "accept",
    },
    ...noted(answer),
  });
  if (options.auto.commands) {
    return { kind: "reply", result: reply({ allow: true }).result };
  }
  const command = params.command
    ? displayCommand(params.command, params.commandActions ?? [])
    : "";
  const detail =
    command ||
    (network ? `${network.protocol ?? "https"}://${network.host}` : "") ||
    params.reason?.trim() ||
    "A command";
  const description =
    params.kind === "writeStdin"
      ? "Send input to a running command"
      : network
        ? `Network access to ${network.host}`
        : params.reason;
  return {
    kind: "ask",
    ask: {
      id: askId(params.approvalId ?? params.itemId, request),
      tool: "Bash",
      detail: clip(detail, detailLimit),
      ...described(description),
    },
    turnId: params.turnId ?? null,
    reply,
  };
}

function fileRoute(
  request: RpcServerRequest,
  options: RouteOptions,
): Route | null {
  const params = Option.getOrNull(decodeFile(request.params));
  if (!params) return null;
  const reply = (answer: AskAnswer): Reply => ({
    result: {
      decision: !answer.allow
        ? "decline"
        : answer.always
          ? "acceptForSession"
          : "accept",
    },
    ...noted(answer),
  });
  if (options.auto.fileChanges && !params.grantRoot) {
    return { kind: "reply", result: { decision: "accept" } };
  }
  const worktrees = options.worktrees ?? [];
  const files = options.files?.(params.itemId) ?? [];
  const adds =
    files.length > 0 && files.every((file) => file.kind.type === "add");
  const detail =
    paths(
      files.map((file) => file.path),
      worktrees,
    ) ||
    params.grantRoot?.trim() ||
    params.reason?.trim() ||
    "File changes";
  return {
    kind: "ask",
    ask: {
      id: askId(params.itemId, request),
      tool: adds ? "Write" : "Edit",
      detail: clip(detail, detailLimit),
      ...described(
        params.grantRoot
          ? `Write access to ${locate(params.grantRoot, worktrees).target}`
          : params.reason,
      ),
    },
    turnId: params.turnId ?? null,
    reply,
  };
}

function permissionsRoute(
  request: RpcServerRequest,
  options: RouteOptions,
): Route | null {
  const params = Option.getOrNull(decodePermissions(request.params));
  const raw = Option.getOrNull(decodeRawPermissions(request.params));
  if (!params || !raw) return null;
  const granted = Object.fromEntries(
    Object.entries(raw.permissions).filter(
      ([, value]) => value !== null && value !== undefined,
    ),
  );
  const reply = (answer: AskAnswer): Reply => ({
    result: answer.allow
      ? { permissions: granted, scope: answer.always ? "session" : "turn" }
      : { permissions: {}, scope: "turn" },
    ...noted(answer),
  });
  if (options.auto.permissions) {
    return { kind: "reply", result: reply({ allow: true }).result };
  }
  const worktrees = options.worktrees ?? [];
  const { network, fileSystem } = params.permissions;
  const wanted = [
    ...(network?.enabled ? ["Network access"] : []),
    ...(fileSystem?.write?.length
      ? [`Write access to ${paths(fileSystem.write, worktrees)}`]
      : []),
    ...(fileSystem?.read?.length
      ? [`Read access to ${paths(fileSystem.read, worktrees)}`]
      : []),
  ];
  return {
    kind: "ask",
    ask: {
      id: askId(params.itemId, request),
      tool: "Permissions",
      detail: clip(wanted.join("; ") || "More access", detailLimit),
      ...described(params.reason),
    },
    turnId: params.turnId ?? null,
    reply,
  };
}

function questionRoute(request: RpcServerRequest): Route | null {
  const params = Option.getOrNull(decodeUserInput(request.params));
  if (!params) return null;
  const shown = params.questions.filter((entry) => !entry.isSecret);
  if (shown.length === 0) return { kind: "reply", result: { answers: {} } };
  const questions: AskedQuestion[] = shown.map((entry) => {
    const header = entry.header?.trim();
    return {
      ...(header ? { header: clip(header, 60) } : {}),
      question: clip(entry.question.trim(), 2_000),
      options: (entry.options ?? []).map((option) => {
        const description = option.description?.trim();
        return {
          label: clip(option.label.trim(), 200),
          ...(description ? { description: clip(description, 1_000) } : {}),
        };
      }),
      multiSelect: false,
    };
  });
  const reply = (answers: ReadonlyArray<QuestionAnswer> | null): Reply => {
    if (!answers) return { result: { answers: {} } };
    const values = shown.flatMap((entry, index) => {
      const answer = answers[index];
      if (!answer) return [];
      const labels = [...new Set(answer.selected)]
        .sort((a, b) => a - b)
        .flatMap((choice) => {
          const label = entry.options?.[choice]?.label;
          return label ? [label] : [];
        });
      const other = answer.other?.trim();
      const picked = other ? [...labels, other] : labels;
      return picked.length > 0
        ? [[entry.id, { answers: picked }] as const]
        : [];
    });
    return { result: { answers: Object.fromEntries(values) } };
  };
  return {
    kind: "question",
    question: { id: askId(params.itemId, request), questions },
    turnId: params.turnId ?? null,
    reply,
  };
}

function elicitationRoute(
  request: RpcServerRequest,
  options: RouteOptions,
): Route | null {
  const params = Option.getOrNull(decodeElicitation(request.params));
  if (!params) return null;
  const form =
    params.mode === "form" ||
    params.mode === "openai/form" ||
    params.mode === "openaiForm";
  if (!form || required(params.requestedSchema) > 0) {
    return { kind: "reply", result: refused };
  }
  if (options.auto.elicitations) return { kind: "reply", result: accepted };
  return {
    kind: "ask",
    ask: {
      id: `${params.serverName}-${request.id}`,
      tool: `mcp__${params.serverName}`,
      detail: clip(
        params.message?.trim() || `${params.serverName} asks for access`,
        detailLimit,
      ),
    },
    turnId: params.turnId ?? null,
    reply: (answer) => ({
      result: answer.allow ? accepted : refused,
      ...noted(answer),
    }),
  };
}

function execRoute(
  request: RpcServerRequest,
  options: RouteOptions,
): Route | null {
  const params = Option.getOrNull(decodeExec(request.params));
  if (!params) return null;
  if (options.auto.commands)
    return { kind: "reply", result: { decision: "approved" } };
  return {
    kind: "ask",
    ask: {
      id: askId(params.approvalId ?? params.callId, request),
      tool: "Bash",
      detail: clip(legacyCommand(params.command), detailLimit),
      ...described(params.reason),
    },
    turnId: null,
    reply: (answer) => ({ result: { decision: reviewDecision(answer) } }),
  };
}

function patchRoute(
  request: RpcServerRequest,
  options: RouteOptions,
): Route | null {
  const params = Option.getOrNull(decodePatch(request.params));
  if (!params) return null;
  if (options.auto.fileChanges && !params.grantRoot) {
    return { kind: "reply", result: { decision: "approved" } };
  }
  const entries = Object.entries(params.fileChanges);
  const adds =
    entries.length > 0 && entries.every(([, change]) => change.type === "add");
  return {
    kind: "ask",
    ask: {
      id: askId(params.callId, request),
      tool: adds ? "Write" : "Edit",
      detail: clip(
        paths(
          entries.map(([path]) => path),
          options.worktrees ?? [],
        ) || "File changes",
        detailLimit,
      ),
      ...described(params.reason),
    },
    turnId: null,
    reply: (answer) => ({ result: { decision: reviewDecision(answer) } }),
  };
}

const unreadable = (method: string): Route => ({
  kind: "error",
  code: -32602,
  message: `Pogon couldn't read the ${method} request.`,
});

export function routeRequest(
  request: RpcServerRequest,
  options: RouteOptions,
): Route {
  const route = (() => {
    switch (request.method) {
      case "item/commandExecution/requestApproval":
        return commandRoute(request, options);
      case "item/fileChange/requestApproval":
        return fileRoute(request, options);
      case "item/permissions/requestApproval":
        return permissionsRoute(request, options);
      case "item/tool/requestUserInput":
        return questionRoute(request);
      case "mcpServer/elicitation/request":
        return elicitationRoute(request, options);
      case "execCommandApproval":
        return execRoute(request, options);
      case "applyPatchApproval":
        return patchRoute(request, options);
      case "currentTime/read":
        return {
          kind: "reply" as const,
          result: {
            currentTimeAt: Math.floor((options.now?.() ?? Date.now()) / 1_000),
          },
        };
      case "item/tool/call":
        return {
          kind: "reply" as const,
          result: {
            contentItems: [
              { type: "inputText", text: "Pogon doesn't provide this tool." },
            ],
            success: false,
          },
        };
      default:
        return {
          kind: "error" as const,
          code: -32601,
          message: `Pogon doesn't handle ${request.method}.`,
        };
    }
  })();
  return route ?? unreadable(request.method);
}
