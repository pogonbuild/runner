import {
  type BrowserViewFrame,
  type BrowserViewState,
  type BrowserViewStatus,
  browserModifier,
} from "@pogon/protocol";
import { describe, expect, it } from "vite-plus/test";
import { pickCopy } from "./browser-pick";
import {
  browserEndpoint,
  type BrowserViewDeps,
  editCommands,
  followedPage,
  frameGate,
  historyTarget,
  keyCodeFor,
  keyParams,
  mouseParams,
  pagePoint,
  screenMetrics,
  viewStatus,
  watchBrowser,
  wheelParams,
} from "./browser-view";

function clock(start = 1_000) {
  let now = start;
  const timers: { at: number; run: () => void; id: number }[] = [];
  let ids = 0;
  return {
    now: () => now,
    later: (run: () => void, ms: number) => {
      const id = ++ids;
      timers.push({ at: now + ms, run, id });
      return id;
    },
    cancel: (handle: unknown) => {
      const index = timers.findIndex((timer) => timer.id === handle);
      if (index >= 0) timers.splice(index, 1);
    },
    advance(ms: number) {
      now += ms;
      for (const timer of timers.filter((entry) => entry.at <= now)) {
        timers.splice(timers.indexOf(timer), 1);
        timer.run();
      }
    },
  };
}

function frame(data: string): BrowserViewFrame {
  return {
    data,
    width: 1280,
    height: 800,
    url: "http://localhost:3000/",
    title: "",
  };
}

describe("the browser view", () => {
  it("reads the browser endpoint Chrome reports on its debugging port", () => {
    expect(
      browserEndpoint("ws://127.0.0.1:53211/devtools/browser/4f1c-9a"),
    ).toEqual({ port: 53211, path: "/devtools/browser/4f1c-9a" });
    expect(browserEndpoint(undefined)).toBeNull();
    expect(browserEndpoint("ws://127.0.0.1:0/devtools/browser/a")).toBeNull();
    expect(browserEndpoint("ws://127.0.0.1:9222/devtools/page/a")).toBeNull();
    expect(browserEndpoint("ws://10.0.0.2:9222/devtools/browser/a")).toBeNull();
  });

  it("follows the page that changed last, never a blank one when another exists", () => {
    const pages = [
      { targetId: "a", url: "about:blank", title: "", at: 30 },
      { targetId: "b", url: "http://localhost:3000/", title: "", at: 10 },
      {
        targetId: "c",
        url: "http://localhost:3000/settings",
        title: "",
        at: 20,
      },
    ];
    expect(followedPage(pages)?.targetId).toBe("c");
    expect(followedPage([pages[0]!])?.targetId).toBe("a");
    expect(followedPage([])).toBeNull();
  });

  it("sends at most one frame per gap and always the latest", () => {
    const time = clock();
    const sent: string[] = [];
    const gate = frameGate((next) => sent.push(next.data), time, 200);
    gate.offer(frame("1"));
    gate.offer(frame("2"));
    gate.offer(frame("3"));
    expect(sent).toEqual(["1"]);
    time.advance(199);
    expect(sent).toEqual(["1"]);
    time.advance(1);
    expect(sent).toEqual(["1", "3"]);
    time.advance(500);
    gate.offer(frame("4"));
    expect(sent).toEqual(["1", "3", "4"]);
    gate.offer(frame("5"));
    gate.clear();
    time.advance(1_000);
    expect(sent).toEqual(["1", "3", "4"]);
  });

  it("waits for Chrome, then streams the page Claude opened", async () => {
    const time = clock();
    let endpoint: { port: number; path: string } | null = null;
    const sockets: FakeSocket[] = [];
    const deps: BrowserViewDeps = {
      connect: (url) => {
        const socket = new FakeSocket(url);
        sockets.push(socket);
        return socket;
      },
      ...time,
    };
    const states: BrowserViewState[] = [];
    const frames: BrowserViewFrame[] = [];
    const view = watchBrowser(
      async () => endpoint,
      {
        state: (state) => states.push(state),
        frame: (next) => frames.push(next),
      },
      deps,
    );
    await settle();
    expect(states).toEqual(["waiting"]);
    endpoint = { port: 4100, path: "/devtools/browser/x1" };
    time.advance(500);
    await settle();
    const socket = sockets[0]!;
    expect(socket.url).toBe("ws://127.0.0.1:4100/devtools/browser/x1");
    socket.open();
    expect(socket.methods()).toEqual(["Target.setDiscoverTargets"]);
    socket.event("Target.targetCreated", {
      targetInfo: {
        targetId: "p1",
        type: "page",
        url: "about:blank",
        title: "",
      },
    });
    await settle();
    socket.event("Target.targetCreated", {
      targetInfo: {
        targetId: "p2",
        type: "page",
        url: "http://localhost:3000/",
        title: "Northwind",
      },
    });
    await settle();
    expect(socket.methods()).toContain("Page.startScreencast");
    const attach = socket.sent.filter(
      (entry) => entry.method === "Target.attachToTarget",
    );
    expect(attach.at(-1)?.params).toEqual({ targetId: "p2", flatten: true });
    const session = socket.sessionFor("p2");
    expect(states).toEqual(["waiting", "live"]);
    socket.event(
      "Page.screencastFrame",
      {
        data: "anBn",
        sessionId: 7,
        metadata: { deviceWidth: 1280, deviceHeight: 800 },
      },
      session,
    );
    expect(frames).toEqual([
      {
        data: "anBn",
        width: 1280,
        height: 800,
        url: "http://localhost:3000/",
        title: "Northwind",
      },
    ]);
    expect(socket.sent.at(-1)).toMatchObject({
      method: "Page.screencastFrameAck",
      params: { sessionId: 7 },
      sessionId: session,
    });
    socket.close();
    expect(states).toEqual(["waiting", "live", "closed"]);
    view.stop();
    time.advance(5_000);
    await settle();
    expect(sockets).toHaveLength(1);
  });
});

