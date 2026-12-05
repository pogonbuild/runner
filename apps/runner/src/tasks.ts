import { join } from "node:path";
import {
  type AddRepoReply,
  type AddRepoStage,
  type AnswerAsk,
  type AnswerQuestion,
  type AskedQuestion,
  type CloneRepos,
  type GitHubToken,
  type GitHubWrite,
  type Harness,
  harnessLabel,
  isLocalRepo,
  leadingCommand,
  maxPreviewOutput,
  type MergePullRequestReply,
  type TaskFinished,
  type MoveToBackground,
  type ScheduleReply,
  type OpenPullRequest,
  type OpenPullRequestReply,
  maxPreviewUrls,
  mcpUrl,
  type Preview,
  type PublishCommit,
  type PublishTask,
  type PullRequestReply,
  type PullRequestRequest,
  type PushResult,
  type QuestionAnswer,
  type RepoChange,
  type RepoTarget,
  type RunnerMessage,
  type RunShell,
  type RunTask,
  type ShellResult,
  type StepCall,
  type StartPreview,
  type StopPreview,
  type BrowserControl,
  type BrowserPick,
  type BrowserViewFrame,
  type BrowserViewState,
  type BrowserViewStatus,
  browserNavigable,
  isBrowserTool,
  type TaskBrowserPicked,
  type TaskBrowserView,
  type WatchBrowser,
  type StopBackgroundWork,
  type SteerTask,
  type StopShell,
  type StopTask,
  syncBranch,
  type TaskPreviewState,
  uiHtmlLength,
} from "@pogon/protocol";
import {
  Clock,
  Deferred,
  Duration,
  Effect,
  Fiber,
  FileSystem,
  Option,
  Path,
  Queue,
  Redacted,
  Ref,
  Semaphore,
} from "effect";
import { ChildProcessSpawner } from "effect/process";
import {
  addedNote,
  addRepoErrors,
  clonedNote,
  addRepoLine,
  addRepoReply,
  addRepoToolName,
  addsRepos,
  readAddRepo,
} from "./add-repo";
import {
  attachedFiles,
  type AttachmentSource,
  localAttachments,
  localText,
} from "./attachments";
import {
  browserDetail,
  browserFailed,
  browserNotStarted,
  browserLauncher,
  browserLine,
  type BrowserPlan,
  browserPlan,
  browserProfileFolder,
  browserServer,
  browserSetting,
  type BrowserState,
  browserState,
  findBrowser,
  findNpx,
  maxScreenshotsSent,
  removeStaleProfiles,
  sandboxWorks,
} from "./browser";
import { pickCopy, type PickResult, pickReply } from "./browser-pick";
import { type BrowserView, watchBrowser } from "./browser-view";
import { chromeKeeper } from "./chrome";
import { foreignCheckout } from "./claude-args";
import { userContext } from "./claude-context";
import type { CommandBook } from "./command-report";
import type { CommandMatch } from "./commands";
import {
  linkedWorktree,
  sessionCwd,
  sessionIn,
  sessionTree,
} from "./claude-sessions";
import {
  clearCloudSetups,
  type CloudSetup,
  cloudSetup,
  newSetupNote,
  endCloudSetup,
} from "./profile-cloud";
import {
  checkoutLine,
  checkoutMoved,
  loadMemory,
  prepareCheckout,
  publishCheckout,
  rememberCheckout,
  saveMemory,
} from "./checkout";
import { seedDependencies } from "./dependencies";
import { folderErrors, tildePath } from "./folders";
import {
  addLocalWorktree,
  allLocal,
  anyRemote,
  chooseLocalBase,
  hasCommits,
  hasOrigin,
  localBranchName,
  localDuty,
  localErrors,
  localRepoLine,
  plainLine,
  pushesOnItsOwn,
  pushLocal,
} from "./local-tree";
import {
  type InstallOptions,
  readyDependencies,
  warmDependencies,
} from "./install";
import { git, type GitEnv, gitValue, run, TaskError } from "./git";
import { rootPath } from "./private-dir";
import { clearRunFiles } from "./run-files";
import {
  githubConfigDir,
  githubConfigRoot,
  refreshDelay,
  removeGitHubConfig,
  writeGitHubConfig,
} from "./github-auth";
import {
  addWorktree,
  type CheckoutMemory,
  type CheckoutState,
  chooseBase,
  commitLeftovers,
  type CommitWith,
  defaultBranch,
  failureFields,
  fallbackPublish,
  fetchBranch,
  fetchesAllBranches,
  headBranch,
  loadRecord,
  needsSwitch,
  publishName,
  pushBranch,
  pushPublished,
  reportedBranch,
  resolveTree,
  type Retargeted,
  retargetNote,
  retargetTree,
  runEdits,
  saveRecord,
  switchWorktree,
  syncOnto,
  treeBases,
  type LocalTree,
  type TreeBase,
} from "./repo-base";
import { askDescription, askDetail, type Worktree } from "./claude-stream";
import {
  type HarnessAsk,
  type HarnessEvent,
  type HarnessHandle,
  type HarnessOutcome,
  type HarnessRegistry,
  type HarnessSink,
  harnessFor,
  harnessRegistry,
} from "./harness";
import {
  claudeAgent,
  keepPlanLine,
  promptAgent,
  startPlanLine,
  updatePlanLine,
  workspaceToolsLineFor,
} from "./harness/prompt";
import { runSpec } from "./harness/spec";
import {
  clonePath,
  folderTask,
  nameTaskFolder,
  safeSegment,
  taskFolder,
  taskTree,
  type WorkLayout,
} from "./layout";
import {
  type HandoffBoard,
  handoffLines,
  handoffReply,
  readHandoff,
} from "./handoff";
import { readShowUi, showUiLine, showUiReply } from "./show-ui";
import { readWaitingOn, waitingNowLine, waitingOnLine } from "./waiting-on";
import {
  readScheduleTool,
  runnerZone,
  scheduleErrors,
  scheduleLine,
} from "./schedule";
import {
  mergeAnswer,
  mergeErrors,
  mergeLine,
  mergeToolName,
  readMerge,
} from "./merge";
import {
  readRetarget,
  retargetAnswer,
  retargetErrorsFor,
  retargetLine,
  retargetToolName,
} from "./retarget";
import { runMasker, taskMasks } from "./mask";
import {
  type ApproveAnswer,
  describePullToolName,
  pullRequestToolName,
  startMcpServer,
} from "./mcp";
import {
  buildRepairNote,
  buildStartLines,
  flowLine,
  flowPushLine,
  planReviseLines,
  planStepLinesFor,
  readFindings,
  readOnlyStep,
  reviewLines,
  testLines,
} from "./flow-steps";
import {
  laterAnswer,
  openedAnswer,
  openRefused,
  pushedAnswer,
  type OwnPull,
  pullRequestAnswer,
  pullRequestErrors,
  pullDescriptionLine,
  pullRequestWait,
  readDescription,
  readPullAsk,
  readPullRequest,
} from "./pull-request";
import { publishCommitErrors, publishLocalCommit } from "./publish-commit";
import { serverCommand } from "./claude-session";
import { findDevCommand, freePort, listening, previewUrls } from "./preview";
import {
  httpCheck,
  scanServers,
  stopServers,
  type TaskServer,
} from "./servers";
import { runShell, shellEnv } from "./shell";
import {
  type Decision,
  questionDecision,
  readQuestions,
  stoppedDecision,
  unreadableDecision,
} from "./questions";

type Checkout = Worktree & TreeBase;

const changesEvery = 3_000;
const roomAnswerTimeout = "60 seconds";
const previewTimeoutMs = 12 * 60 * 60 * 1000;
const previewBacklog = 40;
const viewBacklog = 20;
const previewProbes = 120;
const serverScanEvery = "3 seconds";
const quietServerRetryMs = 30_000;
const maxPatch = 400_000;
const replayFor = 10 * 60_000;

const goneHints = {
  machine: "The task's files are no longer on the machine.",
  local: "The task's files are no longer on this computer.",
} satisfies Record<WorkLayout["mode"], string>;

const networkEnv = (layout: WorkLayout): GitEnv =>
  layout.mode === "local" ? { GIT_TERMINAL_PROMPT: "0" } : undefined;

type Services =
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | Path.Path;

export type TaskManagerOptions = {
  readonly layout: WorkLayout;
  readonly harnesses?: HarnessRegistry;
  readonly attachments?: AttachmentSource;
  readonly checkout?: (
    repo: string,
    fresh?: boolean,
  ) => Effect.Effect<Option.Option<string>, never, Services>;
  readonly reposChanged?: Effect.Effect<void>;
  readonly dependencies?: InstallOptions;
  readonly commands?: CommandBook;
};

export type CommandPlan =
  | { readonly kind: "wrap"; readonly message: RunTask }
  | { readonly kind: "alone"; readonly text: string }
  | {
      readonly kind: "last";
      readonly message: RunTask;
      readonly command: string;
    };

export function commandPlan(
  message: RunTask,
  match: CommandMatch | null,
): CommandPlan {
  if (!match || message.step) return { kind: "wrap", message };
  if (match.kind === "prompt") {
    return {
      kind: "wrap",
      message: message.followUp
        ? { ...message, followUp: match.text }
        : { ...message, brief: match.text },
    };
  }
  if (message.resume && message.followUp) {
    return { kind: "alone", text: message.followUp.trim() };
  }
  if (message.followUp) return { kind: "wrap", message };
  if (match.builtin) return { kind: "alone", text: message.brief.trim() };
  return {
    kind: "last",
    message: { ...message, brief: "" },
    command: message.brief.trim(),
  };
}

const exists = Effect.fnUntraced(function* (target: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.exists(target).pipe(Effect.orElseSucceed(() => false));
});

const ensureClone = Effect.fnUntraced(function* (
  base: string,
  repo: string,
  env: GitEnv,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (yield* exists(path.join(base, ".git"))) {
    return { base, cloned: false };
  }
  yield* fs
    .makeDirectory(path.dirname(base), { recursive: true })
    .pipe(
      Effect.mapError((error) => new TaskError({ message: String(error) })),
    );
  yield* git(
    ["clone", "--filter=blob:none", `https://github.com/${repo}.git`, base],
    undefined,
    env,
  );
  return { base, cloned: true };
});

const unusableName = (repo: string) =>
  new TaskError({
    message: `Pogon can't use ${repo} as a folder name for this task.`,
  });

const repoSource = Effect.fnUntraced(function* (
  options: TaskManagerOptions,
  repo: string,
) {
  const path = yield* Path.Path;
  const clone = clonePath(options.layout, repo);
  if (Option.isNone(clone)) return yield* unusableName(repo);
  if (options.checkout) {
    const checkout = yield* options.checkout(repo);
    if (
      Option.isSome(checkout) &&
      (yield* exists(path.join(checkout.value, ".git")))
    ) {
      return { base: checkout.value, cloned: false, own: false };
    }
  }
  const cloned = yield* ensureClone(
    clone.value,
    repo,
    networkEnv(options.layout),
  );
  return { ...cloned, own: true };
});

const concurrencyFor = (keys: ReadonlyArray<string>) =>
  new Set(keys.map((key) => key.toLowerCase())).size === keys.length
    ? ("unbounded" as const)
    : 1;

export function forkHead(message: RunTask, target: RepoTarget) {
  return message.trust === "untrusted" && target.start?.kind === "pull";
}

export function forkInstallNote(target: RepoTarget) {
  const pull =
    target.start?.kind === "pull" ? `pull request #${target.start.pull}` : "";
  return `Pogon didn't install ${target.repo}'s dependencies, because ${pull || "this task"} comes from a fork and its install scripts could run code from outside the workspace. Claude asks you before it installs them.`;
}

const linkedFolder = Effect.fnUntraced(function* (
  options: TaskManagerOptions,
  repo: string,
) {
  const found = options.checkout
    ? yield* options.checkout(repo, true)
    : Option.none<string>();
  if (Option.isNone(found) || !(yield* exists(found.value))) {
    return yield* new TaskError({ message: folderErrors.notLinked(repo) });
  }
  return found.value;
});

export const plainFolder = Effect.fnUntraced(function* (
  options: TaskManagerOptions,
  message: Pick<RunTask, "repos">,
) {
  const path = yield* Path.Path;
  const plain: string[] = [];
  for (const target of message.repos) {
    if (!isLocalRepo(target.repo)) continue;
    const folder = yield* linkedFolder(options, target.repo);
    if (
      !(yield* exists(path.join(folder, ".git"))) ||
      !(yield* hasCommits(folder))
    ) {
      plain.push(folder);
    }
  }
  if (plain.length === 0) return null;
  if (message.repos.length > 1) {
    return yield* new TaskError({ message: localErrors.mixed });
  }
  return plain[0] ?? null;
});

const prepareLocalRepo = Effect.fnUntraced(function* (
  options: TaskManagerOptions,
  message: RunTask,
  target: RepoTarget,
) {
  const path = yield* Path.Path;
  const folder = taskTree(
    options.layout,
    message.taskId,
    message.repos,
    target.repo,
  );
  if (Option.isNone(folder)) return yield* unusableName(target.repo);
  const tree = folder.value;
  const source = yield* linkedFolder(options, target.repo);
  const present = yield* exists(path.join(tree, ".git"));
  const record = present ? yield* loadRecord(tree) : null;
  const base = yield* chooseLocalBase({
    cwd: source,
    start: target.start,
    record,
  });
  const branch = present
    ? ((yield* headBranch(tree)) ?? target.branch ?? "")
    : localBranchName(
        [target.branch, target.publish],
        fallbackPublish(message.taskId),
      );
  const notes: string[] = [];
  if (!present) {
    yield* addLocalWorktree({ cwd: source, tree, branch, base });
    yield* seedDependencies(source, tree).pipe(Effect.ignore);
    notes.push(
      `Pogon made a worktree of ${tildePath(source)} from ${base.from} on ${branch}. Your folder stays as it is.`,
    );
  }
  const start = yield* git(["merge-base", "HEAD", base.ref], tree).pipe(
    Effect.catch(() => git(["rev-parse", "HEAD"], tree)),
  );
  const anchor = record?.ref === base.ref ? record.anchor : start;
  if (record?.ref !== base.ref) yield* saveRecord(tree, { ...base, anchor });
  const worktree: Checkout = {
    repo: target.repo,
    branch,
    path: tree,
    ...base,
    base: start,
    anchor,
    runStart: yield* git(["rev-parse", "HEAD"], tree),
    onDefault: false,
    defaultBranch: base.from,
    local: { folder: source, remote: yield* anyRemote(source) },
    ...(target.publish ? { publish: target.publish } : {}),
  };
  return { worktree, notes };
});

