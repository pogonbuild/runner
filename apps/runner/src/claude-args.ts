import { join } from "node:path";
import {
  browserServer,
  type CommitAttribution,
  type ClaudeModel,
  type Effort,
  mcpReadTools,
  mcpServerName,
  mcpToolName,
  type PermissionMode,
  saferMode,
} from "@pogon/protocol";
import { addRepoToolName } from "./add-repo";
import type { McpStdioServer } from "./browser";
import { handoffToolName } from "./handoff";
import {
  approveToolName,
  mcpSecretHeaders,
  planToolName,
  pullRequestToolName,
} from "./mcp";
import { mergeToolName } from "./merge";
import { retargetToolName } from "./retarget";
import { showUiToolName } from "./show-ui";
import { waitingOnToolName } from "./waiting-on";
import { scheduleDisallowed, scheduleToolName } from "./schedule";
import { reportFindingsToolName } from "./flow-steps";

export const allowedTools = [
  planToolName,
  pullRequestToolName,
  handoffToolName,
  showUiToolName,
  addRepoToolName,
  retargetToolName,
  mergeToolName,
  waitingOnToolName,
  scheduleToolName,
  reportFindingsToolName,
  "Bash(git status:*)",
  "Bash(git diff:*)",
  "Bash(git log:*)",
  "Bash(git show:*)",
  "Bash(git add:*)",
  "Bash(git commit:*)",
  "Bash(ls:*)",
  "Bash(cat:*)",
  "Bash(head:*)",
  "Bash(tail:*)",
  "Bash(wc:*)",
  "Bash(rg:*)",
  "Bash(grep:*)",
  "Bash(find:*)",
  "Bash(npm ci)",
  "Bash(npm install:*)",
  "Bash(npm test:*)",
  "Bash(npm run:*)",
  "Bash(npx tsc:*)",
  "Bash(pnpm:*)",
  "Bash(yarn:*)",
  "Bash(bun:*)",
];

export const codeRunners = [
  "Bash(npm ci)",
  "Bash(npm install:*)",
  "Bash(npm test:*)",
  "Bash(npm run:*)",
  "Bash(npx tsc:*)",
  "Bash(pnpm:*)",
  "Bash(yarn:*)",
  "Bash(bun:*)",
];

const networkPrograms = [
  "curl",
  "wget",
  "nc",
  "ncat",
  "netcat",
  "socat",
  "telnet",
  "ssh",
  "scp",
  "sftp",
  "rsync",
  "ftp",
  "http",
  "https",
  "xh",
  "aria2c",
  "dig",
  "nslookup",
  "host",
  "ping",
  "gh",
  "open",
  "osascript",
  "git fetch",
  "git pull",
  "git clone",
  "git remote",
  "git ls-remote",
  "git submodule",
];

const codePrograms = [
  "node",
  "python",
  "python3",
  "deno",
  "bun",
  "bunx",
  "npx",
  "npm",
  "pnpm",
  "yarn",
  "ruby",
  "perl",
  "php",
  "uv",
  "uvx",
  "pip",
  "pip3",
  "docker",
  "sh",
  "bash",
  "zsh",
  "env",
  "eval",
  "source",
  "xargs",
];

export const secretFiles = [
  ".env",
  ".env.*",
  "*.env",
  ".envrc",
  "*.pem",
  "*.key",
  "*.p12",
  "*.pfx",
  "*.jks",
  "*.keystore",
  "id_rsa*",
  "id_dsa*",
  "id_ecdsa*",
  "id_ed25519*",
  ".ssh/**",
  ".aws/**",
  ".gnupg/**",
  ".netrc",
  ".npmrc",
  ".pypirc",
  ".git-credentials",
  ".docker/config.json",
  ".kube/config",
  "*credentials*",
  ".config/gh/**",
  ".config/pogon/**",
  "hosts.yml",
];

const secretCommands = [
  "* .env*",
  "*/.env*",
  "*id_rsa*",
  "*id_ecdsa*",
  "*id_ed25519*",
  "*.pem*",
  "*.ssh/*",
  "*.aws/*",
  "*.netrc*",
  "*.npmrc*",
  "*credentials*",
  "*/environ*",
  "*hosts.yml*",
  "*pogon/config.json*",
];

export const riskyFlags = [
  "find*-exec*",
  "find*-ok*",
  "find*-delete*",
  "find*-fprint*",
  "find*-fls*",
  "rg*--pre *",
  "rg*--pre=*",
  "rg*--pre-glob*",
  "rg*--search-zip*",
  "rg* -z*",
  "rg*--hostname-bin*",
  "git* -c *",
  "git*--config-env*",
  "git*--exec*",
  "git*--git-dir*",
  "git*--work-tree*",
  "git*--output*",
  "git*--ext-diff*",
  "git*--textconv*",
  "git*--upload-pack*",
];

export const artifactTools = ["Artifact"];

