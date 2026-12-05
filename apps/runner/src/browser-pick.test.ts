import {
  maxScreenshotBytes,
  pickedAttributes,
  pickedStyles,
} from "@pogon/protocol";
import { describe, expect, it } from "vite-plus/test";
import {
  describeElement,
  firstPickScale,
  pickClip,
  pickRatio,
  pickCopy,
  pickedElement,
  pickReply,
  smallerPickScale,
} from "./browser-pick";

const raw = {
  tag: "BUTTON",
  selector: "main form > button.primary",
  text: "  Save\n   changes  ",
  attributes: {
    class: "primary large",
    type: "submit",
    "aria-label": "Save",
    onclick: "steal()",
  },
  styles: {
    color: "rgb(255, 255, 255)",
    "background-color": "rgba(0, 0, 0, 0)",
    "font-size": "14px",
    padding: "0px",
    gap: "normal",
    content: "'x'",
  },
  box: { x: 640.123, y: 412.5, width: 120, height: 36 },
  component: "SaveButton",
  source: { file: "src/settings/form.tsx", line: 42, column: 7 },
  scroll: { x: 0, y: 300 },
  viewport: { width: 1280, height: 800 },
  framed: false,
};

describe("the element the person pointed at", () => {
  it("keeps the allowed facts, trimmed and without defaults", () => {
    expect(pickedElement(raw, "http://localhost:5173/settings")).toEqual({
      url: "http://localhost:5173/settings",
      tag: "button",
      selector: "main form > button.primary",
      text: "Save changes",
      attributes: {
        class: "primary large",
        type: "submit",
        "aria-label": "Save",
      },
      box: { x: 640.12, y: 412.5, width: 120, height: 36 },
      styles: { color: "rgb(255, 255, 255)", "font-size": "14px" },
      component: "SaveButton",
      source: { file: "src/settings/form.tsx", line: 42, column: 7 },
    });
  });

  it("clamps every string to its cap", () => {
    const long = (size: number) => "x".repeat(size);
    const element = pickedElement(
      {
        ...raw,
        selector: long(900),
        text: long(900),
        attributes: { class: long(900), title: long(900) },
        styles: { color: long(900) },
        source: { file: `/Users/pogi/${long(900)}/form.tsx`, line: 1 },
      },
      `http://localhost:3000/${long(3_000)}`,
    );
    expect(element?.url).toHaveLength(2_000);
    expect(element?.selector).toHaveLength(300);
    expect(element?.text).toHaveLength(300);
    expect(element?.attributes?.class).toHaveLength(200);
    expect(element?.attributes?.title).toHaveLength(200);
    expect(element?.styles?.color).toHaveLength(200);
    expect(element?.source?.file).toHaveLength(300);
    expect(element?.source?.file.endsWith("/form.tsx")).toBe(true);
  });

  it("drops a component or source it can't trust", () => {
    const element = pickedElement(
      {
        ...raw,
        component: "t",
        source: { file: "src/a.tsx", line: 0 },
      },
      "",
    );
    expect(element?.component).toBeUndefined();
    expect(element?.source).toBeUndefined();
    expect(
      pickedElement({ ...raw, component: "X".repeat(101) }, "")?.component,
    ).toBeUndefined();
    expect(
      pickedElement({ ...raw, source: { file: "a.tsx", line: 3.5 } }, "")
        ?.source,
    ).toBeUndefined();
  });

  it("masks secrets in everything it reads", () => {
    const secret = "sk_live_0123456789";
    const element = pickedElement(
      {
        ...raw,
        text: `Key ${secret}`,
        attributes: { id: secret, type: secret, href: `/k?token=${secret}` },
        styles: { "font-family": secret },
      },
      `http://localhost:3000/?key=${secret}`,
      (text) => text.replaceAll(secret, "[secret STRIPE_KEY]"),
    );
    expect(JSON.stringify(element)).not.toContain(secret);
    expect(element?.attributes?.id).toBe("[secret STRIPE_KEY]");
    expect(element?.attributes?.type).toBe("[secret STRIPE_KEY]");
  });

  it("refuses something that isn't an element", () => {
    expect(pickedElement(null, "")).toBeNull();
    expect(pickedElement({ ...raw, tag: "<script>" }, "")).toBeNull();
    expect(pickedElement({ ...raw, box: { x: "a" } }, "")).toBeNull();
  });
});

describe("the screenshot of the element", () => {
  it("pads the element and keeps it inside the viewport, in page coordinates", () => {
    expect(pickClip(raw)).toEqual({
      x: 624.12,
      y: 696.5,
      width: 152,
      height: 68,
    });
    expect(
      pickClip({ ...raw, box: { x: -40, y: 790, width: 100, height: 100 } }),
    ).toEqual({ x: 0, y: 1074, width: 76, height: 26 });
  });

  it("skips elements out of view or inside a frame", () => {
    expect(
      pickClip({ ...raw, box: { x: 2_000, y: 0, width: 10, height: 10 } }),
    ).toBeNull();
    expect(pickClip({ ...raw, framed: true })).toBeNull();
    expect(pickClip({ ...raw, viewport: { width: 0, height: 0 } })).toBeNull();
  });

  it("scales a large element down, and again when the shot is too big", () => {
    expect(firstPickScale({ width: 400, height: 300 })).toBe(1);
    expect(firstPickScale({ width: 3_200, height: 800 })).toBe(0.5);
    expect(firstPickScale({ width: 400, height: 300 }, 2)).toBe(1);
    expect(firstPickScale({ width: 1_600, height: 800 }, 2)).toBe(0.5);
    expect(pickRatio({ ratio: 2 })).toBe(2);
    expect(pickRatio({ ratio: 0 })).toBe(1);
    expect(pickRatio(null)).toBe(1);
    expect(smallerPickScale(1, maxScreenshotBytes)).toBe(1);
    expect(smallerPickScale(1, maxScreenshotBytes * 4)).toBeCloseTo(0.45);
  });
});