describe("input from the person", () => {
  const metrics = screenMetrics({
    deviceWidth: 1000,
    deviceHeight: 600,
    pageScaleFactor: 1,
    offsetTop: 0,
  })!;

  it("maps a point on the frame to CSS pixels on the page", () => {
    expect(pagePoint(metrics, 0.5, 0.25)).toEqual({ x: 500, y: 150 });
    expect(pagePoint(metrics, -1, 2)).toEqual({ x: 0, y: 600 });
    const zoomed = screenMetrics({
      deviceWidth: 1000,
      deviceHeight: 600,
      pageScaleFactor: 2,
      offsetTop: 60,
    })!;
    expect(pagePoint(zoomed, 0.5, 0.5)).toEqual({ x: 250, y: 120 });
    expect(pagePoint(zoomed, 0, 0.05)).toEqual({ x: 0, y: 0 });
    expect(screenMetrics({ deviceWidth: 0, deviceHeight: 600 })).toBeNull();
  });

  it("turns pointer and wheel input into CDP mouse events", () => {
    expect(
      mouseParams(
        {
          _tag: "BrowserPointer",
          type: "down",
          x: 0.1,
          y: 0.5,
          button: "left",
          buttons: 1,
          clickCount: 2,
          modifiers: browserModifier.shift,
        },
        metrics,
      ),
    ).toEqual({
      type: "mousePressed",
      x: 100,
      y: 300,
      button: "left",
      buttons: 1,
      clickCount: 2,
      modifiers: 8,
    });
    expect(
      wheelParams(
        {
          _tag: "BrowserWheel",
          x: 0.5,
          y: 0.5,
          deltaX: 0,
          deltaY: 0.25,
          modifiers: 0,
        },
        metrics,
      ),
    ).toEqual({
      type: "mouseWheel",
      x: 500,
      y: 300,
      deltaX: 0,
      deltaY: 150,
      modifiers: 0,
    });
  });

  it("types printable keys and presses the rest", () => {
    expect(
      keyParams({
        _tag: "BrowserKey",
        type: "down",
        key: "h",
        code: "KeyH",
        text: "h",
        modifiers: 0,
      }),
    ).toEqual({
      type: "keyDown",
      key: "h",
      code: "KeyH",
      windowsVirtualKeyCode: 72,
      nativeVirtualKeyCode: 72,
      modifiers: 0,
      text: "h",
      unmodifiedText: "h",
    });
    expect(
      keyParams({
        _tag: "BrowserKey",
        type: "down",
        key: "Enter",
        code: "Enter",
        modifiers: 0,
      }),
    ).toMatchObject({ type: "keyDown", text: "\r", windowsVirtualKeyCode: 13 });
    expect(
      keyParams({
        _tag: "BrowserKey",
        type: "down",
        key: "Backspace",
        code: "Backspace",
        modifiers: 0,
      }),
    ).toMatchObject({ type: "rawKeyDown", windowsVirtualKeyCode: 8 });
    expect(
      keyParams({
        _tag: "BrowserKey",
        type: "up",
        key: "h",
        code: "KeyH",
        text: "h",
        modifiers: 0,
      }),
    ).not.toHaveProperty("text");
  });

  it("sends editing commands for shortcuts instead of text", () => {
    const selectAll = keyParams({
      _tag: "BrowserKey",
      type: "down",
      key: "a",
      code: "KeyA",
      text: "a",
      modifiers: browserModifier.meta,
    });
    expect(selectAll).toMatchObject({
      type: "rawKeyDown",
      commands: ["selectAll"],
    });
    expect(selectAll).not.toHaveProperty("text");
    expect(
      editCommands("z", browserModifier.meta | browserModifier.shift),
    ).toEqual(["redo"]);
    expect(editCommands("y", browserModifier.ctrl)).toEqual(["redo"]);
    expect(editCommands("ArrowLeft", browserModifier.alt)).toEqual([
      "moveWordLeft",
    ]);
    expect(
      editCommands("ArrowRight", browserModifier.meta | browserModifier.shift),
    ).toEqual(["moveToEndOfLineAndModifySelection"]);
    expect(editCommands("Backspace", browserModifier.meta)).toEqual([
      "deleteToBeginningOfLine",
    ]);
    expect(editCommands("a", 0)).toEqual([]);
  });

  it("knows the key codes Chrome needs", () => {
    expect(keyCodeFor("Tab", "Tab")).toBe(9);
    expect(keyCodeFor("ArrowDown", "ArrowDown")).toBe(40);
    expect(keyCodeFor("7", "Digit7")).toBe(55);
    expect(keyCodeFor("/", "Slash")).toBe(191);
    expect(keyCodeFor("F5", "F5")).toBe(116);
    expect(keyCodeFor("é", "")).toBe(0);
  });

  it("steps through history past blank entries", () => {
    const history = {
      currentIndex: 1,
      entries: [
        { id: 1, url: "about:blank" },
        { id: 2, url: "http://localhost:3000/" },
        { id: 3, url: "http://localhost:3000/settings" },
      ],
    };
    expect(historyTarget(history, "back")).toBeNull();
    expect(historyTarget(history, "forward")?.id).toBe(3);
    expect(historyTarget({ ...history, currentIndex: 2 }, "back")?.id).toBe(2);
  });

  it("lists the open pages and what the person can do", () => {
    expect(
      viewStatus({
        pages: [
          {
            targetId: "p1",
            url: "http://localhost:3000/",
            title: "Sundial",
            at: 1,
          },
          { targetId: "p2", url: "chrome://newtab/", title: "", at: 2 },
        ],
        followed: "p1",
        history: {
          currentIndex: 1,
          entries: [
            { id: 1, url: "http://localhost:3000/login" },
            { id: 2, url: "http://localhost:3000/" },
          ],
        },
        driver: "person",
      }),
    ).toEqual({
      page: "p1",
      pages: [{ id: "p1", url: "http://localhost:3000/", title: "Sundial" }],
      canGoBack: true,
      canGoForward: false,
      driver: "person",
    });
  });

  it("lowers the frame gap while the person acts", () => {
    const time = clock();
    const sent: string[] = [];
    const gate = frameGate((next) => sent.push(next.data), time, 200);
    gate.offer(frame("1"));
    gate.offer(frame("2"));
    gate.setGap(80);
    time.advance(80);
    expect(sent).toEqual(["1", "2"]);
  });

  it("dispatches clicks, typing and navigation on the followed page", async () => {
    const time = clock();
    const sockets: FakeSocket[] = [];
    const statuses: BrowserViewStatus[] = [];
    const view = watchBrowser(
      async () => ({ port: 4100, path: "/devtools/browser/x1" }),
      {
        state: () => undefined,
        frame: () => undefined,
        status: (status) => statuses.push(status),
      },
      {
        connect: (url) => {
          const socket = new FakeSocket(url);
          sockets.push(socket);
          return socket;
        },
        ...time,
      },
    );
    await settle();
    const socket = sockets[0]!;
    socket.open();
    socket.event("Target.targetCreated", {
      targetInfo: {
        targetId: "p1",
        type: "page",
        url: "http://localhost:3000/",
        title: "Sundial",
      },
    });
    await settle();
    const session = socket.sessionFor("p1");
    view.input({
      _tag: "BrowserPointer",
      type: "down",
      x: 0.5,
      y: 0.5,
      button: "left",
      buttons: 1,
      clickCount: 1,
      modifiers: 0,
    });
    expect(socket.methods()).not.toContain("Input.dispatchMouseEvent");
    socket.event(
      "Page.screencastFrame",
      {
        data: "anBn",
        sessionId: 1,
        metadata: { deviceWidth: 800, deviceHeight: 600, pageScaleFactor: 1 },
      },
      session,
    );
    view.input({
      _tag: "BrowserPointer",
      type: "down",
      x: 0.5,
      y: 0.5,
      button: "left",
      buttons: 1,
      clickCount: 1,
      modifiers: 0,
    });
    expect(socket.sent.at(-1)).toMatchObject({
      method: "Input.dispatchMouseEvent",
      params: { type: "mousePressed", x: 400, y: 300 },
      sessionId: session,
    });
    expect(statuses.at(-1)?.driver).toBe("person");
    for (const x of [0.1, 0.2, 0.3]) {
      view.input({
        _tag: "BrowserPointer",
        type: "move",
        x,
        y: 0.5,
        button: "left",
        buttons: 1,
        clickCount: 0,
        modifiers: 0,
      });
    }
    const moves = () =>
      socket.sent.filter(
        (entry) =>
          entry.method === "Input.dispatchMouseEvent" &&
          entry.params.type === "mouseMoved",
      );
    expect(moves().map((entry) => entry.params.x)).toEqual([80]);
    await settle();
    expect(moves().map((entry) => entry.params.x)).toEqual([80, 240]);
    view.input({ _tag: "BrowserText", text: "héllo" });
    expect(socket.sent.at(-1)).toMatchObject({
      method: "Input.insertText",
      params: { text: "héllo" },
    });
    view.input({ _tag: "BrowserNavigate", url: "file:///etc/passwd" });
    expect(socket.methods()).not.toContain("Page.navigate");
    view.input({ _tag: "BrowserNavigate", url: "http://localhost:3001/a" });
    expect(socket.sent.at(-1)).toMatchObject({
      method: "Page.navigate",
      params: { url: "http://localhost:3001/a" },
      sessionId: session,
    });
    view.input({ _tag: "BrowserViewport", width: 5000, height: 100 });
    await settle();
    expect(
      socket.sent.find((entry) => entry.method === "Browser.setContentsSize")
        ?.params,
    ).toMatchObject({ width: 1920, height: 300 });
    view.driver("claude");
    expect(statuses.at(-1)?.driver).toBe("claude");
    view.stop();
  });

  it("opens a page when the person asks before anything is open", async () => {
    const time = clock();
    const sockets: FakeSocket[] = [];
    const view = watchBrowser(
      async () => ({ port: 4100, path: "/devtools/browser/x1" }),
      { state: () => undefined, frame: () => undefined },
      {
        connect: (url) => {
          const socket = new FakeSocket(url);
          sockets.push(socket);
          return socket;
        },
        ...time,
      },
    );
    view.input({ _tag: "BrowserNavigate", url: "http://localhost:3000/" });
    await settle();
    const socket = sockets[0]!;
    socket.open();
    socket.event("Target.targetCreated", {
      targetInfo: {
        targetId: "p1",
        type: "page",
        url: "about:blank",
        title: "",
      },
    });
    await settle();
    expect(
      socket.sent.find((entry) => entry.method === "Page.navigate"),
    ).toMatchObject({
      params: { url: "http://localhost:3000/" },
      sessionId: socket.sessionFor("p1"),
    });
    view.stop();
  });
});