export const saferAsk = [
  "WebFetch",
  "WebSearch",
  ...artifactTools,
  ...[...networkPrograms, ...codePrograms].map((name) => `Bash(${name}:*)`),
  ...riskyFlags.map((pattern) => `Bash(${pattern})`),
  ...secretCommands.map((pattern) => `Bash(${pattern})`),
  ...secretFiles.map((pattern) => `Read(//**/${pattern})`),
];

export const disallowedTools = [
  "Bash(git push:*)",
  "Bash(git worktree add:*)",
  "EnterWorktree",
  "ExitWorktree",
];

export const mergeDisallowed = ["Bash(gh pr merge:*)"];

export const workflowToolName = "Workflow";

export const workspaceReadTools = mcpReadTools.map(mcpToolName);

export const skillTool = "Skill";

export function toolsFor(
  effort: Effort | undefined,
  workspace = false,
  safer = false,
  acceptEdits = false,
) {
  return [
    ...(safer
      ? allowedTools.filter((tool) => !codeRunners.includes(tool))
      : allowedTools),
    ...(workspace ? workspaceReadTools : []),
    ...(effort === "ultracode" ? [workflowToolName] : []),
    ...(acceptEdits && !safer ? [skillTool] : []),
  ];
}

export type WorkspaceServer = { readonly url: string; readonly token: string };

export const workspaceTimeoutMs = 120_000;

export function workspaceServer(server: WorkspaceServer) {
  return {
    type: "http",
    url: server.url,
    headers: { Authorization: `Bearer ${server.token}` },
    timeout: workspaceTimeoutMs,
  };
}

export function coAuthorTrailer(attribution: CommitAttribution | undefined) {
  const coAuthor = attribution?.coAuthor;
  return coAuthor ? `Co-authored-by: ${coAuthor.name} <${coAuthor.email}>` : "";
}

export type McpHook = { readonly url: string; readonly secret: string };

export function claudeSettings(
  attribution: CommitAttribution | undefined,
  memory?: string,
  hook?: McpHook,
  ultracode?: boolean,
  safer?: boolean,
) {
  return JSON.stringify({
    attribution: { commit: coAuthorTrailer(attribution), pr: "" },
    includeCoAuthoredBy: false,
    ...(memory ? { autoMemoryDirectory: memory } : {}),
    ...(ultracode ? { ultracode: true } : {}),
    ...(safer ? { permissions: { ask: saferAsk } } : {}),
    ...(hook
      ? {
          hooks: {
            PostToolUse: [
              {
                matcher: "*",
                hooks: [
                  {
                    type: "http",
                    url: hook.url,
                    headers: mcpSecretHeaders(hook.secret),
                    timeout: 5,
                  },
                ],
              },
            ],
          },
        }
      : {}),
  });
}

export function commitMessage(
  subject: string,
  attribution: CommitAttribution | undefined,
) {
  const trailer = coAuthorTrailer(attribution);
  return trailer ? `${subject}\n\n${trailer}` : subject;
}

export function authorEnv(
  attribution: CommitAttribution | undefined,
): Record<string, string> {
  const author = attribution?.author;
  return author
    ? {
        GIT_AUTHOR_NAME: author.name,
        GIT_AUTHOR_EMAIL: author.email,
        GIT_COMMITTER_NAME: author.name,
        GIT_COMMITTER_EMAIL: author.email,
      }
    : {};
}

const permissionModes = {
  ask: "default",
  edits: "acceptEdits",
  plan: "plan",
  auto: "acceptEdits",
} satisfies Record<PermissionMode, string>;

export type ClaudeRun = {
  readonly prompt: string;
  readonly command?: string;
  readonly sessionId: string;
  readonly resume?: string;
  readonly fork?: boolean;
  readonly mode?: PermissionMode;
  readonly mcpUrl: string;
  readonly mcpSecret: string;
  readonly hookUrl?: string;
  readonly ownMcp?: boolean;
  readonly mcpFiles?: ReadonlyArray<string>;
  readonly addDirs: ReadonlyArray<string>;
  readonly attachmentDir?: string;
  readonly attribution?: CommitAttribution;
  readonly effort?: Effort;
  readonly model?: ClaudeModel;
  readonly memory?: string;
  readonly browser?: McpStdioServer;
  readonly workspace?: WorkspaceServer;
  readonly merges?: boolean;
  readonly schedules?: boolean;
  readonly safer?: boolean;
  readonly foreignCode?: boolean;
  readonly readOnly?: boolean;
  readonly budget?: number;
};

export const readOnlyDisallowed = [
  "Edit",
  "MultiEdit",
  "Write",
  "NotebookEdit",
  "Bash(git commit:*)",
  "Bash(git add:*)",
];

export function foreignCheckout(
  trees: ReadonlyArray<{ readonly from: string }>,
) {
  return trees.some((tree) => tree.from.startsWith("pull/"));
}

function permissionOf(run: ClaudeRun) {
  return permissionModes[
    saferMode(run.mode ?? "edits", run.safer ? "untrusted" : "trusted")
  ];
}

export const pogonTimeoutMs = 86_400_000;

