import { Schema } from "effect";
import { maxScreenshotBytes } from "./transcript";

export const browserViewWidth = 1280;
export const browserViewHeight = 800;
export const browserViewScale = 2;
export const browserViewMaxWidth = 3840;
export const browserViewMaxHeight = 2400;
export const browserViewQuality = 80;
export const browserViewGap = 200;
export const browserViewActiveGap = 80;
export const browserViewQuietAfter = 3_000;
export const maxBrowserFrameChars = 4_000_000;
export const maxBrowserUrl = 2_048;
export const maxBrowserText = 4_000;
export const maxBrowserPages = 8;
export const browserIdleMs = 15 * 60_000;
export const browserViewport = {
  minWidth: 360,
  maxWidth: 1920,
  minHeight: 300,
  maxHeight: 1200,
} as const;
export const browserViewFeature = "browser-view";
export const browserControlFeature = "browser-control";
export const browserPickFeature = "browser-pick";
export const browserPickTimeout = 5_000;
export const browserPickWait = 15_000;
export const maxPickedUrl = 2_000;
export const maxPickedTag = 64;
export const maxPickedSelector = 300;
export const maxPickedText = 300;
export const maxPickedClass = 200;
export const maxPickedValue = 200;
export const maxPickedComponent = 100;
export const maxPickedFile = 300;
export const maxPickedError = 400;
export const pickedAttributes = [
  "id",
  "class",
  "role",
  "aria-label",
  "name",
  "type",
  "href",
  "placeholder",
  "alt",
  "title",
  "data-testid",
] as const;
export type PickedAttribute = (typeof pickedAttributes)[number];
export const pickedStyles = [
  "color",
  "background-color",
  "font-family",
  "font-size",
  "font-weight",
  "line-height",
  "display",
  "position",
  "padding",
  "margin",
  "border-radius",
  "gap",
] as const;
export type PickedStyle = (typeof pickedStyles)[number];

export const BrowserViewState = Schema.Literals([
  "idle",
  "waiting",
  "live",
  "closed",
]);
export type BrowserViewState = typeof BrowserViewState.Type;

export const BrowserViewFrame = Schema.Struct({
  data: Schema.String.check(Schema.isMaxLength(maxBrowserFrameChars)),
  width: Schema.Number,
  height: Schema.Number,
  url: Schema.String,
  title: Schema.String,
});
export type BrowserViewFrame = typeof BrowserViewFrame.Type;

export const BrowserDriver = Schema.Literals(["claude", "person"]);
export type BrowserDriver = typeof BrowserDriver.Type;

export const BrowserPage = Schema.Struct({
  id: Schema.String.check(Schema.isMaxLength(128)),
  url: Schema.String.check(Schema.isMaxLength(maxBrowserUrl)),
  title: Schema.String.check(Schema.isMaxLength(300)),
});
export type BrowserPage = typeof BrowserPage.Type;

export const BrowserViewStatus = Schema.Struct({
  page: Schema.optional(Schema.String.check(Schema.isMaxLength(128))),
  pages: Schema.Array(BrowserPage).check(Schema.isMaxLength(maxBrowserPages)),
  canGoBack: Schema.Boolean,
  canGoForward: Schema.Boolean,
  driver: Schema.optional(BrowserDriver),
});
export type BrowserViewStatus = typeof BrowserViewStatus.Type;

export const WatchBrowser = Schema.TaggedStruct("WatchBrowser", {
  taskId: Schema.String,
  watching: Schema.Boolean,
});
export type WatchBrowser = typeof WatchBrowser.Type;

export const TaskBrowserView = Schema.TaggedStruct("TaskBrowserView", {
  taskId: Schema.String,
  state: BrowserViewState,
  frame: Schema.optional(BrowserViewFrame),
  status: Schema.optional(BrowserViewStatus),
  note: Schema.optional(Schema.String.check(Schema.isMaxLength(400))),
});
export type TaskBrowserView = typeof TaskBrowserView.Type;

const Fraction = Schema.Number.check(
  Schema.isBetween({ minimum: 0, maximum: 1 }),
);
const Delta = Schema.Number.check(
  Schema.isBetween({ minimum: -20, maximum: 20 }),
);
const Modifiers = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: 15 }),
);
const Size = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 8192 }));

export const browserModifier = {
  alt: 1,
  ctrl: 2,
  meta: 4,
  shift: 8,
} as const;