describe("pointing at an element", () => {
  const described = {
    tag: "button",
    selector: "main form > button.primary",
    text: "Save",
    attributes: { type: "submit" },
    styles: { "font-size": "14px" },
    box: { x: 380, y: 140, width: 40, height: 20 },
    component: "SaveButton",
    source: { file: "src/settings/form.tsx", line: 42 },
    scroll: { x: 0, y: 500 },
    viewport: { width: 800, height: 600 },
    framed: false,
  };

  async function pointable() {
    const time = clock();
    const sockets: FakeSocket[] = [];
    const view = watchBrowser(
      async () => ({ port: 4100, path: "/devtools/browser/x1" }),
      { state: () => undefined, frame: () => undefined },
      {
        connect: (url) => {
          const socket = new FakeSocket(url);
          sockets.push(socket);
          return socket;
        },
        ...time,
      },
    );
    await settle();
    const socket = sockets[0]!;
    socket.open();
    socket.event("Target.targetCreated", {
      targetInfo: {
        targetId: "p1",
        type: "page",
        url: "http://localhost:5173/settings",
        title: "Settings",
      },
    });
    await settle();
    const session = socket.sessionFor("p1");
    return { time, view, socket, session };
  }

  const showFrame = (socket: FakeSocket, session: string | undefined) =>
    socket.event(
      "Page.screencastFrame",
      {
        data: "anBn",
        sessionId: 1,
        metadata: { deviceWidth: 800, deviceHeight: 600, pageScaleFactor: 1 },
      },
      session,
    );

  it("reads the element under the point and crops a screenshot of it", async () => {
    const { view, socket, session } = await pointable();
    expect(await view.pick(0.5, 0.25)).toEqual({ error: pickCopy.noPage });
    showFrame(socket, session);
    socket.answers = {
      "DOM.getNodeForLocation": { backendNodeId: 7 },
      "DOM.resolveNode": { object: { objectId: "o1" } },
      "Runtime.callFunctionOn": { result: { value: described } },
      "Page.captureScreenshot": { data: "/9j/4AAQSkZJRg==" },
    };
    const picked = await view.pick(0.5, 0.25, (text) =>
      text.replace(/^Save$/, "[secret]"),
    );
    expect(picked).toEqual({
      element: {
        url: "http://localhost:5173/settings",
        tag: "button",
        selector: "main form > button.primary",
        text: "[secret]",
        attributes: { type: "submit" },
        box: { x: 380, y: 140, width: 40, height: 20 },
        styles: { "font-size": "14px" },
        component: "SaveButton",
        source: { file: "src/settings/form.tsx", line: 42 },
      },
      image: "/9j/4AAQSkZJRg==",
    });
    const sent = (method: string) =>
      socket.sent.filter((entry) => entry.method === method);
    expect(sent("DOM.getNodeForLocation")[0]).toMatchObject({
      params: { x: 400, y: 150, includeUserAgentShadowDOM: false },
      sessionId: session,
    });
    expect(sent("Runtime.callFunctionOn")[0]?.params).toMatchObject({
      objectId: "o1",
      returnByValue: true,
    });
    expect(
      String(sent("Runtime.callFunctionOn")[0]?.params.functionDeclaration),
    ).toContain("__reactFiber$");
    expect(sent("Runtime.releaseObject")[0]?.params).toEqual({
      objectId: "o1",
    });
    expect(sent("Page.captureScreenshot")[0]?.params).toEqual({
      format: "jpeg",
      quality: 80,
      clip: { x: 364, y: 624, width: 72, height: 52, scale: 1 },
      captureBeyondViewport: false,
    });
    await view.pick(0.1, 0.1);
    expect(sent("DOM.enable")).toHaveLength(1);
    view.stop();
  });

  it("says when there's nothing there", async () => {
    const { view, socket, session } = await pointable();
    showFrame(socket, session);
    expect(await view.pick(0.5, 0.5)).toEqual({ error: pickCopy.nothing });
    socket.answers = {
      "DOM.getNodeForLocation": { backendNodeId: 7 },
      "DOM.resolveNode": { object: { objectId: "o1" } },
      "Runtime.callFunctionOn": { exceptionDetails: { text: "boom" } },
    };
    expect(await view.pick(0.5, 0.5)).toEqual({ error: pickCopy.unreadable });
    view.stop();
    expect(await view.pick(0.5, 0.5)).toEqual({ error: pickCopy.closed });
  });

  it("gives up after five seconds", async () => {
    const { time, view, socket, session } = await pointable();
    showFrame(socket, session);
    socket.answers = { "DOM.getNodeForLocation": null };
    const picked = view.pick(0.5, 0.5);
    await settle();
    time.advance(5_000);
    expect(await picked).toEqual({ error: pickCopy.slow });
    view.stop();
  });
});

