import { describe, expect, it } from "vite-plus/test";
import {
  artifactLink,
  askDetail,
  editPatch,
  inputSummary,
  parseStreamLine,
  type ToolNames,
  toolLine,
} from "./claude-stream";

const api = {
  repo: "northwind/api",
  branch: "pogon/eng-1201-csv-export",
  path: "/work/.pogon/tasks/t1/api",
};
const web = {
  repo: "northwind/web",
  branch: "pogon/eng-1201-csv-export",
  path: "/work/.pogon/tasks/t1/web",
};

const assistant = (content: unknown[]) =>
  JSON.stringify({ type: "assistant", message: { content } });

describe("parseStreamLine", () => {
  it("reads when a rejected usage limit resets", () => {
    const line = (status: string, resetsAt?: number) =>
      JSON.stringify({
        type: "rate_limit_event",
        rate_limit_info: { status, rateLimitType: "five_hour", resetsAt },
        session_id: "s1",
      });
    expect(parseStreamLine(line("rejected", 1_764_420_000), [api])).toEqual([
      { kind: "limit", resetsAt: 1_764_420_000_000 },
    ]);
    expect(
      parseStreamLine(line("allowed_warning", 1_764_420_000), [api]),
    ).toEqual([]);
    expect(parseStreamLine(line("rejected"), [api])).toEqual([]);
  });

  it("turns the todo list into plan steps", () => {
    const events = parseStreamLine(
      assistant([
        {
          type: "tool_use",
          name: "TodoWrite",
          input: {
            todos: [
              {
                content: "Find the export",
                status: "completed",
                activeForm: "Finding the export",
              },
              {
                content: "Run the tests",
                status: "in_progress",
                activeForm: "Running tests",
              },
              {
                content: "Summarize",
                status: "pending",
                activeForm: "Summarizing",
              },
            ],
          },
        },
      ]),
      [api],
    );
    expect(events).toEqual([
      {
        kind: "plan",
        steps: [
          { title: "Find the export", status: "done" },
          { title: "Running tests", status: "active" },
          { title: "Summarize", status: "pending" },
        ],
      },
    ]);
  });

  it("shows edits relative to the worktree with line counts", () => {
    const [event] = parseStreamLine(
      assistant([
        {
          type: "tool_use",
          name: "Edit",
          input: {
            file_path: "/work/.pogon/tasks/t1/web/src/lib/export.ts",
            old_string: "a\nb",
            new_string: "a\nb\nc\nd",
          },
        },
      ]),
      [api, web],
    );
    expect(event).toEqual({
      kind: "tool",
      edits: true,
      line: {
        tool: "Edit",
        target: "src/lib/export.ts",
        repo: "northwind/web",
        added: 4,
        removed: 2,
        patch: " a\n b\n+c\n+d",
      },
    });
  });

  it("leaves the repo out when there is only one", () => {
    const [event] = parseStreamLine(
      assistant([
        {
          type: "tool_use",
          name: "Read",
          input: { file_path: "/work/.pogon/tasks/t1/api/README.md" },
        },
      ]),
      [api],
    );
    expect(event).toEqual({
      kind: "tool",
      edits: false,
      line: { tool: "Read", target: "README.md" },
    });
  });

  it("keeps the first line of a command", () => {
    const [event] = parseStreamLine(
      assistant([
        {
          type: "tool_use",
          name: "Bash",
          input: { command: "npm run test:run -- exports\necho done" },
        },
      ]),
      [api],
    );
    expect(event).toMatchObject({
      line: { tool: "Bash", target: "npm run test:run -- exports" },
    });
  });

  it("files a subagent's tool calls under the call that started it", () => {
    const events = parseStreamLine(
      JSON.stringify({
        type: "assistant",
        parent_tool_use_id: "toolu_agent",
        message: {
          content: [
            { type: "text", text: "Looking at the PR." },
            {
              type: "tool_use",
              id: "toolu_sub",
              name: "Bash",
              input: { command: "gh pr view 1806", description: "View PR" },
            },
          ],
        },
      }),
      [api],
    );
    expect(events).toEqual([
      {
        kind: "tool",
        edits: false,
        line: {
          tool: "Bash",
          target: "gh pr view 1806",
          description: "View PR",
          id: "toolu_sub",
          agent: "toolu_agent",
        },
      },
    ]);
  });

  it("keeps the subagent type of an agent call", () => {
    const [event] = parseStreamLine(
      assistant([
        {
          type: "tool_use",
          id: "toolu_agent",
          name: "Agent",
          input: {
            description: "Review node PR 1806",
            subagent_type: "general-purpose",
            prompt: "Review it",
          },
        },
      ]),
      [api],
    );
    expect(event).toMatchObject({
      line: {
        tool: "Agent",
        target: "Review node PR 1806",
        id: "toolu_agent",
        agentType: "general-purpose",
      },
    });
  });

  it("reads the final result", () => {
    expect(
      parseStreamLine(
        JSON.stringify({
          type: "result",
          subtype: "success",
          is_error: false,
          result: " Added the currency column. ",
        }),
        [api],
      ),
    ).toEqual([
      { kind: "result", ok: true, summary: "Added the currency column." },
    ]);
  });

  it("reads the token usage of a result", () => {
    expect(
      parseStreamLine(
        JSON.stringify({
          type: "result",
          subtype: "success",
          is_error: false,
          result: "Done.",
          usage: {
            input_tokens: 1200,
            output_tokens: 3400,
            cache_read_input_tokens: 98000,
            cache_creation_input_tokens: 5600,
            server_tool_use: { web_search_requests: 0 },
          },
        }),
        [api],
      ),
    ).toEqual([
      {
        kind: "result",
        ok: true,
        summary: "Done.",
        usage: {
          input: 1200,
          output: 3400,
          cacheRead: 98000,
          cacheWrite: 5600,
        },
      },
    ]);
  });

  it("reads the errors of a failed result", () => {
    expect(
      parseStreamLine(
        JSON.stringify({
          type: "result",
          subtype: "error_during_execution",
          is_error: true,
          errors: ["No conversation found with session ID: s1"],
        }),
        [api],
      ),
    ).toEqual([
      {
        kind: "result",
        ok: false,
        summary: "No conversation found with session ID: s1",
      },
    ]);
  });

  it("marks a turn that only answered a task notification", () => {
    expect(
      parseStreamLine(
        JSON.stringify({
          type: "result",
          subtype: "success",
          result: "The server stopped.",
          origin: { kind: "task-notification" },
        }),
        [api],
      ),
    ).toEqual([
      {
        kind: "result",
        ok: true,
        summary: "The server stopped.",
        notice: true,
      },
    ]);
  });

  it("reads Claude's thinking as a thought", () => {
    expect(
      parseStreamLine(
        assistant([
          {
            type: "thinking",
            thinking: "  Checking the repo layout first.  ",
            signature: "sig",
          },
          { type: "thinking", thinking: "   " },
        ]),
        [api],
      ),
    ).toEqual([{ kind: "thought", text: "Checking the repo layout first." }]);
  });

  it("keeps the full command, its description and the tool id", () => {
    const command = "cd api && pnpm test --filter export\npnpm lint";
    const [event] = parseStreamLine(
      assistant([
        {
          type: "tool_use",
          id: "toolu_1",
          name: "Bash",
          input: { command, description: "Run the export tests" },
        },
      ]),
      [api],
    );
    expect(event).toEqual({
      kind: "tool",
      line: {
        tool: "Bash",
        target: "cd api && pnpm test --filter export",
        command,
        description: "Run the export tests",
        id: "toolu_1",
      },
      edits: false,
    });
  });

  it("reads a failed command's exit code and output", () => {
    const events = parseStreamLine(
      JSON.stringify({
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_1",
              is_error: true,
              content: "Exit code 1\n\u001b[31mFAIL\u001b[0m export.test.ts\n",
            },
          ],
        },
      }),
      [api],
    );
    expect(events).toEqual([
      {
        kind: "output",
        result: {
          id: "toolu_1",
          output: "FAIL export.test.ts",
          failed: true,
          exit: 1,
        },
      },
    ]);
  });

  it("turns an edit's structured patch into numbered hunks", () => {
    const [event] = parseStreamLine(
      JSON.stringify({
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_3",
              content: "The file has been updated.",
            },
          ],
        },
        tool_use_result: {
          structuredPatch: [
            {
              oldStart: 12,
              oldLines: 2,
              newStart: 12,
              newLines: 3,
              lines: [" setup(build) {", "+  const scope = {};", "   build();"],
            },
          ],
        },
      }),
      [api],
    );
    expect(event?.kind === "output" ? event.result.patch : null).toBe(
      "@@ -12,2 +12,3 @@\n setup(build) {\n+  const scope = {};\n   build();",
    );
  });

  it("keeps only the end of long output", () => {
    const content = Array.from({ length: 100 }, (_, index) => `line ${index}`);
    const [event] = parseStreamLine(
      JSON.stringify({
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_2",
              content: [{ type: "text", text: content.join("\n") }],
            },
          ],
        },
      }),
      [api],
    );
    const output = event?.kind === "output" ? event.result.output : "";
    expect(output?.startsWith("…\nline 60\n")).toBe(true);
    expect(output?.endsWith("line 99")).toBe(true);
  });

  it("ignores lines it does not understand", () => {
    expect(parseStreamLine("not json", [api])).toEqual([]);
    expect(parseStreamLine(JSON.stringify({ type: "system" }), [api])).toEqual(
      [],
    );
  });
});