export const BrowserButton = Schema.Literals([
  "none",
  "left",
  "middle",
  "right",
  "back",
  "forward",
]);
export type BrowserButton = typeof BrowserButton.Type;

export const BrowserPointer = Schema.TaggedStruct("BrowserPointer", {
  type: Schema.Literals(["move", "down", "up"]),
  x: Fraction,
  y: Fraction,
  button: BrowserButton,
  buttons: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 31 })),
  clickCount: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 })),
  modifiers: Modifiers,
});
export type BrowserPointer = typeof BrowserPointer.Type;

export const BrowserWheel = Schema.TaggedStruct("BrowserWheel", {
  x: Fraction,
  y: Fraction,
  deltaX: Delta,
  deltaY: Delta,
  modifiers: Modifiers,
});
export type BrowserWheel = typeof BrowserWheel.Type;

export const BrowserKey = Schema.TaggedStruct("BrowserKey", {
  type: Schema.Literals(["down", "up"]),
  key: Schema.String.check(Schema.isBetweenLength(1, 40)),
  code: Schema.String.check(Schema.isMaxLength(40)),
  text: Schema.optional(Schema.String.check(Schema.isBetweenLength(1, 8))),
  modifiers: Modifiers,
  repeat: Schema.optional(Schema.Boolean),
});
export type BrowserKey = typeof BrowserKey.Type;

export const BrowserText = Schema.TaggedStruct("BrowserText", {
  text: Schema.String.check(Schema.isBetweenLength(1, maxBrowserText)),
});
export type BrowserText = typeof BrowserText.Type;

export const BrowserNavigate = Schema.TaggedStruct("BrowserNavigate", {
  url: Schema.String.check(Schema.isBetweenLength(1, maxBrowserUrl)),
});
export type BrowserNavigate = typeof BrowserNavigate.Type;

export const BrowserHistory = Schema.TaggedStruct("BrowserHistory", {
  go: Schema.Literals(["back", "forward"]),
});
export type BrowserHistory = typeof BrowserHistory.Type;

export const BrowserReload = Schema.TaggedStruct("BrowserReload", {});
export type BrowserReload = typeof BrowserReload.Type;

export const BrowserPickPage = Schema.TaggedStruct("BrowserPickPage", {
  page: Schema.String.check(Schema.isBetweenLength(1, 128)),
});
export type BrowserPickPage = typeof BrowserPickPage.Type;

export const BrowserViewport = Schema.TaggedStruct("BrowserViewport", {
  width: Size,
  height: Size,
});
export type BrowserViewport = typeof BrowserViewport.Type;

const PickRequestId = Schema.String.check(Schema.isPattern(/^[\w-]{1,64}$/));

export const BrowserPick = Schema.TaggedStruct("BrowserPick", {
  requestId: PickRequestId,
  x: Fraction,
  y: Fraction,
});
export type BrowserPick = typeof BrowserPick.Type;

const Capped = (max: number) => Schema.String.check(Schema.isMaxLength(max));
const PickedValue = Schema.optional(Capped(maxPickedValue));
const PickedPixels = Schema.Finite.check(
  Schema.isBetween({ minimum: -100_000, maximum: 100_000 }),
);

export const PickedAttributes = Schema.Struct({
  id: PickedValue,
  class: Schema.optional(Capped(maxPickedClass)),
  role: PickedValue,
  "aria-label": PickedValue,
  name: PickedValue,
  type: PickedValue,
  href: PickedValue,
  placeholder: PickedValue,
  alt: PickedValue,
  title: PickedValue,
  "data-testid": PickedValue,
});
export type PickedAttributes = typeof PickedAttributes.Type;

export const PickedStyles = Schema.Struct({
  color: PickedValue,
  "background-color": PickedValue,
  "font-family": PickedValue,
  "font-size": PickedValue,
  "font-weight": PickedValue,
  "line-height": PickedValue,
  display: PickedValue,
  position: PickedValue,
  padding: PickedValue,
  margin: PickedValue,
  "border-radius": PickedValue,
  gap: PickedValue,
});
export type PickedStyles = typeof PickedStyles.Type;

