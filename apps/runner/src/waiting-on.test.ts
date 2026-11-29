import { describe, expect, it } from "vite-plus/test";
import { allowedTools } from "./claude-args";
import { mcpTools } from "./mcp";
import { composePrompt, followUpPrompt } from "./tasks";
import {
  readWaitingOn,
  waitingNowLine,
  waitingOnLine,
  waitingOnToolName,
} from "./waiting-on";

const now = Date.parse("2026-11-19T10:00:00Z");
const ids = () => {
  let next = 0;
  return () => `w${++next}`;
};

describe("the waiting_on tool", () => {
  it("is offered only when the room keeps waiting lines, and needs no permission prompt", () => {
    const names = (waits: boolean) =>
      mcpTools(false, "any", false, false, waits).map((tool) => tool.name);
    expect(names(true)).toContain("waiting_on");
    expect(names(false)).not.toContain("waiting_on");
    expect(allowedTools).toContain(waitingOnToolName);
  });

  it("turns Claude's input into the message for the Worker and a reply", () => {
    const read = readWaitingOn(
      "t1",
      {
        line: "Release of api#131 into prod",
        pull_requests: [
          { repo: "northwind/api", number: 131, until: "merged", base: "prod" },
        ],
        issues: ["ENG-12"],
        remind_at: "2026-11-20T09:00:00Z",
      },
      now,
      ids(),
    );
    expect(read).toEqual({
      ok: true,
      message: {
        _tag: "TaskWaitingOn",
        taskId: "t1",
        line: "Release of api#131 into prod",
        conditions: [
          {
            kind: "pull",
            id: "w1",
            repo: "northwind/api",
            number: 131,
            until: "merged",
            base: "prod",
          },
          { kind: "issue", id: "w2", source: "linear", issue: "ENG-12" },
        ],
        remindAt: Date.parse("2026-11-20T09:00:00Z"),
      },
      text: 'Pogon shows the person: waiting on "Release of api#131 into prod". It watches api#131 to merge into prod and a reply on ENG-12, and brings the task back to the person when one happens. It reminds the person at Fri, Nov 20, 09:00 UTC.',
    });
  });

  it("clears the line and explains bad input", () => {
    expect(readWaitingOn("t1", { clear: true }, now, ids())).toMatchObject({
      ok: true,
      message: { _tag: "TaskWaitingOn", taskId: "t1", line: null },
    });
    expect(
      readWaitingOn("t1", { line: "x", issues: ["slack"] }, now, ids()),
    ).toMatchObject({ ok: false });
    expect(
      readWaitingOn("t1", { line: "Slack reply" }, now, ids()),
    ).toMatchObject({
      ok: true,
      text: expect.stringContaining("Pass remind_at for a reminder."),
    });
  });
});

describe("the waiting prompt", () => {
  const message = {
    _tag: "RunTask" as const,
    taskId: "t1",
    identifier: "PGN-171",
    title: "Release candidates",
    brief: "Open the release candidates.",
    repos: [],
  };

  it("asks Claude to set or clear the line only when the tool is there", () => {
    expect(composePrompt({ ...message, waitingOn: true }, [])).toContain(
      waitingOnLine,
    );
    expect(composePrompt(message, [])).not.toContain(waitingOnLine);
    expect(waitingOnLine).toContain("clear set to true");
  });

  it("tells Claude what the task already waits on in a follow-up", () => {
    const current =
      '"Release into prod". Pogon watches api#131 to merge into prod.';
    const prompt = followUpPrompt("Any news?", [], undefined, false, {
      identifier: "PGN-171",
      others: [],
      waitingOn: true,
      waiting: current,
    });
    expect(prompt).toContain(waitingNowLine(current));
    expect(prompt).toContain(waitingOnLine);
    expect(
      followUpPrompt("Any news?", [], undefined, false, {
        identifier: "PGN-171",
        others: [],
        waiting: current,
      }),
    ).not.toContain(waitingOnLine);
  });
});
