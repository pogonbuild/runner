import { Schema } from "effect";
import {
  ClaudeSessionRead,
  ClaudeSessionsListed,
  ListClaudeSessions,
  ReadClaudeSession,
  SessionDir,
  WorktreePath,
} from "./claude";
import { ClaudeUsageRead, GetClaudeUsage } from "./claude-usage";
import { RunnerCommands } from "./commands";
import { ConfigureHarness, HarnessReply, UpdateHarness } from "./providers";
import { McpAccess } from "./mcp";
import { Appearance, ThemeChanged } from "./theme";
import {
  HandoffOutcome,
  OtherTask,
  TaskHandoff,
  TaskHandoffProposed,
} from "./handoff";
import {
  BrowserControl,
  TaskBrowserPicked,
  TaskBrowserView,
  WatchBrowser,
} from "./browser-view";
import { OpenForward } from "./forward";
import {
  StartPreview,
  StopPreview,
  TaskPreview,
  TaskPreviewChanged,
  TaskPreviewState,
} from "./preview";
import { TaskNote, TaskNoteAdded } from "./notes";
import { ProfileSync } from "./profile";
import { AnswerQuestion, TaskQuestion, TaskQuestionAsked } from "./question";
import {
  RunShell,
  ShellEntry,
  ShellResult,
  StopShell,
  TaskShellChanged,
  TaskShellFinished,
  TaskShellOutput,
} from "./shell";
import {
  CloseTerminal,
  OpenTerminal,
  ResizeTerminal,
  TerminalExited,
  TerminalInput,
  TerminalOutput,
} from "./terminal";
import {
  AgentRun,
  Screenshot,
  ToolLine,
  ToolResult,
  TranscriptChange,
  TranscriptItem,
} from "./transcript";
import { UiCard } from "./ui";
import {
  BranchesListed,
  FolderLinked,
  FoldersListed,
  GitInitialized,
  InitGit,
  LinkFolder,
  ListBranches,
  ListFolders,
} from "./local-project";
import { FileRead, FilesListed, ListFiles, ReadFile } from "./repo-files";
import { TaskWaitingOn } from "./waiting";
import { ScheduleReply, ScheduleRequest } from "./schedule";
import { SecurityAlert } from "./security";
import { Effort } from "./models";
import { Harness, HarnessInfo } from "./harness";
import { StepCall, StepReport, TaskFindings } from "./flow";
import {
  BackgroundWork,
  MovedToBackground,
  MoveToBackground,
  StopBackgroundWork,
} from "./background";

export * from "./attachments";
export * from "./background";
export * from "./browser-view";
export * from "./claude";
export * from "./cli";
export * from "./claude-usage";
export * from "./commands";
export * from "./handoff";
export * from "./mcp";
export * from "./network";
export * from "./notes";
export * from "./preview";
export * from "./profile";
export * from "./providers";
export * from "./resume-prompt";
export * from "./question";
export * from "./shell";
export * from "./terminal";
export * from "./theme";
export * from "./transcript";
export * from "./ui";
export * from "./waiting";
export * from "./task-status";
export * from "./task-view";
export * from "./schedule";
export * from "./security";
export * from "./local-project";
export * from "./project-icon";
export * from "./repo-files";
export * from "./models";
export * from "./harness";
export * from "./flow";
export * from "./flow-trigger";
export * from "./forward";
export * from "./workspace-paths";
export * from "./attachment-name";
export * from "./problem-report";
export * from "./pull-proof";
export * from "./sign-in";

export const protocolVersion = 13;
export const minimumProtocol = 12;
export const publishBranchProtocol = 13;

export function supportedProtocol(version: number) {
  return (
    Number.isInteger(version) &&
    version >= minimumProtocol &&
    version <= protocolVersion
  );
}

export const closeCodes = {
  replaced: 4000,
  revoked: 4001,
  outdated: 4002,
  heartbeat: 4003,
} as const;

export const RunnerHello = Schema.TaggedStruct("RunnerHello", {
  protocol: Schema.Number,
  runnerVersion: Schema.String,
  hostname: Schema.String,
  os: Schema.String,
  arch: Schema.String,
  claudeVersion: Schema.optional(Schema.String),
  harnesses: Schema.optional(Schema.Array(HarnessInfo)),
  slots: Schema.Int,
  repos: Schema.Array(Schema.String),
  running: Schema.optional(Schema.Array(Schema.String)),
  finishing: Schema.optional(Schema.Array(Schema.String)),
  features: Schema.optional(Schema.Array(Schema.String)),
  previews: Schema.optional(Schema.Array(TaskPreviewState)),
});
export type RunnerHello = typeof RunnerHello.Type;