describe("askDetail", () => {
  it("shows the command for Bash", () => {
    expect(askDetail("Bash", { command: "curl example.com" })).toBe(
      "curl example.com",
    );
  });
});

describe("editPatch", () => {
  it("keeps two lines of context around a change", () => {
    expect(
      editPatch("Edit", {
        old_string: "one\ntwo\nthree\nfour\nfive\nsix",
        new_string: "one\ntwo\nthree\n4\nfive\nsix",
      }),
    ).toBe(" two\n three\n-four\n+4\n five\n six");
  });

  it("separates the edits of a multi edit", () => {
    expect(
      editPatch("MultiEdit", {
        edits: [
          { old_string: "a", new_string: "b" },
          { old_string: "c", new_string: "d" },
        ],
      }),
    ).toBe("-a\n+b\n@\n-c\n+d");
  });

  it("caps long writes", () => {
    const content = Array.from(
      { length: 100 },
      (_, index) => `line ${index}`,
    ).join("\n");
    const patch = editPatch("Write", { content }) ?? "";
    expect(patch.split("\n")).toHaveLength(81);
    expect(patch.endsWith("@20 more lines")).toBe(true);
  });
});

const result = (id: string, content: unknown, extra: object = {}) =>
  JSON.stringify({
    type: "user",
    message: {
      content: [{ type: "tool_result", tool_use_id: id, content, ...extra }],
    },
  });