export const prepareRepo = Effect.fnUntraced(function* (
  options: TaskManagerOptions,
  message: RunTask,
  target: RepoTarget,
) {
  if (isLocalRepo(target.repo)) {
    return yield* prepareLocalRepo(options, message, target);
  }
  const path = yield* Path.Path;
  const env = networkEnv(options.layout);
  const folder = taskTree(
    options.layout,
    message.taskId,
    message.repos,
    target.repo,
  );
  if (Option.isNone(folder)) return yield* unusableName(target.repo);
  const tree = folder.value;
  const notes: string[] = [];
  const present = yield* exists(path.join(tree, ".git"));
  const { base, cloned, own } = present
    ? { base: tree, cloned: false, own: true }
    : yield* repoSource(options, target.repo);
  const record = present ? yield* loadRecord(tree) : null;
  const settled =
    present && continuesTask(message) && !needsSwitch(record, target);
  let chosen = yield* chooseBase({
    repo: target.repo,
    cwd: base,
    tree,
    present,
    checkout: options.layout.mode === "local" && !own,
    branch: target.branch,
    start: target.start,
    env,
    fetched: settled || (cloned && (yield* fetchesAllBranches(base))),
  });
  notes.push(...chosen.notes);
  if (
    target.branch &&
    !cloned &&
    !settled &&
    chosen.base.from !== target.branch
  ) {
    yield* fetchBranch(base, target.branch, env).pipe(Effect.ignore);
  }
  const switched =
    present && needsSwitch(record, target)
      ? yield* switchWorktree({
          repo: target.repo,
          multi: message.repos.length > 1,
          tree,
          record,
          target,
          base: chosen.base,
          commitWith: {
            subject: `${message.identifier}: Leftover changes before switching to ${target.branch ?? chosen.base.from}`,
            ...(message.attribution
              ? { attribution: message.attribution }
              : {}),
          },
        })
      : null;
  if (switched) notes.push(switched.note);
  const moving =
    present &&
    !switched &&
    message.retarget === true &&
    record !== null &&
    !record.stage &&
    target.start?.kind === "branch" &&
    record.from !== target.start.ref
      ? { record, base: target.start.ref }
      : null;
  let retargeted: Retargeted | null = null;
  let retargetProblem: string | null = null;
  if (moving) {
    yield* commitLeftovers(tree, {
      subject: `${message.identifier}: Leftover changes before moving to ${moving.base}`,
      ...(message.attribution ? { attribution: message.attribution } : {}),
    });
    const moved = yield* retargetTree({
      repo: target.repo,
      path: tree,
      branch: target.branch ?? "",
      anchor: moving.record.anchor,
      runStart: yield* git(["rev-parse", "HEAD"], tree),
      publish: target.publish,
      base: moving.base,
      env,
    }).pipe(
      Effect.catch((error) =>
        Effect.succeed({
          ok: false as const,
          message: error.message,
          reason: error.message,
        }),
      ),
    );
    if (moved.ok) {
      retargeted = moved.value;
      notes.push(
        retargetNote({
          repo: target.repo,
          from: moving.record.from,
          done: moved.value,
          by: "picker",
        }),
      );
    } else {
      retargetProblem = `Pogon couldn't move ${target.repo} onto ${moving.base}, so it stays on ${moving.record.from} for this run: ${moved.reason}.`;
      notes.push(retargetProblem);
      const { anchor: _, ...kept } = moving.record;
      chosen = { base: kept, notes: chosen.notes };
    }
  }
  const branchName = retargeted
    ? retargeted.branch || undefined
    : target.branch;
  const published = branchName
    ? (yield* run(
        "git",
        [
          "rev-parse",
          "--verify",
          "--quiet",
          `refs/remotes/origin/${branchName}`,
        ],
        base,
      )).code === 0
    : false;
  if (!present) {
    if (!(yield* exists(tree))) {
      yield* run("git", ["worktree", "remove", tree], base).pipe(Effect.ignore);
    }
    yield* addWorktree(base, tree, target.branch, chosen.base, published, own);
    if (!own) yield* seedDependencies(base, tree).pipe(Effect.ignore);
    else if (options.layout.mode === "machine" && forkHead(message, target)) {
      notes.push(forkInstallNote(target));
    } else if (options.layout.mode === "machine") {
      notes.push(
        ...(yield* readyDependencies(base, tree, {
          ...options.dependencies,
          ...(message.repos.length > 1 ? { label: target.repo } : {}),
        })),
      );
    }
  } else if (!switched && !retargeted && published && branchName) {
    yield* run(
      "git",
      ["merge", "--ff-only", `origin/${branchName}`],
      tree,
    ).pipe(Effect.ignore);
  }
  const start = yield* git(["merge-base", "HEAD", chosen.base.ref], tree).pipe(
    Effect.catch(() => git(["rev-parse", "HEAD"], tree)),
  );
  const anchor =
    !switched && !chosen.base.stage && record?.ref === chosen.base.ref
      ? record.anchor
      : start;
  if (switched || chosen.base.stage || record?.ref !== chosen.base.ref) {
    yield* saveRecord(tree, { ...chosen.base, anchor });
  }
  const fallback = yield* defaultBranch(base);
  const worktree: Checkout = {
    repo: target.repo,
    branch: branchName ?? "",
    path: tree,
    ...chosen.base,
    base: start,
    anchor,
    runStart: yield* git(["rev-parse", "HEAD"], tree),
    onDefault:
      !chosen.base.stage &&
      chosen.base.target === fallback &&
      chosen.base.ref === `origin/${fallback}`,
    defaultBranch: fallback,
    ...(target.publish ? { publish: target.publish } : {}),
    ...(switched ? { switched: switched.from } : {}),
    ...(retargeted && moving ? { retargeted: moving.record.from } : {}),
    ...(retargeted?.replaces ? { replaces: retargeted.replaces } : {}),
    ...(retargetProblem ? { retargetProblem } : {}),
  };
  return { worktree, notes };
});

export function continuesTask(message: RunTask) {
  return (
    Boolean(message.followUp) ||
    (message.step !== undefined &&
      (message.step.cause !== "start" || Boolean(message.step.retry)))
  );
}

export const settledFollowUp = Effect.fnUntraced(function* (
  layout: WorkLayout,
  message: RunTask,
) {
  if (!continuesTask(message)) return false;
  if (message.checkout && layout.mode === "local") return true;
  const path = yield* Path.Path;
  for (const target of message.repos) {
    const tree = taskTree(layout, message.taskId, message.repos, target.repo);
    if (Option.isNone(tree)) return false;
    if (!(yield* exists(path.join(tree.value, ".git")))) return false;
    if (needsSwitch(yield* loadRecord(tree.value), target)) return false;
  }
  return true;
});

export const prepareRepos = Effect.fnUntraced(function* (
  options: TaskManagerOptions,
  message: RunTask,
) {
  if (!safeSegment(message.taskId)) {
    return yield* new TaskError({
      message: "Pogon can't use this task's id as a folder name.",
    });
  }
  const prepared = yield* Effect.forEach(
    message.repos,
    (target) => Effect.exit(prepareRepo(options, message, target)),
    { concurrency: concurrencyFor(message.repos.map((target) => target.repo)) },
  );
  const worktrees: Checkout[] = [];
  const notes: string[] = [];
  for (const exit of prepared) {
    const repo = yield* exit;
    worktrees.push(repo.worktree);
    notes.push(...repo.notes);
  }
  return { worktrees, notes };
});

export const scratchFolder = Effect.fnUntraced(function* (
  layout: WorkLayout,
  taskId: string,
  repos: ReadonlyArray<string>,
) {
  if (!safeSegment(taskId)) return Option.none<string>();
  const folder = taskFolder(layout, taskId);
  if (yield* exists(folder)) return Option.some(folder);
  if (repos.length > 0) return Option.none<string>();
  const fs = yield* FileSystem.FileSystem;
  const made = yield* fs.makeDirectory(folder, { recursive: true }).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );
  return made ? Option.some(folder) : Option.none<string>();
});

const noContext: { memory?: string; notes: ReadonlyArray<string> } = {
  notes: [],
};

const worktreeContext = (
  options: TaskManagerOptions,
  worktrees: ReadonlyArray<Checkout>,
) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const primary = worktrees[0];
    if (!primary || !options.checkout) return noContext;
    const found = yield* options.checkout(primary.repo);
    const checkout =
      Option.isSome(found) && (yield* exists(path.join(found.value, ".git")))
        ? found.value
        : undefined;
    return yield* userContext({ checkout, tree: primary.path });
  }).pipe(Effect.orElseSucceed(() => noContext));

function sumNumstat(numstat: string) {
  const rows = numstat.split("\n").filter(Boolean);
  return rows.reduce(
    (sum, row) => {
      const [added = "0", removed = "0"] = row.split("\t");
      return {
        files: sum.files + 1,
        added: sum.added + (Number(added) || 0),
        removed: sum.removed + (Number(removed) || 0),
      };
    },
    { files: 0, added: 0, removed: 0 },
  );
}

const repoChange = Effect.fnUntraced(function* (
  tree: Checkout,
  commitWith?: CommitWith,
) {
  let totals: { files: number; added: number; removed: number };
  let commit: string | undefined;
  if (commitWith && tree.checkout?.dirty) {
    const resolved = yield* resolveTree(tree);
    totals = sumNumstat(
      yield* git(["diff", "--numstat", resolved.start, "HEAD"], tree.path),
    );
    if (resolved.head !== resolved.start) commit = resolved.head;
  } else if (commitWith) {
    yield* commitLeftovers(tree.path, commitWith);
    const resolved = yield* resolveTree(tree);
    totals = sumNumstat(
      yield* git(["diff", "--numstat", resolved.start, "HEAD"], tree.path),
    );
    if (resolved.head !== resolved.start) commit = resolved.head;
  } else {
    if (!tree.checkout) {
      yield* git(["add", "-A", "--intent-to-add"], tree.path);
    }
    totals = sumNumstat(
      yield* git(
        ["diff", "--numstat", (yield* resolveTree(tree)).start],
        tree.path,
      ),
    );
  }
  const resolved = yield* resolveTree(tree);
  const change: RepoChange = {
    repo: tree.repo,
    branch: yield* reportedBranch(tree),
    ...(resolved.target ? { base: resolved.target } : {}),
    from: resolved.from,
    ...totals,
    ...(commit ? { commit } : {}),
    ...(tree.replaces ? { replaces: tree.replaces } : {}),
  };
  return change;
});

export function applyRetarget(tree: Checkout, done: Retargeted) {
  tree.branch = done.branch;
  tree.ref = `origin/${done.base}`;
  tree.from = done.base;
  tree.target = done.base;
  tree.base = done.onto;
  tree.anchor = done.onto;
  tree.runStart = done.runStart;
  tree.onDefault = done.base === tree.defaultBranch;
  delete tree.resolved;
  delete tree.switched;
  delete tree.pull;
  if (done.replaces) tree.replaces = done.replaces;
}

export function leftoverCommit(message: RunTask): CommitWith {
  return {
    subject: `${message.identifier}: ${
      message.followUp
        ? (message.followUp.split("\n")[0] ?? "").slice(0, 60)
        : message.title
    }`,
    ...(message.attribution ? { attribution: message.attribution } : {}),
  };
}

export const repoChanges = (
  worktrees: ReadonlyArray<Checkout>,
  commitWith?: CommitWith,
) =>
  Effect.forEach(worktrees, (tree) => repoChange(tree, commitWith), {
    concurrency: commitWith
      ? 1
      : concurrencyFor(worktrees.map((tree) => tree.path)),
  });

const repoDiffs = Effect.fnUntraced(function* (
  worktrees: ReadonlyArray<Checkout>,
  committed: boolean,
) {
  const diffs: Array<{ repo: string; patch: string; truncated: boolean }> = [];
  for (const tree of worktrees) {
    const start = (yield* resolveTree(tree)).start;
    const range = committed ? [start, "HEAD"] : [start];
    const patch = yield* git(
      ["diff", "--no-color", "--no-ext-diff", "-U3", ...range],
      tree.path,
    );
    diffs.push({
      repo: tree.repo,
      patch: patch.length > maxPatch ? patch.slice(0, maxPatch) : patch,
      truncated: patch.length > maxPatch,
    });
  }
  return diffs;
});

export function sessionDirs(
  others: ReadonlyArray<{ readonly path: string }>,
  folder: string,
  addsRepos: boolean,
) {
  return [...others.map((tree) => tree.path), ...(addsRepos ? [folder] : [])];
}

export type LiveRun = {
  readonly message: RunTask;
  readonly targets: RepoTarget[];
  readonly worktrees: Checkout[];
};

export type RoomAsk = (
  stage: AddRepoStage,
  repo: string,
) => Effect.Effect<AddRepoReply | null>;

const guideFiles = ["CLAUDE.md", "AGENTS.md"];

export const repoOnDisk = Effect.fnUntraced(function* (
  options: TaskManagerOptions,
  repo: string,
) {
  const path = yield* Path.Path;
  if (options.checkout) {
    const found = yield* options.checkout(repo, true);
    if (
      Option.isSome(found) &&
      (yield* exists(path.join(found.value, ".git")))
    ) {
      return true;
    }
  }
  const clone = clonePath(options.layout, repo);
  return (
    Option.isSome(clone) && (yield* exists(path.join(clone.value, ".git")))
  );
});

export const dropWorktree = Effect.fnUntraced(function* (tree: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (yield* exists(path.join(tree, ".git"))) {
    const common = yield* gitValue(
      ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      tree,
    );
    if (common) {
      yield* run(
        "git",
        ["worktree", "remove", "--force", tree],
        path.dirname(common),
      ).pipe(Effect.ignore);
    }
  }
  yield* fs.remove(tree, { recursive: true }).pipe(Effect.ignore);
});

export const addRepoToRun = Effect.fnUntraced(function* (input: {
  readonly options: TaskManagerOptions;
  readonly run: LiveRun;
  readonly input: Record<string, unknown>;
  readonly ask: RoomAsk;
  readonly emit: (message: RunnerMessage) => Effect.Effect<unknown>;
}) {
  const { options, ask, emit } = input;
  const { message, targets, worktrees } = input.run;
  const fail = (text: string) => ({ ok: false, text });
  if (!addsRepos(message)) return fail(addRepoErrors.unsupported);
  const read = readAddRepo(input.input, worktrees);
  if (!read.ok) return fail(read.message);
  const checked = yield* ask("check", read.repo);
  if (!checked?.target) {
    return fail(checked?.error ?? addRepoErrors.timeout(read.repo));
  }
  const target = checked.target;
  const named = readAddRepo({ repo: target.repo }, worktrees);
  if (!named.ok) return fail(named.message);
  const next = [...targets, target];
  const folder = taskTree(options.layout, message.taskId, next, target.repo);
  if (Option.isNone(folder)) {
    return fail(
      addRepoErrors.worktree(
        target.repo,
        `Pogon can't use ${target.repo} as a folder name.`,
      ),
    );
  }
  const path = yield* Path.Path;
  const before = yield* exists(folder.value);
  if (before && !(yield* exists(path.join(folder.value, ".git")))) {
    return fail(addRepoErrors.taken(target.repo, folder.value));
  }
  const onDisk = before || (yield* repoOnDisk(options, target.repo));
  const prepared = yield* prepareRepo(
    options,
    { ...message, repos: next, followUp: undefined },
    target,
  ).pipe(
    Effect.map((value) => ({ ok: true as const, ...value })),
    Effect.catch((error) =>
      Effect.succeed({ ok: false as const, reason: error.message }),
    ),
  );
  if (!prepared.ok) {
    if (!before) yield* dropWorktree(folder.value);
    return fail(addRepoErrors.worktree(target.repo, prepared.reason));
  }
  const added = yield* ask("add", target.repo);
  if (!added?.target) {
    if (!before) yield* dropWorktree(folder.value);
    return fail(added?.error ?? addRepoErrors.timeout(target.repo));
  }
  const tree = prepared.worktree;
  targets.push(target);
  worktrees.push(tree);
  const clone = clonePath(options.layout, target.repo);
  const cloned =
    !onDisk && Option.isSome(clone)
      ? [clonedNote(target.repo, clone.value)]
      : [];
  if (cloned.length > 0) yield* options.reposChanged ?? Effect.void;
  for (const text of [
    ...cloned,
    ...prepared.notes,
    addedNote(target.repo, tree.from),
  ]) {
    yield* emit({ _tag: "TaskProgress", taskId: message.taskId, text });
  }
  const changes = yield* repoChanges(worktrees).pipe(
    Effect.orElseSucceed((): RepoChange[] => []),
  );
  if (changes.length > 0) {
    yield* emit({ _tag: "TaskProgress", taskId: message.taskId, changes });
  }
  let guide: string | undefined;
  for (const file of guideFiles) {
    if (yield* exists(path.join(tree.path, file))) {
      guide = file;
      break;
    }
  }
  return {
    ok: true,
    text: addRepoReply({
      repo: target.repo,
      line: repoLine(tree),
      branch: tree.branch,
      ...(tree.publish ? { publish: tree.publish } : {}),
      ...(guide ? { guide } : {}),
    }),
  };
});

const maxShellPrompt = 24_000;

function shellStatus(result: ShellResult) {
  if (result.timedOut) return 'status="timed out"';
  if (result.stopped) return 'status="stopped"';
  if (result.error) return `status="${result.error.replaceAll('"', "'")}"`;
  return `exit_code="${result.exitCode ?? "unknown"}"`;
}

function shellBlock(result: ShellResult) {
  return [
    `<shell_command ${shellStatus(result)}>`,
    `$ ${result.command}`,
    result.truncated ? "<output trimmed_to_the_end>" : "<output>",
    result.output.trimEnd() || "(no output)",
    "</output>",
    "</shell_command>",
  ].join("\n");
}

export function shellLines(shell: ReadonlyArray<ShellResult> | undefined) {
  if (!shell || shell.length === 0) return [];
  const blocks: string[] = [];
  let size = 0;
  for (const result of shell.toReversed()) {
    const block = shellBlock(result);
    if (blocks.length > 0 && size + block.length > maxShellPrompt) break;
    blocks.unshift(block);
    size += block.length;
  }
  return [
    "",
    `Since your last turn, the reviewer ran ${blocks.length === 1 ? "this shell command" : "these shell commands"} in the task's worktree. Use the output as context for the request:`,
    "",
    ...blocks,
  ];
}

type PromptTree = Worktree & {
  readonly from?: string;
  readonly target?: string;
  readonly stage?: string;
  readonly pull?: number;
  readonly checkout?: CheckoutState;
  readonly switched?: string;
  readonly retargeted?: string;
  readonly retargetProblem?: string;
  readonly defaultBranch?: string;
  readonly local?: LocalTree;
};