export const PlanStep = Schema.Struct({
  title: Schema.String,
  status: Schema.Literals(["pending", "active", "done"]),
});
export type PlanStep = typeof PlanStep.Type;

export const EditedFile = Schema.Struct({
  path: Schema.String,
  repo: Schema.optional(Schema.String),
  added: Schema.Int,
  removed: Schema.Int,
});
export type EditedFile = typeof EditedFile.Type;

export const TaskMessage = Schema.Struct({
  text: Schema.String,
  by: Schema.optional(Schema.String),
  at: Schema.Number,
  now: Schema.optional(Schema.Boolean),
  ids: Schema.optional(Schema.Array(Schema.String)),
});
export type TaskMessage = typeof TaskMessage.Type;

export const PullRequestRef = Schema.Struct({
  number: Schema.Int,
  url: Schema.String,
  draft: Schema.Boolean,
  state: Schema.Literals(["open", "closed", "merged"]),
});
export type PullRequestRef = typeof PullRequestRef.Type;

export const RunPull = Schema.Struct({
  repo: Schema.String,
  head: Schema.String,
  base: Schema.String,
  pr: PullRequestRef,
});
export type RunPull = typeof RunPull.Type;

export const RepoChange = Schema.Struct({
  repo: Schema.String,
  branch: Schema.String,
  files: Schema.Int,
  added: Schema.Int,
  removed: Schema.Int,
  commit: Schema.optional(Schema.String),
  base: Schema.optional(Schema.String),
  from: Schema.optional(Schema.String),
  pushed: Schema.optional(Schema.Boolean),
  pushError: Schema.optional(Schema.String),
  pushOutput: Schema.optional(Schema.String),
  via: Schema.optional(Schema.String),
  pr: Schema.optional(PullRequestRef),
  prError: Schema.optional(Schema.String),
  replaces: Schema.optional(Schema.String),
});
export type RepoChange = typeof RepoChange.Type;

export function changeBranch(change: { readonly branch: string }) {
  return change.branch && change.branch !== "HEAD" ? change.branch : null;
}

export type RunPullRequest = {
  readonly repo: string;
  readonly pr: PullRequestRef;
  readonly head?: string;
  readonly base?: string;
};

const pullKey = (repo: string, number: number) =>
  `${repo.toLowerCase()}#${number}`;

export function runPullRequests(
  run:
    | {
        readonly changes: ReadonlyArray<RepoChange>;
        readonly pulls?: ReadonlyArray<RunPull> | undefined;
      }
    | null
    | undefined,
): RunPullRequest[] {
  const seen = new Set<string>();
  const found: RunPullRequest[] = [];
  for (const change of run?.changes ?? []) {
    if (!change.pr) continue;
    const key = pullKey(change.repo, change.pr.number);
    if (seen.has(key)) continue;
    seen.add(key);
    const head = changeBranch(change);
    found.push({
      repo: change.repo,
      pr: change.pr,
      ...(head ? { head } : {}),
      ...(change.base ? { base: change.base } : {}),
    });
  }
  for (const pull of run?.pulls ?? []) {
    const key = pullKey(pull.repo, pull.pr.number);
    if (seen.has(key)) continue;
    seen.add(key);
    found.push(pull);
  }
  return found;
}

export function withRunPull(
  pulls: ReadonlyArray<RunPull> | undefined,
  pull: RunPull,
): RunPull[] {
  const key = pullKey(pull.repo, pull.pr.number);
  const rest = (pulls ?? []).filter(
    (entry) => pullKey(entry.repo, entry.pr.number) !== key,
  );
  return [...rest, pull];
}

export const TaskAsk = Schema.Struct({
  id: Schema.String,
  tool: Schema.String,
  detail: Schema.String,
  description: Schema.optional(Schema.String),
  rule: Schema.optional(Schema.String),
  wide: Schema.optional(Schema.Boolean),
});
export type TaskAsk = typeof TaskAsk.Type;

const branchNamePattern =
  /^(?![-./])(?!.*(?:\.\.|\/\/|\/\.|\.lock\/))(?!.*(?:\.lock|[./])$)[\w./-]{1,200}$/;

export function isBranchName(value: string) {
  return branchNamePattern.test(value);
}

const BranchName = Schema.String.check(Schema.isPattern(branchNamePattern));

export const RepoStart = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("branch"), ref: BranchName }),
  Schema.Struct({
    kind: Schema.Literal("pull"),
    pull: Schema.Int,
    into: BranchName,
  }),
  Schema.Struct({
    kind: Schema.Literal("on"),
    stage: BranchName,
    pull: Schema.optional(Schema.Int),
  }),
]);
export type RepoStart = typeof RepoStart.Type;

