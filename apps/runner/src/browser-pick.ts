import {
  maxPickedClass,
  maxPickedComponent,
  maxPickedFile,
  maxPickedSelector,
  maxPickedTag,
  maxPickedText,
  maxPickedUrl,
  maxPickedValue,
  maxScreenshotBytes,
  type PickedAttributes,
  PickedElement,
  type PickedSource,
  type PickedStyles,
  pickedAttributes,
  pickedStyles,
  TaskBrowserPicked,
} from "@pogon/protocol";
import { Schema } from "effect";

export type PickResult = {
  readonly element?: PickedElement;
  readonly image?: string;
  readonly error?: string;
};

export const pickCopy = {
  closed: "Claude's browser isn't open.",
  noPage: "Claude's browser isn't showing a page yet.",
  nothing: "There's no element there to point at.",
  unreadable: "Pogon couldn't read that element. Try another spot.",
  slow: "Claude's browser took too long to answer. Try again.",
} as const;

export const pickPadding = 16;
export const pickQuality = 80;
export const pickLongestSide = 1_600;

type PageRect = { x: number; y: number; width: number; height: number };

type PageWindow = {
  readonly CSS?: { escape?: (value: string) => string };
  readonly scrollX: number;
  readonly scrollY: number;
  readonly innerWidth: number;
  readonly innerHeight: number;
  readonly devicePixelRatio?: number;
  readonly visualViewport?: {
    pageLeft: number;
    pageTop: number;
    width: number;
    height: number;
  } | null;
  readonly top: unknown;
  getComputedStyle(element: PageElement): {
    getPropertyValue(name: string): string;
  };
};

type PageElement = {
  readonly nodeType: number;
  readonly localName: string;
  readonly id: string;
  readonly parentElement: PageElement | null;
  readonly children: ArrayLike<PageElement>;
  readonly classList: Iterable<string>;
  readonly innerText?: string;
  readonly textContent: string | null;
  readonly ownerDocument: {
    querySelectorAll(selector: string): { length: number };
    readonly defaultView: PageWindow;
  };
  getAttribute(name: string): string | null;
  getBoundingClientRect(): PageRect;
  readonly [key: string]: unknown;
};

type DebugSource = {
  readonly fileName?: unknown;
  readonly lineNumber?: unknown;
  readonly columnNumber?: unknown;
};

type Fiber = {
  readonly type?: unknown;
  readonly return?: Fiber | null;
  readonly _debugSource?: DebugSource | null;
};