export function switchLines(worktrees: ReadonlyArray<PromptTree>) {
  const lines = worktrees.flatMap((tree) => {
    if (tree.switched) {
      return [
        `Since your last turn, the reviewer switched ${tree.repo} from ${tree.switched} to ${tree.branch}. Its files now match ${tree.branch}; the work on ${tree.switched} stays there.`,
      ];
    }
    if (tree.retargeted) {
      return [
        `Since your last turn, the reviewer moved this task's work in ${tree.repo} from ${tree.retargeted} onto ${tree.from}. Pogon re-applied this task's commits on top of ${tree.from}${tree.branch ? ` on ${tree.branch}` : ""}, and its pull request goes into ${tree.from} now.`,
      ];
    }
    if (tree.retargetProblem) {
      return [
        `The reviewer asked to move ${tree.repo} onto another base, but ${tree.retargetProblem.charAt(0).toLowerCase()}${tree.retargetProblem.slice(1)} Tell the person, and if the work can be changed so it applies there, do that and call ${retargetToolName}.`,
      ];
    }
    return [];
  });
  return lines.length > 0 ? ["", ...lines] : [];
}

export function repoLine(tree: PromptTree) {
  if (tree.local) return localRepoLine({ ...tree, local: tree.local });
  const at = `- ${tree.repo} at ${tree.path}`;
  if (tree.checkout) {
    return `${at}, ${checkoutLine({ ...tree, checkout: tree.checkout })}`;
  }
  if (tree.stage) {
    return `${at}, on ${tree.pull ? `pull request #${tree.pull}'s branch` : "the branch"} ${tree.branch}. Commit there. Pogon pushes your commits to ${tree.branch} when you finish and doesn't open another pull request.`;
  }
  if (!tree.from || !tree.target) return at;
  const pull = tree.pull ? ` (pull request #${tree.pull})` : "";
  const goes =
    tree.defaultBranch && tree.target !== tree.defaultBranch && !tree.pull
      ? ` Its pull request will target ${tree.target}, where this repo's work goes, not the default branch ${tree.defaultBranch}.`
      : ` Its pull request will target ${tree.target}.`;
  if (!tree.branch) {
    return `${at}, a detached HEAD at ${tree.from}${pull}. Commit there; you don't need a branch, Pogon makes one named after the pull request when it publishes.${goes}`;
  }
  return `${at}, on the branch ${tree.branch} from ${tree.from}${pull}.${goes}`;
}

export function scratchLine(folder: string, addRepo = false, anyPull = false) {
  return `This task has no repo. You work in an empty scratch folder at ${folder}, with no git. ${
    anyPull
      ? `Nothing in it is pushed, but you can open pull requests in any repo of this workspace with ${pullRequestToolName} (repo, head, and at to create head at a branch, tag or commit), like a release candidate in each repo.`
      : "Nothing there is pushed or opened as a pull request."
  } ${
    addRepo
      ? `If the work needs a repo, add it with ${addRepoToolName} (repo as owner/name): it arrives as a git worktree in this folder right away.`
      : "If the work needs a repo, say which one: the person can add it, and it arrives as a git worktree with their next message."
  }`;
}

const stayLine =
  "Stay where each worktree starts. Don't reset or rebase it onto another branch, and don't switch it to another existing branch.";

function stayLines(worktrees: ReadonlyArray<PromptTree>, retarget: boolean) {
  if (worktrees.length === 0) return [];
  const movable = worktrees.some((tree) => !tree.checkout && !tree.stage);
  return retarget && movable ? [stayLine, retargetLine] : [stayLine];
}

export type GitHubCli = boolean | ReadonlyArray<GitHubWrite>;

export function githubLines(github: GitHubCli, merge = false) {
  if (github === false) return [];
  const writes = github === true ? [] : github;
  if (!writes.includes("pull_requests")) {
    return [
      "",
      "The gh CLI is signed in with read-only access to these repos, so you can read pull requests, reviews, comments, issues and checks with it. It can't change anything on GitHub.",
    ];
  }
  const issues = writes.includes("issues")
    ? " It can comment on, label, close and reopen issues too."
    : " It can read issues but not change them.";
  return [
    "",
    `The gh CLI is signed in to these repos, so use it like on the person's own machine: read pull requests, reviews, comments, issues and checks, and comment on, review, edit, label, request reviewers on, close or reopen pull requests when the person asks.${issues} Pushes, new branches and new pull requests go through ${pullRequestToolName}, which also marks a draft ready for review (ready: true). gh can't merge here, since that needs write access to the code: ${merge ? `merge with ${mergeToolName}, which the person confirms` : "when the person asks for a merge, give them the pull request's link to merge it on GitHub"}.`,
  ];
}

export const saferLine =
  "This task runs in Pogon's safer mode, because it started from text or code from outside the workspace. Web requests, network commands, package scripts and reads of secret files like .env wait for the person's approval, so use them only when the work needs them and say why in the command's description.";

export const workspaceToolsLine = workspaceToolsLineFor(claudeAgent);

export type DevServer = {
  readonly url: string;
  readonly command?: string;
  readonly adopted?: boolean;
};

export function devServerLines(devServer: DevServer | undefined) {
  if (!devServer) return [];
  if (devServer.adopted) {
    return [
      `When your last turn ended, Pogon took over the dev server you had left running in the background${devServer.command ? ` (\`${devServer.command}\`)` : ""}: it stopped your copy, so Claude Code reported it as stopped, and runs the same command for its Browser tab, which serves ${devServer.url}. It is already running and reloads as you edit, so check your work there instead of starting another server, and don't stop it.`,
    ];
  }
  const started = devServer.command
    ? `The person started this task's dev server from Pogon's Browser tab with \`${devServer.command}\`, and it serves ${devServer.url}.`
    : `The person started this task's dev server from Pogon's Browser tab, and it serves ${devServer.url}.`;
  return [
    `${started} It is already running and reloads as you edit, so check your work there instead of starting another server, and don't stop it.`,
  ];
}

export type Scratch =
  | string
  | { readonly plain: string; readonly git?: boolean };

function scratchTask(scratch: Scratch | undefined) {
  return typeof scratch === "object"
    ? "Do what the task asks in that folder."
    : "Do what the task asks in the scratch folder.";
}

function workLines(
  worktrees: ReadonlyArray<PromptTree>,
  scratch: Scratch | undefined,
  lead: string,
  addRepo: boolean,
  anyPull = false,
) {
  if (worktrees.length === 0) {
    if (typeof scratch === "object") {
      return ["", plainLine(scratch.plain, scratch.git === true)];
    }
    return scratch ? ["", scratchLine(scratch, addRepo, anyPull)] : [];
  }
  return ["", lead, ...worktrees.map(repoLine)];
}

function addRepoLines(worktrees: ReadonlyArray<PromptTree>, addRepo: boolean) {
  return addRepo && worktrees.length > 0 ? ["", addRepoLine] : [];
}

const keepHere =
  "Do not push, open pull requests or change git remotes yourself: Pogon publishes from these folders only.";

const pushHere =
  "Don't run git push or change git remotes yourself: Pogon pushes from these folders, to any branch you ask for, and opens every pull request for you.";

export const anyPullLine = `Call ${pullRequestToolName} for every pull request the person asks for, and give them each link it returns, or the reason Pogon gives. For this task's work, leave out head (pass base to pick the branch it goes into). For any other pull request, in this task's repos or any other repo of this workspace, pass repo, head and base, plus at when head is a new branch Pogon should create at a branch, tag or commit: a release candidate like release/prod-2026-11-18 at main into prod, once per repo.`;

export function gitDuty(
  worktrees: ReadonlyArray<PromptTree>,
  now: boolean,
  followUp = false,
  anyPull = false,
) {
  const own =
    worktrees.length > 0 && worktrees.every((tree) => Boolean(tree.checkout));
  if (allLocal(worktrees)) return localDuty;
  const describe = pullDescriptionLine(describePullToolName);
  if (now && anyPull) {
    return [
      pushHere,
      own
        ? "This task works in the person's own checkout, so when you finish Pogon pushes only a branch this task already published, and opens no pull request unless the person asks for one. When they ask for one, Pogon pushes the branch the checkout is on, the default branch too."
        : "When you finish, Pogon pushes your work and opens the pull requests, as drafts by default.",
      anyPullLine,
      describe,
    ].join(" ");
  }
  if (now) {
    return [
      keepHere,
      own
        ? "This task works in the person's own checkout, so when you finish Pogon pushes only a branch this task already published, and opens no pull request unless the person asks for one. When they ask for one, Pogon pushes the branch the checkout is on, the default branch too."
        : "When you finish, Pogon pushes your work and opens the pull requests, as drafts by default.",
      `When the person asks for a pull request, call ${pullRequestToolName} with ready set to true for one ready for review, or false for a draft. Pogon pushes the work and opens the pull request right away, and the tool returns its link: give the person that link, or the reason Pogon gives when it can't open one.`,
      describe,
    ].join(" ");
  }
  if (own) {
    return `${keepHere} This task works in the person's own checkout: when you finish, Pogon pushes only a branch this task already published, and links its open pull request, but it can't open one. If the person asks for a pull request, tell them to open it on GitHub.`;
  }
  return `${keepHere} Pogon pushes your work and opens the pull requests after you finish, as drafts by default. If the person asks for the pull request to be opened for review, or not as a draft, call ${pullRequestToolName} with ready set to true${followUp ? " and tell them Pogon will do it when you finish." : "."} ${describe}`;
}

function waitingLines(tool: boolean, waiting: string | undefined) {
  if (!tool) return [];
  return waiting ? [waitingNowLine(waiting), waitingOnLine] : [waitingOnLine];
}

export function followUpPrompt(
  followUp: string,
  worktrees: ReadonlyArray<PromptTree>,
  shell?: ReadonlyArray<ShellResult>,
  github: GitHubCli = false,
  board?: HandoffBoard,
  browser = false,
  devServer?: DevServer,
  scratch?: Scratch,
  workspace = false,
  safer = false,
  harness?: Harness,
) {
  const repos = worktrees.length > 0;
  const agent = promptAgent(harness);
  return [
    "The person you are working with asks for changes:",
    "",
    followUp,
    ...shellLines(shell),
    ...switchLines(worktrees),
    ...workLines(
      worktrees,
      scratch,
      "Repos for this task now. Each one is a git worktree:",
      Boolean(board?.addRepo),
      Boolean(board?.pullRequest && board.openPull),
    ),
    ...githubLines(github, Boolean(board?.merge)),
    ...(board ? handoffLines(board.identifier, board.others, true) : []),
    ...addRepoLines(worktrees, Boolean(board?.addRepo)),
    "",
    ...stayLines(worktrees, Boolean(board?.retarget)),
    ...(board?.merge ? [mergeLine] : []),
    ...(safer ? [saferLine] : []),
    showUiLine,
    ...waitingLines(board?.waitingOn === true, board?.waiting),
    ...(board?.schedules ? [scheduleLine] : []),
    ...(workspace ? [workspaceToolsLineFor(agent)] : []),
    ...(browser ? [browserLine] : []),
    ...devServerLines(devServer),
    repos
      ? `Make them in the same worktrees. ${updatePlanLine(agent)} ${gitDuty(worktrees, Boolean(board?.pullRequest), true, Boolean(board?.openPull))}`
      : updatePlanLine(agent),
    "When you are done, reply with a short summary of what you changed this time.",
  ].join("\n");
}

export function composePrompt(
  message: RunTask,
  worktrees: ReadonlyArray<PromptTree>,
  github: GitHubCli = false,
  browser = false,
  devServer?: DevServer,
  scratch?: Scratch,
  workspace = false,
) {
  const repos = worktrees.length > 0;
  const agent = promptAgent(message.harness);
  return [
    message.brief,
    ...(message.followUp
      ? [
          "",
          repos
            ? "This is a follow-up. Earlier work on this task is already committed in these worktrees. The reviewer now asks:"
            : "This is a follow-up. The reviewer now asks:",
          "",
          message.followUp,
          ...shellLines(message.shell),
          ...switchLines(worktrees),
        ]
      : []),
    ...workLines(
      worktrees,
      scratch,
      "Repos for this task. Each one is a git worktree:",
      addsRepos(message),
      Boolean(message.pullRequest && message.openPull),
    ),
    ...githubLines(github, message.merge === true),
    ...handoffLines(
      message.identifier,
      message.otherTasks,
      Boolean(message.followUp),
    ),
    ...addRepoLines(worktrees, addsRepos(message)),
    "",
    repos
      ? "Make the change the issue asks for, in these repos only. Keep the diff focused and run the checks that cover it."
      : scratchTask(scratch),
    ...stayLines(worktrees, message.retarget === true),
    ...(message.merge ? [mergeLine] : []),
    ...(message.trust === "untrusted" ? [saferLine] : []),
    `${startPlanLine(agent)} If the issue lists acceptance criteria or a checklist, make each item its own plan step with the same wording, so the reviewer sees each one get done.`,
    showUiLine,
    ...waitingLines(message.waitingOn === true, message.waiting),
    ...(message.schedules ? [scheduleLine] : []),
    ...(workspace ? [workspaceToolsLineFor(agent)] : []),
    ...(browser ? [browserLine] : []),
    ...devServerLines(devServer),
    ...(repos
      ? [
          gitDuty(
            worktrees,
            Boolean(message.pullRequest),
            false,
            Boolean(message.openPull),
          ),
        ]
      : []),
    repos
      ? "When you are done, reply with a short summary of what you changed and anything a reviewer should look at."
      : "When you are done, reply with a short summary of what you did.",
  ].join("\n");
}

export function flowPrompt(
  message: RunTask & { readonly step: StepCall },
  worktrees: ReadonlyArray<PromptTree>,
  github: GitHubCli = false,
  browser = false,
  devServer?: DevServer,
  scratch?: Scratch,
  workspace = false,
) {
  const step = message.step;
  const repos = worktrees.length > 0;
  const agent = promptAgent(message.harness);
  const resumed = Boolean(message.resume);
  const building = step.kind === "build";
  const planning = step.kind === "plan";
  const fixing = building ? buildStartLines(step) : [];
  const retrying = step.retry !== undefined && step.retry !== "";
  const opening = resumed
    ? retrying
      ? [step.retry ?? ""]
      : planning
        ? planReviseLines(step.feedback, message.harness)
        : fixing
    : [
        message.brief,
        ...(planning && step.feedback
          ? ["", ...planReviseLines(step.feedback, message.harness)]
          : []),
        ...(fixing.length > 0 ? ["", ...fixing] : []),
        ...(retrying ? ["", step.retry ?? ""] : []),
      ];
  const work =
    retrying && resumed
      ? []
      : planning
        ? resumed
          ? []
          : planStepLinesFor(message.harness)
        : building
          ? fixing.length > 0
            ? []
            : [
                repos
                  ? "Make the change the task asks for, in these repos only. Keep the diff focused."
                  : scratchTask(scratch),
              ]
          : step.kind === "review"
            ? reviewLines(step)
            : testLines(step, Boolean(devServer));
  return [
    ...opening,
    ...(resumed ? switchLines(worktrees) : []),
    ...workLines(
      worktrees,
      scratch,
      resumed
        ? "Repos for this task now. Each one is a git worktree:"
        : "Repos for this task. Each one is a git worktree:",
      building && addsRepos(message),
      building && Boolean(message.pullRequest && message.openPull),
    ),
    ...(readOnlyStep(step)
      ? []
      : githubLines(github, building && message.merge === true)),
    ...(building && !resumed
      ? handoffLines(message.identifier, message.otherTasks, false)
      : []),
    ...(building ? addRepoLines(worktrees, addsRepos(message)) : []),
    "",
    flowLine(step),
    ...work,
    ...stayLines(worktrees, building && message.retarget === true),
    ...(building && message.merge ? [mergeLine] : []),
    ...(message.trust === "untrusted" ? [saferLine] : []),
    ...(building
      ? [
          keepPlanLine(agent),
          showUiLine,
          ...waitingLines(message.waitingOn === true, message.waiting),
          ...(message.schedules ? [scheduleLine] : []),
        ]
      : []),
    ...(workspace ? [workspaceToolsLineFor(agent)] : []),
    ...(browser ? [browserLine] : []),
    ...devServerLines(devServer),
    ...(building && repos ? [flowPushLine] : []),
    ...(building ? buildRepairNote(step) : []),
    ...(building
      ? [
          repos
            ? "When you are done, reply with a short summary of what you changed and anything a reviewer should look at."
            : "When you are done, reply with a short summary of what you did.",
        ]
      : []),
  ].join("\n");
}

export const freshOnMissing = <E, R>(
  message: RunTask,
  run: (message: RunTask) => Effect.Effect<HarnessOutcome, E, R>,
) =>
  run(message).pipe(
    Effect.flatMap((first) =>
      first.missingSession
        ? run({ ...message, resume: undefined })
        : Effect.succeed(first),
    ),
  );

const notMovableText = "Claude isn't running a command or subagent here.";