export const RepoTarget = Schema.Struct({
  repo: Schema.String,
  branch: Schema.optional(BranchName),
  start: Schema.optional(RepoStart),
  publish: Schema.optional(BranchName),
});
export type RepoTarget = typeof RepoTarget.Type;

export function targetsFor(
  targets: ReadonlyArray<RepoTarget>,
  protocol: number,
): ReadonlyArray<RepoTarget> {
  if (protocol >= publishBranchProtocol) return targets;
  if (targets.every((target) => target.branch || !target.publish)) {
    return targets;
  }
  return targets.map((target) =>
    target.branch || !target.publish
      ? target
      : { ...target, branch: target.publish },
  );
}

export function syncBranch(stage: string, commit: string) {
  return `${stage}-sync-${commit.slice(0, 12)}`;
}

export function suffixedBranch(name: string, taskId: string) {
  const suffix = taskId
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 6);
  return suffix ? `${name}-${suffix}` : name;
}

const githubTokenPattern = /^[\w.-]{1,1024}$/;

export function isGitHubToken(value: string) {
  return githubTokenPattern.test(value);
}

export const GitHubWrite = Schema.Literals(["pull_requests", "issues"]);
export type GitHubWrite = typeof GitHubWrite.Type;

export const GitHubAccess = Schema.Struct({
  token: Schema.RedactedFromValue(
    Schema.String.check(Schema.isPattern(githubTokenPattern)),
  ),
  expiresAt: Schema.Number,
  writes: Schema.optional(Schema.Array(GitHubWrite)),
});
export type GitHubAccess = typeof GitHubAccess.Type;

export const PermissionMode = Schema.Literals([
  "ask",
  "edits",
  "plan",
  "review",
  "auto",
]);
export type PermissionMode = typeof PermissionMode.Type;

export const TaskTrust = Schema.Literals(["trusted", "untrusted"]);
export type TaskTrust = typeof TaskTrust.Type;

export const saferModeFeature = "safer-mode";
export const autoReviewFeature = "auto-review";

export function saferMode(
  mode: PermissionMode,
  trust: TaskTrust | null | undefined,
): PermissionMode {
  return trust === "untrusted" && (mode === "auto" || mode === "review")
    ? "edits"
    : mode;
}

export const GitIdentity = Schema.Struct({
  name: Schema.String.check(Schema.isPattern(/^[^<>\p{Cc}]{1,256}$/u)),
  email: Schema.String.check(
    Schema.isPattern(/^[^<>@\s\p{Cc}]{1,200}@[^<>@\s\p{Cc}]{1,200}$/u),
  ),
});
export type GitIdentity = typeof GitIdentity.Type;

export const CommitAttribution = Schema.Struct({
  author: Schema.optional(GitIdentity),
  coAuthor: Schema.optional(GitIdentity),
});
export type CommitAttribution = typeof CommitAttribution.Type;

export const RunTask = Schema.TaggedStruct("RunTask", {
  taskId: Schema.String,
  runId: Schema.optional(Schema.String),
  identifier: Schema.String,
  title: Schema.String,
  brief: Schema.String,
  repos: Schema.Array(RepoTarget),
  followUp: Schema.optional(Schema.String),
  resume: Schema.optional(Schema.String),
  fork: Schema.optional(Schema.Boolean),
  dir: Schema.optional(SessionDir),
  worktree: Schema.optional(WorktreePath),
  mode: Schema.optional(PermissionMode),
  trust: Schema.optional(TaskTrust),
  env: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  attribution: Schema.optional(CommitAttribution),
  github: Schema.optional(GitHubAccess),
  shell: Schema.optional(Schema.Array(ShellResult)),
  effort: Schema.optional(Effort),
  harness: Schema.optional(Harness),
  model: Schema.optional(Schema.String),
  checkout: Schema.optional(Schema.Boolean),
  otherTasks: Schema.optional(Schema.Array(OtherTask)),
  mcp: Schema.optional(McpAccess),
  addRepo: Schema.optional(Schema.Boolean),
  pullRequest: Schema.optional(Schema.Boolean),
  openPull: Schema.optional(Schema.Boolean),
  retarget: Schema.optional(Schema.Boolean),
  merge: Schema.optional(Schema.Boolean),
  waitingOn: Schema.optional(Schema.Boolean),
  waiting: Schema.optional(Schema.String),
  schedules: Schema.optional(Schema.Boolean),
  step: Schema.optional(StepCall),
  budget: Schema.optional(Schema.Number),
});
export type RunTask = typeof RunTask.Type;

export const GitHubToken = Schema.TaggedStruct("GitHubToken", {
  taskId: Schema.String,
  github: GitHubAccess,
});
export type GitHubToken = typeof GitHubToken.Type;

export const GitHubTokenRequest = Schema.TaggedStruct("GitHubTokenRequest", {
  taskId: Schema.String,
});
export type GitHubTokenRequest = typeof GitHubTokenRequest.Type;

