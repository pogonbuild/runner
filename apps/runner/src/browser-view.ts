import {
  base64Bytes,
  type BrowserDriver,
  type BrowserInput,
  type BrowserKey,
  type BrowserPage,
  type BrowserPointer,
  type BrowserViewFrame,
  type BrowserViewState,
  type BrowserViewStatus,
  type BrowserWheel,
  browserModifier,
  browserNavigable,
  browserPickTimeout,
  browserViewActiveGap,
  browserViewGap,
  browserViewHeight,
  browserViewMaxHeight,
  browserViewMaxWidth,
  browserViewQuality,
  browserViewQuietAfter,
  browserViewWidth,
  clampViewport,
  maxBrowserFrameChars,
  maxBrowserPages,
  maxBrowserUrl,
  maxScreenshotBytes,
  pickedAttributes,
  pickedStyles,
} from "@pogon/protocol";
import {
  describeElement,
  firstPickScale,
  type PickClip,
  pickCopy,
  pickedElement,
  pickClip,
  pickRatio,
  pickQuality,
  type PickResult,
  smallerPickScale,
} from "./browser-pick";

const pollEvery = 500;

export type Endpoint = { readonly port: number; readonly path: string };

export function browserEndpoint(url: unknown): Endpoint | null {
  if (typeof url !== "string") return null;
  const match =
    /^ws:\/\/(?:127\.0\.0\.1|localhost):(\d{1,5})(\/devtools\/browser\/[\w-]+)$/.exec(
      url,
    );
  if (!match) return null;
  const port = Number(match[1]);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return null;
  return { port, path: match[2]! };
}

export type PageTarget = {
  readonly targetId: string;
  url: string;
  title: string;
  at: number;
};

export function blankPage(url: string) {
  return url === "" || url === "about:blank" || url.startsWith("chrome://");
}

export function followedPage(
  pages: Iterable<PageTarget>,
  picked?: string | null,
): PageTarget | null {
  let best: PageTarget | null = null;
  for (const page of pages) {
    if (page.targetId === picked) return page;
    if (!best) {
      best = page;
      continue;
    }
    const better =
      blankPage(best.url) !== blankPage(page.url)
        ? blankPage(best.url)
        : page.at > best.at;
    if (better) best = page;
  }
  return best;
}

export type FrameGate = {
  offer(frame: BrowserViewFrame): void;
  clear(): void;
  setGap(gap: number): void;
};

export function frameGate(
  emit: (frame: BrowserViewFrame) => void,
  clock: {
    now: () => number;
    later: (run: () => void, ms: number) => unknown;
    cancel: (handle: unknown) => void;
  },
  initialGap = browserViewGap,
): FrameGate {
  let gap = initialGap;
  let sentAt = Number.NEGATIVE_INFINITY;
  let pending: BrowserViewFrame | null = null;
  let timer: unknown = null;
  const flush = () => {
    timer = null;
    if (!pending) return;
    const frame = pending;
    pending = null;
    sentAt = clock.now();
    emit(frame);
  };
  const schedule = () => {
    const wait = sentAt + gap - clock.now();
    if (wait <= 0) flush();
    else timer = clock.later(flush, wait);
  };
  return {
    offer(frame) {
      pending = frame;
      if (timer !== null) return;
      schedule();
    },
    clear() {
      if (timer !== null) clock.cancel(timer);
      timer = null;
      pending = null;
    },
    setGap(next) {
      if (next === gap) return;
      gap = next;
      if (timer === null) return;
      clock.cancel(timer);
      timer = null;
      schedule();
    },
  };
}

export type ScreenMetrics = {
  readonly offsetTop: number;
  readonly pageScaleFactor: number;
  readonly deviceWidth: number;
  readonly deviceHeight: number;
};

export function screenMetrics(
  metadata: Record<string, unknown>,
): ScreenMetrics | null {
  const deviceWidth = Number(metadata.deviceWidth);
  const deviceHeight = Number(metadata.deviceHeight);
  if (!(deviceWidth > 0) || !(deviceHeight > 0)) return null;
  const scale = Number(metadata.pageScaleFactor);
  const top = Number(metadata.offsetTop);
  return {
    deviceWidth,
    deviceHeight,
    pageScaleFactor: scale > 0 ? scale : 1,
    offsetTop: Number.isFinite(top) && top > 0 ? top : 0,
  };
}

