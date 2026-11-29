import { Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";
import {
  base64Bytes,
  BrowserMessageJson,
  isBrowserTool,
  maxScreenshotBytes,
  RunnerMessageJson,
  type TranscriptItem,
  withScreenshot,
} from "./index";

const tool = (id: string, extra: object = {}): TranscriptItem => ({
  kind: "tool",
  tool: {
    tool: "mcp__browser__take_screenshot",
    target: "localhost:5173",
    id,
    ...extra,
  },
});

const images = (items: ReadonlyArray<TranscriptItem>) =>
  items.flatMap((item) =>
    item.kind === "tool" && item.tool.image ? [item.tool.image.name] : [],
  );

describe("screenshots", () => {
  it("round-trips a screenshot from the runner", () => {
    const message = {
      _tag: "TaskProgress",
      taskId: "t1",
      screenshot: {
        id: "toolu_1",
        type: "image/jpeg",
        data: "/9j/4AAQSkZJRg==",
      },
    } as const;
    const json = Schema.encodeSync(RunnerMessageJson)(message);
    expect(Schema.decodeUnknownSync(RunnerMessageJson)(json)).toEqual(message);
  });

  it("rejects a screenshot that is not base64 or too large", () => {
    const decode = (data: string, type = "image/png") =>
      Schema.decodeUnknownSync(RunnerMessageJson)(
        JSON.stringify({
          _tag: "TaskProgress",
          taskId: "t1",
          screenshot: { id: "toolu_1", type, data },
        }),
      );
    expect(() => decode("not base64!")).toThrow();
    expect(() => decode("iVBORw0KGgo=", "image/svg+xml")).toThrow();
    expect(() =>
      decode("A".repeat(Math.ceil(maxScreenshotBytes / 3) * 4 + 4)),
    ).toThrow();
  });

  it("carries an image on a tool line to the browser", () => {
    const message = {
      _tag: "TaskRunChanged",
      taskId: "t1",
      run: {
        phase: "running",
        plan: [],
        log: [],
        changes: [],
        transcript: [tool("toolu_1", { image: { name: "screenshot-1.jpg" } })],
      },
    } as const;
    const json = Schema.encodeSync(BrowserMessageJson)(message);
    expect(Schema.decodeUnknownSync(BrowserMessageJson)(json)).toEqual(message);
  });

  it("refuses image names that could leave the task's folder", () => {
    const decode = (name: string) =>
      Schema.decodeUnknownSync(BrowserMessageJson)(
        JSON.stringify({
          _tag: "TaskRunChanged",
          taskId: "t1",
          run: {
            phase: "running",
            plan: [],
            log: [],
            changes: [],
            transcript: [tool("toolu_1", { image: { name } })],
          },
        }),
      );
    expect(() => decode("../secrets.txt")).toThrow();
    expect(() => decode(".hidden")).toThrow();
    expect(() => decode("a/b.jpg")).toThrow();
  });

  it("drops fields an older client doesn't know", () => {
    const decoded = Schema.decodeUnknownSync(RunnerMessageJson)(
      JSON.stringify({ _tag: "TaskProgress", taskId: "t1", later: true }),
    );
    expect(decoded).toEqual({ _tag: "TaskProgress", taskId: "t1" });
  });

  it("counts the bytes behind base64", () => {
    expect(base64Bytes("YQ==")).toBe(1);
    expect(base64Bytes("YWI=")).toBe(2);
    expect(base64Bytes("YWJj")).toBe(3);
  });

  it("knows the browser's tools", () => {
    expect(isBrowserTool("mcp__browser__navigate_page")).toBe(true);
    expect(isBrowserTool("mcp__pogon__plan")).toBe(false);
    expect(isBrowserTool("mcp__browsers__click")).toBe(false);
  });

  it("puts the image on its tool line", () => {
    const result = withScreenshot([tool("a"), tool("b")], "b", {
      name: "screenshot-b.jpg",
    });
    expect(result?.dropped).toEqual([]);
    expect(result?.items[1]).toEqual(
      tool("b", { image: { name: "screenshot-b.jpg" } }),
    );
  });

  it("ignores a result whose line is gone or belongs to a subagent", () => {
    expect(withScreenshot([tool("a")], "z", { name: "x.jpg" })).toBeNull();
    expect(
      withScreenshot([tool("a", { agent: "toolu_agent" })], "a", {
        name: "x.jpg",
      }),
    ).toBeNull();
  });

  it("keeps only the newest screenshots of a run", () => {
    let items: TranscriptItem[] = [tool("a"), tool("b"), tool("c")];
    const dropped: string[] = [];
    for (const id of ["a", "b", "c"]) {
      const result = withScreenshot(items, id, { name: `${id}.jpg` }, 2);
      items = result?.items ?? items;
      dropped.push(...(result?.dropped ?? []));
    }
    expect(images(items)).toEqual(["b.jpg", "c.jpg"]);
    expect(dropped).toEqual(["a.jpg"]);
  });

  it("replaces an earlier image on the same line", () => {
    const result = withScreenshot(
      [tool("a", { image: { name: "old.jpg" } })],
      "a",
      { name: "new.jpg" },
    );
    expect(result?.dropped).toEqual(["old.jpg"]);
    expect(images(result?.items ?? [])).toEqual(["new.jpg"]);
  });
});
