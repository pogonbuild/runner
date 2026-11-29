import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { PlanStep } from "@pogon/protocol";
import { addRepoTool } from "./add-repo";
import { type Decision, questionToolName } from "./questions";
import { mergeTool } from "./merge";
import { retargetTool } from "./retarget";
import { showUiTool } from "./show-ui";
import { waitingOnTool } from "./waiting-on";
import { scheduleTool } from "./schedule";
import { reportFindingsTool } from "./flow-steps";

export type ApproveRequest = {
  taskId: string;
  toolName: string;
  input: Record<string, unknown>;
};

export type ApproveAnswer = { allow: boolean; message?: string };

export type McpHandlers = {
  approve: (request: ApproveRequest) => Promise<ApproveAnswer>;
  question: (
    taskId: string,
    input: Record<string, unknown>,
  ) => Promise<Decision>;
  plan: (taskId: string, steps: PlanStep[]) => void;
  pullRequest: (
    taskId: string,
    input: Record<string, unknown>,
  ) => Promise<{ ok: boolean; text: string }>;
  pullTool?: (taskId: string) => PullTool;
  handoff: (
    taskId: string,
    input: Record<string, unknown>,
  ) => { ok: boolean; text: string };
  showUi: (
    taskId: string,
    input: Record<string, unknown>,
  ) => { ok: boolean; text: string };
  addRepo?: (
    taskId: string,
    input: Record<string, unknown>,
  ) => Promise<{ ok: boolean; text: string }>;
  addsRepos?: (taskId: string) => boolean;
  retarget?: (
    taskId: string,
    input: Record<string, unknown>,
  ) => Promise<{ ok: boolean; text: string }>;
  retargets?: (taskId: string) => boolean;
  merge?: (
    taskId: string,
    input: Record<string, unknown>,
  ) => Promise<{ ok: boolean; text: string }>;
  merges?: (taskId: string) => boolean;
  waitingOn?: (
    taskId: string,
    input: Record<string, unknown>,
  ) => { ok: boolean; text: string };
  waitsOn?: (taskId: string) => boolean;
  schedule?: (
    taskId: string,
    input: Record<string, unknown>,
  ) => Promise<{ ok: boolean; text: string }>;
  schedules?: (taskId: string) => boolean;
  reportFindings?: (
    taskId: string,
    input: Record<string, unknown>,
  ) => { ok: boolean; text: string };
  reports?: (taskId: string) => boolean;
  readOnly?: (taskId: string) => boolean;
};

type JsonRpc = {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
};

const approveTool = {
  name: "approve",
  description:
    "Asks the person who owns this task in Pogon whether a tool may run.",
  inputSchema: {
    type: "object",
    properties: {
      tool_name: { type: "string" },
      input: { type: "object" },
      tool_use_id: { type: "string" },
    },
    required: ["tool_name", "input"],
  },
};

const planTool = {
  name: "plan",
  description:
    "Shares your plan with the person in Pogon. Call it when you start with every step, then again whenever a step starts or finishes. Send the full list each time.",
  inputSchema: {
    type: "object",
    properties: {
      steps: {
        type: "array",
        items: {
          type: "object",
          properties: {
            title: { type: "string" },
            status: { type: "string", enum: ["pending", "active", "done"] },
          },
          required: ["title", "status"],
        },
      },
    },
    required: ["steps"],
  },
};

const laterPullRequestTool = {
  name: "pull_request",
  description:
    "Tells Pogon how to publish this task's pull requests. Pogon pushes the branches and opens the pull requests after you finish, as drafts by default. Call it with ready set to true when the person asks for the pull request to be opened for review rather than as a draft, and with false to keep it a draft.",
  inputSchema: {
    type: "object",
    properties: { ready: { type: "boolean" } },
    required: ["ready"],
  },
};