const used = (names: ToolNames, id: string, name: string, input: object) =>
  parseStreamLine(
    assistant([{ type: "tool_use", id, name, input }]),
    [api],
    undefined,
    names,
  );

describe("tool targets", () => {
  it("names what each tool works on", () => {
    expect(
      toolLine("WebSearch", { query: "effect schema unions" }, [api]).target,
    ).toBe("effect schema unions");
    expect(toolLine("Skill", { skill: "tdd", args: "x" }, [api]).target).toBe(
      "tdd",
    );
    expect(toolLine("Skill", { name: "research" }, [api]).target).toBe(
      "research",
    );
    expect(
      toolLine(
        "Agent",
        { description: "Find the export", prompt: "Look for..." },
        [api],
      ).target,
    ).toBe("Find the export");
    expect(
      toolLine("Agent", { prompt: "Look for the export" }, [api]).target,
    ).toBe("Look for the export");
  });

  it("falls back to the first short text of an unknown tool and keeps its input", () => {
    const line = toolLine(
      "mcp__linear__save_issue",
      { team: "ENG", title: "Fix the export", priority: 2 },
      [api],
    );
    expect(line.target).toBe("ENG");
    expect(line.input).toBe("team: ENG\ntitle: Fix the export\npriority: 2");
    expect(toolLine("Grep", { pattern: "csv" }, [api])).not.toHaveProperty(
      "input",
    );
  });

  it("names an artifact by its title and action", () => {
    expect(
      toolLine(
        "Artifact",
        {
          action: "publish",
          file_path: "/work/.pogon/tasks/t1/api/report.html",
          title: "Export report",
        },
        [api],
      ),
    ).toMatchObject({
      tool: "Artifact",
      target: "Export report",
      description: "publish",
    });
    expect(
      toolLine("Artifact", { file_path: "/tmp/page.html" }, [api]),
    ).toMatchObject({ target: "page.html", description: "publish" });
  });

  it("keeps input summaries short", () => {
    const summary = inputSummary({
      body: "x".repeat(5_000),
      list: Array.from({ length: 200 }, (_, index) => index),
      more: "y".repeat(400),
      last: "z".repeat(400),
      after: "w".repeat(400),
    });
    expect(summary.length).toBeLessThanOrEqual(1_300);
    expect(summary.split("\n")[0]?.endsWith("…")).toBe(true);
  });
});