export const PublishTask = Schema.TaggedStruct("PublishTask", {
  taskId: Schema.String,
  repos: Schema.Array(RepoTarget),
  checkout: Schema.optional(Schema.Boolean),
  dir: Schema.optional(SessionDir),
  worktree: Schema.optional(WorktreePath),
});
export type PublishTask = typeof PublishTask.Type;

export const pullRequestFeature = "pull-request";

export const openPullFeature = "open-pull-request";

export const retargetFeature = "retarget";

export const mergeFeature = "merge-pull-request";

export const MergeMethod = Schema.Literals(["merge", "squash", "rebase"]);
export type MergeMethod = typeof MergeMethod.Type;

export const MergeChecks = Schema.Literals([
  "passing",
  "failing",
  "pending",
  "none",
  "unknown",
]);
export type MergeChecks = typeof MergeChecks.Type;

export const MergeAsk = Schema.Struct({
  id: Schema.String,
  repo: Schema.String,
  number: Schema.Int,
  title: Schema.String,
  url: Schema.String,
  base: Schema.String,
  head: Schema.String,
  sha: Schema.String,
  draft: Schema.Boolean,
  method: MergeMethod,
  methods: Schema.Array(MergeMethod),
  mergeable: Schema.NullOr(Schema.Boolean),
  blocked: Schema.optional(Schema.String),
  behind: Schema.optional(Schema.Boolean),
  updateProblem: Schema.optional(Schema.String),
  checks: MergeChecks,
  failing: Schema.optional(Schema.Int),
  auto: Schema.Boolean,
  at: Schema.Number,
});
export type MergeAsk = typeof MergeAsk.Type;

export const MergePullRequest = Schema.TaggedStruct("MergePullRequest", {
  taskId: Schema.String,
  requestId: Schema.String,
  repo: Schema.String,
  number: Schema.Int.check(Schema.isGreaterThan(0)),
  method: Schema.optional(MergeMethod),
});
export type MergePullRequest = typeof MergePullRequest.Type;

export const MergeOutcome = Schema.Literals([
  "merged",
  "auto",
  "cancelled",
  "refused",
]);
export type MergeOutcome = typeof MergeOutcome.Type;

export const MergePullRequestReply = Schema.TaggedStruct(
  "MergePullRequestReply",
  {
    taskId: Schema.String,
    requestId: Schema.String,
    outcome: MergeOutcome,
    repo: Schema.optional(Schema.String),
    number: Schema.optional(Schema.Int),
    base: Schema.optional(Schema.String),
    url: Schema.optional(Schema.String),
    sha: Schema.optional(Schema.String),
    error: Schema.optional(Schema.String),
    updated: Schema.optional(Schema.Boolean),
    conflicts: Schema.optional(Schema.Boolean),
  },
);
export type MergePullRequestReply = typeof MergePullRequestReply.Type;

export const MergeAction = Schema.Literals(["merge", "auto", "cancel"]);
export type MergeAction = typeof MergeAction.Type;

export const MergeAnswer = Schema.Struct({
  askId: Schema.String,
  action: MergeAction,
});
export type MergeAnswer = typeof MergeAnswer.Type;

export const MergeRequest = Schema.Struct({
  repo: Schema.String,
  number: Schema.Int.check(Schema.isGreaterThan(0)),
  sha: Schema.optional(Schema.String),
  method: Schema.optional(MergeMethod),
  auto: Schema.optional(Schema.Boolean),
});
export type MergeRequest = typeof MergeRequest.Type;

export const UpdateBranchRequest = Schema.Struct({
  repo: Schema.String,
  number: Schema.Int.check(Schema.isGreaterThan(0)),
});
export type UpdateBranchRequest = typeof UpdateBranchRequest.Type;

export const maxPullRequestSummary = 20_000;

export const maxPullRequestTitle = 256;

export const PullRequestRequest = Schema.TaggedStruct("PullRequestRequest", {
  taskId: Schema.String,
  requestId: Schema.String,
  ready: Schema.Boolean,
  summary: Schema.optional(
    Schema.String.check(Schema.isMaxLength(maxPullRequestSummary)),
  ),
  changes: Schema.Array(RepoChange),
  base: Schema.optional(BranchName),
});
export type PullRequestRequest = typeof PullRequestRequest.Type;

export const PullRequestReply = Schema.TaggedStruct("PullRequestReply", {
  taskId: Schema.String,
  requestId: Schema.String,
  changes: Schema.optional(Schema.Array(RepoChange)),
  error: Schema.optional(Schema.String),
});
export type PullRequestReply = typeof PullRequestReply.Type;

