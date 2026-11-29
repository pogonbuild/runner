import { Schema } from "effect";

export const mcpFeature = "workspace-mcp";
export const mcpServerName = "pogon_workspace";
export const mcpPath = "/mcp";

const mcpTokenPattern = /^pgm_[\w-]{43}$/;

export function isMcpToken(value: string) {
  return mcpTokenPattern.test(value);
}

export const McpAccess = Schema.Struct({
  token: Schema.RedactedFromValue(
    Schema.String.check(Schema.isPattern(mcpTokenPattern)),
  ),
  expiresAt: Schema.Number,
});
export type McpAccess = typeof McpAccess.Type;

export const mcpReadTools = [
  "pogon_theme_read",
  "pogon_capabilities",
  "pogon_task_list",
  "pogon_task_read",
  "pogon_task_search",
  "pogon_task_status",
  "pogon_task_wait",
  "pogon_pull_request_list",
  "pogon_issue_list",
  "pogon_issue_read",
  "pogon_project_list",
  "pogon_project_read",
] as const;

export function mcpToolName(name: string) {
  return `mcp__${mcpServerName}__${name}`;
}

export function mcpUrl(server: string) {
  return new URL(mcpPath, server).toString();
}