export function claudeMcpConfig(run: ClaudeRun) {
  return {
    mcpServers: {
      pogon: {
        type: "http",
        url: run.mcpUrl,
        headers: mcpSecretHeaders(run.mcpSecret),
        timeout: pogonTimeoutMs,
      },
      ...(run.browser ? { [browserServer]: run.browser } : {}),
      ...(run.workspace
        ? { [mcpServerName]: workspaceServer(run.workspace) }
        : {}),
    },
  };
}

export const claudeMcpFile = "mcp.json";
export const claudeSettingsFile = "settings.json";

export function claudeFiles(run: ClaudeRun) {
  return {
    [claudeMcpFile]: JSON.stringify(claudeMcpConfig(run)),
    [claudeSettingsFile]: claudeSettings(
      run.attribution,
      run.memory,
      run.hookUrl ? { url: run.hookUrl, secret: run.mcpSecret } : undefined,
      run.effort === "ultracode",
      run.safer === true,
    ),
  };
}

export function claudeArgs(run: ClaudeRun, filesDir: string) {
  const ultracode = run.effort === "ultracode";
  const safer = run.safer === true;
  const permission = permissionOf(run);
  return [
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    ...(run.resume && run.fork
      ? [
          "--resume",
          run.resume,
          "--fork-session",
          "--session-id",
          run.sessionId,
        ]
      : run.resume
        ? ["--resume", run.resume]
        : ["--session-id", run.sessionId]),
    "--permission-mode",
    permission,
    ...(run.effort ? ["--effort", ultracode ? "xhigh" : run.effort] : []),
    ...(run.model ? ["--model", run.model] : []),
    ...(run.budget && run.budget > 0
      ? ["--max-budget-usd", run.budget.toFixed(2)]
      : []),
    "--permission-prompt-tool",
    approveToolName,
    "--mcp-config",
    join(filesDir, claudeMcpFile),
    ...(safer ? [] : (run.mcpFiles ?? [])),
    ...(run.ownMcp && !safer ? [] : ["--strict-mcp-config"]),
    ...(safer && run.foreignCode ? ["--setting-sources", "user"] : []),
    "--settings",
    join(filesDir, claudeSettingsFile),
    "--disallowedTools",
    ...disallowedTools,
    ...(run.merges ? mergeDisallowed : []),
    ...(run.schedules ? scheduleDisallowed : []),
    ...(run.readOnly ? readOnlyDisallowed : []),
    "--allowedTools",
    ...toolsFor(
      run.effort,
      Boolean(run.workspace),
      safer,
      permission === "acceptEdits",
    ),
    ...[
      ...run.addDirs,
      ...(run.attachmentDir && !run.addDirs.includes(run.attachmentDir)
        ? [run.attachmentDir]
        : []),
    ].flatMap((dir) => ["--add-dir", dir]),
  ];
}

export function githubEnv(
  configDir: string | undefined,
): Record<string, string | undefined> {
  return configDir
    ? { GH_CONFIG_DIR: configDir, GH_TOKEN: undefined, GITHUB_TOKEN: undefined }
    : {};
}

export function gitConfigEnv(
  base: Readonly<Record<string, string | undefined>>,
  entries: ReadonlyArray<readonly [string, string]>,
): Record<string, string> {
  const count = Number(base.GIT_CONFIG_COUNT ?? 0);
  const at = Number.isInteger(count) && count >= 0 ? count : 0;
  return Object.fromEntries([
    ["GIT_CONFIG_COUNT", String(at + entries.length)],
    ...entries.flatMap(([key, value], index) => [
      [`GIT_CONFIG_KEY_${at + index}`, key],
      [`GIT_CONFIG_VALUE_${at + index}`, value],
    ]),
  ]);
}

export type GitGuard = {
  readonly safer?: boolean;
  readonly foreignCode?: boolean;
};

export function gitGuards(
  base: Readonly<Record<string, string | undefined>>,
  guard: GitGuard,
): Record<string, string> {
  const entries: Array<readonly [string, string]> = [
    ...(guard.safer || guard.foreignCode
      ? [["safe.bareRepository", "explicit"] as const]
      : []),
    ...(guard.foreignCode ? [["core.hooksPath", "/dev/null"] as const] : []),
  ];
  return entries.length > 0 ? gitConfigEnv(base, entries) : {};
}

export function claudeEnv(
  base: Readonly<Record<string, string | undefined>>,
  attribution: CommitAttribution | undefined,
  githubConfig?: string,
  variables: Readonly<Record<string, string>> = {},
  guard: GitGuard = {},
): Record<string, string | undefined> {
  const merged = { ...base, ...variables };
  return {
    ...merged,
    ...gitGuards(merged, guard),
    ...authorEnv(attribution),
    ...githubEnv(githubConfig),
    ANTHROPIC_API_KEY: undefined,
    CLAUDE_CODE_ARTIFACT: merged.CLAUDE_CODE_ARTIFACT ?? "1",
    CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: "0",
    CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: "0",
  };
}