export const OpenPullRequest = Schema.TaggedStruct("OpenPullRequest", {
  taskId: Schema.String,
  requestId: Schema.String,
  repo: Schema.String,
  head: BranchName,
  at: Schema.optional(BranchName),
  base: Schema.optional(BranchName),
  title: Schema.optional(
    Schema.String.check(Schema.isMaxLength(maxPullRequestTitle)),
  ),
  summary: Schema.optional(
    Schema.String.check(Schema.isMaxLength(maxPullRequestSummary)),
  ),
  ready: Schema.Boolean,
});
export type OpenPullRequest = typeof OpenPullRequest.Type;

export const OpenedPull = Schema.Struct({
  repo: Schema.String,
  head: Schema.String,
  base: Schema.String,
  pr: PullRequestRef,
  created: Schema.optional(Schema.Boolean),
  sha: Schema.optional(Schema.String),
  reused: Schema.optional(Schema.Boolean),
  published: Schema.optional(Schema.Boolean),
  moved: Schema.optional(Schema.Boolean),
});
export type OpenedPull = typeof OpenedPull.Type;

export const PushedBranch = Schema.Struct({
  repo: Schema.String,
  branch: Schema.String,
  sha: Schema.String,
});
export type PushedBranch = typeof PushedBranch.Type;

export const OpenPullRequestReply = Schema.TaggedStruct(
  "OpenPullRequestReply",
  {
    taskId: Schema.String,
    requestId: Schema.String,
    pull: Schema.optional(OpenedPull),
    pushed: Schema.optional(PushedBranch),
    error: Schema.optional(Schema.String),
  },
);
export type OpenPullRequestReply = typeof OpenPullRequestReply.Type;

export const publishCommitFeature = "publish-commit";

export const publishAnyFeature = "publish-any";

export const publishBranchPrefix = "pogon/";

const commitShaPattern = /^[0-9a-f]{7,40}$/i;

export function isCommitSha(value: string) {
  return commitShaPattern.test(value);
}

export function isPublishBranch(value: string) {
  return value.startsWith(publishBranchPrefix) && isBranchName(value);
}

export const PublishCommit = Schema.TaggedStruct("PublishCommit", {
  taskId: Schema.String,
  requestId: Schema.String,
  repo: Schema.String,
  sha: Schema.String.check(Schema.isPattern(commitShaPattern)),
  branch: BranchName,
});
export type PublishCommit = typeof PublishCommit.Type;

export const CommitPublished = Schema.TaggedStruct("CommitPublished", {
  taskId: Schema.String,
  requestId: Schema.String,
  branch: Schema.String,
  sha: Schema.optional(Schema.String),
  pushed: Schema.optional(Schema.Boolean),
  error: Schema.optional(Schema.String),
});
export type CommitPublished = typeof CommitPublished.Type;

export const addRepoFeature = "add-repo";

export const AddRepoStage = Schema.Literals(["check", "add"]);
export type AddRepoStage = typeof AddRepoStage.Type;

export const AddRepoRequest = Schema.TaggedStruct("AddRepoRequest", {
  taskId: Schema.String,
  requestId: Schema.String,
  repo: Schema.String,
  stage: AddRepoStage,
});
export type AddRepoRequest = typeof AddRepoRequest.Type;

export const AddRepoReply = Schema.TaggedStruct("AddRepoReply", {
  taskId: Schema.String,
  requestId: Schema.String,
  stage: AddRepoStage,
  target: Schema.optional(RepoTarget),
  error: Schema.optional(Schema.String),
});
export type AddRepoReply = typeof AddRepoReply.Type;

export const CloneRepos = Schema.TaggedStruct("CloneRepos", {
  repos: Schema.Array(Schema.String),
});
export type CloneRepos = typeof CloneRepos.Type;

export const StopTask = Schema.TaggedStruct("StopTask", {
  taskId: Schema.String,
});
export type StopTask = typeof StopTask.Type;

export const steerFeature = "steer";

export const SteerTask = Schema.TaggedStruct("SteerTask", {
  taskId: Schema.String,
  runId: Schema.optional(Schema.String),
  id: Schema.String,
  text: Schema.String,
});
export type SteerTask = typeof SteerTask.Type;

export const SteerState = Schema.Literals(["sent", "read", "dropped"]);
export type SteerState = typeof SteerState.Type;

export const TaskSteer = Schema.TaggedStruct("TaskSteer", {
  taskId: Schema.String,
  id: Schema.String,
  state: SteerState,
});
export type TaskSteer = typeof TaskSteer.Type;

export const AskScope = Schema.Literals(["once", "task"]);
export type AskScope = typeof AskScope.Type;