const pullRequestTool = {
  name: "pull_request",
  description:
    "Pushes this task's work and opens its pull request now, then returns the link. Call it whenever the person asks for a pull request, and give them the link it returns. Pogon commits what you left uncommitted, pushes the work and opens the pull request, or reuses the open one. Pogon never pushes the default branch, or another branch that was already on GitHub unless the person picked it for this task: work on one goes to a new pogon/ branch with a pull request into it, and a branch you made yourself is pushed under its own name. The result says which branch Pogon pushed and what the pull request merges into. Set ready to true when the person wants it ready for review, false for a draft. When it can't open one it says why: tell the person that reason. Don't push or open pull requests any other way.",
  inputSchema: {
    type: "object",
    properties: {
      ready: { type: "boolean" },
      summary: {
        type: "string",
        description:
          "What the pull request changes and why, in a few sentences, for its description.",
      },
    },
    required: ["ready"],
  },
};

const anyPullRequestTool = {
  name: "pull_request",
  description:
    "Opens a pull request now and returns its link: for this task's work, or from any branch in any GitHub repo of this Pogon workspace, into any branch. Use it for every pull request the person asks for, including release candidates across several repos, and give them each link it returns, or the reason it gives. Pogon does the GitHub work, so don't push or open pull requests any other way.\n\nThis task's work: leave out head. Pogon commits what you left uncommitted, pushes this task's own branch and opens or reuses its pull request, into the branch Pogon picked for it, or into base when you pass one. Pass repo to publish only that one of the task's repos. Pogon never pushes the default branch, or another branch already on GitHub unless the person picked it for this task: work on one goes to a new pogon/ branch with a pull request into it.\n\nAny other branch: pass repo (owner/name, any repo the Pogon GitHub App reaches, not only this task's), head and base (the repo's default branch when left out). head can be a branch already on GitHub, which Pogon opens the pull request from as it is, or a new branch name with at, a branch, tag or commit sha: Pogon creates head at that commit first, and refuses when head already exists at another commit. Example, a release candidate: repo northwind/api, head release/prod-2026-11-18, at main, base prod. Call it once per repo.\n\nA commit you made here that isn't on GitHub yet, like a cherry-pick onto origin/prod: pass repo, head, base and at with the commit's sha. You can't push, so Pogon pushes that commit from this machine to a new pogon/ branch (head when it starts with pogon/, otherwise a name from this task's branch and the base, like pogon/pgn-12-fix-login-prod) and opens the pull request from it. The commit must be in this task's worktree or clone of that repo. Pogon never forces, never pushes to a branch that exists at another commit, and refuses a commit that carries a git stash or a secret value from this task's environment.\n\nAn open pull request with the same head and base is reused. Creating a branch at an existing commit, or pushing your commit to a new pogon/ branch, is the only thing Pogon writes, and opening a pull request merges nothing. Set ready to true for ready for review, false for a draft.",
  inputSchema: {
    type: "object",
    properties: {
      ready: { type: "boolean" },
      summary: {
        type: "string",
        description:
          "What the pull request changes and why, in a few sentences, for its description.",
      },
      repo: {
        type: "string",
        description:
          "The repo as owner/name. Leave it out to publish all of this task's repos.",
      },
      head: {
        type: "string",
        description:
          "The branch the pull request comes from. Leave it out for this task's own work.",
      },
      at: {
        type: "string",
        description:
          "Create head first at this branch, tag or commit sha, or at the sha of a commit you made here that isn't on GitHub yet. Only with head, and only for a branch that doesn't exist yet.",
      },
      base: {
        type: "string",
        description:
          "The branch the pull request goes into. Defaults to the branch Pogon picked for this task's work, or the repo's default branch.",
      },
      title: {
        type: "string",
        description:
          "The pull request's title, for a pull request from head. This task's own pull requests keep the task's title.",
      },
    },
    required: ["ready"],
  },
};