export const PickedBox = Schema.Struct({
  x: PickedPixels,
  y: PickedPixels,
  width: PickedPixels.check(Schema.isGreaterThanOrEqualTo(0)),
  height: PickedPixels.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type PickedBox = typeof PickedBox.Type;

export const PickedSource = Schema.Struct({
  file: Schema.String.check(Schema.isBetweenLength(1, maxPickedFile)),
  line: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10_000_000 })),
  column: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 10_000_000 })),
  ),
});
export type PickedSource = typeof PickedSource.Type;

export const PickedElement = Schema.Struct({
  url: Capped(maxPickedUrl),
  tag: Schema.String.check(
    Schema.isBetweenLength(1, maxPickedTag),
    Schema.isPattern(/^[a-z][a-z0-9-]*$/),
  ),
  selector: Capped(maxPickedSelector),
  text: Schema.optional(Capped(maxPickedText)),
  attributes: Schema.optional(PickedAttributes),
  box: PickedBox,
  styles: Schema.optional(PickedStyles),
  component: Schema.optional(
    Schema.String.check(Schema.isBetweenLength(1, maxPickedComponent)),
  ),
  source: Schema.optional(PickedSource),
});
export type PickedElement = typeof PickedElement.Type;

export const PickedImage = Schema.String.check(
  Schema.isMinLength(4),
  Schema.isMaxLength(Math.ceil(maxScreenshotBytes / 3) * 4),
  Schema.isPattern(/^[A-Za-z0-9+/]+={0,2}$/),
);

const PickedError = Schema.String.check(
  Schema.isBetweenLength(1, maxPickedError),
);

export const TaskBrowserPicked = Schema.TaggedStruct("TaskBrowserPicked", {
  taskId: Schema.String,
  requestId: PickRequestId,
  element: Schema.optional(PickedElement),
  image: Schema.optional(PickedImage),
  error: Schema.optional(PickedError),
});
export type TaskBrowserPicked = typeof TaskBrowserPicked.Type;

export const BrowserInput = Schema.Union([
  BrowserPointer,
  BrowserWheel,
  BrowserKey,
  BrowserText,
  BrowserNavigate,
  BrowserHistory,
  BrowserReload,
  BrowserPickPage,
  BrowserViewport,
  BrowserPick,
]);
export type BrowserInput = typeof BrowserInput.Type;

export const BrowserInputJson = Schema.fromJsonString(BrowserInput);

export const BrowserControl = Schema.TaggedStruct("BrowserControl", {
  taskId: Schema.String,
  input: BrowserInput,
});
export type BrowserControl = typeof BrowserControl.Type;

export const BrowserViewerState = Schema.Literals([
  "idle",
  "waiting",
  "live",
  "closed",
  "offline",
  "outdated",
]);
export type BrowserViewerState = typeof BrowserViewerState.Type;

export const BrowserViewerAccess = Schema.Literals([
  "drive",
  "watch",
  "outdated",
]);
export type BrowserViewerAccess = typeof BrowserViewerAccess.Type;

export const BrowserViewerMessage = Schema.Union([
  Schema.TaggedStruct("BrowserViewerState", {
    state: BrowserViewerState,
    note: Schema.optional(Schema.String.check(Schema.isMaxLength(400))),
  }),
  Schema.TaggedStruct("BrowserViewerFrame", {
    frame: BrowserViewFrame,
    at: Schema.Number,
  }),
  Schema.TaggedStruct("BrowserViewerStatus", { status: BrowserViewStatus }),
  Schema.TaggedStruct("BrowserViewerAccess", { access: BrowserViewerAccess }),
  Schema.TaggedStruct("BrowserViewerPicked", {
    requestId: PickRequestId,
    element: Schema.optional(PickedElement),
    image: Schema.optional(PickedImage),
    error: Schema.optional(PickedError),
  }),
]);
export type BrowserViewerMessage = typeof BrowserViewerMessage.Type;

export function browserViewPath(taskRef: string) {
  return `/api/tasks/${encodeURIComponent(taskRef)}/browser`;
}

export const BrowserViewerMessageJson =
  Schema.fromJsonString(BrowserViewerMessage);

export function clampViewport(width: number, height: number) {
  const clamp = (value: number, min: number, max: number) =>
    Math.round(Math.min(max, Math.max(min, value)));
  return {
    width: clamp(width, browserViewport.minWidth, browserViewport.maxWidth),
    height: clamp(height, browserViewport.minHeight, browserViewport.maxHeight),
  };
}

export function browserNavigable(url: string) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? parsed.href
      : null;
  } catch {
    return null;
  }
}