describe("tool results", () => {
  it("forwards the start of a web fetch", () => {
    const names: ToolNames = new Map();
    used(names, "toolu_1", "WebFetch", { url: "https://example.com" });
    const long = Array.from({ length: 100 }, (_, index) => `line ${index}`);
    const [event] = parseStreamLine(
      result("toolu_1", long.join("\n")),
      [api],
      undefined,
      names,
    );
    expect(event).toMatchObject({ kind: "output", result: { id: "toolu_1" } });
    const output = event?.kind === "output" ? event.result.output : "";
    expect(output?.startsWith("line 0\nline 1")).toBe(true);
    expect(output?.endsWith("\n…")).toBe(true);
    expect(output?.split("\n")).toHaveLength(61);
    expect(names.size).toBe(0);
  });

  it("keeps the end of a command's output, as before", () => {
    const names: ToolNames = new Map();
    used(names, "toolu_2", "Bash", { command: "pnpm test" });
    const [event] = parseStreamLine(
      result("toolu_2", "Exit code 1\nFAIL", { is_error: true }),
      [api],
      undefined,
      names,
    );
    expect(event).toEqual({
      kind: "output",
      result: { id: "toolu_2", output: "FAIL", failed: true, exit: 1 },
    });
  });

  it("summarizes images and marks failures for MCP tools", () => {
    const names: ToolNames = new Map();
    used(names, "toolu_3", "mcp__figma__get_screenshot", { node: "1:2" });
    const [event] = parseStreamLine(
      result(
        "toolu_3",
        [
          { type: "text", text: "Frame 1" },
          { type: "image", source: { media_type: "image/png", data: "AAAA" } },
        ],
        { is_error: true },
      ),
      [api],
      undefined,
      names,
    );
    expect(event).toEqual({
      kind: "output",
      result: { id: "toolu_3", output: "Frame 1\n[Image]", failed: true },
    });
  });

  it("sends no output for reads and only a little for searches", () => {
    const names: ToolNames = new Map();
    used(names, "toolu_4", "Read", { file_path: `${api.path}/a.ts` });
    used(names, "toolu_5", "Grep", { pattern: "csv" });
    const [read] = parseStreamLine(
      result("toolu_4", "1\tconst a = 1;"),
      [api],
      undefined,
      names,
    );
    expect(read).toEqual({ kind: "output", result: { id: "toolu_4" } });
    const [grep] = parseStreamLine(
      result("toolu_5", Array.from({ length: 50 }, () => "a.ts").join("\n")),
      [api],
      undefined,
      names,
    );
    const output = grep?.kind === "output" ? grep.result.output : "";
    expect(output?.split("\n")).toHaveLength(21);
  });

  it("links a published artifact", () => {
    const names: ToolNames = new Map();
    used(names, "toolu_6", "Artifact", {
      action: "publish",
      file_path: "/tmp/report.html",
    });
    const [event] = parseStreamLine(
      result(
        "toolu_6",
        "Published report.html at https://claude.ai/code/artifact/0f3c9a2e-1111-4222-8333-944455556666. It is private.",
      ),
      [api],
      undefined,
      names,
    );
    expect(event).toMatchObject({
      kind: "output",
      result: {
        id: "toolu_6",
        link: "https://claude.ai/code/artifact/0f3c9a2e-1111-4222-8333-944455556666",
      },
    });
    expect(artifactLink("see https://example.com/artifact/1")).toBeNull();
    expect(artifactLink("at https://claude.ai/artifact/abc)")).toBe(
      "https://claude.ai/artifact/abc",
    );
  });
});

describe("readable approvals", () => {
  it("shows an artifact's action, title and file", () => {
    expect(
      askDetail("Artifact", {
        action: "delete",
        url: "https://claude.ai/code/artifact/abc",
        title: "Export report",
      }),
    ).toBe('delete "Export report" https://claude.ai/code/artifact/abc');
  });

  it("summarizes a large input instead of dumping it", () => {
    const detail = askDetail("mcp__linear__save_issue", {
      title: "Fix the export",
      description: "d".repeat(30_000),
    });
    expect(detail.startsWith("title: Fix the export\ndescription: ddd")).toBe(
      true,
    );
    expect(detail.length).toBeLessThanOrEqual(4_000);
  });
});