const handoffTool = {
  name: "handoff",
  description:
    "Proposes sending the person's message to another Pogon task, or starting a new task for it, instead of doing the work here. Use it when the message is about a pull request, branch, issue or piece of work that another task owns, or is clearly unrelated to this task. Nothing is sent until the person approves it in Pogon. Pass task with the identifier of a task from the list Pogon gave you, or leave it out and pass title, and repo when you know it, to propose a new task. When the work only belongs in another repo and no task owns it, add that repo with add_repo instead if Pogon gave you that tool. After calling it, end your turn with a short explanation.",
  inputSchema: {
    type: "object",
    properties: {
      task: {
        type: "string",
        description: "Identifier of the existing task that owns this work.",
      },
      title: {
        type: "string",
        description: "Title for a new task, when no task owns this work.",
      },
      repo: {
        type: "string",
        description: "The new task's repo as owner/name.",
      },
      message: {
        type: "string",
        description:
          "What to send, written so the receiving task has the context it needs, including the person's own words verbatim.",
      },
    },
    required: ["message"],
  },
};

export const approveToolName = "mcp__pogon__approve";
export const pullRequestToolName = "mcp__pogon__pull_request";
export const planToolName = "mcp__pogon__plan";

export const remindEvery = 5;

export function planReminder(steps: ReadonlyArray<PlanStep>) {
  if (!steps.some((step) => step.status !== "done")) return null;
  const active = steps.find((step) => step.status === "active");
  return active
    ? `Your Pogon plan still shows "${active.title}" as the current step. If that step is done or you have moved on, call ${planToolName} with the full updated list now.`
    : `Your Pogon plan has no current step. If you have started one, call ${planToolName} with the full updated list now.`;
}

const statuses = new Set(["pending", "active", "done"]);

function readSteps(value: unknown): PlanStep[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): PlanStep[] => {
    const step = entry as { title?: unknown; status?: unknown };
    if (typeof step.title !== "string" || !statuses.has(String(step.status))) {
      return [];
    }
    return [
      {
        title: step.title.slice(0, 200),
        status: step.status as PlanStep["status"],
      },
    ];
  });
}

export function approveDecision(
  answer: ApproveAnswer,
  input: Record<string, unknown>,
): Decision {
  return answer.allow
    ? { behavior: "allow", updatedInput: input }
    : { behavior: "deny", message: answer.message ?? "Not allowed in Pogon." };
}

export type PullTool = "later" | "now" | "any";

const pullTools = {
  later: laterPullRequestTool,
  now: pullRequestTool,
  any: anyPullRequestTool,
} as const;

export function mcpTools(
  addsRepos: boolean,
  pulls: PullTool = "later",
  retargets = false,
  merges = false,
  waits = false,
  schedules = false,
  reports = false,
  readOnly = false,
) {
  const report = reports ? [reportFindingsTool] : [];
  if (readOnly) return [approveTool, planTool, showUiTool, ...report];
  return [
    approveTool,
    planTool,
    pullTools[pulls],
    handoffTool,
    showUiTool,
    ...(addsRepos ? [addRepoTool] : []),
    ...(retargets ? [retargetTool] : []),
    ...(merges ? [mergeTool] : []),
    ...(waits ? [waitingOnTool] : []),
    ...(schedules ? [scheduleTool] : []),
    ...report,
  ];
}

