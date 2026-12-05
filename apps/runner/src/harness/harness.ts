import type {
  AskedQuestion,
  BackgroundWork,
  CommitAttribution,
  Effort,
  Harness as HarnessId,
  HarnessCapabilities,
  HarnessInfo,
  PermissionMode,
  PlanStep,
  QuestionAnswer,
  TokenUsage,
  ToolLine,
  ToolResult,
} from "@pogon/protocol";
import type { Effect, FileSystem, Path, Scope } from "effect";
import type { ChildProcessSpawner } from "effect/process";
import type { BrowserState, McpStdioServer, ScreenshotData } from "../browser";
import type { CommandList } from "../commands";
import type { WorkspaceServer } from "../claude-args";
import type { Worktree } from "../claude-stream";
import type { TaskError } from "../git";
import type { ApproveAnswer } from "../mcp";

export type HarnessServices =
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | Path.Path;

export type HarnessMcp = {
  readonly url: string;
  readonly secret: string;
  readonly hookUrl?: string;
  readonly own: boolean;
  readonly files?: ReadonlyArray<string>;
  readonly workspace?: WorkspaceServer;
};

export type HarnessEnv = {
  readonly base: Readonly<Record<string, string | undefined>>;
  readonly variables?: Readonly<Record<string, string>>;
  readonly githubConfig?: string;
};

export type HarnessBrowser = {
  readonly server: McpStdioServer;
  readonly pages: BrowserState;
};

export type HarnessSpec = {
  readonly taskId: string;
  readonly prompt: string;
  readonly command?: string;
  readonly cwd: string;
  readonly worktrees: ReadonlyArray<Worktree>;
  readonly addDirs: ReadonlyArray<string>;
  readonly attachments: ReadonlyArray<string>;
  readonly attachmentDir?: string;
  readonly place: "local" | "machine";
  readonly resume?: string;
  readonly fork?: boolean;
  readonly mode?: PermissionMode;
  readonly readOnly?: boolean;
  readonly safer?: boolean;
  readonly foreignCode?: boolean;
  readonly model?: string;
  readonly effort?: Effort;
  readonly budget?: number;
  readonly attribution?: CommitAttribution;
  readonly memory?: string;
  readonly merges?: boolean;
  readonly schedules?: boolean;
  readonly mcp: HarnessMcp;
  readonly browser?: HarnessBrowser;
  readonly env: HarnessEnv;
};

export type HarnessEvent =
  | { readonly kind: "session"; readonly id: string }
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "thought"; readonly text: string }
  | { readonly kind: "plan"; readonly steps: ReadonlyArray<PlanStep> }
  | { readonly kind: "tool"; readonly line: ToolLine; readonly edits: boolean }
  | {
      readonly kind: "toolResult";
      readonly result: ToolResult;
      readonly screenshot?: ScreenshotData;
    }
  | {
      readonly kind: "background";
      readonly work: ReadonlyArray<BackgroundWork>;
    }
  | { readonly kind: "idle"; readonly idle: boolean }
  | {
      readonly kind: "steer";
      readonly id: string;
      readonly state: "read" | "dropped";
    }
  | {
      readonly kind: "handoff";
      readonly servers: ReadonlyArray<{
        readonly port: number;
        readonly command: string;
        readonly cwd: string | null;
      }>;
    };

export type HarnessAsk = {
  readonly tool: string;
  readonly detail: string;
  readonly description?: string | null;
};

export type HarnessHandle = {
  readonly send?: (text: string) => Effect.Effect<boolean>;
  readonly steer?: (id: string, text: string) => Effect.Effect<boolean>;
  readonly interrupt?: Effect.Effect<void>;
  readonly moveToBackground?: (
    toolUseId: string | undefined,
  ) => Effect.Effect<{ readonly moved: boolean; readonly error?: string }>;
  readonly stopBackgroundWork?: (workId: string) => Effect.Effect<void>;
};

export type HarnessSink = {
  readonly emit: (event: HarnessEvent) => Effect.Effect<void>;
  readonly started: (
    handle: HarnessHandle,
  ) => Effect.Effect<void, never, Scope.Scope>;
  readonly ask: (ask: HarnessAsk) => Effect.Effect<ApproveAnswer>;
  readonly question: (
    questions: ReadonlyArray<AskedQuestion>,
  ) => Effect.Effect<ReadonlyArray<QuestionAnswer> | null>;
};

export type HarnessOutcome = {
  readonly ok: boolean;
  readonly summary: string;
  readonly missingSession?: boolean;
  readonly signedOut?: boolean;
  readonly limitResetsAt?: number;
  readonly usage?: TokenUsage;
  readonly cost?: number;
  readonly overBudget?: boolean;
};

export type Harness = {
  readonly id: HarnessId;
  readonly capabilities: HarnessCapabilities;
  readonly probe: () => Effect.Effect<
    HarnessInfo | null,
    never,
    HarnessServices
  >;
  readonly commands?: () => Effect.Effect<
    CommandList | null,
    never,
    HarnessServices
  >;
  readonly run: (
    spec: HarnessSpec,
    sink: HarnessSink,
  ) => Effect.Effect<HarnessOutcome, TaskError, HarnessServices>;
};