export function describeElement(
  this: PageElement | null,
  attributes: ReadonlyArray<string>,
  styles: ReadonlyArray<string>,
) {
  const start = this && this.nodeType === 1 ? this : this?.parentElement;
  if (!start) return null;
  const element = start;
  const page = element.ownerDocument;
  const view = page.defaultView;
  const escape = (value: string) =>
    view.CSS?.escape
      ? view.CSS.escape(value)
      : value.replace(/[^\w-]/g, (char) => `\\${char}`);
  const step = (node: PageElement) => {
    const tag = node.localName;
    if (node.id && node.id.length <= 60) return `#${escape(node.id)}`;
    const testId = node.getAttribute("data-testid");
    if (testId && testId.length <= 60) {
      return `${tag}[data-testid="${testId.replace(/["\\]/g, "")}"]`;
    }
    const classes = [...node.classList]
      .filter((name) => /^[A-Za-z][\w-]{0,39}$/.test(name))
      .slice(0, 2)
      .map((name) => `.${escape(name)}`)
      .join("");
    const parent = node.parentElement;
    const siblings = parent
      ? Array.from(parent.children).filter((child) => child.localName === tag)
      : [];
    return siblings.length > 1
      ? `${tag}${classes}:nth-of-type(${siblings.indexOf(node) + 1})`
      : `${tag}${classes}`;
  };
  const parts: string[] = [];
  for (
    let node: PageElement | null = element;
    node && node.nodeType === 1 && parts.length < 5;
    node = node.parentElement
  ) {
    if (node.localName === "html" || node.localName === "body") break;
    const part = step(node);
    parts.unshift(part);
    if (part.startsWith("#") || part.includes("[data-testid=")) break;
    try {
      if (page.querySelectorAll(parts.join(" > ")).length === 1) break;
    } catch {}
  }
  const named: Record<string, string> = {};
  for (const name of attributes) {
    const value = element.getAttribute(name);
    if (value !== null) named[name] = value.slice(0, 400);
  }
  const computed = view.getComputedStyle(element);
  const looks: Record<string, string> = {};
  for (const name of styles) {
    const value = computed.getPropertyValue(name);
    if (value) looks[name] = value.slice(0, 400);
  }
  const rect = element.getBoundingClientRect();
  const nameOf = (type: unknown, depth: number): string | null => {
    if (!type || depth > 3) return null;
    if (typeof type !== "function" && typeof type !== "object") return null;
    const shape = type as {
      displayName?: unknown;
      name?: unknown;
      render?: unknown;
      type?: unknown;
    };
    if (typeof shape.displayName === "string") return shape.displayName;
    if (typeof type === "function" && typeof shape.name === "string") {
      return shape.name;
    }
    return nameOf(shape.render, depth + 1) ?? nameOf(shape.type, depth + 1);
  };
  let component: string | null = null;
  let source: DebugSource | null = null;
  let host: PageElement | null = element;
  let fiber: Fiber | null = null;
  for (let hops = 0; host && hops < 10 && !fiber; hops += 1) {
    const key = Object.keys(host).find(
      (name) =>
        name.startsWith("__reactFiber$") ||
        name.startsWith("__reactInternalInstance$"),
    );
    if (key) fiber = host[key] as Fiber;
    else host = host.parentElement;
  }
  for (let hops = 0; fiber && hops < 200 && !component; hops += 1) {
    if (!source && fiber._debugSource) source = fiber._debugSource;
    if (typeof fiber.type !== "string") {
      const name = nameOf(fiber.type, 0);
      if (name && /^[A-Z][\w$.]*$/.test(name)) component = name;
    }
    fiber = fiber.return ?? null;
  }
  const visual = view.visualViewport;
  return {
    tag: element.localName,
    selector: parts.join(" > ") || element.localName,
    text: (element.innerText ?? element.textContent ?? "").slice(0, 1_000),
    attributes: named,
    styles: looks,
    box: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
    component,
    source: source
      ? {
          file: source.fileName,
          line: source.lineNumber,
          column: source.columnNumber,
        }
      : null,
    scroll: {
      x: visual ? visual.pageLeft : view.scrollX,
      y: visual ? visual.pageTop : view.scrollY,
    },
    viewport: {
      width: visual ? visual.width : view.innerWidth,
      height: visual ? visual.height : view.innerHeight,
    },
    framed: view.top !== view,
    ratio: view.devicePixelRatio ?? 1,
  };
}

const plainStyles: Partial<Record<keyof PickedStyles, ReadonlySet<string>>> = {
  "background-color": new Set(["rgba(0, 0, 0, 0)", "transparent"]),
  "line-height": new Set(["normal"]),
  position: new Set(["static"]),
  padding: new Set(["0px"]),
  margin: new Set(["0px"]),
  "border-radius": new Set(["0px"]),
  gap: new Set(["normal", "0px"]),
};

const componentName = /^[A-Z][\w$.]*$/;
const maxPixels = 100_000;
const maxLine = 10_000_000;

const isPickedElement = Schema.is(PickedElement);

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function hundredths(value: number) {
  return Math.round(value * 100) / 100;
}

function clip(value: string, max: number) {
  return value.length > max ? value.slice(0, max) : value;
}

function tail(value: string, max: number) {
  return value.length > max ? value.slice(value.length - max) : value;
}

function oneLine(value: string) {
  return value.replace(/\s+/g, " ").trim();
}

function pixels(value: unknown, floor = -maxPixels) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return hundredths(Math.min(maxPixels, Math.max(floor, value)));
}

function whole(value: unknown, min: number) {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= min &&
    value <= maxLine
    ? value
    : null;
}