export const AnswerAsk = Schema.TaggedStruct("AnswerAsk", {
  taskId: Schema.String,
  askId: Schema.String,
  allow: Schema.Boolean,
  message: Schema.optional(Schema.String),
});
export type AnswerAsk = typeof AnswerAsk.Type;

export const TaskProgress = Schema.TaggedStruct("TaskProgress", {
  taskId: Schema.String,
  phase: Schema.optional(Schema.Literals(["preparing", "running"])),
  plan: Schema.optional(Schema.Array(PlanStep)),
  tool: Schema.optional(ToolLine),
  toolResult: Schema.optional(ToolResult),
  text: Schema.optional(Schema.String),
  thought: Schema.optional(Schema.String),
  ui: Schema.optional(UiCard),
  screenshot: Schema.optional(Screenshot),
  changes: Schema.optional(Schema.Array(RepoChange)),
  sessionId: Schema.optional(Schema.String),
  background: Schema.optional(Schema.Array(BackgroundWork)),
  idle: Schema.optional(Schema.Boolean),
});
export type TaskProgress = typeof TaskProgress.Type;

export const TaskAsked = Schema.TaggedStruct("TaskAsked", {
  taskId: Schema.String,
  ask: TaskAsk,
});

export const TaskDiff = Schema.TaggedStruct("TaskDiff", {
  taskId: Schema.String,
  repo: Schema.String,
  patch: Schema.String,
  truncated: Schema.Boolean,
});
export type TaskDiff = typeof TaskDiff.Type;

export const PushResult = Schema.Struct({
  repo: Schema.String,
  pushed: Schema.Boolean,
  error: Schema.optional(Schema.String),
  output: Schema.optional(Schema.String),
  commit: Schema.optional(Schema.String),
  branch: Schema.optional(Schema.String),
  via: Schema.optional(Schema.String),
  base: Schema.optional(Schema.String),
});
export type PushResult = typeof PushResult.Type;

export const TaskPublished = Schema.TaggedStruct("TaskPublished", {
  taskId: Schema.String,
  results: Schema.Array(PushResult),
});
export type TaskPublished = typeof TaskPublished.Type;

export const TokenUsage = Schema.Struct({
  input: Schema.Int,
  output: Schema.Int,
  cacheRead: Schema.Int,
  cacheWrite: Schema.Int,
});
export type TokenUsage = typeof TokenUsage.Type;

export const TaskFinished = Schema.TaggedStruct("TaskFinished", {
  taskId: Schema.String,
  runId: Schema.optional(Schema.String),
  outcome: Schema.Literals(["done", "failed", "stopped"]),
  summary: Schema.String,
  changes: Schema.Array(RepoChange),
  signedOut: Schema.optional(Schema.Boolean),
  limitResetsAt: Schema.optional(Schema.Number),
  ready: Schema.optional(Schema.Boolean),
  pullDescription: Schema.optional(
    Schema.String.check(Schema.isMaxLength(maxPullRequestSummary)),
  ),
  usage: Schema.optional(TokenUsage),
  edits: Schema.optional(Schema.Array(EditedFile)),
  cost: Schema.optional(Schema.Number),
  overBudget: Schema.optional(Schema.Number),
});
export type TaskFinished = typeof TaskFinished.Type;

export const RunnerLoad = Schema.Struct({
  cpu: Schema.Number,
  memoryUsed: Schema.Number,
  memoryTotal: Schema.Number,
});
export type RunnerLoad = typeof RunnerLoad.Type;

export const Ping = Schema.TaggedStruct("Ping", {
  at: Schema.Number,
  load: Schema.optional(RunnerLoad),
});

export const Welcome = Schema.TaggedStruct("Welcome", {
  workspaceId: Schema.String,
  runnerId: Schema.String,
  features: Schema.optional(Schema.Array(Schema.String)),
});

export const Pong = Schema.TaggedStruct("Pong", { at: Schema.Number });

export const RunnerMessage = Schema.Union([
  RunnerHello,
  Ping,
  TaskProgress,
  TaskAsked,
  TaskQuestionAsked,
  TaskDiff,
  TaskFinished,
  TaskPublished,
  GitHubTokenRequest,
  TaskShellOutput,
  TaskShellFinished,
  ClaudeSessionsListed,
  ClaudeSessionRead,
  ClaudeUsageRead,
  HarnessReply,
  TaskHandoffProposed,
  TaskPreview,
  TaskBrowserView,
  TaskBrowserPicked,
  TerminalOutput,
  TerminalExited,
  AddRepoRequest,
  PullRequestRequest,
  OpenPullRequest,
  CommitPublished,
  MergePullRequest,
  TaskWaitingOn,
  ScheduleRequest,
  TaskFindings,
  MovedToBackground,
  TaskSteer,
  RunnerCommands,
  FolderLinked,
  FoldersListed,
  BranchesListed,
  FilesListed,
  GitInitialized,
  FileRead,
]);
export type RunnerMessage = typeof RunnerMessage.Type;

