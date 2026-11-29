import {
  listWords,
  readWaitingTool,
  type TaskWaitingOn,
  utcTime,
  waitConditionText,
  waitingOnToolName,
} from "@pogon/protocol";

export { waitingOnToolName };

export const waitingOnTool = {
  name: "waiting_on",
  description: [
    "Tells Pogon what this task is still waiting on outside the task, so Pogon can remind the person and bring the task back when it moves. Call it at the end of a turn when the work is done but not settled: a pull request still has to merge or be released into prod, someone has to review or reply, or something has to be checked at a later time. Pogon never marks a task done; the person does.",
    'Pass line, one short sentence of what is still open, like "Release of api#131 into prod". Then pass what Pogon can watch: pull_requests (repo, number, and until merged, review or comment; with merged you can pass base for the branch it has to merge into), issues (owner/name#12 for a GitHub issue or ENG-12 for a Linear issue, watched for a reply), and check_at for a time to look again. When nothing can be checked, like a Slack thread or an email, pass only remind_at. Times are ISO 8601, like 2026-11-23T03:10:00Z.',
    "Each call replaces what the task waited on before. Call it with clear set to true when nothing is left.",
  ].join("\n\n"),
  inputSchema: {
    type: "object",
    properties: {
      line: {
        type: "string",
        description: "One short sentence of what is still open.",
      },
      pull_requests: {
        type: "array",
        items: {
          type: "object",
          properties: {
            repo: { type: "string", description: "The repo as owner/name." },
            number: { type: "number" },
            until: {
              type: "string",
              enum: ["merged", "review", "comment"],
              description: "What to wait for. Defaults to merged.",
            },
            base: {
              type: "string",
              description:
                "With merged: the branch it has to merge into, like prod.",
            },
          },
          required: ["repo", "number"],
        },
      },
      issues: {
        type: "array",
        items: {
          type: "string",
          description: "owner/name#12 for GitHub, ENG-12 for Linear.",
        },
      },
      check_at: {
        type: "string",
        description: "A time to look again, as ISO 8601.",
      },
      remind_at: {
        type: "string",
        description:
          "When to remind the person, as ISO 8601. Use it when nothing can be checked.",
      },
      clear: {
        type: "boolean",
        description: "True when nothing is left to wait on.",
      },
    },
  },
};

export const waitingOnLine = `Before you end your turn, decide whether this task still waits on something outside it: a pull request that has to merge or be released, a review, someone's reply, or a check at a later time. If it does, call ${waitingOnToolName} with a short line of what is still open and what Pogon can watch, or only remind_at when nothing can be checked, like a Slack thread or an email. If it waited on something before and nothing is left now, call it with clear set to true. Pogon brings the task back to the person when something moves, and only the person marks it done.`;

export function waitingNowLine(summary: string) {
  return `This task is waiting on ${summary} Update it with ${waitingOnToolName} when that changes, or clear it when nothing is left.`;
}

export type WaitingOnRead =
  | {
      readonly ok: true;
      readonly message: TaskWaitingOn;
      readonly text: string;
    }
  | { readonly ok: false; readonly text: string };

export function readWaitingOn(
  taskId: string,
  input: Record<string, unknown>,
  now: number,
  makeId: () => string,
): WaitingOnRead {
  const read = readWaitingTool(input, now, makeId);
  if (!read.ok) return { ok: false, text: read.message };
  const value = read.value;
  if (!value) {
    return {
      ok: true,
      message: { _tag: "TaskWaitingOn", taskId, line: null },
      text: "Pogon cleared what this task waits on. The person decides when it's done.",
    };
  }
  const watched = value.conditions.map(waitConditionText);
  const parts = [`Pogon shows the person: waiting on "${value.line}".`];
  if (watched.length > 0) {
    parts.push(
      `It watches ${listWords(watched)}, and brings the task back to the person when one happens.`,
    );
  }
  if (value.remindAt !== undefined) {
    parts.push(`It reminds the person at ${utcTime(value.remindAt)}.`);
  }
  if (watched.length === 0 && value.remindAt === undefined) {
    parts.push(
      "Nothing is watched, so the person checks on it themselves. Pass remind_at for a reminder.",
    );
  }
  return {
    ok: true,
    message: {
      _tag: "TaskWaitingOn",
      taskId,
      line: value.line,
      conditions: [...value.conditions],
      ...(value.remindAt !== undefined ? { remindAt: value.remindAt } : {}),
    },
    text: parts.join(" "),
  };
}