const hundredths = (value: number) => Math.round(value * 100) / 100;

export function pagePoint(metrics: ScreenMetrics, x: number, y: number) {
  const left = Math.min(1, Math.max(0, x)) * metrics.deviceWidth;
  const top = Math.max(
    0,
    Math.min(1, Math.max(0, y)) * metrics.deviceHeight - metrics.offsetTop,
  );
  return {
    x: hundredths(left / metrics.pageScaleFactor),
    y: hundredths(top / metrics.pageScaleFactor),
  };
}

export function mouseParams(input: BrowserPointer, metrics: ScreenMetrics) {
  return {
    type:
      input.type === "move"
        ? "mouseMoved"
        : input.type === "down"
          ? "mousePressed"
          : "mouseReleased",
    ...pagePoint(metrics, input.x, input.y),
    button: input.button,
    buttons: input.buttons,
    clickCount: input.clickCount,
    modifiers: input.modifiers,
  };
}

export function wheelParams(input: BrowserWheel, metrics: ScreenMetrics) {
  return {
    type: "mouseWheel",
    ...pagePoint(metrics, input.x, input.y),
    deltaX: hundredths(
      (input.deltaX * metrics.deviceWidth) / metrics.pageScaleFactor,
    ),
    deltaY: hundredths(
      (input.deltaY * metrics.deviceHeight) / metrics.pageScaleFactor,
    ),
    modifiers: input.modifiers,
  };
}

const namedKeyCodes: Record<string, number> = {
  Backspace: 8,
  Tab: 9,
  Enter: 13,
  Shift: 16,
  Control: 17,
  Alt: 18,
  CapsLock: 20,
  Escape: 27,
  " ": 32,
  PageUp: 33,
  PageDown: 34,
  End: 35,
  Home: 36,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  Insert: 45,
  Delete: 46,
  Meta: 91,
};

const codeKeyCodes: Record<string, number> = {
  Space: 32,
  Semicolon: 186,
  Equal: 187,
  Comma: 188,
  Minus: 189,
  Period: 190,
  Slash: 191,
  Backquote: 192,
  BracketLeft: 219,
  Backslash: 220,
  BracketRight: 221,
  Quote: 222,
};

export function keyCodeFor(key: string, code: string) {
  const named = namedKeyCodes[key];
  if (named !== undefined) return named;
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return letter[1]!.charCodeAt(0);
  const digit = /^Digit([0-9])$/.exec(code);
  if (digit) return 48 + Number(digit[1]);
  const pad = /^Numpad([0-9])$/.exec(code);
  if (pad) return 96 + Number(pad[1]);
  const fn = /^F([1-9]|1[0-2])$/.exec(key);
  if (fn) return 111 + Number(fn[1]);
  const coded = codeKeyCodes[code];
  if (coded !== undefined) return coded;
  if (/^[a-z]$/i.test(key)) return key.toUpperCase().charCodeAt(0);
  if (/^[0-9]$/.test(key)) return key.charCodeAt(0);
  return 0;
}

function has(modifiers: number, flag: number) {
  return (modifiers & flag) !== 0;
}

export function editCommands(key: string, modifiers: number): string[] {
  const meta = has(modifiers, browserModifier.meta);
  const ctrl = has(modifiers, browserModifier.ctrl);
  const alt = has(modifiers, browserModifier.alt);
  const shift = has(modifiers, browserModifier.shift);
  const letter = key.length === 1 ? key.toLowerCase() : "";
  if ((meta || ctrl) && !alt) {
    if (letter === "a") return ["selectAll"];
    if (letter === "z") return [shift ? "redo" : "undo"];
    if (letter === "y" && ctrl && !meta) return ["redo"];
  }
  const select = shift ? "AndModifySelection" : "";
  if (meta && !ctrl && !alt) {
    switch (key) {
      case "ArrowLeft":
        return [`moveToBeginningOfLine${select}`];
      case "ArrowRight":
        return [`moveToEndOfLine${select}`];
      case "ArrowUp":
        return [`moveToBeginningOfDocument${select}`];
      case "ArrowDown":
        return [`moveToEndOfDocument${select}`];
      case "Backspace":
        return ["deleteToBeginningOfLine"];
    }
  }
  if (alt && !meta && !ctrl) {
    switch (key) {
      case "ArrowLeft":
        return [`moveWordLeft${select}`];
      case "ArrowRight":
        return [`moveWordRight${select}`];
      case "Backspace":
        return ["deleteWordBackward"];
      case "Delete":
        return ["deleteWordForward"];
    }
  }
  return [];
}

