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

const picked = {
  url: "http://localhost:5173/settings",
  tag: "button",
  selector: "main form > button.primary",
  text: "Save changes",
  attributes: { class: "primary", type: "submit", "aria-label": "Save" },
  box: { x: 640, y: 412.5, width: 120, height: 36 },
  styles: { "font-size": "14px", color: "rgb(255, 255, 255)" },
  component: "SaveButton",
  source: { file: "src/settings/form.tsx", line: 42, column: 7 },
};

describe("pointing at an element", () => {
  it("rides the browser input as BrowserPick", () => {
    const pick = { _tag: "BrowserPick", requestId: "r-1", x: 0.25, y: 1 };
    expect(decodeInput(JSON.stringify(pick))).toEqual(Option.some(pick));
    for (const input of [
      { ...pick, x: 1.5 },
      { ...pick, requestId: "" },
      { ...pick, requestId: "x".repeat(65) },
      { ...pick, requestId: "a b" },
    ]) {
      expect(Option.isNone(decodeInput(JSON.stringify(input)))).toBe(true);
    }
  });

  it("carries the element back from the runner and to the viewer", () => {
    const message = {
      _tag: "TaskBrowserPicked",
      taskId: "t1",
      requestId: "r-1",
      element: picked,
      image: "/9j/4AAQSkZJRg==",
    };
    expect(decodeRunner(JSON.stringify(message))).toEqual(Option.some(message));
    const viewer = {
      _tag: "BrowserViewerPicked",
      requestId: "r-1",
      error: "There's no element there to point at.",
    };
    expect(decodeViewer(JSON.stringify(viewer))).toEqual(Option.some(viewer));
  });

  it("keeps only the allowed attributes and styles", () => {
    const decoded = decodeRunner(
      JSON.stringify({
        _tag: "TaskBrowserPicked",
        taskId: "t1",
        requestId: "r-1",
        element: {
          ...picked,
          attributes: { ...picked.attributes, onclick: "steal()", value: "pw" },
          styles: { ...picked.styles, content: "'hi'" },
        },
      }),
    );
    expect(Option.isSome(decoded)).toBe(true);
    const element = Option.isSome(decoded)
      ? (decoded.value as { element?: typeof picked }).element
      : undefined;
    expect(Object.keys(element?.attributes ?? {}).sort()).toEqual([
      "aria-label",
      "class",
      "type",
    ]);
    expect(Object.keys(element?.styles ?? {}).sort()).toEqual([
      "color",
      "font-size",
    ]);
  });

  it("refuses an element over its caps", () => {
    for (const element of [
      { ...picked, url: "x".repeat(2_001) },
      { ...picked, selector: "x".repeat(301) },
      { ...picked, text: "x".repeat(301) },
      { ...picked, tag: "Button" },
      { ...picked, attributes: { class: "x".repeat(201) } },
      { ...picked, attributes: { title: "x".repeat(201) } },
      { ...picked, styles: { color: "x".repeat(201) } },
      { ...picked, component: "x".repeat(101) },
      { ...picked, source: { file: "x".repeat(301), line: 1 } },
      { ...picked, source: { file: "a.tsx", line: 0 } },
      { ...picked, box: { x: 0, y: 0, width: -1, height: 1 } },
    ]) {
      const message = {
        _tag: "TaskBrowserPicked",
        taskId: "t1",
        requestId: "r-1",
        element,
      };
      expect(Option.isNone(decodeRunner(JSON.stringify(message)))).toBe(true);
    }
  });

  it("refuses a screenshot that isn't base64 or is too large", () => {
    for (const image of [
      "not base64!",
      "A".repeat(Math.ceil(1_000_000 / 3) * 4 + 4),
    ]) {
      const message = {
        _tag: "BrowserViewerPicked",
        requestId: "r-1",
        element: picked,
        image,
      };
      expect(Option.isNone(decodeViewer(JSON.stringify(message)))).toBe(true);
    }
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
