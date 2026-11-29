import { Option, Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";
import {
  BrowserInputJson,
  BrowserViewerMessageJson,
  browserNavigable,
  clampViewport,
  RoomMessageJson,
  RunnerMessageJson,
} from "./index";

const decodeInput = Schema.decodeUnknownOption(BrowserInputJson);
const decodeViewer = Schema.decodeUnknownOption(BrowserViewerMessageJson);
const decodeRoom = Schema.decodeUnknownOption(RoomMessageJson);
const decodeRunner = Schema.decodeUnknownOption(RunnerMessageJson);

const click = {
  _tag: "BrowserPointer",
  type: "down",
  x: 0.25,
  y: 0.75,
  button: "left",
  buttons: 1,
  clickCount: 1,
  modifiers: 0,
};

describe("browser input", () => {
  it("decodes what a viewer sends", () => {
    for (const input of [
      click,
      {
        _tag: "BrowserWheel",
        x: 0.5,
        y: 0.5,
        deltaX: 0,
        deltaY: -0.4,
        modifiers: 8,
      },
      {
        _tag: "BrowserKey",
        type: "down",
        key: "Enter",
        code: "Enter",
        modifiers: 0,
      },
      {
        _tag: "BrowserKey",
        type: "down",
        key: "a",
        code: "KeyA",
        text: "a",
        modifiers: 0,
        repeat: true,
      },
      { _tag: "BrowserText", text: "pögon 🐝" },
      { _tag: "BrowserNavigate", url: "http://localhost:3000/" },
      { _tag: "BrowserHistory", go: "back" },
      { _tag: "BrowserReload" },
      { _tag: "BrowserPickPage", page: "8F2A" },
      { _tag: "BrowserViewport", width: 900, height: 640 },
    ]) {
      expect(decodeInput(JSON.stringify(input))).toEqual(Option.some(input));
    }
  });

  it("refuses input out of range or of the wrong shape", () => {
    for (const input of [
      { ...click, x: 1.2 },
      { ...click, y: -0.1 },
      { ...click, clickCount: 9 },
      { ...click, modifiers: 16 },
      { ...click, button: "thumb" },
      {
        _tag: "BrowserWheel",
        x: 0,
        y: 0,
        deltaX: 0,
        deltaY: 400,
        modifiers: 0,
      },
      { _tag: "BrowserKey", type: "down", key: "", code: "", modifiers: 0 },
      {
        _tag: "BrowserKey",
        type: "down",
        key: "a",
        code: "KeyA",
        text: "too long text",
        modifiers: 0,
      },
      { _tag: "BrowserText", text: "" },
      { _tag: "BrowserText", text: "x".repeat(4_001) },
      { _tag: "BrowserNavigate", url: "x".repeat(2_049) },
      { _tag: "BrowserHistory", go: "up" },
      { _tag: "BrowserViewport", width: 0, height: 600 },
      { _tag: "RunTask" },
    ]) {
      expect(Option.isNone(decodeInput(JSON.stringify(input)))).toBe(true);
    }
  });

  it("travels from the room to the runner as BrowserControl", () => {
    const message = { _tag: "BrowserControl", taskId: "t1", input: click };
    expect(decodeRoom(JSON.stringify(message))).toEqual(Option.some(message));
  });
});

describe("browser view messages", () => {
  it("carries the runner's status and note", () => {
    const message = {
      _tag: "TaskBrowserView",
      taskId: "t1",
      state: "idle",
      note: "Pogon didn't find Google Chrome or Chromium on this computer.",
      status: {
        page: "p1",
        pages: [{ id: "p1", url: "http://localhost:3000/", title: "Sundial" }],
        canGoBack: true,
        canGoForward: false,
        driver: "claude",
      },
    };
    expect(decodeRunner(JSON.stringify(message))).toEqual(Option.some(message));
  });

  it("tells viewers their access, the status and why nothing opened", () => {
    for (const message of [
      { _tag: "BrowserViewerAccess", access: "drive" },
      { _tag: "BrowserViewerAccess", access: "outdated" },
      { _tag: "BrowserViewerState", state: "idle", note: "No Chrome." },
      {
        _tag: "BrowserViewerStatus",
        status: { pages: [], canGoBack: false, canGoForward: false },
      },
    ]) {
      expect(decodeViewer(JSON.stringify(message))).toEqual(
        Option.some(message),
      );
    }
    expect(
      Option.isNone(
        decodeViewer(
          JSON.stringify({ _tag: "BrowserViewerAccess", access: "admin" }),
        ),
      ),
    ).toBe(true);
  });
});

describe("browser limits", () => {
  it("clamps the viewport to a size Chrome renders well", () => {
    expect(clampViewport(5_000, 100)).toEqual({ width: 1920, height: 300 });
    expect(clampViewport(200.4, 799.6)).toEqual({ width: 360, height: 800 });
  });

  it("navigates only to web pages", () => {
    expect(browserNavigable("http://localhost:3000")).toBe(
      "http://localhost:3000/",
    );
    expect(browserNavigable("https://sundial.app/pricing")).toBe(
      "https://sundial.app/pricing",
    );
    expect(browserNavigable("file:///etc/passwd")).toBeNull();
    expect(browserNavigable("javascript:alert(1)")).toBeNull();
    expect(browserNavigable("chrome://settings")).toBeNull();
    expect(browserNavigable("not a url")).toBeNull();
  });
});