export function keyParams(input: BrowserKey) {
  const keyCode = keyCodeFor(input.key, input.code);
  const shortcut =
    has(input.modifiers, browserModifier.meta) ||
    has(input.modifiers, browserModifier.ctrl);
  const commands =
    input.type === "down" ? editCommands(input.key, input.modifiers) : [];
  const text =
    input.type === "down" && !shortcut && commands.length === 0
      ? (input.text ?? (input.key === "Enter" ? "\r" : undefined))
      : undefined;
  return {
    type: input.type === "up" ? "keyUp" : text ? "keyDown" : "rawKeyDown",
    key: input.key,
    code: input.code,
    windowsVirtualKeyCode: keyCode,
    nativeVirtualKeyCode: keyCode,
    modifiers: input.modifiers,
    ...(text ? { text, unmodifiedText: text } : {}),
    ...(input.repeat ? { autoRepeat: true } : {}),
    ...(commands.length > 0 ? { commands } : {}),
  };
}

export type NavigationHistory = {
  readonly currentIndex: number;
  readonly entries: ReadonlyArray<{
    readonly id: number;
    readonly url: string;
  }>;
};

export function historyTarget(
  history: NavigationHistory,
  go: "back" | "forward",
) {
  const step = go === "back" ? -1 : 1;
  for (
    let index = history.currentIndex + step;
    index >= 0 && index < history.entries.length;
    index += step
  ) {
    const entry = history.entries[index]!;
    if (!blankPage(entry.url)) return entry;
  }
  return null;
}

export function readHistory(value: unknown): NavigationHistory | null {
  if (!value || typeof value !== "object") return null;
  const { currentIndex, entries } = value as {
    currentIndex?: unknown;
    entries?: unknown;
  };
  if (typeof currentIndex !== "number" || !Array.isArray(entries)) return null;
  return {
    currentIndex,
    entries: entries.flatMap((entry: { id?: unknown; url?: unknown }) =>
      typeof entry?.id === "number" && typeof entry.url === "string"
        ? [{ id: entry.id, url: entry.url }]
        : [],
    ),
  };
}

function clip(value: string, max: number) {
  return value.length > max ? value.slice(0, max) : value;
}

export function viewStatus(input: {
  pages: Iterable<PageTarget>;
  followed: string | undefined;
  history: NavigationHistory | null;
  driver: BrowserDriver | undefined;
}): BrowserViewStatus {
  const pages: BrowserPage[] = [];
  for (const page of input.pages) {
    if (page.url.startsWith("chrome://")) continue;
    if (pages.length >= maxBrowserPages) break;
    pages.push({
      id: clip(page.targetId, 128),
      url: clip(page.url, maxBrowserUrl),
      title: clip(page.title, 300),
    });
  }
  const history = input.history;
  return {
    ...(input.followed ? { page: clip(input.followed, 128) } : {}),
    pages,
    canGoBack: history ? historyTarget(history, "back") !== null : false,
    canGoForward: history ? historyTarget(history, "forward") !== null : false,
    ...(input.driver ? { driver: input.driver } : {}),
  };
}

export type BrowserViewEvents = {
  frame(frame: BrowserViewFrame): void;
  state(state: BrowserViewState): void;
  status?(status: BrowserViewStatus): void;
};

type Socket = {
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
  send(data: string): void;
  close(): void;
};

export type BrowserViewDeps = {
  readonly connect: (url: string) => Socket;
  readonly now: () => number;
  readonly later: (run: () => void, ms: number) => unknown;
  readonly cancel: (handle: unknown) => void;
};