async function settle() {
  for (let index = 0; index < 10; index++) await Promise.resolve();
}

class FakeSocket {
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  sent: {
    id: number;
    method: string;
    params: Record<string, unknown>;
    sessionId?: string;
  }[] = [];
  answers: Record<string, Record<string, unknown> | null> = {};
  private sessions = new Map<string, string>();

  constructor(readonly url: string) {}

  open() {
    this.onopen?.({});
  }

  send(data: string) {
    const message = JSON.parse(data) as {
      id: number;
      method: string;
      params: Record<string, unknown>;
      sessionId?: string;
    };
    this.sent.push(message);
    const result: Record<string, unknown> = {};
    if (message.method === "Target.attachToTarget") {
      const sessionId = `s-${String(message.params.targetId)}`;
      this.sessions.set(String(message.params.targetId), sessionId);
      result.sessionId = sessionId;
    }
    if (message.method === "Browser.getWindowForTarget") {
      result.windowId = 1;
      result.bounds = { width: 1280, height: 800 };
    }
    const answer = this.answers[message.method];
    if (answer === null) return;
    if (answer) Object.assign(result, answer);
    queueMicrotask(() =>
      this.onmessage?.({ data: JSON.stringify({ id: message.id, result }) }),
    );
  }

  methods() {
    return this.sent.map((entry) => entry.method);
  }

  sessionFor(targetId: string) {
    return this.sessions.get(targetId);
  }

  event(method: string, params: Record<string, unknown>, sessionId?: string) {
    this.onmessage?.({
      data: JSON.stringify({
        method,
        params,
        ...(sessionId ? { sessionId } : {}),
      }),
    });
  }

  close() {
    this.onclose?.({});
  }
}