describe("the runner's answer", () => {
  const element = pickedElement(raw, "http://localhost:5173/settings")!;

  it("sends the element and its screenshot", () => {
    expect(
      pickReply("t1", "r1", { element, image: "/9j/4AAQSkZJRg==" }),
    ).toEqual({
      _tag: "TaskBrowserPicked",
      taskId: "t1",
      requestId: "r1",
      element,
      image: "/9j/4AAQSkZJRg==",
    });
  });

  it("drops a broken screenshot but keeps the element", () => {
    expect(pickReply("t1", "r1", { element, image: "not base64!" })).toEqual({
      _tag: "TaskBrowserPicked",
      taskId: "t1",
      requestId: "r1",
      element,
    });
  });

  it("says why when there's nothing to send", () => {
    expect(pickReply("t1", "r1", { error: pickCopy.nothing })).toEqual({
      _tag: "TaskBrowserPicked",
      taskId: "t1",
      requestId: "r1",
      error: pickCopy.nothing,
    });
    expect(pickReply("t1", "r1", {}).error).toBe(pickCopy.unreadable);
  });
});

type Fake = {
  nodeType: number;
  localName: string;
  id: string;
  parentElement: Fake | null;
  children: Fake[];
  classList: string[];
  innerText?: string;
  textContent: string | null;
  attributes: Record<string, string>;
  ownerDocument: unknown;
  getAttribute(name: string): string | null;
  getBoundingClientRect(): {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  [key: string]: unknown;
};

function page() {
  const view = {
    CSS: { escape: (value: string) => value.replace(/[^\w-]/g, "\\$&") },
    scrollX: 0,
    scrollY: 120,
    innerWidth: 1280,
    innerHeight: 800,
    visualViewport: null,
    top: null as unknown,
    getComputedStyle: () => ({
      getPropertyValue: (name: string) =>
        ({ color: "rgb(1, 2, 3)", "font-size": "14px" })[name] ?? "",
    }),
  };
  view.top = view;
  const all: Fake[] = [];
  const document = {
    defaultView: view,
    querySelectorAll: (selector: string) => ({
      length: all.filter((node) => selector.endsWith(node.localName)).length,
    }),
  };
  const make = (
    localName: string,
    parent: Fake | null,
    extra: Partial<Fake> = {},
  ): Fake => {
    const node: Fake = {
      nodeType: 1,
      localName,
      id: "",
      parentElement: parent,
      children: [],
      classList: [],
      textContent: "",
      attributes: {},
      ownerDocument: document,
      getAttribute(name) {
        return this.attributes[name] ?? null;
      },
      getBoundingClientRect: () => ({ x: 10, y: 20, width: 30, height: 40 }),
      ...extra,
    };
    parent?.children.push(node);
    all.push(node);
    return node;
  };
  return { make };
}

describe("reading the element in the page", () => {
  const run = (node: unknown) =>
    (
      new Function(`return (${describeElement.toString()})`)() as (
        this: unknown,
        attributes: ReadonlyArray<string>,
        styles: ReadonlyArray<string>,
      ) => Record<string, unknown> | null
    ).call(node, pickedAttributes, pickedStyles);

  it("works on its own, as Chrome runs it", () => {
    const { make } = page();
    const body = make("body", null);
    const main = make("main", body, { id: "settings" });
    const form = make("form", main);
    const button = make("button", form, {
      classList: ["primary", "x:y"],
      innerText: "Save",
      attributes: { type: "submit", onclick: "steal()" },
    });
    const fiber = {
      type: "button",
      _debugSource: { fileName: "src/settings/form.tsx", lineNumber: 42 },
      return: {
        type: Object.assign(() => null, { displayName: "SaveButton" }),
        return: null,
      },
    };
    button["__reactFiber$abc"] = fiber;
    const described = run(button);
    expect(described).toMatchObject({
      tag: "button",
      selector: "#settings > form > button.primary",
      text: "Save",
      attributes: { type: "submit" },
      styles: { color: "rgb(1, 2, 3)", "font-size": "14px" },
      box: { x: 10, y: 20, width: 30, height: 40 },
      component: "SaveButton",
      source: { file: "src/settings/form.tsx", line: 42 },
      scroll: { x: 0, y: 120 },
      viewport: { width: 1280, height: 800 },
      framed: false,
    });
    expect(described?.attributes).not.toHaveProperty("onclick");
  });

  it("uses the parent of a text node and stops at the body", () => {
    const { make } = page();
    const body = make("body", null);
    const span = make("span", body, { textContent: "Hi" });
    const text = { nodeType: 3, parentElement: span };
    expect(run(text)).toMatchObject({ tag: "span", selector: "span" });
    expect(run(null)).toBeNull();
  });
});