export const RoomMessage = Schema.Union([
  Welcome,
  Pong,
  RunTask,
  StopTask,
  AnswerAsk,
  AnswerQuestion,
  CloneRepos,
  PublishTask,
  GitHubToken,
  RunShell,
  StopShell,
  ListClaudeSessions,
  ReadClaudeSession,
  GetClaudeUsage,
  ConfigureHarness,
  UpdateHarness,
  StartPreview,
  StopPreview,
  WatchBrowser,
  BrowserControl,
  OpenTerminal,
  TerminalInput,
  ResizeTerminal,
  CloseTerminal,
  AddRepoReply,
  PullRequestReply,
  OpenPullRequestReply,
  PublishCommit,
  MergePullRequestReply,
  ProfileSync,
  ScheduleReply,
  MoveToBackground,
  StopBackgroundWork,
  SteerTask,
  OpenForward,
  LinkFolder,
  ListFolders,
  ListBranches,
  ListFiles,
  InitGit,
  ReadFile,
]);
export type RoomMessage = typeof RoomMessage.Type;

export const RunnerMessageJson = Schema.fromJsonString(RunnerMessage);
export const RoomMessageJson = Schema.fromJsonString(RoomMessage);

export const RunnerKind = Schema.Literals(["local", "cloud"]);
export type RunnerKind = typeof RunnerKind.Type;

export const RunnerPresence = Schema.Struct({
  id: Schema.String,
  kind: RunnerKind,
  hostname: Schema.String,
  claudeVersion: Schema.optional(Schema.String),
  harnesses: Schema.optional(Schema.Array(HarnessInfo)),
  slots: Schema.Int,
  busy: Schema.Int,
  repos: Schema.Int,
  connectedAt: Schema.Number,
});
export type RunnerPresence = typeof RunnerPresence.Type;

export const Presence = Schema.TaggedStruct("Presence", {
  runners: Schema.Array(RunnerPresence),
});
export type Presence = typeof Presence.Type;

export const IssuesChanged = Schema.TaggedStruct("IssuesChanged", {
  source: Schema.Literals(["github", "linear"]),
});

export const TasksChanged = Schema.TaggedStruct("TasksChanged", {
  taskId: Schema.optional(Schema.String),
});

export const RunPhase = Schema.Literals([
  "queued",
  "preparing",
  "running",
  "waiting",
  "done",
  "failed",
  "stopped",
]);
export type RunPhase = typeof RunPhase.Type;

export const PendingSteer = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  by: Schema.optional(Schema.String),
  at: Schema.Number,
});
export type PendingSteer = typeof PendingSteer.Type;

export const TaskRun = Schema.Struct({
  phase: RunPhase,
  harness: Schema.optional(Harness),
  startedAt: Schema.optional(Schema.Number),
  finishedAt: Schema.optional(Schema.Number),
  plan: Schema.Array(PlanStep),
  log: Schema.Array(ToolLine),
  text: Schema.optional(Schema.String),
  changes: Schema.Array(RepoChange),
  pulls: Schema.optional(Schema.Array(RunPull)),
  ask: Schema.optional(TaskAsk),
  question: Schema.optional(TaskQuestion),
  merge: Schema.optional(MergeAsk),
  askedAt: Schema.optional(Schema.Number),
  summary: Schema.optional(Schema.String),
  diffAt: Schema.optional(Schema.Number),
  publishing: Schema.optional(Schema.Boolean),
  stopping: Schema.optional(Schema.Boolean),
  sessionId: Schema.optional(Schema.String),
  followUp: Schema.optional(Schema.String),
  followUpBy: Schema.optional(Schema.String),
  followUpAt: Schema.optional(Schema.Number),
  followUpIds: Schema.optional(Schema.Array(Schema.String)),
  steers: Schema.optional(Schema.Array(PendingSteer)),
  rev: Schema.optional(Schema.Number),
  tools: Schema.optional(Schema.Int),
  edits: Schema.optional(Schema.Array(EditedFile)),
  transcript: Schema.optional(Schema.Array(TranscriptItem)),
  trimmed: Schema.optional(Schema.Boolean),
  agents: Schema.optional(Schema.Array(AgentRun)),
  shell: Schema.optional(Schema.Array(ShellEntry)),
  notes: Schema.optional(Schema.Array(TaskNote)),
  signedOut: Schema.optional(Schema.Boolean),
  handoffs: Schema.optional(Schema.Array(TaskHandoff)),
  handled: Schema.optional(Schema.Record(Schema.String, HandoffOutcome)),
  ended: Schema.optional(
    Schema.Literals(["interrupted", "stopped", "time_limit", "lost"]),
  ),
  step: Schema.optional(StepCall),
  report: Schema.optional(StepReport),
  proposal: Schema.optional(Schema.String),
  background: Schema.optional(Schema.Array(BackgroundWork)),
  idle: Schema.optional(Schema.Boolean),
  cost: Schema.optional(Schema.Number),
  imported: Schema.optional(Schema.Boolean),
});
export type TaskRun = typeof TaskRun.Type;

