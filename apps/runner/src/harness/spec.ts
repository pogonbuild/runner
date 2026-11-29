import type { RunTask } from "@pogon/protocol";
import type { WorkspaceServer } from "../claude-args";
import type { Worktree } from "../claude-stream";
import { readOnlyStep } from "../flow-steps";
import type { HarnessBrowser, HarnessEnv, HarnessSpec } from "./harness";

export type SpecContext = {
  readonly prompt: string;
  readonly command?: string;
  readonly cwd: string;
  readonly worktrees: ReadonlyArray<Worktree>;
  readonly addDirs: ReadonlyArray<string>;
  readonly attachments: ReadonlyArray<string>;
  readonly attachmentDir?: string;
  readonly place: HarnessSpec["place"];
  readonly mcpUrl: string;
  readonly mcpSecret: string;
  readonly hookUrl: string;
  readonly ownMcp: boolean;
  readonly mcpFile?: string;
  readonly workspace?: WorkspaceServer;
  readonly browser?: HarnessBrowser;
  readonly memory?: string;
  readonly foreignCode: boolean;
  readonly env: HarnessEnv;
};

export function runSpec(message: RunTask, context: SpecContext): HarnessSpec {
  return {
    taskId: message.taskId,
    prompt: context.prompt,
    ...(context.command ? { command: context.command } : {}),
    cwd: context.cwd,
    worktrees: context.worktrees,
    addDirs: context.addDirs,
    attachments: context.attachments,
    ...(context.attachmentDir ? { attachmentDir: context.attachmentDir } : {}),
    place: context.place,
    ...(message.resume ? { resume: message.resume } : {}),
    ...(message.resume && message.fork ? { fork: true } : {}),
    ...(message.step?.kind === "plan"
      ? { mode: "plan" as const }
      : message.mode
        ? { mode: message.mode }
        : {}),
    ...(readOnlyStep(message.step) ? { readOnly: true } : {}),
    ...(message.trust === "untrusted" ? { safer: true } : {}),
    ...(context.foreignCode ? { foreignCode: true } : {}),
    ...(message.model ? { model: message.model } : {}),
    ...(message.effort ? { effort: message.effort } : {}),
    ...(message.budget ? { budget: message.budget } : {}),
    ...(message.attribution ? { attribution: message.attribution } : {}),
    ...(context.memory ? { memory: context.memory } : {}),
    ...(message.merge ? { merges: true } : {}),
    ...(message.schedules ? { schedules: true } : {}),
    mcp: {
      url: context.mcpUrl,
      secret: context.mcpSecret,
      hookUrl: context.hookUrl,
      own: context.ownMcp,
      ...(context.mcpFile ? { files: [context.mcpFile] } : {}),
      ...(context.workspace ? { workspace: context.workspace } : {}),
    },
    ...(context.browser ? { browser: context.browser } : {}),
    env: context.env,
  };
}