export const browserViewDeps: BrowserViewDeps = {
  connect: (url) => new WebSocket(url) as unknown as Socket,
  now: () => Date.now(),
  later: (run, ms) => setTimeout(run, ms),
  cancel: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

type TargetInfo = {
  targetId?: unknown;
  type?: unknown;
  url?: unknown;
  title?: unknown;
};

type CdpMessage = {
  id?: number;
  method?: string;
  sessionId?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: unknown;
};

type Followed = {
  targetId: string;
  sessionId: string;
  metrics: ScreenMetrics | null;
};

export type BrowserView = {
  input(input: BrowserInput): void;
  pick(
    x: number,
    y: number,
    mask?: (text: string) => string,
  ): Promise<PickResult>;
  driver(driver: BrowserDriver): void;
  stop(): void;
};

const describeSource = describeElement.toString();

export function watchBrowser(
  locate: () => Promise<Endpoint | null>,
  events: BrowserViewEvents,
  deps: BrowserViewDeps = browserViewDeps,
): BrowserView {
  let stopped = false;
  let socket: Socket | null = null;
  let poller: unknown = null;
  let endpointKey = "";
  let lastState: BrowserViewState | null = null;
  let nextId = 0;
  const replies = new Map<number, (message: CdpMessage) => void>();
  const pages = new Map<string, PageTarget>();
  let followed: Followed | null = null;
  let switching: Promise<void> | null = null;
  let wanted = false;
  let history: NavigationHistory | null = null;
  let driver: BrowserDriver | undefined;
  let viewport: { width: number; height: number } | null = null;
  let picked: string | null = null;
  let pendingUrl: string | null = null;
  let sentStatus = "";
  let quiet: unknown = null;
  let moving = false;
  let nextMove: BrowserPointer | null = null;
  let domSession: string | null = null;

  const state = (next: BrowserViewState) => {
    if (next === lastState || stopped) return;
    lastState = next;
    events.state(next);
  };

  const gate = frameGate((frame) => {
    if (!stopped) events.frame(frame);
  }, deps);

  const emitStatus = () => {
    if (stopped || !events.status) return;
    const status = viewStatus({
      pages: pages.values(),
      followed: followed?.targetId,
      history,
      driver,
    });
    const text = JSON.stringify(status);
    if (text === sentStatus) return;
    sentStatus = text;
    events.status(status);
  };

  const send = (
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
  ) =>
    new Promise<CdpMessage>((resolve) => {
      const current = socket;
      if (!current) return resolve({});
      const id = ++nextId;
      replies.set(id, resolve);
      try {
        current.send(
          JSON.stringify({
            id,
            method,
            params,
            ...(sessionId ? { sessionId } : {}),
          }),
        );
      } catch {
        replies.delete(id);
        resolve({});
      }
    });

  const refreshHistory = async () => {
    const target = followed;
    if (!target) return;
    const reply = await send("Page.getNavigationHistory", {}, target.sessionId);
    if (followed !== target) return;
    history = readHistory(reply.result);
    emitStatus();
  };

  const applyViewport = async () => {
    const target = followed;
    const size = viewport;
    if (!target || !size) return;
    const window = await send("Browser.getWindowForTarget", {
      targetId: target.targetId,
    });
    const windowId = window.result?.windowId;
    if (typeof windowId !== "number") return;
    const set = await send("Browser.setContentsSize", {
      windowId,
      width: size.width,
      height: size.height,
    });
    if (!set.error) return;
    const bounds = window.result?.bounds as
      | { width?: unknown; height?: unknown }
      | undefined;
    const metrics = target.metrics;
    const extraWidth =
      metrics && typeof bounds?.width === "number"
        ? Math.max(0, bounds.width - metrics.deviceWidth)
        : 0;
    const extraHeight =
      metrics && typeof bounds?.height === "number"
        ? Math.max(0, bounds.height - metrics.deviceHeight)
        : 0;
    await send("Browser.setWindowBounds", {
      windowId,
      bounds: {
        width: Math.round(size.width + extraWidth),
        height: Math.round(size.height + extraHeight),
        windowState: "normal",
      },
    });
  };

  const navigate = (url: string) => {
    const target = followed;
    if (target) {
      void send("Page.navigate", { url }, target.sessionId);
      return;
    }
    if (pages.size === 0 && socket) {
      void send("Target.createTarget", { url });
      return;
    }
    pendingUrl = url;
  };

  const follow = async () => {
    const page = followedPage(pages.values(), picked);
    if (!page || page.targetId === followed?.targetId) return;
    const previous = followed;
    followed = null;
    history = null;
    if (previous) {
      void send("Page.stopScreencast", {}, previous.sessionId);
      void send("Target.detachFromTarget", { sessionId: previous.sessionId });
    }
    const attached = await send("Target.attachToTarget", {
      targetId: page.targetId,
      flatten: true,
    });
    const sessionId = attached.result?.sessionId;
    if (typeof sessionId !== "string" || stopped) return;
    followed = { targetId: page.targetId, sessionId, metrics: null };
    await send("Page.enable", {}, sessionId);
    await send(
      "Page.startScreencast",
      {
        format: "jpeg",
        quality: browserViewQuality,
        maxWidth: browserViewMaxWidth,
        maxHeight: browserViewMaxHeight,
        everyNthFrame: 1,
      },
      sessionId,
    );
    state("live");
    emitStatus();
    void refreshHistory();
    void applyViewport();
    const url = pendingUrl;
    pendingUrl = null;
    if (url) navigate(url);
  };

  const reconsider = () => {
    if (switching) {
      wanted = true;
      return;
    }
    switching = follow()
      .catch(() => undefined)
      .finally(() => {
        switching = null;
        if (wanted) {
          wanted = false;
          reconsider();
        }
      });
  };

  const notePage = (info: TargetInfo | undefined) => {
    if (!info || info.type !== "page" || typeof info.targetId !== "string") {
      return;
    }
    const url = typeof info.url === "string" ? info.url : "";
    const title = typeof info.title === "string" ? info.title : "";
    const known = pages.get(info.targetId);
    if (info.targetId !== picked && (!known || known.url !== url)) {
      picked = null;
    }
    if (!known) {
      pages.set(info.targetId, {
        targetId: info.targetId,
        url,
        title,
        at: deps.now(),
      });
    } else {
      if (known.url !== url) known.at = deps.now();
      known.url = url;
      known.title = title;
    }
    emitStatus();
    reconsider();
  };

  const onMessage = (raw: unknown) => {
    let message: CdpMessage;
    try {
      message = JSON.parse(String(raw)) as CdpMessage;
    } catch {
      return;
    }
    if (typeof message.id === "number") {
      const reply = replies.get(message.id);
      replies.delete(message.id);
      reply?.(message);
      return;
    }
    const params = message.params ?? {};
    switch (message.method) {
      case "Target.targetCreated":
      case "Target.targetInfoChanged":
        notePage(params.targetInfo as TargetInfo | undefined);
        return;
      case "Target.targetDestroyed":
        if (typeof params.targetId === "string") {
          pages.delete(params.targetId);
          if (picked === params.targetId) picked = null;
          if (followed?.targetId === params.targetId) {
            followed = null;
            history = null;
          }
          emitStatus();
          reconsider();
        }
        return;
      case "Page.frameNavigated": {
        const frame = params.frame as { parentId?: unknown } | undefined;
        if (
          followed &&
          message.sessionId === followed.sessionId &&
          frame &&
          frame.parentId === undefined
        ) {
          void refreshHistory();
        }
        return;
      }
      case "Page.navigatedWithinDocument":
        if (followed && message.sessionId === followed.sessionId) {
          void refreshHistory();
        }
        return;
      case "Page.screencastFrame": {
        void send(
          "Page.screencastFrameAck",
          { sessionId: params.sessionId },
          message.sessionId,
        );
        if (!followed || message.sessionId !== followed.sessionId) return;
        const metadata = (params.metadata ?? {}) as Record<string, unknown>;
        const metrics = screenMetrics(metadata);
        if (metrics) followed.metrics = metrics;
        if (
          typeof params.data !== "string" ||
          params.data.length > maxBrowserFrameChars
        ) {
          return;
        }
        const page = pages.get(followed.targetId);
        gate.offer({
          data: params.data,
          width: Math.round(metrics?.deviceWidth ?? browserViewWidth),
          height: Math.round(metrics?.deviceHeight ?? browserViewHeight),
          url: page?.url ?? "",
          title: page?.title ?? "",
        });
        return;
      }
    }
  };

  const disconnected = () => {
    socket = null;
    followed = null;
    history = null;
    pages.clear();
    gate.clear();
    moving = false;
    nextMove = null;
    for (const reply of replies.values()) reply({});
    replies.clear();
    if (stopped) return;
    state("closed");
    emitStatus();
    poller = deps.later(poll, pollEvery);
  };

  const open = (endpoint: Endpoint) => {
    const current = deps.connect(
      `ws://127.0.0.1:${endpoint.port}${endpoint.path}`,
    );
    socket = current;
    current.onopen = () => {
      void send("Target.setDiscoverTargets", { discover: true });
    };
    current.onmessage = (event) => onMessage(event.data);
    current.onerror = () => undefined;
    current.onclose = () => {
      if (socket === current) disconnected();
    };
  };

  async function poll() {
    poller = null;
    if (stopped || socket) return;
    const endpoint = await locate().catch(() => null);
    if (stopped || socket) return;
    const key = endpoint ? `${endpoint.port}${endpoint.path}` : "";
    if (!endpoint || key === endpointKey) {
      if (lastState === null) state("waiting");
      poller = deps.later(poll, pollEvery);
      return;
    }
    endpointKey = key;
    open(endpoint);
  }

  const active = () => {
    gate.setGap(browserViewActiveGap);
    if (quiet !== null) deps.cancel(quiet);
    quiet = deps.later(() => {
      quiet = null;
      gate.setGap(browserViewGap);
    }, browserViewQuietAfter);
  };

  const acted = () => {
    active();
    if (driver === "person") return;
    driver = "person";
    emitStatus();
  };

  const move = (input: BrowserPointer) => {
    const target = followed;
    if (!target?.metrics) return;
    if (moving) {
      nextMove = input;
      return;
    }
    moving = true;
    void send(
      "Input.dispatchMouseEvent",
      mouseParams(input, target.metrics),
      target.sessionId,
    ).finally(() => {
      moving = false;
      const queued = nextMove;
      nextMove = null;
      if (queued && !stopped) move(queued);
    });
  };

  const capture = async (sessionId: string, area: PickClip, ratio: number) => {
    let scale = firstPickScale(area, ratio);
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const shot = await send(
        "Page.captureScreenshot",
        {
          format: "jpeg",
          quality: pickQuality,
          clip: { ...area, scale },
          captureBeyondViewport: false,
        },
        sessionId,
      );
      const data = shot.result?.data;
      if (typeof data !== "string" || data.length < 4) return undefined;
      const bytes = base64Bytes(data);
      if (bytes <= maxScreenshotBytes) return data;
      scale = smallerPickScale(scale, bytes);
    }
    return undefined;
  };

  const pickAt = async (
    x: number,
    y: number,
    mask?: (text: string) => string,
  ): Promise<PickResult> => {
    const target = followed;
    if (!socket) return { error: pickCopy.closed };
    if (!target?.metrics) return { error: pickCopy.noPage };
    const { sessionId } = target;
    if (domSession !== sessionId) {
      const enabled = await send("DOM.enable", {}, sessionId);
      if (enabled.error || !enabled.result) return { error: pickCopy.closed };
      domSession = sessionId;
    }
    const point = pagePoint(target.metrics, x, y);
    const located = await send(
      "DOM.getNodeForLocation",
      {
        x: Math.round(point.x),
        y: Math.round(point.y),
        includeUserAgentShadowDOM: false,
        ignorePointerEventsNone: true,
      },
      sessionId,
    );
    const backendNodeId = located.result?.backendNodeId;
    if (typeof backendNodeId !== "number") return { error: pickCopy.nothing };
    const resolved = await send(
      "DOM.resolveNode",
      { backendNodeId },
      sessionId,
    );
    const handle = resolved.result?.object as
      | { objectId?: unknown }
      | undefined;
    const objectId = handle?.objectId;
    if (typeof objectId !== "string") return { error: pickCopy.unreadable };
    const described = await send(
      "Runtime.callFunctionOn",
      {
        objectId,
        functionDeclaration: describeSource,
        arguments: [{ value: pickedAttributes }, { value: pickedStyles }],
        returnByValue: true,
        silent: true,
      },
      sessionId,
    );
    void send("Runtime.releaseObject", { objectId }, sessionId);
    const reply = described.result as
      | { result?: { value?: unknown }; exceptionDetails?: unknown }
      | undefined;
    if (!reply || reply.exceptionDetails) return { error: pickCopy.unreadable };
    const raw = reply.result?.value;
    const element = pickedElement(
      raw,
      pages.get(target.targetId)?.url ?? "",
      mask,
    );
    if (!element) return { error: pickCopy.unreadable };
    const area = pickClip(raw);
    const image = area
      ? await capture(sessionId, area, pickRatio(raw))
      : undefined;
    return { element, ...(image ? { image } : {}) };
  };

  void poll();

  return {
    pick(x, y, mask) {
      if (stopped) return Promise.resolve({ error: pickCopy.closed });
      return new Promise<PickResult>((resolve) => {
        let done = false;
        let timer: unknown = null;
        const finish = (result: PickResult) => {
          if (done) return;
          done = true;
          if (timer !== null) deps.cancel(timer);
          resolve(result);
        };
        timer = deps.later(
          () => finish({ error: pickCopy.slow }),
          browserPickTimeout,
        );
        pickAt(x, y, mask).then(finish, () =>
          finish({ error: pickCopy.unreadable }),
        );
      });
    },
    input(input) {
      if (stopped) return;
      const target = followed;
      switch (input._tag) {
        case "BrowserPointer": {
          if (input.type === "move") {
            active();
            move(input);
            return;
          }
          nextMove = null;
          if (!target?.metrics) return;
          acted();
          void send(
            "Input.dispatchMouseEvent",
            mouseParams(input, target.metrics),
            target.sessionId,
          );
          return;
        }
        case "BrowserWheel":
          if (!target?.metrics) return;
          acted();
          void send(
            "Input.dispatchMouseEvent",
            wheelParams(input, target.metrics),
            target.sessionId,
          );
          return;
        case "BrowserKey":
          if (!target) return;
          acted();
          void send(
            "Input.dispatchKeyEvent",
            keyParams(input),
            target.sessionId,
          );
          return;
        case "BrowserText":
          if (!target) return;
          acted();
          void send("Input.insertText", { text: input.text }, target.sessionId);
          return;
        case "BrowserNavigate": {
          const url = browserNavigable(input.url);
          if (!url) return;
          acted();
          navigate(url);
          return;
        }
        case "BrowserHistory": {
          if (!target) return;
          acted();
          void send("Page.getNavigationHistory", {}, target.sessionId).then(
            (reply) => {
              const read = readHistory(reply.result);
              const entry = read ? historyTarget(read, input.go) : null;
              if (!entry || followed !== target) return;
              void send(
                "Page.navigateToHistoryEntry",
                { entryId: entry.id },
                target.sessionId,
              );
            },
          );
          return;
        }
        case "BrowserReload":
          if (!target) return;
          acted();
          void send("Page.reload", {}, target.sessionId);
          return;
        case "BrowserPickPage": {
          const page = pages.get(input.page);
          if (!page) return;
          acted();
          picked = page.targetId;
          void send("Target.activateTarget", { targetId: page.targetId });
          reconsider();
          return;
        }
        case "BrowserViewport":
          viewport = clampViewport(input.width, input.height);
          void applyViewport();
          return;
      }
    },
    driver(next) {
      if (stopped || driver === next) return;
      driver = next;
      emitStatus();
    },
    stop() {
      stopped = true;
      if (poller !== null) deps.cancel(poller);
      poller = null;
      if (quiet !== null) deps.cancel(quiet);
      quiet = null;
      gate.clear();
      const current = socket;
      socket = null;
      try {
        current?.close();
      } catch {}
    },
  };
}
