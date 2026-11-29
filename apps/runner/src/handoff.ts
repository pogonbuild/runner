import {
  type HandoffProposal,
  isRepoName,
  isTaskIdentifier,
  maxHandoffMessage,
  maxHandoffTitle,
  maxOtherTasks,
  type OtherTask,
  type OtherTaskPull,
} from "@pogon/protocol";

export const handoffToolName = "mcp__pogon__handoff";

export type HandoffBoard = {
  readonly identifier: string;
  readonly others: ReadonlyArray<OtherTask>;
  readonly addRepo?: boolean;
  readonly pullRequest?: boolean;
  readonly openPull?: boolean;
  readonly retarget?: boolean;
  readonly merge?: boolean;
  readonly waitingOn?: boolean;
  readonly waiting?: string;
  readonly schedules?: boolean;
};

export type HandoffRead =
  | { readonly ok: true; readonly proposal: Omit<HandoffProposal, "id"> }
  | { readonly ok: false; readonly message: string };

function oneLine(value: string, max: number) {
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

export function readHandoff(
  input: Record<string, unknown>,
  board: HandoffBoard,
): HandoffRead {
  const message = text(input.message);
  if (!message) {
    return {
      ok: false,
      message:
        "Pass message: what to send, with the person's own words verbatim.",
    };
  }
  const clipped =
    message.length > maxHandoffMessage
      ? `${message.slice(0, maxHandoffMessage - 1)}…`
      : message;
  const wanted = text(input.task);
  if (wanted) {
    if (wanted.toLowerCase() === board.identifier.toLowerCase()) {
      return {
        ok: false,
        message: `${board.identifier} is this task. Do the work here, or pick another task.`,
      };
    }
    const match = board.others.find(
      (entry) => entry.identifier.toLowerCase() === wanted.toLowerCase(),
    );
    if (!match || !isTaskIdentifier(match.identifier)) {
      return {
        ok: false,
        message: `${oneLine(wanted, 64)} isn't one of the tasks Pogon listed. Pass one of those identifiers, or leave task out and pass a title to propose a new task.`,
      };
    }
    return { ok: true, proposal: { task: match.identifier, message: clipped } };
  }
  const title = oneLine(text(input.title), maxHandoffTitle);
  if (!title) {
    return {
      ok: false,
      message:
        "Pass task with the identifier of the task that owns this, or a title to propose a new task.",
    };
  }
  const repo = text(input.repo);
  if (repo && !isRepoName(repo)) {
    return {
      ok: false,
      message: "Pass repo as owner/name, or leave it out.",
    };
  }
  return {
    ok: true,
    proposal: { title, ...(repo ? { repo } : {}), message: clipped },
  };
}

export function handoffReply(proposal: Omit<HandoffProposal, "id">) {
  const where = proposal.task
    ? `send this to ${proposal.task}`
    : `start a new task, "${proposal.title}"`;
  return `Pogon shows the person your proposal to ${where}. Nothing is sent until they approve it. Don't do this work here: end your turn now with a short note saying where it belongs.`;
}

const statusLabels: Record<string, string> = {
  needs_repos: "waiting for repos",
  queued: "up next",
  preparing: "starting",
  running: "running",
  waiting: "waiting for the person",
  done: "done",
  failed: "failed",
  stopped: "stopped",
};

function pullLabel(pull: OtherTaskPull) {
  const state = pull.state === "open" && pull.draft ? "draft" : pull.state;
  return `PR ${pull.repo}#${pull.number} (${state})`;
}

export function otherTaskLine(task: OtherTask) {
  return `- ${[
    `${oneLine(task.identifier, 64)}: ${oneLine(task.title, 120)}`,
    statusLabels[task.status] ?? oneLine(task.status, 40),
    ...(task.repos.length > 0 ? [task.repos.slice(0, 4).join(", ")] : []),
    ...(task.branch ? [`branch ${oneLine(task.branch, 120)}`] : []),
    ...(task.pulls ?? []).slice(0, 4).map(pullLabel),
  ].join(" · ")}`;
}

export function handoffLines(
  identifier: string,
  others: ReadonlyArray<OtherTask> | undefined,
  followUp: boolean,
) {
  const listed = (others ?? []).slice(0, maxOtherTasks);
  if (!followUp && listed.length === 0) return [];
  return [
    ...(listed.length > 0
      ? [
          "",
          `You are ${identifier}. Other tasks in this Pogon workspace, most recently active first. Each has its own agent session, branch and pull requests:`,
          ...listed.map(otherTaskLine),
        ]
      : []),
    "",
    followUp
      ? `If the reviewer's message is about a pull request, branch, issue or piece of work that another task owns, or is clearly unrelated to this task, don't do it here. Say which task owns it and call ${handoffToolName} with that task's identifier and a message for it that includes the reviewer's words verbatim. When no task owns it, leave task out and pass a title, and the repo when you know it, to propose a new task. Then end your turn with a short explanation; the person decides whether to send it. A message forwarded here from another task with the person's approval belongs here.`
      : `If this request is about a pull request, branch or issue that one of these tasks already owns, don't redo that work here. Say which task owns it, call ${handoffToolName} with that task's identifier and a message for it that includes the request verbatim, then end your turn with a short explanation; the person decides whether to send it. A request forwarded here from another task with the person's approval belongs here.`,
  ];
}
