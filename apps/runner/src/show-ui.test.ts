import { maxUiHtml, maxUiRunHtml, type RunTask } from "@pogon/protocol";
import { describe, expect, it } from "vite-plus/test";
import { allowedTools } from "./claude-args";
import { parseStreamLine } from "./claude-stream";
import { readShowUi, showUiReply, showUiTool, showUiToolName } from "./show-ui";
import { composePrompt, followUpPrompt } from "./tasks";

const worktrees = [
  { repo: "northwind/web", branch: "pogon/pgn-12", path: "/work/t/web" },
];

describe("readShowUi", () => {
  it("letters nothing itself and keeps labels, notes and html", () => {
    expect(
      readShowUi(
        {
          title: "  Usage\nwidget ",
          options: [
            {
              label: "A · Usage card",
              note: "Quota and\nreset date",
              html: "<div>72%</div>",
            },
            { label: "B) Ring tiles", html: "<svg></svg>" },
            { label: "A-frame grid", html: "<div></div>" },
          ],
        },
        "u1",
      ),
    ).toEqual({
      ok: true,
      card: {
        id: "u1",
        title: "Usage widget",
        options: [
          {
            label: "Usage card",
            note: "Quota and reset date",
            html: "<div>72%</div>",
          },
          { label: "Ring tiles", html: "<svg></svg>" },
          { label: "A-frame grid", html: "<div></div>" },
        ],
      },
    });
  });

  it("takes a single preview", () => {
    expect(
      readShowUi({ title: "Settings page", html: "<main></main>" }, "u2"),
    ).toEqual({
      ok: true,
      card: {
        id: "u2",
        title: "Settings page",
        options: [{ html: "<main></main>" }],
      },
    });
  });

  it("says what to fix on a bad call", () => {
    const option = { label: "Card", html: "<p></p>" };
    const cases: Array<[Record<string, unknown>, string]> = [
      [{}, "Pass html for one preview"],
      [{ html: "  " }, "Pass html for one preview"],
      [{ html: "<p></p>", options: [option] }, "not both"],
      [{ options: [] }, "at least one option"],
      [
        { options: Array.from({ length: 7 }, () => option) },
        "at most 6 options",
      ],
      [{ options: [option, { html: "<p></p>" }] }, "Option 2 needs a label"],
      [{ options: [{ label: "Card" }] }, "Option 1 needs a label and its html"],
      [{ options: ["<p></p>"] }, "Option 1 needs"],
      [
        {
          options: [
            { label: "A", html: "x".repeat(maxUiHtml) },
            { label: "B", html: "x" },
          ],
        },
        `Keep it under ${maxUiHtml}`,
      ],
    ];
    for (const [input, message] of cases) {
      const read = readShowUi(input, "u");
      expect(read.ok).toBe(false);
      if (!read.ok) expect(read.message).toContain(message);
    }
  });

  it("stops a run that has shown too much UI", () => {
    const read = readShowUi(
      { html: "x".repeat(1_000) },
      "u",
      maxUiRunHtml - 999,
    );
    expect(read).toMatchObject({ ok: false });
    if (!read.ok) expect(read.message).toContain("already showed");
  });

  it("tells Claude to let the person pick", () => {
    const read = readShowUi(
      {
        options: [
          { label: "Usage card", html: "<p></p>" },
          { label: "Ring tiles", html: "<p></p>" },
        ],
      },
      "u",
    );
    if (!read.ok) throw new Error(read.message);
    expect(showUiReply(read.card)).toContain(
      "lettered A to B, each with a Use button",
    );
    expect(showUiReply(read.card)).toContain(
      '"Go with option B (Ring tiles)."',
    );
  });
});

describe("show_ui tool", () => {
  it("tells Claude about the sandbox and the theme variables", () => {
    expect(showUiTool.description).toContain("no network");
    expect(showUiTool.description).toContain(
      "no iframes, <link>, workers or WebRTC",
    );
    expect(showUiTool.description).toContain("--foreground");
    expect(showUiTool.description).toContain("not like Pogon");
    expect(showUiTool.description).not.toContain(String.fromCharCode(0x2014));
  });

  it("runs without a permission prompt", () => {
    expect(allowedTools).toContain(showUiToolName);
  });

  it("stays out of the work log", () => {
    const line = JSON.stringify({
      type: "assistant",
      message: {
        content: [
          {
            type: "tool_use",
            name: showUiToolName,
            input: { html: "<p></p>" },
          },
        ],
      },
    });
    expect(parseStreamLine(line, worktrees)).toEqual([]);
  });

  it("is named in the first prompt and in follow-ups", () => {
    const message: RunTask = {
      _tag: "RunTask",
      taskId: "t",
      identifier: "PGN-12",
      title: "Usage widget",
      brief: "Show me a few ideas for the usage widget",
      repos: [{ repo: "northwind/web", branch: "pogon/pgn-12" }],
    };
    expect(composePrompt(message, worktrees)).toContain(showUiToolName);
    expect(followUpPrompt("Show me options", worktrees)).toContain(
      showUiToolName,
    );
  });
});
