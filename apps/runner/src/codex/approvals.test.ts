import { describe, expect, it } from "vite-plus/test";
import {
  askEverything,
  type AutoApprove,
  type Route,
  routeRequest,
} from "./approvals";

const cwd = "/work/.pogon/tasks/t1/web";
const worktrees = [{ repo: "northwind/web", path: cwd }];
const base = { threadId: "thread-1", turnId: "turn-1", startedAtMs: 1 };
const everything: AutoApprove = {
  commands: true,
  fileChanges: true,
  permissions: true,
  elicitations: true,
};

const route = (
  method: string,
  params: object,
  auto: AutoApprove = askEverything,
  id: string | number = 3,
) =>
  routeRequest(
    { id, method, params },
    {
      auto,
      worktrees,
      files: () => [
        { path: `${cwd}/src/new.ts`, kind: { type: "add" }, diff: "x\n" },
      ],
      now: () => 1_795_107_047_645,
    },
  );

const asked = (value: Route) => {
  if (value.kind !== "ask")
    throw new Error(`expected an ask, got ${value.kind}`);
  return value;
};

describe("routeRequest", () => {
  it("falls back to the decisions Codex offers for a command", () => {
    const ask = asked(
      route("item/commandExecution/requestApproval", {
        ...base,
        kind: "command",
        itemId: "exec-1",
        command: "/bin/zsh -lc 'npm publish'",
        availableDecisions: [
          "accept",
          { acceptWithExecpolicyAmendment: { execpolicy_amendment: ["npm"] } },
          "cancel",
        ],
      }),
    );
    expect(ask.ask).toEqual({
      id: "exec-1",
      tool: "Bash",
      detail: "npm publish",
    });
    expect(ask.turnId).toBe("turn-1");
    expect(ask.reply({ allow: true, always: true })).toEqual({
      result: { decision: "accept" },
    });
    expect(ask.reply({ allow: false, message: "Not yet" })).toEqual({
      result: { decision: "cancel" },
      note: "Not yet",
    });
  });

  it("asks about file changes outside the edits mode and names the files", () => {
    const ask = asked(
      route("item/fileChange/requestApproval", {
        ...base,
        itemId: "exec-2",
        reason: null,
        grantRoot: null,
      }),
    );
    expect(ask.ask).toEqual({
      id: "exec-2",
      tool: "Write",
      detail: "src/new.ts",
    });
    expect(ask.reply({ allow: true, always: true }).result).toEqual({
      decision: "acceptForSession",
    });
    expect(ask.reply({ allow: false }).result).toEqual({ decision: "decline" });
    const wider = asked(
      route(
        "item/fileChange/requestApproval",
        { ...base, itemId: "exec-3", grantRoot: "/work/.pogon/tasks/t1" },
        { ...askEverything, fileChanges: true },
      ),
    );
    expect(wider.ask.description).toBe("Write access to /work/.pogon/tasks/t1");
  });

  it("grants exactly the permissions Codex asked for", () => {
    const params = {
      ...base,
      itemId: "call-1",
      environmentId: null,
      cwd,
      reason: "Install dependencies",
      permissions: {
        network: { enabled: true },
        fileSystem: null,
      },
    };
    const ask = asked(route("item/permissions/requestApproval", params));
    expect(ask.ask).toEqual({
      id: "call-1",
      tool: "Permissions",
      detail: "Network access",
      description: "Install dependencies",
    });
    expect(ask.reply({ allow: true }).result).toEqual({
      permissions: { network: { enabled: true } },
      scope: "turn",
    });
    expect(ask.reply({ allow: false }).result).toEqual({
      permissions: {},
      scope: "turn",
    });
    expect(
      route("item/permissions/requestApproval", params, everything),
    ).toEqual({
      kind: "reply",
      result: { permissions: { network: { enabled: true } }, scope: "turn" },
    });
  });

  it("answers everything itself in auto mode", () => {
    expect(
      route(
        "item/commandExecution/requestApproval",
        { ...base, itemId: "exec-1", command: "ls" },
        everything,
      ),
    ).toEqual({ kind: "reply", result: { decision: "accept" } });
    expect(
      route(
        "mcpServer/elicitation/request",
        {
          threadId: "thread-1",
          turnId: null,
          serverName: "linear",
          mode: "form",
          _meta: null,
          message: "Allow Linear to create an issue?",
          requestedSchema: { type: "object", properties: {} },
        },
        everything,
      ),
    ).toEqual({
      kind: "reply",
      result: { action: "accept", content: {}, _meta: null },
    });
  });

  it("asks about MCP elicitations it can answer and declines the rest", () => {
    const ask = asked(
      route("mcpServer/elicitation/request", {
        threadId: "thread-1",
        turnId: "turn-1",
        serverName: "linear",
        mode: "form",
        _meta: null,
        message: "Allow Linear to create an issue?",
        requestedSchema: { type: "object", properties: {} },
      }),
    );
    expect(ask.ask).toEqual({
      id: "linear-3",
      tool: "mcp__linear",
      detail: "Allow Linear to create an issue?",
    });
    expect(ask.reply({ allow: false }).result).toEqual({
      action: "decline",
      content: null,
      _meta: null,
    });
    expect(
      route("mcpServer/elicitation/request", {
        threadId: "thread-1",
        turnId: null,
        serverName: "figma",
        mode: "url",
        _meta: null,
        message: "Sign in",
        url: "https://figma.example/login",
        elicitationId: "e1",
      }),
    ).toEqual({
      kind: "reply",
      result: { action: "decline", content: null, _meta: null },
    });
    expect(
      route("mcpServer/elicitation/request", {
        threadId: "thread-1",
        turnId: null,
        serverName: "linear",
        mode: "form",
        _meta: null,
        message: "Pick a team",
        requestedSchema: {
          type: "object",
          properties: { team: { type: "string" } },
          required: ["team"],
        },
      }).kind,
    ).toBe("reply");
  });

  it("maps the legacy approval requests to review decisions", () => {
    const exec = asked(
      route("execCommandApproval", {
        conversationId: "thread-1",
        callId: "call-9",
        approvalId: null,
        command: ["/bin/zsh", "-lc", "git push origin main"],
        cwd,
        reason: null,
        parsedCmd: [],
      }),
    );
    expect(exec.ask).toEqual({
      id: "call-9",
      tool: "Bash",
      detail: "git push origin main",
    });
    expect(exec.reply({ allow: true, always: true }).result).toEqual({
      decision: "approved_for_session",
    });
    expect(
      exec.reply({ allow: false, message: "Use a branch" }).result,
    ).toEqual({
      decision: { denied: { rejection: "Use a branch" } },
    });
    const patch = asked(
      route("applyPatchApproval", {
        conversationId: "thread-1",
        callId: "call-10",
        fileChanges: {
          [`${cwd}/README.md`]: {
            type: "update",
            unified_diff: "@@ -1 +1 @@\n-a\n+b\n",
            move_path: null,
          },
        },
        reason: null,
        grantRoot: null,
      }),
    );
    expect(patch.ask).toEqual({
      id: "call-10",
      tool: "Edit",
      detail: "README.md",
    });
    expect(patch.reply({ allow: true }).result).toEqual({
      decision: "approved",
    });
    expect(
      route(
        "applyPatchApproval",
        {
          conversationId: "thread-1",
          callId: "call-11",
          fileChanges: {},
          reason: null,
          grantRoot: null,
        },
        { ...askEverything, fileChanges: true },
      ),
    ).toEqual({ kind: "reply", result: { decision: "approved" } });
  });

  it("keeps secret questions out of Pogon", () => {
    expect(
      route("item/tool/requestUserInput", {
        ...base,
        itemId: "call-2",
        questions: [
          {
            id: "token",
            header: "Token",
            question: "Paste your API token",
            isOther: true,
            isSecret: true,
            options: null,
          },
        ],
        isBlocking: true,
        autoResolutionMs: null,
      }),
    ).toEqual({ kind: "reply", result: { answers: {} } });
  });

  it("answers the requests Pogon can and refuses the rest", () => {
    expect(route("currentTime/read", { threadId: "thread-1" })).toEqual({
      kind: "reply",
      result: { currentTimeAt: 1_795_107_047 },
    });
    expect(
      route("item/tool/call", { threadId: "thread-1", tool: "x" }),
    ).toEqual({
      kind: "reply",
      result: {
        contentItems: [
          { type: "inputText", text: "Pogon doesn't provide this tool." },
        ],
        success: false,
      },
    });
    expect(route("account/chatgptAuthTokens/refresh", {})).toEqual({
      kind: "error",
      code: -32601,
      message: "Pogon doesn't handle account/chatgptAuthTokens/refresh.",
    });
    expect(
      route("item/commandExecution/requestApproval", { nope: true }),
    ).toEqual({
      kind: "error",
      code: -32602,
      message:
        "Pogon couldn't read the item/commandExecution/requestApproval request.",
    });
  });
});