export function startMcpServer({
  approve,
  question,
  plan,
  pullRequest,
  handoff,
  showUi,
  addRepo,
  addsRepos,
  pullTool,
  retarget,
  retargets,
  merge,
  merges,
  waitingOn,
  waitsOn,
  schedule,
  schedules,
  reportFindings,
  reports,
  readOnly,
}: McpHandlers) {
  const plans = new Map<string, { steps: PlanStep[]; since: number }>();

  const hook = (taskId: string, input: { tool_name?: unknown }) => {
    const name = typeof input.tool_name === "string" ? input.tool_name : "";
    const state = plans.get(taskId);
    if (!state || name.startsWith("mcp__pogon__")) return null;
    state.since += 1;
    if (state.since < remindEvery) return null;
    const text = planReminder(state.steps);
    if (!text) return null;
    state.since = 0;
    return {
      hookSpecificOutput: {
        hookEventName: "PostToolUse",
        additionalContext: text,
      },
    };
  };

  const reply = (id: JsonRpc["id"], result: unknown) => ({
    jsonrpc: "2.0",
    id,
    result,
  });

  const handle = async (taskId: string, message: JsonRpc) => {
    switch (message.method) {
      case "initialize":
        return reply(message.id, {
          protocolVersion:
            typeof message.params?.protocolVersion === "string"
              ? message.params.protocolVersion
              : "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "pogon", version: "1" },
        });
      case "ping":
        return reply(message.id, {});
      case "tools/list":
        return reply(message.id, {
          tools: mcpTools(
            Boolean(addRepo && addsRepos?.(taskId)),
            pullTool?.(taskId) ?? "later",
            Boolean(retarget && retargets?.(taskId)),
            Boolean(merge && merges?.(taskId)),
            Boolean(waitingOn && waitsOn?.(taskId)),
            Boolean(schedule && schedules?.(taskId)),
            Boolean(reportFindings && reports?.(taskId)),
            Boolean(readOnly?.(taskId)),
          ),
        });
      case "tools/call": {
        const args = (message.params?.arguments ?? {}) as {
          tool_name?: unknown;
          input?: unknown;
          steps?: unknown;
          ready?: unknown;
        };
        if (message.params?.name === "pull_request") {
          const result = await pullRequest(taskId, args);
          return reply(message.id, {
            content: [{ type: "text", text: result.text }],
            ...(result.ok ? {} : { isError: true }),
          });
        }
        if (
          message.params?.name === "handoff" ||
          message.params?.name === "show_ui"
        ) {
          const result = (message.params.name === "handoff" ? handoff : showUi)(
            taskId,
            args,
          );
          return reply(message.id, {
            content: [{ type: "text", text: result.text }],
            ...(result.ok ? {} : { isError: true }),
          });
        }
        if (message.params?.name === "report_findings" && reportFindings) {
          const result = reportFindings(taskId, args);
          return reply(message.id, {
            content: [{ type: "text", text: result.text }],
            ...(result.ok ? {} : { isError: true }),
          });
        }
        if (message.params?.name === "schedule" && schedule) {
          const result = await schedule(taskId, args);
          return reply(message.id, {
            content: [{ type: "text", text: result.text }],
            ...(result.ok ? {} : { isError: true }),
          });
        }
        if (message.params?.name === "waiting_on" && waitingOn) {
          const result = waitingOn(taskId, args);
          return reply(message.id, {
            content: [{ type: "text", text: result.text }],
            ...(result.ok ? {} : { isError: true }),
          });
        }
        if (message.params?.name === "merge_pull_request" && merge) {
          const result = await merge(taskId, args);
          return reply(message.id, {
            content: [{ type: "text", text: result.text }],
            ...(result.ok ? {} : { isError: true }),
          });
        }
        if (message.params?.name === "retarget" && retarget) {
          const result = await retarget(taskId, args);
          return reply(message.id, {
            content: [{ type: "text", text: result.text }],
            ...(result.ok ? {} : { isError: true }),
          });
        }
        if (message.params?.name === "add_repo" && addRepo) {
          const result = await addRepo(taskId, args);
          return reply(message.id, {
            content: [{ type: "text", text: result.text }],
            ...(result.ok ? {} : { isError: true }),
          });
        }
        if (message.params?.name === "plan") {
          const steps = readSteps(args.steps);
          plans.set(taskId, { steps, since: 0 });
          plan(taskId, steps);
          return reply(message.id, {
            content: [{ type: "text", text: "Pogon has your plan." }],
          });
        }
        const input =
          args.input && typeof args.input === "object"
            ? (args.input as Record<string, unknown>)
            : {};
        const toolName =
          typeof args.tool_name === "string" ? args.tool_name : "";
        const decision: Decision =
          toolName === questionToolName
            ? await question(taskId, input)
            : approveDecision(
                await approve({ taskId, toolName, input }),
                input,
              );
        return reply(message.id, {
          content: [{ type: "text", text: JSON.stringify(decision) }],
        });
      }
      default:
        return {
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32601, message: "Method not found" },
        };
    }
  };

  const grants = mcpGrants();

  const server = Bun.serve({
    hostname: mcpHost,
    port: 0,
    idleTimeout: 0,
    async fetch(request) {
      const gate = mcpGate(request, grants);
      if (gate instanceof Response) return gate;
      if (gate.route === "hook") {
        const input = (await request.json().catch(() => ({}))) as {
          tool_name?: unknown;
        };
        const output = hook(gate.taskId, input ?? {});
        return output ? Response.json(output) : new Response(null);
      }
      const body = (await request.json().catch(() => null)) as
        | JsonRpc
        | JsonRpc[]
        | null;
      if (!body) return new Response("Bad request", { status: 400 });
      const messages = Array.isArray(body) ? body : [body];
      const replies = [];
      for (const message of messages) {
        if (message.id === undefined || message.id === null) continue;
        replies.push(await handle(gate.taskId, message));
      }
      if (replies.length === 0) return new Response(null, { status: 202 });
      return Response.json(Array.isArray(body) ? replies : replies[0]);
    },
  });

  return {
    grant: (taskId: string): McpAccess => {
      const secret = grants.grant(taskId);
      return {
        ...mcpUrls(server.port ?? 0, taskId),
        secret,
        revoke: () => grants.revoke(taskId, secret),
      };
    },
    stop: () => server.stop(true),
  };
}