type PendingAsk =
  | {
      kind: "ask";
      id: string;
      tool: string;
      detail: string;
      description: string | null;
      resolve: (answer: ApproveAnswer) => void;
    }
  | {
      kind: "question";
      id: string;
      questions: AskedQuestion[];
      resolve: (answers: ReadonlyArray<QuestionAnswer> | null) => void;
    };

type Live = {
  fiber: Fiber.Fiber<unknown, unknown> | null;
  harness?: HarnessHandle;
  asks: PendingAsk[];
  github?: { dir: string; expiresAt: number };
  board?: HandoffBoard;
  shown?: number;
  browser?: BrowserState;
  addRepo?: boolean;
  run?: LiveRun;
  adding?: Promise<unknown>;
  publishing?: Promise<unknown>;
};

type LiveShell = {
  shellId: string;
  stop: Deferred.Deferred<void>;
  fiber: Fiber.Fiber<unknown, unknown> | null;
};

type LivePreview = {
  preview: Preview;
  stop: Deferred.Deferred<void>;
  fiber: Fiber.Fiber<unknown, unknown> | null;
};

type WebServer = TaskServer & { framable: boolean; redirect?: string };
type ClaudeServers = { preview: Preview; servers: WebServer[] };

export const makeTaskManager = Effect.fnUntraced(function* (
  outbox: Queue.Queue<RunnerMessage>,
  options: TaskManagerOptions,
) {
  const { layout, reposChanged = Effect.void } = options;
  const env = networkEnv(layout);
  const live = new Map<string, Live>();
  const finished = new Map<string, { at: number; message: TaskFinished }>();
  const finish = (message: TaskFinished) =>
    Effect.suspend(() => {
      finished.set(message.taskId, { at: Date.now(), message });
      return emit(message);
    });
  const recentFinished = () => {
    const now = Date.now();
    for (const [taskId, entry] of finished) {
      if (now - entry.at > replayFor) finished.delete(taskId);
    }
    return [...finished.values()].map((entry) => entry.message);
  };
  const browsing = browserSetting(process.env.POGON_BROWSER);
  const browserNoted = new Set<string>();
  let sandbox: boolean | undefined;
  const masks = taskMasks();
  const emit = (message: RunnerMessage) =>
    Queue.offer(outbox, masks.apply(message));
  const watched = new Set<string>();
  const views = new Map<
    string,
    {
      view: BrowserView;
      state?: BrowserViewState;
      frame?: BrowserViewFrame;
      status?: BrowserViewStatus;
    }
  >();
  const pendingUrls = new Map<string, string>();
  const sendView = (
    taskId: string,
    state: BrowserViewState,
    frame?: BrowserViewFrame,
    note?: string,
  ) => {
    const entry = views.get(taskId);
    if (entry) {
      entry.state = state;
      if (frame) entry.frame = frame;
    }
    if (frame && Queue.sizeUnsafe(outbox) > viewBacklog) return;
    const masked = masks.apply({
      _tag: "TaskBrowserView",
      taskId,
      state,
      ...(frame ? { frame: { ...frame, data: "" } } : {}),
      ...(note ? { note } : {}),
    } satisfies TaskBrowserView);
    Queue.offerUnsafe(
      outbox,
      frame && masked.frame
        ? { ...masked, frame: { ...masked.frame, data: frame.data } }
        : masked,
    );
  };
  const sendStatus = (taskId: string, status: BrowserViewStatus) => {
    const entry = views.get(taskId);
    if (!entry) return;
    entry.status = status;
    Queue.offerUnsafe(
      outbox,
      masks.apply({
        _tag: "TaskBrowserView",
        taskId,
        state: entry.state ?? "live",
        status,
      } satisfies TaskBrowserView),
    );
  };
  const startView = (taskId: string) => {
    const running = views.get(taskId);
    if (running) {
      if (running.frame) sendView(taskId, "live", running.frame);
      else if (running.state) sendView(taskId, running.state);
      if (running.status) sendStatus(taskId, running.status);
      return;
    }
    if (!chromes.running(taskId) && !chromes.starting(taskId)) {
      sendView(taskId, "idle");
      return;
    }
    const entry: { view: BrowserView } = {
      view: {
        input: () => undefined,
        pick: async () => ({ error: pickCopy.closed }),
        driver: () => undefined,
        stop: () => undefined,
      },
    };
    views.set(taskId, entry);
    entry.view = watchBrowser(async () => chromes.endpoint(taskId), {
      state: (state) => sendView(taskId, state),
      frame: (frame) => sendView(taskId, "live", frame),
      status: (status) => sendStatus(taskId, status),
    });
    const url = pendingUrls.get(taskId);
    pendingUrls.delete(taskId);
    if (url) entry.view.input({ _tag: "BrowserNavigate", url });
  };
  const stopView = (taskId: string) => {
    views.get(taskId)?.view.stop();
    views.delete(taskId);
  };
  const chromes = chromeKeeper({
    serving: (taskId) =>
      previews.get(taskId)?.preview.status === "running" ||
      claudeServers.has(taskId),
    changed: (taskId, running) => {
      if (!watched.has(taskId)) return;
      if (running) {
        startView(taskId);
        return;
      }
      stopView(taskId);
      sendView(taskId, "idle");
    },
  });
  yield* Effect.addFinalizer(() =>
    Effect.promise(() => {
      for (const entry of views.values()) entry.view.stop();
      views.clear();
      return chromes.stopAll();
    }),
  );
  const sentDiffs = new Map<string, string>();
  const sendDiffs = (
    taskId: string,
    worktrees: ReadonlyArray<Checkout>,
    committed: boolean,
  ) =>
    repoDiffs(worktrees, committed).pipe(
      Effect.flatMap((diffs) =>
        Effect.forEach(diffs, (diff) => {
          const key = `${taskId}:${diff.repo}`;
          if (sentDiffs.get(key) === diff.patch) return Effect.void;
          sentDiffs.set(key, diff.patch);
          return emit({ _tag: "TaskDiff", taskId, ...diff });
        }),
      ),
      Effect.ignore,
    );
  const showAsk = (taskId: string, task: Live) => {
    const next = task.asks[0];
    if (!next) return;
    Effect.runFork(
      emit(
        next.kind === "question"
          ? {
              _tag: "TaskQuestionAsked",
              taskId,
              question: { id: next.id, questions: next.questions },
            }
          : {
              _tag: "TaskAsked",
              taskId,
              ask: {
                id: next.id,
                tool: next.tool,
                detail: next.detail,
                ...(next.description ? { description: next.description } : {}),
              },
            },
      ),
    );
  };
  const services = yield* Effect.context<Services>();
  const registry = options.harnesses ?? harnessRegistry;
  const attachmentFolder = (taskId: string) =>
    join(taskFolder(options.layout, taskId), "attachments");
  const steerLocks = new Map<string, Semaphore.Semaphore>();
  const steerLock = (taskId: string) => {
    const found = steerLocks.get(taskId);
    if (found) return found;
    const lock = Semaphore.makeUnsafe(1);
    steerLocks.set(taskId, lock);
    return lock;
  };
  const askFor = (
    taskId: string,
    ask: HarnessAsk,
    id: string = crypto.randomUUID(),
  ) =>
    new Promise<ApproveAnswer>((resolve) => {
      const task = live.get(taskId);
      if (!task) return resolve({ allow: false });
      task.asks.push({
        kind: "ask",
        id,
        tool: ask.tool,
        detail: ask.detail,
        description: ask.description ?? null,
        resolve,
      });
      if (task.asks.length === 1) showAsk(taskId, task);
    });
  const questionFor = (
    taskId: string,
    questions: ReadonlyArray<AskedQuestion>,
    id: string = crypto.randomUUID(),
  ) =>
    new Promise<ReadonlyArray<QuestionAnswer> | null>((resolve) => {
      const task = live.get(taskId);
      if (!task) return resolve(null);
      task.asks.push({
        kind: "question",
        id,
        questions: [...questions],
        resolve,
      });
      if (task.asks.length === 1) showAsk(taskId, task);
    });
  const withdraw = (taskId: string, id: string) =>
    Effect.sync(() => {
      const task = live.get(taskId);
      if (!task) return;
      const showing = task.asks[0]?.id === id;
      task.asks = task.asks.filter((entry) => entry.id !== id);
      if (showing) showAsk(taskId, task);
    });
  const pending = <A>(start: (id: string) => Promise<A>, taskId: string) =>
    Effect.callback<A>((resume) => {
      const id = crypto.randomUUID();
      void start(id).then((value) => resume(Effect.succeed(value)));
      return withdraw(taskId, id);
    });

  const repoReplies = new Map<string, Deferred.Deferred<AddRepoReply>>();
  const askRoom = (taskId: string): RoomAsk => {
    const requestId = crypto.randomUUID();
    return (stage, repo) => {
      const key = `${requestId}:${stage}`;
      return Effect.gen(function* () {
        const reply = yield* Deferred.make<AddRepoReply>();
        repoReplies.set(key, reply);
        yield* emit({
          _tag: "AddRepoRequest",
          taskId,
          requestId,
          repo,
          stage,
        });
        return Option.getOrNull(
          yield* Deferred.await(reply).pipe(
            Effect.timeoutOption(roomAnswerTimeout),
          ),
        );
      }).pipe(Effect.ensuring(Effect.sync(() => repoReplies.delete(key))));
    };
  };

  const pullReplies = new Map<string, Deferred.Deferred<PullRequestReply>>();
  const askPullRequest = (
    request: Omit<PullRequestRequest, "_tag" | "requestId">,
  ) => {
    const requestId = crypto.randomUUID();
    return Effect.gen(function* () {
      const reply = yield* Deferred.make<PullRequestReply>();
      pullReplies.set(requestId, reply);
      yield* emit({ _tag: "PullRequestRequest", requestId, ...request });
      return Option.getOrNull(
        yield* Deferred.await(reply).pipe(
          Effect.timeoutOption(pullRequestWait),
        ),
      );
    }).pipe(Effect.ensuring(Effect.sync(() => pullReplies.delete(requestId))));
  };

  const openReplies = new Map<
    string,
    Deferred.Deferred<OpenPullRequestReply>
  >();
  const askOpenPull = (
    request: Omit<OpenPullRequest, "_tag" | "requestId">,
  ) => {
    const requestId = crypto.randomUUID();
    return Effect.gen(function* () {
      const reply = yield* Deferred.make<OpenPullRequestReply>();
      openReplies.set(requestId, reply);
      yield* emit({ _tag: "OpenPullRequest", requestId, ...request });
      return Option.getOrNull(
        yield* Deferred.await(reply).pipe(
          Effect.timeoutOption(pullRequestWait),
        ),
      );
    }).pipe(Effect.ensuring(Effect.sync(() => openReplies.delete(requestId))));
  };

  const mergeReplies = new Map<
    string,
    {
      readonly taskId: string;
      readonly reply: Deferred.Deferred<MergePullRequestReply>;
    }
  >();
  const mergeNow = (taskId: string, input: Record<string, unknown>) =>
    Effect.gen(function* () {
      const task = live.get(taskId);
      if (!task) return { ok: false, text: mergeErrors.notRunning };
      if (!task.run) return { ok: false, text: mergeErrors.preparing };
      if (!task.run.message.merge) {
        return { ok: false, text: mergeErrors.unsupported };
      }
      const read = readMerge(input);
      if (!read.ok) return { ok: false, text: read.message };
      const requestId = crypto.randomUUID();
      const reply = yield* Deferred.make<MergePullRequestReply>();
      mergeReplies.set(requestId, { taskId, reply });
      yield* emit({
        _tag: "MergePullRequest",
        taskId,
        requestId,
        repo: read.repo,
        number: read.number,
        ...(read.method ? { method: read.method } : {}),
      });
      const answer = yield* Deferred.await(reply).pipe(
        Effect.ensuring(Effect.sync(() => mergeReplies.delete(requestId))),
      );
      return mergeAnswer(read, answer);
    });

  const scheduleReplies = new Map<
    string,
    {
      readonly taskId: string;
      readonly reply: Deferred.Deferred<{ ok: boolean; text: string }>;
    }
  >();
  const scheduleNow = (taskId: string, input: Record<string, unknown>) =>
    Effect.gen(function* () {
      if (!live.get(taskId)?.run?.message.schedules) {
        return { ok: false, text: scheduleErrors.notRunning };
      }
      const read = readScheduleTool(input);
      if (!read.ok) return { ok: false, text: read.message };
      const requestId = crypto.randomUUID();
      const reply = yield* Deferred.make<{ ok: boolean; text: string }>();
      scheduleReplies.set(requestId, { taskId, reply });
      const zone = runnerZone();
      yield* emit({
        _tag: "ScheduleRequest",
        taskId,
        requestId,
        ...read.request,
        ...(zone ? { runnerZone: zone } : {}),
      });
      const answer = yield* Deferred.await(reply).pipe(
        Effect.timeoutOption("30 seconds"),
        Effect.ensuring(Effect.sync(() => scheduleReplies.delete(requestId))),
      );
      return Option.getOrElse(answer, () => ({
        ok: false,
        text: scheduleErrors.failed,
      }));
    });

  const ready = new Map<string, boolean>();
  const described = new Map<string, string>();
  const mcp = startMcpServer({
    reports: (taskId) => live.get(taskId)?.run?.message.step?.report === true,
    readOnly: (taskId) => readOnlyStep(live.get(taskId)?.run?.message.step),
    reportFindings: (taskId, input) => {
      if (!live.get(taskId)?.run?.message.step?.report) {
        return {
          ok: false,
          text: "This run doesn't report findings to Pogon.",
        };
      }
      const read = readFindings(taskId, input, Date.now());
      if (!read.ok) return read;
      Effect.runFork(emit(read.message));
      return { ok: true, text: read.text };
    },
    schedules: (taskId) => live.get(taskId)?.run?.message.schedules === true,
    schedule: (taskId, input) =>
      Effect.runPromise(
        scheduleNow(taskId, input).pipe(Effect.provideContext(services)),
      ).catch(() => ({ ok: false, text: scheduleErrors.failed })),
    describePull: (taskId, input) => {
      if (!live.has(taskId)) {
        return { ok: false, text: pullRequestErrors.notRunning };
      }
      const description = readDescription(input);
      if (!description) {
        return {
          ok: false,
          text: "Pass description with the pull request's description.",
        };
      }
      described.set(taskId, description);
      return {
        ok: true,
        text: "Pogon will use this description for the task's pull requests.",
      };
    },
    pullRequest: (taskId, given) => {
      const task = live.get(taskId);
      const kept = described.get(taskId);
      const input =
        kept && readPullRequest(given).summary === undefined
          ? { ...given, description: kept }
          : given;
      if (!task) {
        return Promise.resolve({
          ok: false,
          text: pullRequestErrors.notRunning,
        });
      }
      const current = task.run;
      if (!current) {
        return Promise.resolve({
          ok: false,
          text: pullRequestErrors.preparing,
        });
      }
      if (!current.message.pullRequest) {
        const asked = readPullRequest(input);
        ready.set(taskId, asked.ready);
        return Promise.resolve({
          ok: true,
          text: laterAnswer(
            asked.ready,
            current.worktrees.length > 0 &&
              current.worktrees.every((tree) => Boolean(tree.checkout)),
          ),
        });
      }
      const work = () =>
        Effect.runPromise(
          (current.message.openPull
            ? openAnyPullNow(taskId, current, input)
            : openPullRequestNow(taskId, current, input)
          ).pipe(Effect.provideContext(services)),
        );
      const result = (task.publishing ?? Promise.resolve()).then(work, work);
      task.publishing = result.catch(() => undefined);
      return result.catch(() => ({
        ok: false,
        text: pullRequestErrors.failed,
      }));
    },
    waitsOn: (taskId) => live.get(taskId)?.run?.message.waitingOn === true,
    waitingOn: (taskId, input) => {
      if (!live.has(taskId)) {
        return { ok: false, text: "This task isn't running in Pogon." };
      }
      const read = readWaitingOn(taskId, input, Date.now(), () =>
        crypto.randomUUID().slice(0, 8),
      );
      if (!read.ok) return { ok: false, text: read.text };
      Effect.runFork(emit(read.message));
      return { ok: true, text: read.text };
    },
    merges: (taskId) => live.get(taskId)?.run?.message.merge === true,
    merge: (taskId, input) =>
      Effect.runPromise(
        mergeNow(taskId, input).pipe(Effect.provideContext(services)),
      ).catch(() => ({ ok: false, text: mergeErrors.failed })),
    retargets: (taskId) => live.get(taskId)?.run?.message.retarget === true,
    retarget: (taskId, input) => {
      const task = live.get(taskId);
      if (!task) {
        return Promise.resolve({
          ok: false,
          text: retargetErrorsFor.notRunning,
        });
      }
      const current = task.run;
      if (!current) {
        return Promise.resolve({
          ok: false,
          text: retargetErrorsFor.preparing,
        });
      }
      const work = () =>
        Effect.runPromise(
          retargetNow(taskId, current, input).pipe(
            Effect.provideContext(services),
          ),
        );
      const result = (task.publishing ?? Promise.resolve()).then(work, work);
      task.publishing = result.catch(() => undefined);
      return result.catch(() => ({
        ok: false,
        text: retargetErrorsFor.failed,
      }));
    },
    pullTool: (taskId) => {
      const message = live.get(taskId)?.run?.message;
      if (message?.pullRequest !== true) return "later";
      return message.openPull === true ? "any" : "now";
    },
    handoff: (taskId, input) => {
      const board = live.get(taskId)?.board;
      if (!board) {
        return { ok: false, text: "This task isn't running in Pogon." };
      }
      const read = readHandoff(input, board);
      if (!read.ok) return { ok: false, text: read.message };
      Effect.runFork(
        emit({
          _tag: "TaskHandoffProposed",
          taskId,
          handoff: { id: crypto.randomUUID(), ...read.proposal },
        }),
      );
      return { ok: true, text: handoffReply(read.proposal) };
    },
    addsRepos: (taskId) => live.get(taskId)?.addRepo === true,
    addRepo: (taskId, input) => {
      const task = live.get(taskId);
      if (!task) {
        return Promise.resolve({ ok: false, text: addRepoErrors.notRunning });
      }
      const current = task.run;
      if (!current) {
        return Promise.resolve({ ok: false, text: addRepoErrors.preparing });
      }
      const work = () =>
        Effect.runPromise(
          addRepoToRun({
            options,
            run: current,
            input,
            ask: askRoom(taskId),
            emit,
          }).pipe(Effect.provideContext(services)),
        );
      const result = (task.adding ?? Promise.resolve()).then(work, work);
      task.adding = result.catch(() => undefined);
      return result.catch(() => ({ ok: false, text: addRepoErrors.failed }));
    },
    showUi: (taskId, input) => {
      const task = live.get(taskId);
      if (!task) {
        return { ok: false, text: "This task isn't running in Pogon." };
      }
      const read = readShowUi(input, crypto.randomUUID(), task.shown ?? 0);
      if (!read.ok) return { ok: false, text: read.message };
      task.shown = (task.shown ?? 0) + uiHtmlLength(read.card.options);
      Effect.runFork(emit({ _tag: "TaskProgress", taskId, ui: read.card }));
      return { ok: true, text: showUiReply(read.card) };
    },
    plan: (taskId, steps) => {
      if (live.has(taskId)) {
        Effect.runFork(emit({ _tag: "TaskProgress", taskId, plan: steps }));
      }
    },
    approve: ({ taskId, toolName, input }) => {
      const task = live.get(taskId);
      if (!task) return Promise.resolve({ allow: false });
      return askFor(taskId, {
        tool: toolName,
        detail:
          browserDetail(toolName, input, task.browser) ??
          askDetail(toolName, input),
        description: askDescription(input),
      });
    },
    question: (taskId, input): Promise<Decision> => {
      if (!live.has(taskId)) return Promise.resolve(stoppedDecision);
      const questions = readQuestions(input);
      if (!questions) return Promise.resolve(unreadableDecision);
      return questionFor(taskId, questions).then((answers) =>
        questionDecision(input, answers),
      );
    },
  });
  yield* Effect.addFinalizer(() => Effect.sync(() => mcp.stop()));
  yield* Effect.promise(() => clearRunFiles());
  if (layout.mode === "machine") {
    yield* removeGitHubConfig(rootPath(githubConfigRoot));
    yield* removeStaleProfiles(layout.tasks);
    yield* clearCloudSetups;
  }

  const browserLaunch = (taskId: string) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const profile = path.join(
        taskFolder(layout, taskId),
        browserProfileFolder,
      );
      const executable = yield* findBrowser(browsing);
      if (executable && sandbox === undefined) sandbox = yield* sandboxWorks;
      return safeSegment(taskId)
        ? browserPlan({
            setting: browsing,
            local: layout.mode === "local",
            executable,
            profile,
            sandbox: sandbox ?? true,
          })
        : ({ kind: "off" } satisfies BrowserPlan);
    });
  const prepareBrowser = (taskId: string) =>
    Effect.gen(function* () {
      const plan = yield* browserLaunch(taskId);
      if (plan.kind !== "ready") return plan;
      chromes.hold(taskId, "run");
      const port = yield* Effect.promise(() =>
        chromes.start(taskId, plan.launch),
      );
      if (port === null) {
        chromes.release(taskId, "run");
        return { kind: "missing", note: browserFailed } satisfies BrowserPlan;
      }
      return {
        kind: "server" as const,
        server: browserServer({
          launcher: browserLauncher(findNpx(), process.execPath),
          port,
        }),
      };
    });
  const openBrowserPage = (taskId: string, url: string) =>
    Effect.gen(function* () {
      const view = views.get(taskId)?.view;
      if (view && chromes.running(taskId)) {
        view.input({ _tag: "BrowserNavigate", url });
        return;
      }
      pendingUrls.set(taskId, url);
      if (chromes.running(taskId) || chromes.starting(taskId)) {
        if (watched.has(taskId)) startView(taskId);
        return;
      }
      const plan = yield* browserLaunch(taskId);
      if (plan.kind !== "ready") {
        pendingUrls.delete(taskId);
        if (watched.has(taskId)) {
          sendView(
            taskId,
            "idle",
            undefined,
            plan.kind === "missing"
              ? plan.note
              : "Claude's browser is off on this machine.",
          );
        }
        return;
      }
      pendingUrls.delete(taskId);
      if (watched.has(taskId)) sendView(taskId, "waiting");
      const port = yield* Effect.promise(() =>
        chromes.start(taskId, plan.launch, url),
      );
      if (port === null && watched.has(taskId)) {
        sendView(taskId, "idle", undefined, browserNotStarted);
      }
    });
  const pickElement = (taskId: string, input: BrowserPick) => {
    const reply = (result: PickResult) =>
      Queue.offerUnsafe(
        outbox,
        pickReply(taskId, input.requestId, result) satisfies TaskBrowserPicked,
      );
    const entry = views.get(taskId);
    if (!entry) {
      reply({ error: pickCopy.closed });
      return;
    }
    entry.view
      .pick(input.x, input.y, (text) => masks.get(taskId)?.mask(text) ?? text)
      .then(reply, () => reply({ error: pickCopy.unreadable }));
  };
  const controlBrowser = (message: BrowserControl) =>
    Effect.gen(function* () {
      const { taskId, input } = message;
      if (!safeSegment(taskId)) return;
      if (input._tag === "BrowserPick") {
        pickElement(taskId, input);
        return;
      }
      if (input._tag === "BrowserNavigate") {
        const url = browserNavigable(input.url);
        if (!url) return;
        yield* Effect.forkDetach(
          openBrowserPage(taskId, url).pipe(Effect.provideContext(services)),
        );
        return;
      }
      views.get(taskId)?.view.input(input);
    });
  const shells = new Map<string, LiveShell>();
  yield* Effect.addFinalizer(() =>
    Fiber.interruptAll(
      [...shells.values()].flatMap((shell) =>
        shell.fiber ? [shell.fiber] : [],
      ),
    ),
  );
  const previews = new Map<string, LivePreview>();
  yield* Effect.addFinalizer(() =>
    Fiber.interruptAll(
      [...previews.values()].flatMap((entry) =>
        entry.fiber ? [entry.fiber] : [],
      ),
    ),
  );
  if (layout.mode === "local") {
    yield* Effect.addFinalizer(() =>
      Fiber.interruptAll(
        [...live.values()].flatMap((task) => (task.fiber ? [task.fiber] : [])),
      ),
    );
  }
  const claudeServers = new Map<string, ClaudeServers>();
  const ownPids: ReadonlySet<number> = new Set([process.pid]);
  const quietServers = new Map<string, number>();
  const webServers = Effect.fnUntraced(function* (
    servers: ReadonlyArray<TaskServer>,
  ) {
    const web: WebServer[] = [];
    for (const server of servers) {
      const key = `${server.pids.join(",")}:${server.port}`;
      const quietAt = quietServers.get(key);
      if (quietAt !== undefined && Date.now() - quietAt < quietServerRetryMs) {
        continue;
      }
      const checked = yield* httpCheck(server.port);
      if (checked) {
        quietServers.delete(key);
        web.push({ ...server, ...checked });
      } else {
        quietServers.set(key, Date.now());
      }
    }
    return web;
  });
  const watchServers = Effect.gen(function* () {
    while (true) {
      yield* Effect.sleep(serverScanEvery);
      const found = yield* scanServers(layout.tasks, ownPids, (folder) =>
        folderTask(layout, folder),
      );
      const seen = new Set<string>();
      for (const [taskId, servers] of found) {
        if (previews.has(taskId)) continue;
        const web = yield* webServers(servers);
        if (web.length === 0) continue;
        seen.add(taskId);
        const shown = web.slice(0, maxPreviewUrls);
        const urls = shown.map((server) => `http://localhost:${server.port}/`);
        const unframed = shown
          .filter((server) => !server.framable)
          .map((server) => ({
            origin: `http://localhost:${server.port}`,
            ...(server.redirect ? { redirect: server.redirect } : {}),
          }));
        const known = claudeServers.get(taskId);
        if (
          known &&
          known.preview.urls.join(" ") === urls.join(" ") &&
          JSON.stringify(known.preview.unframed ?? []) ===
            JSON.stringify(unframed)
        ) {
          known.servers = web;
          continue;
        }
        const preview: Preview = {
          id: known?.preview.id ?? crypto.randomUUID(),
          status: "running",
          source: "claude",
          startedAt: known?.preview.startedAt ?? Date.now(),
          urls,
          ...(unframed.length > 0 ? { unframed } : {}),
          output: "",
        };
        claudeServers.set(taskId, { preview, servers: web });
        yield* emit({ _tag: "TaskPreview", taskId, preview });
      }
      for (const [taskId, known] of claudeServers) {
        if (seen.has(taskId)) continue;
        claudeServers.delete(taskId);
        if (previews.has(taskId)) continue;
        yield* emit({
          _tag: "TaskPreview",
          taskId,
          preview: { ...known.preview, status: "stopped" },
        });
      }
      const present = new Set(
        [...found.values()].flatMap((servers) =>
          servers.map((server) => `${server.pids.join(",")}:${server.port}`),
        ),
      );
      for (const key of quietServers.keys()) {
        if (!present.has(key)) quietServers.delete(key);
      }
    }
  });
  const watcher = yield* Effect.forkDetach(watchServers);
  yield* Effect.addFinalizer(() => Fiber.interrupt(watcher));
  const devServer = (taskId: string): DevServer | undefined => {
    const running = previews.get(taskId)?.preview;
    const url = running?.status === "running" ? running.urls[0] : undefined;
    if (!url) return undefined;
    return {
      url,
      ...(running?.command ? { command: running.command } : {}),
      ...(running && adopted.has(running.id) ? { adopted: true } : {}),
    };
  };

  const runAgent = Effect.fnUntraced(function* (
    message: RunTask,
    worktrees: ReadonlyArray<Checkout>,
    githubDir?: string,
    memory?: string,
    setup?: CloudSetup,
    attachmentDir?: string,
    plain?: string,
  ) {
    const harness = harnessFor(registry, message.harness);
    if (!harness) {
      return yield* new TaskError({
        message: `This Pogon can't run ${harnessLabel(message.harness)} yet. Update Pogon, then retry.`,
      });
    }
    const scratch = taskFolder(layout, message.taskId);
    const claude = harness.id === "claude";
    const inScratch =
      !plain &&
      (worktrees.length === 0 ||
        (claude &&
          message.resume !== undefined &&
          !message.dir &&
          (yield* sessionIn(scratch, message.resume))));
    const [primary] = worktrees;
    const others = inScratch ? worktrees : worktrees.slice(1);
    const adds = addsRepos(message);
    if (
      inScratch &&
      Option.isNone(yield* scratchFolder(layout, message.taskId, []))
    ) {
      return yield* new TaskError({
        message: "Pogon couldn't make this task's folder.",
      });
    }
    const dir = message.dir;
    const worktree = message.worktree;
    const inWorktree =
      primary !== undefined &&
      worktree !== undefined &&
      (primary.path === worktree || primary.path.startsWith(`${worktree}/`));
    const checkoutPath = inWorktree
      ? worktree
      : primary && dir && options.checkout
        ? Option.getOrElse(
            yield* options.checkout(primary.repo),
            () => primary.path,
          )
        : (primary?.path ?? scratch);
    const cwd = plain
      ? plain
      : inScratch || !primary
        ? scratch
        : yield* sessionCwd(primary.path, checkoutPath, dir);
    const promptScratch: Scratch = plain
      ? { plain, git: yield* exists(join(plain, ".git")) }
      : scratch;
    const browser = yield* prepareBrowser(message.taskId);
    if (browser.kind === "missing" && !browserNoted.has(message.taskId)) {
      browserNoted.add(message.taskId);
      yield* emit({
        _tag: "TaskProgress",
        taskId: message.taskId,
        text: browser.note,
      });
    }
    const server = browser.kind === "server" ? browser.server : undefined;
    const pages = browserState();
    const owner = live.get(message.taskId);
    if (owner) owner.browser = pages;
    const workspace =
      message.mcp && options.attachments
        ? {
            url: mcpUrl(options.attachments.url),
            token: Redacted.value(message.mcp.token),
          }
        : undefined;
    const safer = message.trust === "untrusted";
    const foreignCode = safer && foreignCheckout(worktrees);
    const asked = message.step
      ? null
      : leadingCommand(message.followUp ?? message.brief);
    const plan = commandPlan(
      message,
      asked && options.commands
        ? yield* options.commands.match(harness.id, asked, cwd)
        : null,
    );
    const said = plan.kind === "alone" ? message : plan.message;
    const composed =
      plan.kind === "alone"
        ? plan.text
        : message.step
          ? flowPrompt(
              { ...message, step: message.step },
              worktrees,
              githubDir ? (message.github?.writes ?? true) : false,
              Boolean(server),
              devServer(message.taskId),
              promptScratch,
              Boolean(workspace),
            )
          : said.resume && said.followUp
            ? followUpPrompt(
                said.followUp,
                worktrees,
                message.shell,
                githubDir ? (message.github?.writes ?? true) : false,
                {
                  identifier: message.identifier,
                  others: message.otherTasks ?? [],
                  addRepo: adds,
                  ...(message.pullRequest ? { pullRequest: true } : {}),
                  ...(message.openPull ? { openPull: true } : {}),
                  ...(message.retarget ? { retarget: true } : {}),
                  ...(message.merge ? { merge: true } : {}),
                  ...(message.waitingOn ? { waitingOn: true } : {}),
                  ...(message.waiting ? { waiting: message.waiting } : {}),
                  ...(message.schedules ? { schedules: true } : {}),
                },
                Boolean(server),
                devServer(message.taskId),
                promptScratch,
                Boolean(workspace),
                safer,
                message.harness,
              )
            : composePrompt(
                said,
                worktrees,
                githubDir ? (message.github?.writes ?? true) : false,
                Boolean(server),
                devServer(message.taskId),
                promptScratch,
                Boolean(workspace),
              );
    const prompt = plan.kind === "last" ? composed.trim() : composed;
    const command = plan.kind === "last" ? plan.command : undefined;
    const fs = yield* FileSystem.FileSystem;
    if (claude && attachmentDir) {
      yield* fs
        .makeDirectory(attachmentDir, { recursive: true })
        .pipe(Effect.ignore);
    }
    const attachments = attachmentDir
      ? yield* Effect.filter(
          attachedFiles(
            command ? `${prompt}\n${command}` : prompt,
            attachmentDir,
          ),
          (file) => fs.exists(file).pipe(Effect.orElseSucceed(() => false)),
        )
      : [];
    const access = mcp.grant(message.taskId);
    const spec = runSpec(message, {
      prompt,
      ...(command ? { command } : {}),
      cwd,
      worktrees,
      addDirs: sessionDirs(others, scratch, adds && !inScratch),
      attachments,
      ...(attachmentDir ? { attachmentDir } : {}),
      place: layout.mode,
      mcpUrl: access.url,
      mcpSecret: access.secret,
      hookUrl: access.hookUrl,
      ownMcp: layout.mode === "local" || setup?.connectors === true,
      ...(setup?.mcpFile ? { mcpFile: setup.mcpFile } : {}),
      ...(workspace ? { workspace } : {}),
      ...(server ? { browser: { server, pages } } : {}),
      ...(memory ? { memory } : {}),
      foreignCode,
      env: {
        base: process.env,
        ...(setup?.variables ? { variables: setup.variables } : {}),
        ...(githubDir ? { githubConfig: githubDir } : {}),
      },
    });
    const taskId = message.taskId;
    const lastChanges = yield* Ref.make(0);
    let shots = 0;
    const onEvent = (event: HarnessEvent) =>
      Effect.gen(function* () {
        switch (event.kind) {
          case "session":
            yield* emit({ _tag: "TaskProgress", taskId, sessionId: event.id });
            return;
          case "text":
            yield* emit({ _tag: "TaskProgress", taskId, text: event.text });
            return;
          case "thought":
            yield* emit({ _tag: "TaskProgress", taskId, thought: event.text });
            return;
          case "plan":
            yield* emit({ _tag: "TaskProgress", taskId, plan: event.steps });
            return;
          case "background":
            yield* emit({
              _tag: "TaskProgress",
              taskId,
              background: event.work,
            });
            return;
          case "idle":
            yield* emit({ _tag: "TaskProgress", taskId, idle: event.idle });
            return;
          case "steer":
            yield* emit({
              _tag: "TaskSteer",
              taskId,
              id: event.id,
              state: event.state,
            });
            return;
          case "handoff":
            yield* Effect.forkDetach(adoptServer(taskId, event.servers));
            return;
          case "tool": {
            if (isBrowserTool(event.line.tool)) {
              views.get(taskId)?.view.driver("claude");
            }
            yield* emit({ _tag: "TaskProgress", taskId, tool: event.line });
            const now = yield* Clock.currentTimeMillis;
            if (
              event.edits &&
              now - (yield* Ref.get(lastChanges)) > changesEvery
            ) {
              yield* Ref.set(lastChanges, now);
              const changes = yield* repoChanges(worktrees).pipe(
                Effect.orElseSucceed((): RepoChange[] => []),
              );
              if (changes.length > 0) {
                yield* emit({ _tag: "TaskProgress", taskId, changes });
              }
              yield* sendDiffs(taskId, worktrees, false);
            }
            return;
          }
          case "toolResult":
            yield* emit({
              _tag: "TaskProgress",
              taskId,
              toolResult: event.result,
            });
            if (event.screenshot && shots < maxScreenshotsSent) {
              shots += 1;
              yield* emit({
                _tag: "TaskProgress",
                taskId,
                screenshot: { id: event.result.id, ...event.screenshot },
              });
            }
            return;
        }
      }).pipe(Effect.provideContext(services));
    const sink: HarnessSink = {
      emit: onEvent,
      started: (handle) =>
        Effect.gen(function* () {
          if (!owner) return;
          owner.harness = handle;
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              if (owner.harness === handle) delete owner.harness;
            }),
          );
        }),
      ask: (ask) => pending((id) => askFor(taskId, ask, id), taskId),
      question: (questions) =>
        pending((id) => questionFor(taskId, questions, id), taskId),
    };
    return yield* harness
      .run(spec, sink)
      .pipe(
        Effect.ensuring(Effect.sync(access.revoke)),
        Effect.ensuring(
          server
            ? Effect.sync(() => chromes.release(message.taskId, "run"))
            : Effect.void,
        ),
      );
  });

  const inCheckouts = new Set<string>();
  const claims = new Map<string, string[]>();

  const checkoutDir = Effect.fnUntraced(function* (
    target: RepoTarget,
    dir: string | undefined,
    worktree?: string,
  ) {
    const path = yield* Path.Path;
    const found = options.checkout
      ? yield* options.checkout(target.repo, true)
      : Option.none<string>();
    if (
      Option.isNone(found) ||
      !(yield* exists(path.join(found.value, ".git")))
    ) {
      return null;
    }
    const root = worktree
      ? ((yield* linkedWorktree(found.value, worktree)) ?? found.value)
      : found.value;
    return dir ? yield* sessionTree(root, dir) : root;
  });

  const memoryFolder = (taskId: string) => taskFolder(layout, taskId);

  const rememberCheckouts = (
    taskId: string,
    worktrees: ReadonlyArray<Checkout>,
  ) =>
    Effect.gen(function* () {
      const entries: Record<string, CheckoutMemory> = {};
      for (const tree of worktrees) {
        const memory = yield* rememberCheckout(tree, env);
        if (memory) entries[tree.repo] = memory;
      }
      if (Object.keys(entries).length > 0) {
        yield* saveMemory(memoryFolder(taskId), entries);
      }
    }).pipe(Effect.ignore);

  const prepareCheckouts = Effect.fnUntraced(function* (
    message: RunTask,
    claimed: string[],
  ) {
    const worktrees: Checkout[] = [];
    const notes: string[] = [];
    const memory = yield* loadMemory(memoryFolder(message.taskId));
    for (const target of message.repos) {
      const first = target === message.repos[0];
      const dir = yield* checkoutDir(
        target,
        first ? message.dir : undefined,
        first ? message.worktree : undefined,
      );
      const local = isLocalRepo(target.repo);
      if (!dir) {
        return yield* new TaskError({
          message: local
            ? folderErrors.notLinked(target.repo)
            : `There's no checkout of ${target.repo} on this Mac. Run pogon repo add <path>, or run the task in a worktree.`,
        });
      }
      if (inCheckouts.has(dir)) {
        return yield* new TaskError({
          message: `Another task is already running in your checkout of ${target.repo}. Wait for it to finish, or run this task in a worktree.`,
        });
      }
      inCheckouts.add(dir);
      claimed.push(dir);
      const remembered = memory[target.repo];
      const prepared = yield* prepareCheckout({
        target,
        dir,
        fetch: !continuesTask(message),
        env,
        trusted: true,
        ...(local ? { local: true } : {}),
        ...(remembered ? { memory: remembered } : {}),
      });
      if (prepared.note) notes.push(prepared.note);
      worktrees.push(prepared.tree);
    }
    return { worktrees, notes };
  });

  const pushTarget = Effect.fnUntraced(function* (
    path: string,
    branch: string,
    stage: string | undefined,
    anchor: string | null,
  ) {
    if (!stage) {
      return {
        ...failureFields(yield* pushBranch({ path, branch }, env)),
        head: null,
        base: null,
      };
    }
    if (!anchor) {
      return {
        error: `Pogon lost track of where this run started on ${branch}, so it didn't push.`,
        head: null,
        base: null,
      };
    }
    const synced = yield* syncOnto(path, branch, anchor, env).pipe(
      Effect.map((value) => ({ ok: true as const, ...value })),
      Effect.catch((error) =>
        Effect.succeed({ ok: false as const, message: error.message }),
      ),
    );
    if (!synced.ok) return { error: synced.message, head: null, base: null };
    const failed = yield* pushBranch(
      { path, branch: syncBranch(stage, synced.head) },
      env,
    );
    return { ...failureFields(failed), head: synced.head, base: synced.base };
  });

  const publishTree = Effect.fnUntraced(function* (input: {
    readonly taskId: string;
    readonly path: string;
    readonly branch: string;
    readonly publish: string | undefined;
    readonly bases: ReadonlyArray<string | undefined>;
    readonly onName?: (branch: string) => Effect.Effect<void>;
  }) {
    const named = yield* publishName({
      path: input.path,
      branch: input.branch,
      publish: input.publish,
      taskId: input.taskId,
      bases: input.bases,
      env,
    }).pipe(
      Effect.map((value) => ({ ok: true as const, ...value })),
      Effect.catch((error) =>
        Effect.succeed({ ok: false as const, message: error.message }),
      ),
    );
    if (!named.ok) {
      return {
        branch: input.branch,
        error: named.message,
        via: null,
        head: null,
      };
    }
    if (input.onName) yield* input.onName(named.branch);
    const pushed = yield* pushPublished({
      path: input.path,
      branch: named.branch,
      stage: input.publish ?? fallbackPublish(input.taskId),
      env,
    }).pipe(
      Effect.catch((error) =>
        Effect.succeed({ error: error.message, via: null, head: null }),
      ),
    );
    return { branch: named.branch, ...pushed };
  });

  type Pushed = { readonly error: string | null; readonly output?: string };

  const outputOf = (done: Pushed) =>
    done.output ? { pushOutput: done.output } : {};

  const resultOutput = (done: Pushed) =>
    done.output ? { output: done.output } : {};

  const publishOne = (
    taskId: string,
    worktrees: ReadonlyArray<Checkout>,
    change: RepoChange,
    open: boolean,
  ) => {
    const tree = worktrees.find((entry) => entry.repo === change.repo);
    const skipped = { change, empty: false };
    if (!tree) return Effect.succeed(skipped);
    const pushLine = (target: string) =>
      emit({
        _tag: "TaskProgress",
        taskId,
        tool: {
          tool: "Push",
          target,
          ...(worktrees.length > 1 ? { repo: tree.repo } : {}),
        },
      }).pipe(Effect.asVoid);
    if (tree.local) {
      if (open || !change.commit || !pushesOnItsOwn(tree)) {
        return Effect.succeed(skipped);
      }
      return Effect.gen(function* () {
        if (!(yield* hasOrigin(tree.path))) return skipped;
        yield* pushLine(tree.branch);
        const done = yield* pushLocal(tree.path, env).pipe(
          Effect.catch((error) =>
            Effect.succeed({ branch: tree.branch, error: error.message }),
          ),
        );
        if (done.error) {
          return {
            change: {
              ...change,
              pushed: false,
              pushError: done.error,
              ...("output" in done && done.output
                ? { pushOutput: done.output }
                : {}),
            },
            empty: false,
          };
        }
        return {
          change: {
            ...change,
            ...(done.branch ? { branch: done.branch } : {}),
            pushed: true,
            ...("head" in done && done.head ? { commit: done.head } : {}),
          },
          empty: false,
        };
      });
    }
    if (!change.commit && !(open && tree.checkout)) {
      return Effect.succeed({ change, empty: open });
    }
    return Effect.gen(function* () {
      if (tree.checkout) {
        const done = yield* publishCheckout({
          tree,
          taskId,
          open,
          during: true,
          env,
          onName: pushLine,
        });
        if (done.empty) return { change, empty: true };
        if (done.error) {
          return {
            change: {
              ...change,
              branch: done.branch,
              pushed: false,
              pushError: done.error,
              ...outputOf(done),
            },
            empty: false,
          };
        }
        return {
          change: {
            ...change,
            branch: done.branch,
            ...(done.base ? { base: done.base } : {}),
            pushed: true,
            ...(done.head ? { commit: done.head } : {}),
          },
          empty: false,
        };
      }
      if (!tree.stage) {
        const done = yield* publishTree({
          taskId,
          path: tree.path,
          branch: tree.branch,
          publish: tree.publish,
          bases: treeBases(tree),
          onName: (branch) =>
            Effect.gen(function* () {
              tree.branch = branch;
              yield* pushLine(branch);
            }),
        });
        const { via: _, ...rest } = change;
        if (done.error) {
          return {
            change: {
              ...rest,
              branch: done.branch,
              pushed: false,
              pushError: done.error,
              ...outputOf(done),
            },
            empty: false,
          };
        }
        return {
          change: {
            ...rest,
            branch: done.branch,
            pushed: true,
            ...(done.head ? { commit: done.head } : {}),
            ...(done.via ? { via: done.via } : {}),
          },
          empty: false,
        };
      }
      yield* pushLine(tree.branch);
      const pushed = yield* pushTarget(
        tree.path,
        tree.branch,
        tree.stage,
        tree.anchor,
      );
      if (pushed.base) {
        tree.base = pushed.base;
        tree.anchor = pushed.base;
        delete tree.resolved;
      }
      if (pushed.error) {
        return {
          change: {
            ...change,
            pushed: false,
            pushError: pushed.error,
            ...outputOf(pushed),
          },
          empty: false,
        };
      }
      return {
        change: {
          ...change,
          pushed: true,
          ...(pushed.head ? { commit: pushed.head } : {}),
        },
        empty: false,
      };
    }).pipe(
      Effect.catch((error) =>
        Effect.succeed({
          change: { ...change, pushed: false, pushError: error.message },
          empty: false,
        }),
      ),
    );
  };

  const publish = (
    taskId: string,
    worktrees: ReadonlyArray<Checkout>,
    changes: ReadonlyArray<RepoChange>,
  ) =>
    Effect.forEach(changes, (change) =>
      publishOne(taskId, worktrees, change, false).pipe(
        Effect.map((done) => done.change),
      ),
    );

  const publishNow = Effect.fnUntraced(function* (
    taskId: string,
    current: LiveRun,
    asked: OwnPull,
  ) {
    const { message, worktrees } = current;
    ready.set(taskId, asked.ready);
    const changes = yield* repoChanges(worktrees, leftoverCommit(message));
    const picked = asked.repo
      ? changes.filter((change) => change.repo === asked.repo)
      : changes;
    const done = yield* Effect.forEach(picked, (change) =>
      publishOne(taskId, worktrees, change, true),
    );
    const empty = new Set(
      done.filter((entry) => entry.empty).map((entry) => entry.change.repo),
    );
    const reply = yield* askPullRequest({
      taskId,
      ready: asked.ready,
      ...(asked.summary ? { summary: asked.summary } : {}),
      changes: done.map((entry) => entry.change),
      ...(asked.base ? { base: asked.base } : {}),
    });
    if (!reply) return { ok: false, text: pullRequestErrors.timeout };
    if (!reply.changes) {
      return { ok: false, text: reply.error ?? pullRequestErrors.failed };
    }
    return pullRequestAnswer({
      changes: reply.changes,
      empty,
      ready: asked.ready,
    });
  });

  const openPullRequestNow = Effect.fnUntraced(function* (
    taskId: string,
    current: LiveRun,
    input: Record<string, unknown>,
  ) {
    if (current.worktrees.length === 0) {
      return { ok: false, text: pullRequestErrors.noRepo };
    }
    return yield* publishNow(taskId, current, {
      kind: "own",
      ...readPullRequest(input),
    });
  });

  const openAnyPullNow = Effect.fnUntraced(function* (
    taskId: string,
    current: LiveRun,
    input: Record<string, unknown>,
  ) {
    const read = readPullAsk(input, current.worktrees);
    if (!read.ok) return { ok: false, text: read.message };
    const asked = read.ask;
    if (asked.kind === "own") return yield* publishNow(taskId, current, asked);
    const reply = yield* askOpenPull({
      taskId,
      repo: asked.repo,
      head: asked.head,
      ready: asked.ready,
      ...(asked.at ? { at: asked.at } : {}),
      ...(asked.base ? { base: asked.base } : {}),
      ...(asked.title ? { title: asked.title } : {}),
      ...(asked.summary ? { summary: asked.summary } : {}),
    });
    if (!reply) return { ok: false, text: pullRequestErrors.quiet };
    if (reply.pushed) return { ok: true, text: pushedAnswer(reply.pushed) };
    if (!reply.pull) {
      return {
        ok: false,
        text: openRefused(reply.error ?? pullRequestErrors.failed),
      };
    }
    return { ok: true, text: openedAnswer(reply.pull, asked) };
  });

  const publishCommit = Effect.fnUntraced(function* (message: PublishCommit) {
    const { taskId, requestId, branch } = message;
    const reply = (
      fields: { sha: string; pushed: boolean } | { error: string },
    ) =>
      emit({ _tag: "CommitPublished", taskId, requestId, branch, ...fields });
    const current = live.get(taskId)?.run;
    if (!current) {
      return yield* reply({ error: publishCommitErrors.notRunning });
    }
    const tree = current.worktrees.find(
      (entry) => entry.repo.toLowerCase() === message.repo.toLowerCase(),
    );
    if (!tree) {
      return yield* reply({
        error: publishCommitErrors.notTaskRepo(message.repo),
      });
    }
    const masker = masks.get(taskId);
    const done = yield* publishLocalCommit({
      path: tree.path,
      repo: tree.repo,
      sha: message.sha,
      branch,
      env,
      secret: (text) => Boolean(masker && masker.mask(text) !== text),
      onPush: (target) =>
        emit({
          _tag: "TaskProgress",
          taskId,
          tool: {
            tool: "Push",
            target,
            ...(current.worktrees.length > 1 ? { repo: tree.repo } : {}),
          },
        }).pipe(Effect.asVoid),
    });
    yield* reply(done);
  });

  const retargetNow = Effect.fnUntraced(function* (
    taskId: string,
    current: LiveRun,
    input: Record<string, unknown>,
  ) {
    if (!current.message.retarget) {
      return { ok: false, text: retargetErrorsFor.unsupported };
    }
    const read = readRetarget(input, current.worktrees);
    if (!read.ok) return { ok: false, text: read.message };
    const tree = current.worktrees.find((entry) => entry.repo === read.repo);
    if (!tree) return { ok: false, text: retargetErrorsFor.notRunning };
    const from = tree.from;
    const moved = yield* retargetTree({
      repo: tree.repo,
      path: tree.path,
      branch: tree.branch,
      anchor: tree.anchor,
      runStart: tree.runStart,
      publish: tree.publish,
      base: read.base,
      env: networkEnv(layout),
    }).pipe(
      Effect.catch((error) =>
        Effect.succeed({
          ok: false as const,
          message: error.message,
          reason: error.message,
        }),
      ),
    );
    if (!moved.ok) return { ok: false, text: moved.message };
    const done = moved.value;
    applyRetarget(tree, done);
    const index = current.targets.findIndex(
      (target) => target.repo === tree.repo,
    );
    const target = current.targets[index];
    if (target) {
      const { branch: _, ...rest } = target;
      current.targets[index] = {
        ...rest,
        ...(done.branch ? { branch: done.branch } : {}),
        start: { kind: "branch", ref: done.base },
      };
    }
    const changes = yield* repoChanges(current.worktrees).pipe(
      Effect.orElseSucceed((): RepoChange[] => []),
    );
    yield* emit({
      _tag: "TaskProgress",
      taskId,
      text: retargetNote({ repo: tree.repo, from, done, by: "claude" }),
      ...(changes.length > 0 ? { changes } : {}),
    });
    const facts = {
      repo: tree.repo,
      from,
      base: done.base,
      commits: done.commits,
      branch: done.branch,
    };
    if (!done.replaces) return { ok: true, text: retargetAnswer(facts) };
    const change = changes.find((entry) => entry.repo === tree.repo);
    if (!change) return { ok: true, text: retargetAnswer(facts) };
    const published = yield* publishOne(
      taskId,
      current.worktrees,
      change,
      true,
    );
    const reply = yield* askPullRequest({
      taskId,
      ready: false,
      changes: [published.change],
      base: done.base,
    });
    if (!reply) return { ok: false, text: retargetErrorsFor.timeout };
    if (!reply.changes) {
      return { ok: false, text: reply.error ?? retargetErrorsFor.failed };
    }
    const after = reply.changes.find((entry) => entry.repo === tree.repo);
    return {
      ok: Boolean(after?.pr),
      text: retargetAnswer({
        ...facts,
        ...(after ? { change: after } : {}),
        replaces: done.replaces,
      }),
    };
  });

  const openGitHub = (message: RunTask) =>
    Effect.gen(function* () {
      const access = message.github;
      const task = live.get(message.taskId);
      if (!access || layout.mode !== "machine" || !task) return undefined;
      const dir = githubConfigDir(message.taskId);
      const written = yield* writeGitHubConfig(message.taskId, access).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
      if (!written) {
        yield* removeGitHubConfig(dir);
        return undefined;
      }
      task.github = { dir, expiresAt: access.expiresAt };
      return dir;
    });

  const closeGitHub = (taskId: string, dir: string | undefined) =>
    Effect.gen(function* () {
      if (!dir) return;
      const task = live.get(taskId);
      if (task) delete task.github;
      yield* removeGitHubConfig(dir);
    });

  const refreshGitHub = (taskId: string) =>
    Effect.forever(
      Effect.gen(function* () {
        const expiresAt = live.get(taskId)?.github?.expiresAt ?? 0;
        const now = yield* Clock.currentTimeMillis;
        yield* Effect.sleep(Duration.millis(refreshDelay(expiresAt, now)));
        yield* emit({ _tag: "GitHubTokenRequest", taskId });
      }),
    );

  type Outcome = HarnessOutcome;

  const runTask = (received: RunTask) =>
    Effect.gen(function* () {
      nameTaskFolder(options.layout, received.taskId, received.identifier);
      if (!(yield* settledFollowUp(options.layout, received))) {
        yield* emit({
          _tag: "TaskProgress",
          taskId: received.taskId,
          phase: "preparing",
        });
      }
      const attachmentDir = attachmentFolder(received.taskId);
      const message = yield* localAttachments(
        options.attachments,
        attachmentDir,
        received,
      );
      const claimed: string[] = [];
      claims.set(message.taskId, claimed);
      const plain =
        layout.mode === "local" ? yield* plainFolder(options, message) : null;
      if (plain) {
        if (inCheckouts.has(plain)) {
          return yield* new TaskError({ message: localErrors.busy(plain) });
        }
        inCheckouts.add(plain);
        claimed.push(plain);
      }
      const { worktrees, notes } = plain
        ? {
            worktrees: [] as Checkout[],
            notes:
              !message.checkout && (yield* exists(join(plain, ".git")))
                ? [localErrors.unborn(plain)]
                : ([] as string[]),
          }
        : message.checkout && layout.mode === "local"
          ? yield* prepareCheckouts(message, claimed)
          : yield* prepareRepos(options, message);
      const owner = live.get(message.taskId);
      if (owner) {
        owner.run = { message, targets: [...message.repos], worktrees };
      }
      const context =
        message.checkout || layout.mode !== "local"
          ? noContext
          : yield* worktreeContext(options, worktrees);
      const cloud =
        layout.mode === "machine"
          ? yield* cloudSetup(options.attachments, {
              taskId: message.taskId,
              taskFolder: taskFolder(layout, message.taskId),
              trees: worktrees,
            })
          : {};
      const setup = cloud.setup;
      masks.set(message.taskId, yield* runMasker(worktrees, setup?.secrets));
      const memory = context.memory ?? setup?.memory?.folder;
      const setupLine = yield* newSetupNote(
        taskFolder(layout, message.taskId),
        cloud.note,
      );
      for (const text of [
        ...notes,
        ...context.notes,
        ...(setupLine ? [setupLine] : []),
      ]) {
        yield* emit({ _tag: "TaskProgress", taskId: message.taskId, text });
      }
      const initial = yield* repoChanges(worktrees).pipe(
        Effect.orElseSucceed((): RepoChange[] => []),
      );
      yield* emit({
        _tag: "TaskProgress",
        taskId: message.taskId,
        phase: "running",
        ...(initial.length > 0 ? { changes: initial } : {}),
      });
      const outcome: Outcome = yield* Effect.acquireUseRelease(
        openGitHub(message),
        (dir) => {
          const work = freshOnMissing(message, (sent) =>
            runAgent(
              sent,
              worktrees,
              dir,
              memory,
              setup,
              attachmentDir,
              plain ?? undefined,
            ),
          );
          return dir
            ? Effect.raceFirst(work, refreshGitHub(message.taskId))
            : work;
        },
        (dir) => closeGitHub(message.taskId, dir),
      ).pipe(
        Effect.ensuring(
          setup ? endCloudSetup(options.attachments, setup) : Effect.void,
        ),
        Effect.ensuring(
          Effect.sync(() => chromes.release(message.taskId, "run")),
        ),
      );
      const publishing = live.get(message.taskId)?.publishing;
      if (publishing) yield* Effect.promise(() => publishing);
      const committed = yield* repoChanges(worktrees, leftoverCommit(message));
      const published =
        outcome.ok || outcome.overBudget
          ? yield* publish(message.taskId, worktrees, committed)
          : committed;
      if (worktrees.some((tree) => tree.checkout)) {
        yield* rememberCheckouts(message.taskId, worktrees);
      }
      const recounted = yield* repoChanges(worktrees).pipe(
        Effect.orElseSucceed((): RepoChange[] => []),
      );
      const changes = published.map((change) => {
        const now = recounted.find((entry) => entry.repo === change.repo);
        if (!now) return change;
        const { base: _, ...rest } = change;
        return {
          ...rest,
          files: now.files,
          added: now.added,
          removed: now.removed,
          ...(now.base ? { base: now.base } : {}),
          ...(now.from ? { from: now.from } : {}),
        };
      });
      yield* sendDiffs(message.taskId, worktrees, true);
      const edits = yield* Effect.forEach(worktrees, (tree) =>
        runEdits(tree, worktrees.length > 1),
      ).pipe(
        Effect.map((lists) => lists.flat()),
        Effect.orElseSucceed(() => null),
      );
      yield* finish({
        _tag: "TaskFinished",
        taskId: message.taskId,
        ...(received.runId ? { runId: received.runId } : {}),
        outcome: outcome.ok
          ? "done"
          : outcome.overBudget
            ? "stopped"
            : "failed",
        summary: outcome.summary || (outcome.ok ? "Done." : "The run failed."),
        changes,
        ...(outcome.signedOut ? { signedOut: true } : {}),
        ...(!outcome.ok && outcome.limitResetsAt !== undefined
          ? { limitResetsAt: outcome.limitResetsAt }
          : {}),
        ...(ready.get(message.taskId) ? { ready: true } : {}),
        ...(described.has(message.taskId)
          ? { pullDescription: described.get(message.taskId) }
          : {}),
        ...(outcome.usage ? { usage: outcome.usage } : {}),
        ...(edits ? { edits } : {}),
        ...(outcome.cost !== undefined ? { cost: outcome.cost } : {}),
        ...(outcome.overBudget ? { overBudget: outcome.cost ?? 0 } : {}),
      });
    }).pipe(
      Effect.catch((error) =>
        finish({
          _tag: "TaskFinished",
          taskId: received.taskId,
          ...(received.runId ? { runId: received.runId } : {}),
          outcome: "failed",
          summary: error.message,
          changes: [],
        }),
      ),
      Effect.onInterrupt(() =>
        finish({
          _tag: "TaskFinished",
          taskId: received.taskId,
          ...(received.runId ? { runId: received.runId } : {}),
          outcome: "stopped",
          summary: "Stopped from Pogon.",
          changes: [],
        }),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          ready.delete(received.taskId);
          described.delete(received.taskId);
          for (const dir of claims.get(received.taskId) ?? []) {
            inCheckouts.delete(dir);
          }
          claims.delete(received.taskId);
          const task = live.get(received.taskId);
          for (const ask of task?.asks ?? []) {
            if (ask.kind === "question") ask.resolve(null);
            else ask.resolve({ allow: false });
          }
          for (const pending of scheduleReplies.values()) {
            if (pending.taskId !== received.taskId) continue;
            Effect.runFork(
              Deferred.succeed(pending.reply, {
                ok: false,
                text: scheduleErrors.notRunning,
              }),
            );
          }
          for (const [requestId, pending] of mergeReplies) {
            if (pending.taskId !== received.taskId) continue;
            Effect.runFork(
              Deferred.succeed(pending.reply, {
                _tag: "MergePullRequestReply",
                taskId: received.taskId,
                requestId,
                outcome: "cancelled",
              }),
            );
          }
          live.delete(received.taskId);
          steerLocks.delete(received.taskId);
          for (const key of sentDiffs.keys()) {
            if (key.startsWith(`${received.taskId}:`)) sentDiffs.delete(key);
          }
        }),
      ),
    );

  const pushLocalRepo = (repo: string, path: string) =>
    pushLocal(path, env).pipe(
      Effect.map((done): PushResult =>
        done.error
          ? {
              repo,
              pushed: false,
              error: done.error,
              ...("output" in done && done.output
                ? { output: done.output }
                : {}),
              ...(done.branch ? { branch: done.branch } : {}),
            }
          : {
              repo,
              pushed: true,
              ...(done.branch ? { branch: done.branch } : {}),
              ...("head" in done && done.head ? { commit: done.head } : {}),
            },
      ),
      Effect.catch((error) =>
        Effect.succeed<PushResult>({
          repo,
          pushed: false,
          error: error.message,
        }),
      ),
    );

  const publishCheckoutRepo = (
    message: PublishTask,
    target: RepoTarget,
    index: number,
  ) =>
    Effect.gen(function* () {
      const dir = yield* checkoutDir(
        target,
        index === 0 ? message.dir : undefined,
        index === 0 ? message.worktree : undefined,
      );
      const refused = (error: string): PushResult => ({
        repo: target.repo,
        pushed: false,
        error,
      });
      if (dir && isLocalRepo(target.repo)) {
        return yield* pushLocalRepo(target.repo, dir);
      }
      if (!dir) {
        return refused(
          `There's no checkout of ${target.repo} on this Mac. Run pogon repo add <path>, then push again.`,
        );
      }
      if (inCheckouts.has(dir)) {
        return refused(
          `Another task is running in your checkout of ${target.repo}. Push again once it finishes.`,
        );
      }
      inCheckouts.add(dir);
      return yield* Effect.gen(function* () {
        const memory = (yield* loadMemory(memoryFolder(message.taskId)))[
          target.repo
        ];
        const { tree } = yield* prepareCheckout({
          target,
          dir,
          fetch: true,
          env,
          trusted: false,
          ...(memory ? { memory } : {}),
        });
        const state = tree.checkout;
        const moved = state
          ? checkoutMoved({
              repo: target.repo,
              current: state.local,
              worked: target.branch,
              defaultBranch: state.defaultBranch,
              ...(memory ? { memory } : {}),
            })
          : null;
        if (moved) return refused(moved);
        const done = yield* publishCheckout({
          tree,
          taskId: message.taskId,
          open: true,
          during: false,
          env,
        });
        if (done.empty) {
          return refused(
            `Your checkout of ${target.repo} has no commits beyond ${done.base ?? state?.defaultBranch ?? "the default branch"}, so there's nothing to push.`,
          );
        }
        if (done.error) {
          return {
            ...refused(done.error),
            branch: done.branch,
            ...resultOutput(done),
          };
        }
        return {
          repo: target.repo,
          pushed: true,
          branch: done.branch,
          ...(done.head ? { commit: done.head } : {}),
          ...(done.base ? { base: done.base } : {}),
        } satisfies PushResult;
      }).pipe(
        Effect.catch((error) => Effect.succeed(refused(error.message))),
        Effect.ensuring(Effect.sync(() => inCheckouts.delete(dir))),
      );
    });

  const publishTask = (message: PublishTask) =>
    Effect.gen(function* () {
      if (message.checkout && layout.mode === "local") {
        const results = yield* Effect.forEach(message.repos, (target, index) =>
          publishCheckoutRepo(message, target, index),
        );
        yield* emit({ _tag: "TaskPublished", taskId: message.taskId, results });
        return;
      }
      const path = yield* Path.Path;
      const results = yield* Effect.forEach(message.repos, (target) =>
        Effect.gen(function* () {
          const tree = taskTree(
            layout,
            message.taskId,
            message.repos,
            target.repo,
          );
          if (
            Option.isNone(tree) ||
            !(yield* exists(path.join(tree.value, ".git")))
          ) {
            return {
              repo: target.repo,
              pushed: false,
              error: goneHints[layout.mode],
            };
          }
          if (isLocalRepo(target.repo)) {
            return yield* pushLocalRepo(target.repo, tree.value);
          }
          const stage =
            target.start?.kind === "on" ? target.start.stage : undefined;
          const record = yield* loadRecord(tree.value);
          if (!stage || !target.branch) {
            const done = yield* publishTree({
              taskId: message.taskId,
              path: tree.value,
              branch: target.branch ?? "",
              publish: target.publish,
              bases: [
                record?.from,
                record?.target,
                yield* defaultBranch(tree.value),
              ],
            });
            return done.error
              ? {
                  repo: target.repo,
                  pushed: false,
                  error: done.error,
                  ...resultOutput(done),
                  ...(done.branch ? { branch: done.branch } : {}),
                }
              : {
                  repo: target.repo,
                  pushed: true,
                  branch: done.branch,
                  ...(done.head ? { commit: done.head } : {}),
                  ...(done.via ? { via: done.via } : {}),
                };
          }
          const pushed = yield* pushTarget(
            tree.value,
            target.branch,
            stage,
            record?.anchor ?? null,
          );
          if (record && pushed.base) {
            yield* saveRecord(tree.value, { ...record, anchor: pushed.base });
          }
          return pushed.error
            ? {
                repo: target.repo,
                pushed: false,
                error: pushed.error,
                ...resultOutput(pushed),
              }
            : {
                repo: target.repo,
                pushed: true,
                ...(pushed.head ? { commit: pushed.head } : {}),
              };
        }),
      );
      yield* emit({ _tag: "TaskPublished", taskId: message.taskId, results });
    });

  const shellTree = Effect.fnUntraced(function* (message: RunShell) {
    const path = yield* Path.Path;
    const repos = message.repos.map((repo) => ({ repo }));
    for (const target of repos) {
      const tree = taskTree(layout, message.taskId, repos, target.repo);
      if (
        Option.isSome(tree) &&
        (yield* exists(path.join(tree.value, ".git")))
      ) {
        return tree;
      }
    }
    const plain = yield* plainFolder(options, { repos }).pipe(
      Effect.orElseSucceed(() => null),
    );
    if (plain) return Option.some(plain);
    return yield* scratchFolder(layout, message.taskId, message.repos);
  });

  const runShellTask = (message: RunShell, stop: Deferred.Deferred<void>) =>
    Effect.gen(function* () {
      const { taskId, shellId } = message;
      const tree = yield* shellTree(message);
      if (Option.isNone(tree)) {
        yield* emit({
          _tag: "TaskShellFinished",
          taskId,
          shellId,
          output: "",
          truncated: false,
          error: goneHints[layout.mode],
        });
        return;
      }
      if (!masks.has(taskId)) {
        masks.set(taskId, yield* runMasker([{ path: tree.value }]));
      }
      const prepared = shellEnv(process.env, layout.mode === "local");
      const outcome = yield* runShell({
        command: message.command,
        cwd: tree.value,
        env: prepared.env,
        secrets: prepared.secrets,
        stop: Deferred.await(stop),
        onOutput: (snapshot) =>
          emit({ _tag: "TaskShellOutput", taskId, shellId, ...snapshot }).pipe(
            Effect.asVoid,
          ),
      });
      yield* emit({ _tag: "TaskShellFinished", taskId, shellId, ...outcome });
    });

  const startShell = Effect.fnUntraced(function* (message: RunShell) {
    const busy = live.has(message.taskId)
      ? "Claude is working on this task. Run commands once it finishes."
      : shells.has(message.taskId)
        ? "Another command is still running in this task."
        : null;
    if (busy) {
      yield* emit({
        _tag: "TaskShellFinished",
        taskId: message.taskId,
        shellId: message.shellId,
        output: "",
        truncated: false,
        error: busy,
      });
      return;
    }
    const shell: LiveShell = {
      shellId: message.shellId,
      stop: yield* Deferred.make<void>(),
      fiber: null,
    };
    shells.set(message.taskId, shell);
    shell.fiber = yield* Effect.forkDetach(
      runShellTask(message, shell.stop).pipe(
        Effect.provideContext(services),
        Effect.ensuring(
          Effect.sync(() => {
            if (shells.get(message.taskId) === shell) {
              shells.delete(message.taskId);
            }
          }),
        ),
      ),
    );
  });

  const sendPreview = (taskId: string, preview: Preview, quiet: boolean) =>
    Effect.gen(function* () {
      if (quiet && (yield* Queue.size(outbox)) > previewBacklog) return;
      yield* emit({ _tag: "TaskPreview", taskId, preview });
    });

  const previewTarget = Effect.fnUntraced(function* (message: StartPreview) {
    const path = yield* Path.Path;
    const repos = message.repos.map((repo) => ({ repo }));
    let found = false;
    for (const target of repos) {
      const tree = taskTree(layout, message.taskId, repos, target.repo);
      if (Option.isNone(tree)) continue;
      if (!(yield* exists(path.join(tree.value, ".git")))) continue;
      found = true;
      const command = yield* findDevCommand(tree.value);
      if (command) return { repo: target.repo, tree: tree.value, command };
    }
    const plain = yield* plainFolder(options, { repos }).pipe(
      Effect.orElseSucceed(() => null),
    );
    if (plain) {
      const command = yield* findDevCommand(plain);
      return command ? { repo: "", tree: plain, command } : "no-script";
    }
    if (repos.length === 0) {
      const scratch = yield* scratchFolder(
        layout,
        message.taskId,
        message.repos,
      );
      if (Option.isNone(scratch)) return "gone";
      const command = yield* findDevCommand(scratch.value);
      return command ? { repo: "", tree: scratch.value, command } : "no-script";
    }
    return found ? "no-script" : "gone";
  });

  type FixedPreview = {
    readonly command: string;
    readonly tree: string;
    readonly port: number;
  };

  const runPreview = (
    message: StartPreview,
    current: LivePreview,
    previous: LivePreview | undefined,
    fixed?: FixedPreview,
  ) =>
    Effect.gen(function* () {
      const { taskId } = message;
      const update = (next: Partial<Preview>) => {
        const before = current.preview;
        current.preview = { ...before, ...next };
        const quiet =
          before.status === current.preview.status &&
          before.urls.length === current.preview.urls.length &&
          before.command === current.preview.command;
        return sendPreview(taskId, current.preview, quiet);
      };
      if (previous?.fiber) {
        yield* Deferred.succeed(previous.stop, undefined);
        yield* Fiber.await(previous.fiber);
      }
      yield* update({});
      const target = fixed
        ? { command: fixed.command, tree: fixed.tree }
        : yield* previewTarget(message);
      if (target === "gone" || target === "no-script") {
        yield* update({
          status: "failed",
          error:
            target === "gone"
              ? goneHints[layout.mode]
              : "Pogon couldn't find a dev script. Add a dev script to package.json, then start the dev server again.",
        });
        return;
      }
      const port = fixed ? fixed.port : yield* freePort;
      const prepared = shellEnv(process.env, layout.mode === "local");
      yield* update({
        ...("repo" in target && target.repo ? { repo: target.repo } : {}),
        command: target.command,
      });
      const probe = yield* Effect.forkChild(
        Effect.gen(function* () {
          for (let attempt = 0; attempt < previewProbes; attempt++) {
            yield* Effect.sleep("1 second");
            const candidates = [
              ...current.preview.urls,
              ...(port ? [`http://localhost:${port}/`] : []),
            ];
            for (const url of candidates) {
              const urlPort = Number(new URL(url).port);
              if (!(yield* listening(urlPort))) continue;
              const origin = new URL(url).origin;
              const checked = yield* httpCheck(urlPort);
              yield* update({
                status: "running",
                ...(checked && !checked.framable
                  ? {
                      unframed: [
                        {
                          origin,
                          ...(checked.redirect
                            ? { redirect: checked.redirect }
                            : {}),
                        },
                      ],
                    }
                  : {}),
                urls: [
                  url,
                  ...current.preview.urls.filter(
                    (other) => new URL(other).origin !== origin,
                  ),
                ].slice(0, maxPreviewUrls),
              });
              return;
            }
          }
        }),
      );
      const outcome = yield* runShell({
        command: target.command,
        cwd: target.tree,
        env: port ? { ...prepared.env, PORT: String(port) } : prepared.env,
        secrets: prepared.secrets,
        stop: Deferred.await(current.stop),
        timeout: previewTimeoutMs,
        maxOutput: maxPreviewOutput,
        flushEvery: 500,
        onOutput: (snapshot) => {
          const urls = previewUrls(snapshot.output, current.preview.urls);
          return update({
            output: snapshot.output,
            ...(snapshot.truncated ? { truncated: true } : {}),
            urls:
              current.preview.status === "running" &&
              current.preview.urls[0] &&
              !urls.includes(current.preview.urls[0])
                ? [current.preview.urls[0], ...urls].slice(0, maxPreviewUrls)
                : urls,
          });
        },
      });
      yield* Fiber.interrupt(probe);
      const urls = previewUrls(outcome.output, current.preview.urls);
      yield* update({
        status:
          outcome.stopped || outcome.exitCode === 0 ? "stopped" : "failed",
        output: outcome.output,
        ...(outcome.truncated ? { truncated: true } : {}),
        urls,
        ...(outcome.exitCode !== undefined
          ? { exitCode: outcome.exitCode }
          : {}),
        ...(outcome.timedOut
          ? {
              error:
                "The dev server ran for 12 hours, so Pogon stopped it. Start it again to keep previewing.",
            }
          : outcome.error
            ? { error: outcome.error }
            : {}),
      });
    });

  const startPreview = Effect.fnUntraced(function* (
    message: StartPreview,
    fixed?: FixedPreview,
  ) {
    const previous = previews.get(message.taskId);
    const current: LivePreview = {
      preview: {
        id: message.previewId,
        status: "starting",
        source: fixed ? "claude" : "pogon",
        startedAt: Date.now(),
        urls: [],
        output: "",
      },
      stop: yield* Deferred.make<void>(),
      fiber: null,
    };
    previews.set(message.taskId, current);
    current.fiber = yield* Effect.forkDetach(
      runPreview(message, current, previous, fixed).pipe(
        Effect.provideContext(services),
        Effect.ensuring(
          Effect.sync(() => {
            if (previews.get(message.taskId) === current) {
              previews.delete(message.taskId);
            }
          }),
        ),
      ),
    );
  });

  const adopted = new Set<string>();

  const adoptServer = (
    taskId: string,
    servers: ReadonlyArray<{
      readonly port: number;
      readonly command: string;
      readonly cwd: string | null;
    }>,
  ) =>
    Effect.gen(function* () {
      const server = servers[0];
      if (!server || previews.has(taskId)) return;
      let cwd =
        server.cwd ??
        claudeServers
          .get(taskId)
          ?.servers.find((entry) => entry.port === server.port)?.cwd;
      if (!cwd) {
        const found = yield* scanServers(layout.tasks, ownPids, (folder) =>
          folderTask(layout, folder),
        );
        cwd = found
          .get(taskId)
          ?.find((entry) => entry.port === server.port)?.cwd;
      }
      if (!cwd) return;
      for (let attempt = 0; attempt < 30; attempt++) {
        if (!(yield* listening(server.port))) break;
        yield* Effect.sleep("500 millis");
      }
      if (previews.has(taskId)) return;
      const previewId = crypto.randomUUID();
      adopted.add(previewId);
      yield* startPreview(
        {
          _tag: "StartPreview",
          taskId,
          previewId,
          repos: [],
        },
        {
          command: serverCommand(server.command),
          tree: cwd,
          port: server.port,
        },
      );
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Pogon couldn't take over a dev server", cause),
      ),
    );

  const previewStates = (): TaskPreviewState[] => [
    ...[...previews].map(([taskId, entry]) => ({
      taskId,
      preview: entry.preview,
    })),
    ...[...claudeServers]
      .filter(([taskId]) => !previews.has(taskId))
      .map(([taskId, entry]) => ({ taskId, preview: entry.preview })),
  ];

  const handle = (
    message:
      | AddRepoReply
      | PullRequestReply
      | OpenPullRequestReply
      | PublishCommit
      | MergePullRequestReply
      | ScheduleReply
      | RunTask
      | StopTask
      | AnswerAsk
      | AnswerQuestion
      | CloneRepos
      | PublishTask
      | RunShell
      | StopShell
      | StartPreview
      | StopPreview
      | WatchBrowser
      | BrowserControl
      | GitHubToken
      | MoveToBackground
      | StopBackgroundWork
      | SteerTask,
  ) =>
    Effect.gen(function* () {
      switch (message._tag) {
        case "PullRequestReply": {
          const waiting = pullReplies.get(message.requestId);
          if (waiting) yield* Deferred.succeed(waiting, message);
          return;
        }
        case "OpenPullRequestReply": {
          const waiting = openReplies.get(message.requestId);
          if (waiting) yield* Deferred.succeed(waiting, message);
          return;
        }
        case "PublishCommit": {
          yield* Effect.forkDetach(
            publishCommit(message).pipe(Effect.provideContext(services)),
          );
          return;
        }
        case "MergePullRequestReply": {
          const waiting = mergeReplies.get(message.requestId);
          if (waiting) yield* Deferred.succeed(waiting.reply, message);
          return;
        }
        case "ScheduleReply": {
          const waiting = scheduleReplies.get(message.requestId);
          if (waiting) {
            yield* Deferred.succeed(waiting.reply, {
              ok: message.ok,
              text: message.text,
            });
          }
          return;
        }
        case "AddRepoReply": {
          const waiting = repoReplies.get(
            `${message.requestId}:${message.stage}`,
          );
          if (waiting) yield* Deferred.succeed(waiting, message);
          return;
        }
        case "GitHubToken": {
          const github = live.get(message.taskId)?.github;
          if (!github || message.github.expiresAt <= github.expiresAt) return;
          const written = yield* writeGitHubConfig(
            message.taskId,
            message.github,
          ).pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
            Effect.provideContext(services),
          );
          if (written) github.expiresAt = message.github.expiresAt;
          if (live.get(message.taskId)?.github !== github) {
            yield* removeGitHubConfig(github.dir).pipe(
              Effect.provideContext(services),
            );
          }
          return;
        }
        case "RunShell": {
          yield* startShell(message);
          return;
        }
        case "StopShell": {
          const shell = shells.get(message.taskId);
          if (shell?.shellId === message.shellId) {
            yield* Deferred.succeed(shell.stop, undefined);
          }
          return;
        }
        case "StartPreview": {
          yield* startPreview(message);
          return;
        }
        case "WatchBrowser": {
          if (message.watching) {
            watched.add(message.taskId);
            chromes.hold(message.taskId, "viewer");
            startView(message.taskId);
          } else {
            watched.delete(message.taskId);
            stopView(message.taskId);
            chromes.release(message.taskId, "viewer");
          }
          return;
        }
        case "BrowserControl": {
          yield* controlBrowser(message);
          return;
        }
        case "StopPreview": {
          const entry = previews.get(message.taskId);
          if (entry?.preview.id === message.previewId) {
            yield* Deferred.succeed(entry.stop, undefined);
          }
          const claude = claudeServers.get(message.taskId);
          if (claude?.preview.id === message.previewId) {
            claudeServers.delete(message.taskId);
            yield* stopServers(
              layout.tasks,
              message.taskId,
              claude.servers.flatMap((server) => server.pids),
              ownPids,
              (folder) => folderTask(layout, folder),
            );
            yield* emit({
              _tag: "TaskPreview",
              taskId: message.taskId,
              preview: { ...claude.preview, status: "stopped" },
            });
          }
          return;
        }
        case "PublishTask": {
          yield* Effect.forkDetach(
            publishTask(message).pipe(Effect.provideContext(services)),
          );
          return;
        }
        case "CloneRepos": {
          yield* Effect.forkDetach(
            Effect.forEach(message.repos, (repo) =>
              repoSource(options, repo).pipe(
                Effect.tap(() => reposChanged),
                Effect.option,
              ),
            ).pipe(
              Effect.andThen((sources) =>
                layout.mode === "machine"
                  ? Effect.forEach(sources, (source) =>
                      Option.isSome(source) && source.value.own
                        ? warmDependencies(
                            source.value.base,
                            options.dependencies,
                          )
                        : Effect.void,
                    )
                  : Effect.void,
              ),
              Effect.provideContext(services),
            ),
          );
          return;
        }
        case "RunTask": {
          if (live.has(message.taskId)) return;
          finished.delete(message.taskId);
          const task: Live = {
            fiber: null,
            asks: [],
            board: {
              identifier: message.identifier,
              others: message.otherTasks ?? [],
            },
            addRepo: addsRepos(message),
          };
          live.set(message.taskId, task);
          task.fiber = yield* Effect.forkDetach(
            runTask(message).pipe(Effect.provideContext(services)),
          );
          return;
        }
        case "StopTask": {
          const fiber = live.get(message.taskId)?.fiber;
          if (fiber) yield* Effect.forkDetach(Fiber.interrupt(fiber));
          return;
        }
        case "MoveToBackground": {
          const harness = live.get(message.taskId)?.harness;
          const moving = harness?.moveToBackground
            ? harness.moveToBackground(message.toolUseId)
            : Effect.succeed({ moved: false, error: notMovableText });
          yield* Effect.forkDetach(
            moving.pipe(
              Effect.flatMap((reply) =>
                emit({
                  _tag: "MovedToBackground",
                  taskId: message.taskId,
                  requestId: message.requestId,
                  moved: reply.moved,
                  ...(reply.error ? { error: reply.error } : {}),
                }),
              ),
            ),
          );
          return;
        }
        case "SteerTask": {
          yield* Effect.forkDetach(
            steerLock(message.taskId).withPermits(1)(
              Effect.gen(function* () {
                const text = live.get(message.taskId)?.harness?.steer
                  ? yield* localText(
                      options.attachments,
                      attachmentFolder(message.taskId),
                      message.text,
                    ).pipe(Effect.provideContext(services))
                  : message.text;
                const steer = live.get(message.taskId)?.harness?.steer;
                const sent = steer ? yield* steer(message.id, text) : false;
                yield* emit({
                  _tag: "TaskSteer",
                  taskId: message.taskId,
                  id: message.id,
                  state: sent ? "sent" : "dropped",
                });
              }),
            ),
          );
          return;
        }
        case "StopBackgroundWork": {
          const stop = live.get(message.taskId)?.harness?.stopBackgroundWork;
          if (stop) yield* Effect.forkDetach(stop(message.workId));
          return;
        }
        case "AnswerAsk": {
          const task = live.get(message.taskId);
          const answered = task?.asks.find((ask) => ask.id === message.askId);
          if (!task || answered?.kind !== "ask") return;
          answered.resolve({
            allow: message.allow,
            ...(message.message ? { message: message.message } : {}),
          });
          task.asks = task.asks.filter((ask) => ask !== answered);
          showAsk(message.taskId, task);
          return;
        }
        case "AnswerQuestion": {
          const task = live.get(message.taskId);
          const answered = task?.asks.find(
            (ask) => ask.id === message.questionId,
          );
          if (!task || answered?.kind !== "question") return;
          answered.resolve(message.answers);
          task.asks = task.asks.filter((ask) => ask !== answered);
          showAsk(message.taskId, task);
          return;
        }
      }
    });

  return {
    handle,
    running: () => [...live.keys()],
    finishing: () => recentFinished().map((message) => message.taskId),
    replay: () => recentFinished(),
    previews: previewStates,
  };
});

export type TaskManager = Effect.Success<ReturnType<typeof makeTaskManager>>;