export const TaskRunChanged = Schema.TaggedStruct("TaskRunChanged", {
  taskId: Schema.String,
  run: TaskRun,
  seq: Schema.optional(Schema.String),
  transcript: Schema.optional(TranscriptChange),
});

export const MachineChanged = Schema.TaggedStruct("MachineChanged", {
  userId: Schema.String,
});

export const PersonPresence = Schema.Struct({
  userId: Schema.String,
  taskId: Schema.optional(Schema.String),
  typingIn: Schema.optional(Schema.String),
  typingAt: Schema.optional(Schema.Number),
});
export type PersonPresence = typeof PersonPresence.Type;

export const People = Schema.TaggedStruct("People", {
  people: Schema.Array(PersonPresence),
});
export type People = typeof People.Type;

export const Mentioned = Schema.TaggedStruct("Mentioned", {
  taskId: Schema.String,
  userId: Schema.String,
  by: Schema.String,
});
export type Mentioned = typeof Mentioned.Type;

export const BrowserMessage = Schema.Union([
  Presence,
  IssuesChanged,
  TasksChanged,
  TaskRunChanged,
  MachineChanged,
  TaskShellChanged,
  TaskPreviewChanged,
  TaskNoteAdded,
  People,
  Mentioned,
  ThemeChanged,
  SecurityAlert,
]);
export type BrowserMessage = typeof BrowserMessage.Type;

export const BrowserMessageJson = Schema.fromJsonString(BrowserMessage);

export const Viewing = Schema.TaggedStruct("Viewing", {
  taskId: Schema.optional(Schema.String),
});
export type Viewing = typeof Viewing.Type;

export const Typing = Schema.TaggedStruct("Typing", {
  taskId: Schema.String,
});
export type Typing = typeof Typing.Type;

export const BrowserClientMessage = Schema.Union([Viewing, Typing, Appearance]);
export type BrowserClientMessage = typeof BrowserClientMessage.Type;

export const livePing = "ping";
export const livePong = "pong";

export const BrowserClientMessageJson =
  Schema.fromJsonString(BrowserClientMessage);

export const DeviceStart = Schema.Struct({
  hostname: Schema.String,
  os: Schema.String,
  arch: Schema.String,
  claudeVersion: Schema.optional(Schema.String),
  runnerVersion: Schema.String,
});
export type DeviceStart = typeof DeviceStart.Type;

export const DeviceStarted = Schema.Struct({
  deviceCode: Schema.String,
  userCode: Schema.String,
  verificationUrl: Schema.String,
  interval: Schema.Int,
  expiresIn: Schema.Int,
});
export type DeviceStarted = typeof DeviceStarted.Type;

export const DevicePoll = Schema.Struct({ deviceCode: Schema.String });

export const WorkspaceRef = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  slug: Schema.String,
});
export type WorkspaceRef = typeof WorkspaceRef.Type;

export const DevicePending = Schema.TaggedStruct("DevicePending", {});
export const DeviceDenied = Schema.TaggedStruct("DeviceDenied", {});
export const DeviceExpired = Schema.TaggedStruct("DeviceExpired", {});
export const DeviceApproved = Schema.TaggedStruct("DeviceApproved", {
  token: Schema.String,
  runnerId: Schema.String,
  workspace: WorkspaceRef,
});

export const DeviceResult = Schema.Union([
  DevicePending,
  DeviceDenied,
  DeviceExpired,
  DeviceApproved,
]);
export type DeviceResult = typeof DeviceResult.Type;

export const RunnerIdentity = Schema.Struct({
  runnerId: Schema.String,
  hostname: Schema.String,
  workspace: WorkspaceRef,
});
export type RunnerIdentity = typeof RunnerIdentity.Type;

export const TaskStatesRequest = Schema.Struct({
  ids: Schema.Array(Schema.String),
});
export type TaskStatesRequest = typeof TaskStatesRequest.Type;

export const TaskState = Schema.Struct({
  id: Schema.String,
  state: Schema.Literals(["active", "settled", "archived"]),
  since: Schema.NullOr(Schema.Number),
});
export type TaskState = typeof TaskState.Type;

export const TaskStates = Schema.Struct({
  tasks: Schema.Array(TaskState),
});
export type TaskStates = typeof TaskStates.Type;