export const mcpHost = "127.0.0.1";

export function mcpUrls(port: number, taskId: string) {
  return {
    url: `http://${mcpHost}:${port}/mcp/${taskId}`,
    hookUrl: `http://${mcpHost}:${port}/hook/${taskId}`,
  };
}

export type McpAccess = {
  readonly url: string;
  readonly hookUrl: string;
  readonly secret: string;
  readonly revoke: () => void;
};

export function mcpSecretHeaders(secret: string) {
  return { Authorization: `Bearer ${secret}` };
}

function digest(text: string) {
  return createHash("sha256").update(text).digest();
}

export function mcpGrants() {
  const secrets = new Map<string, Set<string>>();
  return {
    grant: (taskId: string) => {
      const secret = randomBytes(32).toString("base64url");
      const held = secrets.get(taskId) ?? new Set<string>();
      held.add(secret);
      secrets.set(taskId, held);
      return secret;
    },
    revoke: (taskId: string, secret: string) => {
      const held = secrets.get(taskId);
      held?.delete(secret);
      if (held?.size === 0) secrets.delete(taskId);
    },
    allows: (taskId: string, secret: string) => {
      const given = digest(secret);
      let found = false;
      for (const held of secrets.get(taskId) ?? []) {
        if (timingSafeEqual(digest(held), given)) found = true;
      }
      return found;
    },
  };
}

export type McpGrants = ReturnType<typeof mcpGrants>;

export type McpRoute = {
  readonly route: "mcp" | "hook";
  readonly taskId: string;
};

export function mcpGate(
  request: Request,
  grants: Pick<McpGrants, "allows">,
): McpRoute | Response {
  if (request.headers.has("origin")) {
    return new Response("Forbidden", { status: 403 });
  }
  const match = /^\/(mcp|hook)\/([\w-]+)$/.exec(new URL(request.url).pathname);
  const route = match?.[1];
  const taskId = match?.[2];
  if ((route !== "mcp" && route !== "hook") || !taskId) {
    return new Response("Not found", { status: 404 });
  }
  if (request.method !== "POST") {
    return new Response("Method not allowed", { status: 405 });
  }
  const secret = /^Bearer (\S+)$/.exec(
    request.headers.get("authorization") ?? "",
  )?.[1];
  if (!secret || !grants.allows(taskId, secret)) {
    return new Response("Forbidden", { status: 403 });
  }
  return { route, taskId };
}