export function pickedElement(
  raw: unknown,
  url: string,
  mask: (text: string) => string = (text) => text,
): PickedElement | null {
  const value = record(raw);
  if (!value || typeof value.tag !== "string") return null;
  const tag = value.tag.toLowerCase();
  if (tag.length > maxPickedTag || !/^[a-z][a-z0-9-]*$/.test(tag)) return null;
  const box = record(value.box);
  const x = pixels(box?.x);
  const y = pixels(box?.y);
  const width = pixels(box?.width, 0);
  const height = pixels(box?.height, 0);
  if (x === null || y === null || width === null || height === null) {
    return null;
  }
  const clean = (text: unknown, max: number) =>
    typeof text === "string" ? clip(oneLine(mask(text)), max) : "";
  const selector =
    clean(value.selector, maxPickedSelector) || clip(tag, maxPickedSelector);
  const text = clean(value.text, maxPickedText);
  const attributes: Record<string, string> = {};
  const rawAttributes = record(value.attributes);
  for (const name of pickedAttributes) {
    const kept = clean(
      rawAttributes?.[name],
      name === "class" ? maxPickedClass : maxPickedValue,
    );
    if (kept) attributes[name] = kept;
  }
  const styles: Record<string, string> = {};
  const rawStyles = record(value.styles);
  for (const name of pickedStyles) {
    const kept = clean(rawStyles?.[name], maxPickedValue);
    if (kept && !plainStyles[name]?.has(kept)) styles[name] = kept;
  }
  const named =
    typeof value.component === "string" ? mask(value.component) : "";
  const component =
    named.length <= maxPickedComponent && componentName.test(named)
      ? named
      : "";
  const rawSource = record(value.source);
  const file =
    typeof rawSource?.file === "string"
      ? tail(oneLine(mask(rawSource.file)), maxPickedFile)
      : "";
  const line = whole(rawSource?.line, 1);
  const column = whole(rawSource?.column, 0);
  const source: PickedSource | null =
    file && line !== null
      ? { file, line, ...(column !== null ? { column } : {}) }
      : null;
  const element: PickedElement = {
    url: clip(mask(url), maxPickedUrl),
    tag,
    selector,
    ...(text ? { text } : {}),
    ...(Object.keys(attributes).length > 0
      ? { attributes: attributes as PickedAttributes }
      : {}),
    box: { x, y, width, height },
    ...(Object.keys(styles).length > 0
      ? { styles: styles as PickedStyles }
      : {}),
    ...(component ? { component } : {}),
    ...(source ? { source } : {}),
  };
  return isPickedElement(element) ? element : null;
}

export type PickClip = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

export function pickClip(raw: unknown, padding = pickPadding): PickClip | null {
  const value = record(raw);
  const box = record(value?.box);
  const scroll = record(value?.scroll);
  const viewport = record(value?.viewport);
  if (!value || value.framed === true || !box || !scroll || !viewport) {
    return null;
  }
  const numbers = [
    box.x,
    box.y,
    box.width,
    box.height,
    scroll.x,
    scroll.y,
    viewport.width,
    viewport.height,
  ];
  if (
    !numbers.every(
      (entry) => typeof entry === "number" && Number.isFinite(entry),
    )
  ) {
    return null;
  }
  const [x, y, width, height, left, top, wide, tall] = numbers as number[] as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  if (wide <= 0 || tall <= 0) return null;
  const bound = (entry: number, max: number) =>
    Math.min(max, Math.max(0, entry));
  const fromX = bound(x - padding, wide);
  const fromY = bound(y - padding, tall);
  const toX = bound(x + Math.max(0, width) + padding, wide);
  const toY = bound(y + Math.max(0, height) + padding, tall);
  if (toX - fromX < 1 || toY - fromY < 1) return null;
  return {
    x: hundredths(left + fromX),
    y: hundredths(top + fromY),
    width: hundredths(toX - fromX),
    height: hundredths(toY - fromY),
  };
}

const isPickReply = Schema.is(TaskBrowserPicked);

export function pickReply(
  taskId: string,
  requestId: string,
  result: PickResult,
): TaskBrowserPicked {
  const base = { _tag: "TaskBrowserPicked", taskId, requestId } as const;
  const full = {
    ...base,
    ...(result.element ? { element: result.element } : {}),
    ...(result.image ? { image: result.image } : {}),
    ...(result.error ? { error: clip(result.error, 400) } : {}),
  };
  if (isPickReply(full) && (full.element || full.error)) return full;
  if (result.element) {
    const plain = { ...base, element: result.element };
    if (isPickReply(plain)) return plain;
  }
  return { ...base, error: pickCopy.unreadable };
}

export function pickRatio(raw: unknown) {
  const ratio = record(raw)?.ratio;
  return typeof ratio === "number" && Number.isFinite(ratio) && ratio > 0
    ? ratio
    : 1;
}

export function firstPickScale(
  clip: Pick<PickClip, "width" | "height">,
  ratio = 1,
) {
  const longest = Math.max(clip.width, clip.height) * ratio;
  return longest > pickLongestSide ? pickLongestSide / longest : 1;
}

export function smallerPickScale(scale: number, bytes: number) {
  return bytes > maxScreenshotBytes
    ? scale * Math.sqrt(maxScreenshotBytes / bytes) * 0.9
    : scale;
}
