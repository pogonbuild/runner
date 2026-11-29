import { posix } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { inflateRawSync } from "node:zlib";
import { attachmentExtension } from "@pogon/protocol";
import { Effect, FileSystem, Semaphore } from "effect";

export const documentExtensions = new Set([
  "docx",
  "xlsx",
  "pptx",
  "odt",
  "ods",
  "odp",
  "rtf",
  "epub",
  "ipynb",
]);

export const maxDocumentBytes = 16 * 1024 * 1024;
export const maxDocumentChars = 1_000_000;
export const documentTimeoutMs = 15_000;
export const documentsAtOnce = 2;

const maxExpanded = 32 * 1024 * 1024;
const cellStart = Symbol("cell-start");
const cellEnd = Symbol("cell-end");
const lineStart = Symbol("line-start");
const thematicBreak = Symbol("thematic-break");
const markupCompatibility =
  "http://schemas.openxmlformats.org/markup-compatibility/2006";

type TextPart =
  | string
  | typeof cellStart
  | typeof cellEnd
  | typeof lineStart
  | typeof thematicBreak
  | { imageDescription: string }
  | { fallback: string };

export const truncatedNote =
  "\n\n[Extracted text truncated at document extraction limits.]";

const hiddenParts = new Set([
  "head",
  "script",
  "style",
  "binary-data",
  "rPh",
  "delText",
  "moveFrom",
  "instrText",
  "delInstrText",
  "tracked-changes",
  "pPr",
  "positionH",
  "positionV",
  "sizeRelH",
  "sizeRelV",
  "fldData",
  "table-of-content-source",
  "illustration-index-source",
  "table-index-source",
  "object-index-source",
  "user-index-source",
  "alphabetical-index-source",
  "bibliography-source",
]);

class Truncation extends Error {}

export class DocumentTimeout extends Error {}

type Check = () => void;

const never: Check = () => {};

export function deadlineCheck(deadline: number): Check {
  return () => {
    if (Date.now() > deadline) {
      throw new DocumentTimeout("Document extraction took too long");
    }
  };
}

type XmlNode = {
  name: string;
  attrs: Record<string, string>;
  children: Array<XmlNode | string>;
  imageDescription?: string;
  spaceCount?: number;
  hasText?: boolean;
  hasTextChoice?: boolean;
  markupCompatibility?: boolean;
  hasSelectedChoice?: boolean;
  epubTable?: boolean;
};

type XmlTag = {
  readonly name: string;
  readonly attributes: Readonly<Record<string, string>>;
};

const predefinedEntities: Readonly<Record<string, string>> = {
  lt: "<",
  gt: ">",
  amp: "&",
  quot: '"',
  apos: "'",
};

const htmlEntities: Readonly<Record<string, string>> = {
  nbsp: "\u00a0",
  ensp: "\u2002",
  emsp: "\u2003",
  thinsp: "\u2009",
  shy: "\u00ad",
  ndash: "\u2013",
  mdash: "\u2014",
  hellip: "\u2026",
  lsquo: "\u2018",
  rsquo: "\u2019",
  sbquo: "\u201a",
  ldquo: "\u201c",
  rdquo: "\u201d",
  bdquo: "\u201e",
  laquo: "\u00ab",
  raquo: "\u00bb",
  lsaquo: "\u2039",
  rsaquo: "\u203a",
  bull: "\u2022",
  middot: "\u00b7",
  copy: "\u00a9",
  reg: "\u00ae",
  trade: "\u2122",
  deg: "\u00b0",
  plusmn: "\u00b1",
  times: "\u00d7",
  divide: "\u00f7",
  sect: "\u00a7",
  para: "\u00b6",
  dagger: "\u2020",
  Dagger: "\u2021",
  prime: "\u2032",
  Prime: "\u2033",
  euro: "\u20ac",
  pound: "\u00a3",
  yen: "\u00a5",
  cent: "\u00a2",
  frac12: "\u00bd",
  frac14: "\u00bc",
  frac34: "\u00be",
  larr: "\u2190",
  rarr: "\u2192",
  uarr: "\u2191",
  darr: "\u2193",
  harr: "\u2194",
  iexcl: "\u00a1",
  iquest: "\u00bf",
  zwj: "\u200d",
  zwnj: "\u200c",
  lrm: "\u200e",
  rlm: "\u200f",
};

const entityPattern = /&(#[xX][0-9a-fA-F]+|#[0-9]+|[A-Za-z][\w.-]*);/g;

function decodeEntities(
  value: string,
  named: Readonly<Record<string, string>> | null,
) {
  if (!value.includes("&")) return value;
  return value.replace(entityPattern, (match, ref: string) => {
    if (ref.startsWith("#")) {
      const hex = ref[1] === "x" || ref[1] === "X";
      const code = Number.parseInt(ref.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) {
        throw new Error("Bad character reference");
      }
      return String.fromCodePoint(code);
    }
    const known = predefinedEntities[ref] ?? named?.[ref];
    if (known !== undefined) return known;
    if (named) return match;
    throw new Error(`Unknown entity ${ref}`);
  });
}

type XmlHandlers = {
  readonly open: (tag: XmlTag) => void;
  readonly close: (tag: XmlTag) => void;
  readonly text: (value: string) => void;
};

const nameEnd = /[\s/>]/;

function parseXml(
  source: string,
  named: Readonly<Record<string, string>> | null,
  handlers: XmlHandlers,
  check: Check,
) {
  const open: XmlTag[] = [];
  const length = source.length;
  let index = 0;
  let steps = 0;
  const fail = (reason: string): never => {
    throw new Error(`Invalid XML: ${reason}`);
  };
  while (index < length) {
    if ((++steps & 0xfff) === 0) check();
    const lt = source.indexOf("<", index);
    if (lt < 0) {
      handlers.text(decodeEntities(source.slice(index), named));
      break;
    }
    if (lt > index)
      handlers.text(decodeEntities(source.slice(index, lt), named));
    if (source.startsWith("<!--", lt)) {
      const end = source.indexOf("-->", lt + 4);
      if (end < 0) fail("unclosed comment");
      index = end + 3;
      continue;
    }
    if (source.startsWith("<![CDATA[", lt)) {
      const end = source.indexOf("]]>", lt + 9);
      if (end < 0) fail("unclosed CDATA");
      handlers.text(source.slice(lt + 9, end));
      index = end + 3;
      continue;
    }
    if (source.startsWith("<?", lt)) {
      const end = source.indexOf("?>", lt + 2);
      if (end < 0) fail("unclosed processing instruction");
      index = end + 2;
      continue;
    }
    if (source.startsWith("<!", lt)) {
      let depth = 0;
      let at = lt + 2;
      for (; at < length; at++) {
        const char = source[at];
        if (char === "[") depth++;
        else if (char === "]") depth--;
        else if (char === ">" && depth <= 0) break;
      }
      if (at >= length) fail("unclosed declaration");
      index = at + 1;
      continue;
    }
    if (source[lt + 1] === "/") {
      const end = source.indexOf(">", lt + 2);
      if (end < 0) fail("unclosed end tag");
      const name = source.slice(lt + 2, end).trim();
      const top = open.pop();
      if (!top || top.name !== name) fail(`unexpected </${name}>`);
      handlers.close(top as XmlTag);
      index = end + 1;
      continue;
    }
    let at = lt + 1;
    while (at < length && !nameEnd.test(source[at] ?? "")) at++;
    const name = source.slice(lt + 1, at);
    if (!name) fail("empty tag name");
    const attributes: Record<string, string> = {};
    let selfClosing = false;
    for (;;) {
      while (at < length && /\s/.test(source[at] ?? "")) at++;
      const char = source[at];
      if (char === undefined) fail("unclosed tag");
      if (char === ">") {
        at++;
        break;
      }
      if (char === "/" && source[at + 1] === ">") {
        selfClosing = true;
        at += 2;
        break;
      }
      const start = at;
      while (at < length && !/[\s=/>]/.test(source[at] ?? "")) at++;
      const key = source.slice(start, at);
      if (!key) fail("bad attribute");
      while (at < length && /\s/.test(source[at] ?? "")) at++;
      if (source[at] !== "=") {
        attributes[key] = "";
        continue;
      }
      at++;
      while (at < length && /\s/.test(source[at] ?? "")) at++;
      const quote = source[at];
      if (quote !== '"' && quote !== "'") fail("unquoted attribute");
      const end = source.indexOf(quote as string, at + 1);
      if (end < 0) fail("unclosed attribute");
      attributes[key] = decodeEntities(
        source.slice(at + 1, end).replace(/[\t\n\r]/g, " "),
        named,
      );
      at = end + 1;
    }
    const tag: XmlTag = { name, attributes };
    handlers.open(tag);
    if (selfClosing) handlers.close(tag);
    else open.push(tag);
    index = at;
  }
  if (open.length > 0) fail("unclosed element");
}

function localName(name: string) {
  return name.slice(name.lastIndexOf(":") + 1);
}

function collapseOdfWhitespace(paragraph: XmlNode) {
  let afterSpace = true;
  let tail: { node: XmlNode; index: number; value: string } | undefined;
  const visit = (node: XmlNode) => {
    for (const [index, child] of node.children.entries()) {
      if (typeof child !== "string") {
        if (hiddenParts.has(child.name)) continue;
        if (
          child.spaceCount === undefined &&
          !["tab", "line-break", "p", "h"].includes(child.name)
        ) {
          visit(child);
        } else {
          afterSpace = false;
          tail = undefined;
        }
        continue;
      }
      let value = child.replaceAll(/[ \t\r\n]+/g, " ");
      if (afterSpace && value.startsWith(" ")) value = value.slice(1);
      if (value) {
        afterSpace = value.endsWith(" ");
        tail = { node, index, value };
      }
      node.children[index] = value;
    }
  };
  visit(paragraph);
  if (tail && afterSpace) {
    const last: { node: XmlNode; index: number; value: string } = tail;
    last.node.children[last.index] = last.value.slice(0, -1);
  }
}

function separateRubyReadings(ruby: XmlNode) {
  const parts = ruby.children.filter((part) =>
    typeof part === "string"
      ? part.trim() !== ""
      : !hiddenParts.has(part.name) && (part.name !== "rp" || part.hasText),
  );
  const isFallback = (part: XmlNode | string | undefined) =>
    typeof part !== "string" && part?.name === "rp";
  for (const [index, part] of parts.entries()) {
    if (typeof part === "string" || part.name !== "rt" || !part.hasText) {
      continue;
    }
    if (isFallback(parts[index - 1]) || isFallback(parts[index + 1])) continue;
    part.children.unshift("(");
    part.children.push(")");
  }
}

function xml(source: string, extension: string, check: Check): XmlNode {
  const odf = [".odt", ".ods", ".odp"].includes(extension);
  const root: XmlNode = { name: "root", attrs: {}, children: [] };
  const stack: XmlNode[] = [root];
  let nodes = 0;
  const top = () => stack[stack.length - 1] ?? root;
  parseXml(
    source,
    extension === ".epub" ? htmlEntities : null,
    {
      open: (tag) => {
        if (++nodes > 200_000 || stack.length > 128) {
          throw new Truncation("XML structure limit");
        }
        const node: XmlNode = {
          name: localName(tag.name),
          attrs: Object.fromEntries(
            Object.entries(tag.attributes).flatMap(([key, value]) => {
              const local = localName(key);
              return extension === ".epub" &&
                (local === "colspan" || local === "rowspan")
                ? [[key, value]]
                : [
                    [key, value],
                    [local, value],
                  ];
            }),
          ),
          children: [],
        };
        if (extension === ".epub" && node.name === "table") {
          node.epubTable = true;
        }
        if (odf && node.name === "s")
          node.spaceCount = repeatCount(node.attrs.c);
        top().children.push(node);
        stack.push(node);
        if (node.name === "AlternateContent" || node.name === "Choice") {
          const colon = tag.name.lastIndexOf(":");
          const binding =
            colon === -1 ? "xmlns" : `xmlns:${tag.name.slice(0, colon)}`;
          const declared = stack.findLast((ancestor) =>
            Object.hasOwn(ancestor.attrs, binding),
          );
          if (declared?.attrs[binding] === markupCompatibility) {
            node.markupCompatibility = true;
          }
        }
      },
      close: (tag) => {
        const node = stack.pop() ?? root;
        const parent = top();
        const isCompatibilityChoice =
          node.name === "Choice" &&
          node.markupCompatibility &&
          parent.name === "AlternateContent" &&
          parent.markupCompatibility;
        if (odf && (node.name === "p" || node.name === "h")) {
          collapseOdfWhitespace(node);
        }
        if (
          (extension === ".epub" &&
            (stack[1] ?? node).name === "html" &&
            Object.hasOwn(tag.attributes, "hidden") &&
            !/^until-found$/i.test(String(tag.attributes.hidden))) ||
          (extension === ".docx" && node.name === "del") ||
          (extension === ".docx" &&
            node.name === "r" &&
            children(node)
              .flatMap((child) => (child.name === "rPr" ? children(child) : []))
              .some(
                (prop) =>
                  prop.name === "vanish" &&
                  ["true", "1", "on"].includes(prop.attrs.val ?? "1"),
              )) ||
          (odf && node.name === "annotation" && parent.name !== "semantics") ||
          (extension === ".pptx" &&
            node.name === "timing" &&
            stack.every((ancestor) =>
              [
                "root",
                "sld",
                "AlternateContent",
                "Choice",
                "Fallback",
              ].includes(ancestor.name),
            )) ||
          (extension === ".odp" &&
            node.name === "page-thumbnail" &&
            stack.some((ancestor) => ancestor.name === "notes")) ||
          (isCompatibilityChoice && parent.hasSelectedChoice)
        ) {
          parent.children.pop();
          return;
        }
        if (
          extension === ".epub" &&
          node.name === "ruby" &&
          stack[1]?.name === "html"
        ) {
          separateRubyReadings(node);
        }
        if (
          node.name === "Fallback" &&
          !retainCompatibilityFallback(parent, node)
        ) {
          return;
        }
        const alt = tag.attributes.alt;
        if (
          extension === ".epub" &&
          node.name === "img" &&
          stack[1]?.name === "html" &&
          alt?.trim() &&
          !/(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse))\s*(?:!important\s*)?(?:;|$)/i.test(
            String(tag.attributes.style ?? ""),
          )
        ) {
          node.imageDescription = alt;
          node.hasText = true;
        }
        if (
          hiddenParts.has(node.name) ||
          (!node.hasText && node.name !== "noBreakHyphen")
        ) {
          return;
        }
        parent.hasText = true;
        if (node.name === "Choice") parent.hasTextChoice = true;
        if (isCompatibilityChoice) {
          parent.hasSelectedChoice = true;
          parent.children = parent.children.filter(
            (child) =>
              child === node ||
              typeof child === "string" ||
              !(child.name === "Choice" && child.markupCompatibility),
          );
        }
      },
      text: (value) => {
        const node = top();
        node.children.push(value);
        if (value.trim() !== "") node.hasText = true;
      },
    },
    check,
  );
  return root;
}

const children = (node: XmlNode | undefined) =>
  node?.children.filter(
    (child): child is XmlNode => typeof child !== "string",
  ) ?? [];

function slideRelationshipId(
  slide: XmlNode,
  inheritedAttributes: XmlNode["attrs"],
) {
  for (const [name, value] of Object.entries(slide.attrs)) {
    if (!name.endsWith(":id")) continue;
    const binding = `xmlns:${name.slice(0, -3)}`;
    const namespace = slide.attrs[binding] ?? inheritedAttributes[binding];
    if (
      namespace ===
        "http://schemas.openxmlformats.org/officeDocument/2006/relationships" ||
      namespace === "http://purl.oclc.org/ooxml/officeDocument/relationships"
    ) {
      return value;
    }
  }
  return slide.attrs["r:id"] ?? slide.attrs.id;
}

function retainCompatibilityFallback(parent: XmlNode, fallback: XmlNode) {
  if (parent.hasTextChoice) {
    parent.children.pop();
    return false;
  }
  if (fallback.hasText || hasInlineTab(fallback, ["tab", "ptab"])) {
    parent.children = parent.children.filter(
      (child) =>
        typeof child === "string" ||
        child.name !== "Choice" ||
        !hasInlineTab(child, ["ptab"]),
    );
  }
  return true;
}

function hasInlineTab(node: XmlNode, names: ReadonlyArray<string>): boolean {
  return (
    !hiddenParts.has(node.name) &&
    (names.includes(node.name) ||
      children(node).some((child) => hasInlineTab(child, names)))
  );
}

function* all(
  node: XmlNode,
  name: string | ReadonlyArray<string>,
  skip: ReadonlyArray<string> = [],
): Generator<XmlNode, void> {
  for (const child of children(node)) {
    if (
      typeof name === "string" ? child.name === name : name.includes(child.name)
    ) {
      yield child;
    } else if (!skip.includes(child.name)) yield* all(child, name, skip);
  }
}

function first(
  node: XmlNode,
  name: string | ReadonlyArray<string>,
  skip: ReadonlyArray<string> = [],
): XmlNode | undefined {
  for (const found of all(node, name, skip)) return found;
  return undefined;
}

function* text(node: XmlNode): Generator<TextPart, void> {
  if (hiddenParts.has(node.name)) return;
  if (node.imageDescription !== undefined) {
    yield { imageDescription: node.imageDescription };
    return;
  }
  if (node.name === "txbxContent") yield* paragraphs(node);
  else if (["tab", "ptab", "cell"].includes(node.name)) yield "\t";
  else if (["br", "line-break", "cr"].includes(node.name)) yield "\n";
  else if (node.name === "noBreakHyphen") yield "\u2011";
  else if (node.spaceCount !== undefined) {
    yield " ".repeat(Math.min(maxDocumentChars, node.spaceCount));
    if (node.spaceCount > maxDocumentChars) {
      throw new Truncation("Space repeat limit");
    }
  } else {
    for (const child of node.children) {
      if (typeof child === "string") yield child;
      else yield* text(child);
    }
  }
}

function* xstringText(node: XmlNode): Generator<string, void> {
  if (hiddenParts.has(node.name)) return;
  if (node.name !== "t" && node.name !== "v") {
    for (const child of children(node)) yield* xstringText(child);
    return;
  }
  yield node.children
    .filter((child) => typeof child === "string")
    .join("")
    .replaceAll(
      /_x005[Ff]_(x[\dA-Fa-f]{4}_)|_x([\dA-Fa-f]{4})_/g,
      (_match, literal?: string, hex?: string) =>
        literal
          ? `_${literal}`
          : String.fromCharCode(Number.parseInt(hex ?? "0", 16)),
    );
}

function* paragraphs(node: XmlNode): Generator<TextPart, void> {
  if (hiddenParts.has(node.name)) return;
  if (node.imageDescription !== undefined) {
    yield* text(node);
    return;
  }
  for (const child of node.children) {
    if (typeof child === "string") yield child;
    else if (["br", "line-break", "cr"].includes(child.name)) yield "\n";
    else if (child.name === "hr") yield thematicBreak;
    else if (["tbl", "table"].includes(child.name)) yield* table(child);
    else if (child.name === "pre" && child.hasText) {
      yield lineStart;
      yield* text(child);
      yield lineStart;
    } else if (["p", "h"].includes(child.name) || /^h[1-6]$/.test(child.name)) {
      yield thematicBreak;
      const style =
        first(child, "pStyle", ["pPrChange", "txbxContent"])?.attrs.val ?? "";
      const level =
        child.name === "h"
          ? Number(child.attrs["outline-level"]) || 1
          : /^h[1-6]$/.test(child.name)
            ? Number(child.name[1])
            : Number(style.match(/^Heading([1-6])$/i)?.[1]) || 0;
      if (level) yield `${"#".repeat(Math.min(6, level))} `;
      yield* text(child);
      yield "\n";
    } else if (
      ["blockquote", "figcaption", "aside", "address"].includes(child.name) &&
      child.hasText
    ) {
      yield lineStart;
      yield* paragraphs(child);
      yield lineStart;
    } else {
      if (["ol", "ul", "dl"].includes(child.name)) {
        if (!child.hasText) continue;
        yield lineStart;
      }
      const block = ["li", "div", "section", "dt", "dd"].includes(child.name);
      if (block) yield thematicBreak;
      yield* paragraphs(child);
      if (block) yield "\n";
    }
  }
}

const notesPagePlaceholders = new Set(["sldImg", "sldNum", "dt", "hdr", "ftr"]);

const isNotesPagePlaceholder = (node: XmlNode) =>
  node.name === "sp" &&
  notesPagePlaceholders.has(first(node, "ph")?.attrs.type ?? "");

function withoutNotesPagePlaceholders(node: XmlNode): XmlNode {
  return {
    ...node,
    children: node.children
      .filter(
        (child) => typeof child === "string" || !isNotesPagePlaceholder(child),
      )
      .map((child) =>
        typeof child === "string" ? child : withoutNotesPagePlaceholders(child),
      ),
  };
}

function* inCell(parts: Iterable<TextPart>): Generator<TextPart, void> {
  yield cellStart;
  yield* parts;
  yield cellEnd;
}

function repeatCount(value: string | undefined) {
  if (value === undefined) return 1;
  if (!/^[0-9]+$/.test(value) || Number(value) < 1) {
    throw new Error("Invalid repeat count");
  }
  return Number(value);
}

function odfValue(cell: XmlNode) {
  const type = cell.attrs["office:value-type"] ?? cell.attrs["value-type"];
  const attr = (name: string) =>
    cell.attrs[`office:${name}`] ?? cell.attrs[name] ?? "";
  switch (type) {
    case "void":
      return "";
    case "string":
      return attr("string-value");
    case "boolean":
      return attr("boolean-value");
    case "date":
      return attr("date-value");
    case "time":
      return attr("time-value");
    case "currency":
      return attr("value").trim()
        ? `${attr("value")} ${attr("currency")}`.trim()
        : "";
    case "percentage":
      return attr("value").trim()
        ? `${attr("value")} [ODF value-type=percentage]`
        : "";
    default:
      return attr("value");
  }
}

const covered = (cell: XmlNode) => cell.name === "covered-table-cell";

function hasCellText(cell: XmlNode): boolean {
  if (covered(cell)) return false;
  if (
    cell.imageDescription !== undefined ||
    odfValue(cell).trim() ||
    cell.name === "noBreakHyphen"
  ) {
    return true;
  }
  if (hiddenParts.has(cell.name) || cell.spaceCount !== undefined) return false;
  return cell.children.some((child) =>
    typeof child === "string" ? Boolean(child.trim()) : hasCellText(child),
  );
}

function epubSpan(value: string | undefined) {
  const digits = value?.match(/^[\t\n\f\r ]*\+?([0-9]+)/)?.[1];
  return digits === undefined ? 1 : Number(digits);
}

function* epubTable(node: XmlNode): Generator<TextPart, void> {
  const occupiedUntil = new Uint32Array(512);
  let rowIndex = 0;
  let rowCount = 0;
  for (const part of children(node)) {
    const rowGroup = ["thead", "tbody", "tfoot"].includes(part.name);
    if (!rowGroup && part.name !== "tr") continue;
    if (rowGroup) occupiedUntil.fill(0);
    for (const row of rowGroup ? children(part) : [part]) {
      if (row.name !== "tr") continue;
      rowIndex++;
      const cells = children(row)
        .filter((cell) => cell.name === "td" || cell.name === "th")
        .map((cell) => ({ cell, rowSpan: epubSpan(cell.attrs.rowspan) }));
      const lastText = cells.findLastIndex(({ cell }) => hasCellText(cell));
      if (lastText >= 0 && ++rowCount > 10_000) {
        throw new Truncation("Row limit");
      }
      if (lastText >= 0 && rowCount === 1) yield lineStart;
      const lastCell = Math.max(
        lastText,
        cells.findLastIndex(({ rowSpan }) => rowSpan !== 1),
      );
      let column = 0;
      let lastColumn = 0;
      for (let index = 0; index <= lastCell; index++) {
        const entry = cells[index];
        if (!entry) continue;
        const { cell, rowSpan } = entry;
        while ((occupiedUntil[column] ?? 0) > rowIndex) column++;
        const width = Math.max(1, Math.min(1000, epubSpan(cell.attrs.colspan)));
        const endColumn = column + width;
        const inBounds = column < occupiedUntil.length;
        if (!inBounds && hasCellText(cell))
          throw new Truncation("Column limit");
        if (rowSpan !== 1) {
          const endRow =
            rowSpan === 0 ? 0xffffffff : rowIndex + Math.min(65_534, rowSpan);
          const trackedEnd = Math.min(endColumn, occupiedUntil.length);
          for (let slot = column; slot < trackedEnd; slot++) {
            occupiedUntil[slot] = Math.max(occupiedUntil[slot] ?? 0, endRow);
          }
        }
        if (inBounds && index <= lastText) {
          if (column > lastColumn) yield "\t".repeat(column - lastColumn);
          yield cellStart;
          yield* paragraphs(cell);
          yield { fallback: odfValue(cell) };
          yield cellEnd;
          lastColumn = column;
        }
        column = endColumn;
      }
      if (lastText >= 0) yield "\n";
    }
    if (rowGroup) occupiedUntil.fill(0);
  }
}

function* table(node: XmlNode): Generator<TextPart, void> {
  for (const caption of children(node)) {
    if (caption.name !== "caption") continue;
    yield lineStart;
    yield* paragraphs(caption);
    yield lineStart;
  }
  if (node.epubTable) {
    yield* epubTable(node);
    return;
  }
  let rowCount = 0;
  for (const row of all(node, ["tr", "table-row"], ["caption"])) {
    const cells = [
      ...all(row, ["tc", "table-cell", "covered-table-cell", "td", "th"]),
    ];
    while (cells.length > 0) {
      const last = cells[cells.length - 1];
      if (!last || hasCellText(last)) break;
      cells.pop();
    }
    if (cells.length === 0) continue;
    const repeat = repeatCount(row.attrs["number-rows-repeated"]);
    const rowProps =
      row.name === "tr"
        ? children(row).find((child) => child.name === "trPr")
        : undefined;
    const before =
      rowProps &&
      children(rowProps).find((child) => child.name === "gridBefore")?.attrs
        .val;
    const skipped = before ? Math.max(0, Number.parseInt(before, 10) || 0) : 0;
    for (let index = 0; index < repeat; index++) {
      if (++rowCount > 10_000) throw new Truncation("Row limit");
      let column = skipped;
      let gap = skipped;
      for (const cell of cells) {
        const count = repeatCount(cell.attrs["number-columns-repeated"]);
        const cellProps =
          cell.name === "tc"
            ? children(cell).find((child) => child.name === "tcPr")
            : undefined;
        const value =
          cellProps &&
          children(cellProps).find((child) => child.name === "gridSpan")?.attrs
            .val;
        const span = value ? Math.max(1, Number.parseInt(value, 10) || 1) : 1;
        for (let step = 0; step < count; step++) {
          column += span;
          if (column > 512) throw new Truncation("Column limit");
          if (gap) yield "\t".repeat(gap);
          gap = span;
          if (covered(cell)) continue;
          yield cellStart;
          yield* paragraphs(cell);
          yield { fallback: odfValue(cell) };
          yield cellEnd;
        }
      }
      yield "\n";
    }
  }
}

const zipEntryNames = /\.(xml|rels|xhtml|html|htm|opf|svg)$/i;

function xmlEncoding(data: Uint8Array) {
  if (
    (data[0] === 0xff && data[1] === 0xfe) ||
    (data[0] === 0x3c && data[1] === 0)
  ) {
    return "utf-16le";
  }
  if (
    (data[0] === 0xfe && data[1] === 0xff) ||
    (data[0] === 0 && data[1] === 0x3c)
  ) {
    return "utf-16be";
  }
  return "utf-8";
}

export function unzipText(bytes: Uint8Array, check: Check = never) {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let directoryEnd = -1;
  for (
    let at = data.length - 22;
    at >= Math.max(0, data.length - 22 - 0xffff);
    at--
  ) {
    if (data.readUInt32LE(at) === 0x06054b50) {
      directoryEnd = at;
      break;
    }
  }
  if (directoryEnd < 0) throw new Error("Not a zip archive");
  const count = data.readUInt16LE(directoryEnd + 10);
  let offset = data.readUInt32LE(directoryEnd + 16);
  if (count === 0xffff || offset === 0xffffffff) {
    throw new Error("Zip64 archives are not supported");
  }
  if (count > 2048) throw new Truncation("Archive limit");
  const files = new Map<string, string>();
  let expanded = 0;
  for (let entry = 0; entry < count; entry++) {
    check();
    if (offset + 46 > data.length || data.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error("Bad zip directory");
    }
    const flags = data.readUInt16LE(offset + 8);
    const method = data.readUInt16LE(offset + 10);
    const compressedSize = data.readUInt32LE(offset + 20);
    const size = data.readUInt32LE(offset + 24);
    const nameLength = data.readUInt16LE(offset + 28);
    const extraLength = data.readUInt16LE(offset + 30);
    const commentLength = data.readUInt16LE(offset + 32);
    const local = data.readUInt32LE(offset + 42);
    const name = data.toString("utf8", offset + 46, offset + 46 + nameLength);
    offset += 46 + nameLength + extraLength + commentLength;
    if (flags & 1) throw new Error("Encrypted archive");
    if (!zipEntryNames.test(name)) continue;
    if (size > maxExpanded || size > Math.max(1024, compressedSize * 200)) {
      throw new Truncation("Archive limit");
    }
    expanded += size;
    if (expanded > maxExpanded) throw new Truncation("Expanded byte limit");
    if (local + 30 > data.length || data.readUInt32LE(local) !== 0x04034b50) {
      throw new Error("Bad zip entry");
    }
    const start =
      local +
      30 +
      data.readUInt16LE(local + 26) +
      data.readUInt16LE(local + 28);
    const raw = data.subarray(start, start + compressedSize);
    if (raw.length !== compressedSize) throw new Error("Truncated zip entry");
    let body: Uint8Array;
    if (method === 0) body = raw;
    else if (method === 8) {
      try {
        body = inflateRawSync(raw, { maxOutputLength: Math.max(1, size) });
      } catch (error) {
        if ((error as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") {
          throw new Truncation("Entry byte limit");
        }
        throw error;
      }
    } else throw new Error("Unsupported zip compression");
    if (body.length !== size) throw new Error("Zip entry size mismatch");
    files.set(name, new TextDecoder(xmlEncoding(body)).decode(body));
  }
  return files;
}

const notebookCellTypes = ["code", "markdown", "raw"];

function lastFrame(line: string) {
  let row = "";
  for (const frame of line.split("\r").reverse()) {
    if (frame.length > row.length) {
      row += frame.slice(row.length).replace(/^[\udc00-\udfff]/u, " ");
    }
  }
  return row;
}

function collapseRedraws(text: string) {
  return /\r(?!\n)/.test(text)
    ? text.replaceAll("\r\n", "\n").split("\n").map(lastFrame).join("\n")
    : text;
}

function* notebook(source: string, check: Check): Generator<string, void> {
  const book: unknown = JSON.parse(source);
  if (
    !book ||
    typeof book !== "object" ||
    !("cells" in book) ||
    !Array.isArray(book.cells)
  ) {
    throw new Error("Invalid notebook");
  }
  function* lines(value: unknown): Generator<string, void> {
    if (typeof value === "string") yield value;
    else if (Array.isArray(value)) {
      for (const line of value) if (typeof line === "string") yield line;
    }
  }
  const outputText = (value: unknown, stream = false) => {
    const plain = stripVTControlCharacters([...lines(value)].join(""));
    return stream ? collapseRedraws(plain) : plain;
  };
  for (const [index, cell] of (book.cells as unknown[]).entries()) {
    check();
    if (index >= 10_000) throw new Truncation("Notebook cell limit");
    if (!cell || typeof cell !== "object") continue;
    const cellType = "cell_type" in cell ? cell.cell_type : undefined;
    const kind =
      notebookCellTypes.find((type) => type === cellType) ?? "markdown";
    yield `## Cell ${index + 1} (${kind})\n`;
    if ("source" in cell) yield* lines(cell.source);
    if (
      "outputs" in cell &&
      Array.isArray(cell.outputs) &&
      cell.outputs.length > 0
    ) {
      yield "\nOutput:\n";
      for (const output of cell.outputs as unknown[]) {
        if (!output || typeof output !== "object") continue;
        if ("text" in output) {
          yield outputText(
            output.text,
            "output_type" in output && output.output_type === "stream",
          );
        } else if (
          "data" in output &&
          output.data &&
          typeof output.data === "object" &&
          ("text/plain" in output.data || "text/markdown" in output.data)
        ) {
          const data = output.data as Record<string, unknown>;
          yield outputText(
            "text/plain" in data ? data["text/plain"] : data["text/markdown"],
          );
        } else if ("output_type" in output && output.output_type === "error") {
          if ("ename" in output) yield* lines(output.ename);
          if ("evalue" in output) {
            yield ": ";
            yield* lines(output.evalue);
          }
          yield "\n";
          if ("traceback" in output) {
            for (const line of lines(output.traceback)) {
              yield stripVTControlCharacters(line);
              yield "\n";
            }
          }
        }
        yield "\n";
      }
    }
    yield "\n\n";
  }
}

const fontCodePages = new Map([
  [0, "windows-1252"],
  [77, "macintosh"],
  [128, "shift_jis"],
  [129, "euc-kr"],
  [134, "gbk"],
  [136, "big5"],
  [161, "windows-1253"],
  [162, "windows-1254"],
  [163, "windows-1258"],
  [177, "windows-1255"],
  [178, "windows-1256"],
  [186, "windows-1257"],
  [204, "windows-1251"],
  [222, "windows-874"],
  [238, "windows-1250"],
  [255, "ibm866"],
]);

const rtfCodePages = new Map([
  [0, "windows-1252"],
  [866, "ibm866"],
  [874, "windows-874"],
  [932, "shift_jis"],
  [936, "gbk"],
  [949, "euc-kr"],
  [950, "big5"],
  [10000, "macintosh"],
  [54936, "gb18030"],
  [65001, "utf-8"],
]);

const rtfCodePage = (value: number) =>
  rtfCodePages.get(value) ??
  (value >= 1250 && value <= 1258 ? `windows-${value}` : undefined);

type DecoderLabel = NonNullable<ConstructorParameters<typeof TextDecoder>[0]>;

function textDecoder(label: string) {
  try {
    return new TextDecoder(label as DecoderLabel);
  } catch {
    return undefined;
  }
}

const rtfSkipped = new Set([
  "fonttbl",
  "colortbl",
  "stylesheet",
  "info",
  "pict",
  "object",
  "fldinst",
  "header",
  "headerf",
  "headerl",
  "headerr",
  "footer",
  "footerf",
  "footerl",
  "footerr",
]);

const rtfSymbols = new Map([
  ["endash", "\u2013"],
  ["emdash", "\u2014"],
  ["enspace", "\u2002"],
  ["emspace", "\u2003"],
  ["qmspace", "\u2005"],
  ["lquote", "\u2018"],
  ["rquote", "\u2019"],
  ["ldblquote", "\u201c"],
  ["rdblquote", "\u201d"],
  ["bullet", "\u2022"],
  ["zwj", "\u200d"],
  ["zwnj", "\u200c"],
  ["ltrmark", "\u200e"],
  ["rtlmark", "\u200f"],
  ["~", "\u00a0"],
  ["_", "\u2011"],
  ["-", ""],
]);

function* rtf(source: string, check: Check): Generator<string, void> {
  if (!source.startsWith("{\\rtf")) throw new Error("Invalid RTF document");
  const windows1252 = new TextDecoder("windows-1252");
  type RtfState = {
    skip: boolean;
    deleted: boolean;
    hiddenText: boolean;
    uc: number;
    font: number;
    fontTable: boolean;
    fontFile: boolean;
    decoder: TextDecoder;
  };
  let state: RtfState = {
    skip: false,
    deleted: false,
    hiddenText: false,
    uc: 1,
    font: 0,
    fontTable: false,
    fontFile: false,
    decoder: windows1252,
  };
  const stack: RtfState[] = [];
  const fonts = new Map<number, TextDecoder>();
  let defaultFont = 0;
  const decoder = () => fonts.get(state.font) ?? state.decoder;
  const hidden = () => state.skip || state.deleted || state.hiddenText;
  let encoded: Uint8Array | undefined;
  let encodedLength = 0;
  function* flushBytes(): Generator<string, void> {
    if (!encodedLength || !encoded) return;
    const chunk = encoded.subarray(0, encodedLength);
    encodedLength = 0;
    yield decoder().decode(chunk);
  }
  function* emitByte(byte: number): Generator<string, void> {
    if ((!encodedLength && byte < 128) || (encodedLength && byte < 0x30)) {
      yield* flushBytes();
      yield String.fromCharCode(byte);
      return;
    }
    encoded ??= new Uint8Array(
      Math.min(source.length, maxDocumentChars * 4 + 4),
    );
    if (encodedLength === encoded.length) yield* flushBytes();
    encoded[encodedLength++] = byte;
  }
  let fallback = 0;
  for (let index = 0; index < source.length; index++) {
    if ((index & 0xfff) === 0) check();
    const char = source[index] ?? "";
    if (char === "{" || char === "}") {
      yield* flushBytes();
      fallback = 0;
    }
    if (char === "{") {
      stack.push({ ...state });
      if (stack.length > 128) throw new Truncation("RTF depth limit");
    } else if (char === "}") state = stack.pop() ?? state;
    else if (char === "\\") {
      const rest = source.slice(index + 1, index + 80);
      const hex = /^'([0-9a-f]{2})/i.exec(rest);
      const word = /^([a-z]+)(-?\d+)? ?/i.exec(rest);
      if (hex) {
        if (fallback) fallback--;
        else if (!hidden()) yield* emitByte(Number.parseInt(hex[1] ?? "0", 16));
        index += 3;
      } else if (word) {
        index += word[0].length;
        const control = word[1] ?? "";
        const value = Number(word[2]);
        if (control === "bin") {
          if (!Number.isSafeInteger(value) || value < 0) {
            throw new Error("Invalid RTF binary length");
          }
          index += value;
        }
        if (fallback) {
          fallback--;
          continue;
        }
        yield* flushBytes();
        if (rtfSkipped.has(control)) state.skip = true;
        if (control === "fonttbl") state.fontTable = true;
        else if (control === "fontfile") state.fontFile = true;
        else if (control === "deff") state.font = defaultFont = value;
        else if (control === "f") {
          state.font = value;
          if (state.fontTable) fonts.delete(value);
        } else if (control === "fcharset" && state.fontTable) {
          const codePage = fontCodePages.get(value);
          const found = codePage ? textDecoder(codePage) : undefined;
          if (value === 1) fonts.delete(state.font);
          else if (found) fonts.set(state.font, found);
        } else if (control === "cpg" && state.fontTable && !state.fontFile) {
          const codePage = rtfCodePage(value);
          const found = codePage ? textDecoder(codePage) : undefined;
          if (found) fonts.set(state.font, found);
        }
        if (control === "deleted") state.deleted = value !== 0;
        else if (control === "v") state.hiddenText = value !== 0;
        else if (control === "plain") {
          state.deleted = false;
          state.hiddenText = false;
          state.font = defaultFont;
        }
        if (control === "mac") {
          state.decoder = textDecoder("macintosh") ?? windows1252;
        } else if (control === "ansicpg") {
          const label = rtfCodePage(value);
          const found = label ? textDecoder(label) : undefined;
          if (!found) throw new Error("Unsupported RTF code page");
          state.decoder = found;
        } else if (control === "uc") {
          if (!Number.isSafeInteger(value) || value < 0) {
            throw new Error("Invalid RTF fallback count");
          }
          state.uc = value;
        } else if (control === "u") {
          if (!hidden()) {
            yield String.fromCharCode(value < 0 ? value + 65536 : value);
          }
          fallback = state.uc;
        } else if (
          !hidden() &&
          ["par", "line", "sect", "page", "column"].includes(control)
        ) {
          yield "\n";
        } else if (!hidden() && control === "tab") yield "\t";
        else if (!state.skip && control === "row") yield "\n";
        else if (!state.skip && control === "cell") yield "\t";
        else if (!hidden() && rtfSymbols.has(control)) {
          yield rtfSymbols.get(control) ?? "";
        }
      } else {
        index++;
        const next = rest[0] ?? "";
        if (fallback) fallback--;
        else if (!hidden() && ["\\", "{", "}"].includes(next)) {
          yield* emitByte(next.charCodeAt(0));
        } else {
          yield* flushBytes();
          if (next === "*") state.skip = true;
          else if (!hidden() && (next === "\n" || next === "\r")) yield "\n";
          else if (!hidden() && rtfSymbols.has(next)) {
            yield rtfSymbols.get(next) ?? "";
          }
        }
      }
    } else if (char !== "\n" && char !== "\r") {
      if (fallback) fallback--;
      else if (!hidden()) yield* emitByte(char.charCodeAt(0));
    }
  }
  yield* flushBytes();
}

const emptyNode = (): XmlNode => ({ name: "root", attrs: {}, children: [] });

function* office(
  files: ReadonlyMap<string, string>,
  extension: string,
  check: Check,
): Generator<TextPart, void> {
  const foldAscii = (name: string) =>
    name.replaceAll(/[A-Z]/gu, (char) => char.toLowerCase());
  const folded = new Map<string, string>();
  for (const name of files.keys()) {
    if (!folded.has(foldAscii(name))) folded.set(foldAscii(name), name);
  }
  const part = (name: string) =>
    files.has(name) ? name : (folded.get(foldAscii(name)) ?? name);
  const has = (name: string) => files.has(part(name));
  const notes: string[] = [];
  const skip = (name: string) =>
    notes.push(
      `\n[Skipped document part: ${name} (missing or invalid XML).]\n`,
    );
  const read = (name: string): XmlNode => {
    try {
      const data = files.get(part(name));
      if (!data) throw new Error("Missing document part");
      return xml(data, extension, check);
    } catch (error) {
      if (error instanceof Truncation || error instanceof DocumentTimeout) {
        throw error;
      }
      skip(name);
      return emptyNode();
    }
  };
  const partRels = (name: string) =>
    posix.join(posix.dirname(name), "_rels", `${posix.basename(name)}.rels`);
  const relations = (name: string) =>
    new Map(
      [...all(read(name), "Relationship")]
        .filter((rel) => rel.attrs.TargetMode !== "External")
        .map((rel) => [rel.attrs.Id, rel.attrs]),
    );
  const mainPart = (fallback: string) => {
    const target = has("_rels/.rels")
      ? [...all(read("_rels/.rels"), "Relationship")].find(
          (rel) =>
            rel.attrs.Type?.endsWith("/officeDocument") &&
            rel.attrs.TargetMode !== "External",
        )?.attrs.Target
      : undefined;
    const main = target && posix.normalize(target).replace(/^\//, "");
    return main && has(main) ? main : fallback;
  };
  if (extension === ".docx") {
    yield* paragraphs(read(mainPart("word/document.xml")));
  } else if ([".odt", ".ods", ".odp"].includes(extension)) {
    const content = read("content.xml");
    if (extension === ".odt") {
      yield* paragraphs(
        children(children(content)[0]).find((child) => child.name === "body") ??
          content,
      );
    } else {
      let index = 0;
      for (const sheet of all(
        content,
        extension === ".ods" ? "table" : "page",
      )) {
        yield extension === ".ods"
          ? `\n\n## Sheet: ${sheet.attrs.name ?? "Untitled"}\n`
          : `\n\n## Slide ${++index}\n`;
        if (extension === ".ods") {
          yield* table(sheet);
          continue;
        }
        const pageNotes = children(sheet).find(
          (child) => child.name === "notes",
        );
        yield* paragraphs({
          ...sheet,
          children: sheet.children.filter((child) => child !== pageNotes),
        });
        if (pageNotes && hasCellText(pageNotes)) {
          yield "\nNotes:\n";
          yield* paragraphs(pageNotes);
        }
      }
    }
  } else if (extension === ".xlsx") {
    yield* workbookText(read, has, relations, partRels, mainPart, skip);
  } else if (extension === ".pptx") {
    const presentationPath = mainPart("ppt/presentation.xml");
    const presentationDir = posix.dirname(presentationPath);
    const rels = relations(partRels(presentationPath));
    const [presentation] = children(read(presentationPath));
    const slideList = children(presentation).find(
      (node) => node.name === "sldIdLst",
    );
    const inheritedAttributes = { ...presentation?.attrs, ...slideList?.attrs };
    let index = 0;
    for (const slide of children(slideList).filter(
      (node) => node.name === "sldId",
    )) {
      yield `\n\n## Slide ${++index}\n`;
      const target = rels.get(
        slideRelationshipId(slide, inheritedAttributes),
      )?.Target;
      if (!target) {
        skip(`slide relationship ${index}`);
        continue;
      }
      const name = posix.resolve(`/${presentationDir}`, target).slice(1);
      yield* paragraphs(read(name));
      const slideRels = partRels(name);
      if (!has(slideRels)) continue;
      for (const rel of all(read(slideRels), "Relationship")) {
        const notesTarget = rel.attrs.Target;
        if (
          !rel.attrs.Type?.endsWith("/notesSlide") ||
          rel.attrs.TargetMode === "External" ||
          !notesTarget
        ) {
          continue;
        }
        const notesPage = withoutNotesPagePlaceholders(
          read(
            notesTarget.startsWith("/")
              ? notesTarget.slice(1)
              : posix.join(posix.dirname(name), notesTarget),
          ),
        );
        if (!hasCellText(notesPage)) continue;
        yield "Notes:\n";
        yield* paragraphs(notesPage);
      }
    }
  } else if (extension === ".epub") {
    let rootfile = first(read("META-INF/container.xml"), "rootfile")?.attrs[
      "full-path"
    ];
    if (!rootfile) {
      if (notes.length === 0) skip("EPUB package");
      yield* notes;
      return;
    }
    try {
      const decoded = decodeURIComponent(rootfile);
      if (files.has(decoded)) rootfile = decoded;
    } catch {}
    const packageXml = read(rootfile);
    const items = new Map(
      [...all(packageXml, "item")].map((item) => [
        item.attrs.id,
        item.attrs.href,
      ]),
    );
    let index = 0;
    for (const item of all(packageXml, "itemref")) {
      yield `\n\n## Chapter ${++index}\n`;
      const href = items.get(item.attrs.idref);
      if (!href) {
        skip(`chapter ${index}`);
        continue;
      }
      let decoded: string;
      try {
        decoded = decodeURIComponent(href.split(/[?#]/, 1)[0] ?? "");
      } catch {
        skip(`chapter ${index}`);
        continue;
      }
      yield* paragraphs(
        read(posix.normalize(posix.join(posix.dirname(rootfile), decoded))),
      );
    }
  } else throw new Error("Unsupported document");
  yield* notes;
}

function* workbookText(
  read: (name: string) => XmlNode,
  has: (name: string) => boolean,
  relations: (name: string) => Map<string | undefined, XmlNode["attrs"]>,
  partRels: (name: string) => string,
  mainPart: (fallback: string) => string,
  skip: (name: string) => void,
): Generator<TextPart, void> {
  const workbookPath = mainPart("xl/workbook.xml");
  const workbookDir = posix.dirname(workbookPath);
  const resolveWorkbookPart = (target: string) =>
    posix.resolve(`/${workbookDir}`, target).slice(1);
  const workbook = read(workbookPath);
  const rels = relations(partRels(workbookPath));
  const workbookRelations = [...rels.values()];
  const workbookPartPath = (name: string) => {
    const target = workbookRelations.find((rel) =>
      rel.Type?.endsWith(`/${name}`),
    )?.Target;
    return resolveWorkbookPart(target || `${name}.xml`);
  };
  const dateSystem = ["1", "true"].includes(
    first(workbook, "workbookPr")?.attrs.date1904 ?? "",
  )
    ? "1904"
    : "1900";
  const stylesPath = workbookPartPath("styles");
  const styles = has(stylesPath) ? read(stylesPath) : undefined;
  const customFormats = new Map(
    styles
      ? [...all(styles, "numFmt")].map((node) => [
          node.attrs.numFmtId,
          node.attrs.formatCode,
        ])
      : [],
  );
  const cellFormats = styles ? first(styles, "cellXfs") : undefined;
  const formats = cellFormats ? children(cellFormats) : [];
  const sharedPath = workbookPartPath("sharedStrings");
  const strings = has(sharedPath) ? [...all(read(sharedPath), "si")] : [];
  const populatedStrings = strings.map(hasCellText);
  for (const sheet of all(workbook, "sheet")) {
    yield `\n## Sheet: ${sheet.attrs.name}\n`;
    const target = rels.get(sheet.attrs["r:id"] ?? sheet.attrs.id)?.Target;
    if (!target) {
      skip(`sheet relationship ${sheet.attrs.name}`);
      continue;
    }
    const name = resolveWorkbookPart(target);
    const populated = (cell: XmlNode) => {
      const value = first(cell, "v");
      if (cell.attrs.t === "s") {
        const raw = value?.children
          .find((child) => typeof child === "string")
          ?.trim();
        return Boolean(raw) && Boolean(populatedStrings[Number(raw)]);
      }
      if (cell.attrs.t === "inlineStr") return hasCellText(cell);
      if (value && hasCellText(value)) return true;
      for (const formula of all(cell, "f"))
        if (hasCellText(formula)) return true;
      return false;
    };
    let rowCount = 0;
    for (const row of all(read(name), "row")) {
      const cells: Array<XmlNode | undefined> = [];
      let nextColumn = 0;
      let columnsTruncated = false;
      for (const cell of children(row).filter((node) => node.name === "c")) {
        const letters = cell.attrs.r?.match(/^[A-Z]+/)?.[0];
        const column = letters
          ? [...letters].reduce(
              (total, char) => total * 26 + char.charCodeAt(0) - 64,
              0,
            ) - 1
          : nextColumn;
        nextColumn = column + 1;
        if (!populated(cell)) continue;
        if (column >= 512) {
          columnsTruncated = true;
          continue;
        }
        cells[column] = cell;
      }
      if (cells.length === 0 && !columnsTruncated) continue;
      if (++rowCount > 10_000) throw new Truncation("Row limit");
      for (const [column, cell] of cells.entries()) {
        if (column) yield "\t";
        if (!cell) continue;
        const value = first(cell, "v");
        const raw =
          value?.children.find((child) => typeof child === "string") ?? "";
        const rawText = typeof raw === "string" ? raw : "";
        if (cell.attrs.t === "s") {
          const shared = strings[Number(rawText)];
          if (shared) yield* inCell(xstringText(shared));
        } else if (cell.attrs.t === "inlineStr") {
          yield* inCell(xstringText(cell));
        } else if (
          cell.attrs.t === "b" &&
          (rawText.trim() === "0" || rawText.trim() === "1")
        ) {
          yield* inCell([rawText.trim() === "1" ? "true" : "false"]);
        } else {
          if (value && hasCellText(value)) yield* inCell(xstringText(value));
          else
            for (const formula of all(cell, "f")) yield* inCell(text(formula));
          const formatId = formats[Number(cell.attrs.s ?? 0)]?.attrs.numFmtId;
          const format = formatId ? customFormats.get(formatId) : undefined;
          if (
            (cell.attrs.t === undefined || cell.attrs.t === "n") &&
            rawText.trim() &&
            formatId &&
            formatId !== "0"
          ) {
            yield ` [Excel numFmtId=${formatId}${format ? `; format=${format}` : ""}; date system ${dateSystem}]`;
          }
        }
      }
      yield "\n";
      if (columnsTruncated) throw new Truncation("Column limit");
    }
  }
}

function* document(
  bytes: Uint8Array,
  extension: string,
  check: Check,
): Generator<TextPart, void> {
  if (bytes.byteLength > maxDocumentBytes) {
    throw new Truncation("Input byte limit");
  }
  if (extension === ".ipynb") {
    yield* notebook(new TextDecoder().decode(bytes), check);
  } else if (extension === ".rtf") {
    yield* rtf(
      Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString(
        "latin1",
      ),
      check,
    );
  } else yield* office(unzipText(bytes, check), extension, check);
}

function endsMidLine(value: string) {
  let index = value.length - 1;
  while (value[index] === " " || value[index] === "\t") index--;
  return index < 0 ? undefined : value[index] !== "\n";
}

export function extractDocumentText(
  bytes: Uint8Array,
  extension: string,
  check: Check = never,
) {
  const dotted = extension.startsWith(".") ? extension : `.${extension}`;
  let result = "";
  let remaining = maxDocumentChars;
  let cellDepth = 0;
  let started = false;
  let space = false;
  let midLine = false;
  let pendingThematicBreak: string | undefined;
  let endsWithWord = false;
  let afterImageDescription = false;
  let truncated = false;
  let parts = 0;
  try {
    for (let part of document(bytes, dotted, check)) {
      if ((++parts & 0xfff) === 0) check();
      if (part === cellStart) {
        if (cellDepth++ === 0) {
          started = false;
          space = false;
        } else if (started) space = true;
        continue;
      }
      if (part === cellEnd) {
        remaining -= pendingThematicBreak?.length ?? 0;
        pendingThematicBreak = undefined;
        cellDepth--;
        if (cellDepth > 0 && started) space = true;
        continue;
      }
      if (part === thematicBreak) {
        if (midLine) pendingThematicBreak ??= "";
        continue;
      }
      if (part === lineStart) {
        if (!midLine) continue;
        part = "\n";
      }
      let raw: string;
      let isImageDescription = false;
      if (typeof part === "string") raw = part;
      else if ("imageDescription" in part) {
        raw = part.imageDescription;
        isImageDescription = true;
      } else {
        if (started) continue;
        raw = part.fallback;
      }
      if (pendingThematicBreak !== undefined) {
        const next = pendingThematicBreak + raw;
        const hasContent = /[^ \t]/u.test(raw);
        if (!hasContent && next.length < remaining) {
          pendingThematicBreak = next;
          continue;
        }
        raw = hasContent && !/^[ \t]*\n/u.test(raw) ? `\n${next}` : next;
        pendingThematicBreak = undefined;
      }
      if (
        (isImageDescription || afterImageDescription) &&
        endsWithWord &&
        !(cellDepth > 0 && started && space) &&
        /^\u00ad*[\p{L}\p{M}\p{N}_]/u.test(raw)
      ) {
        raw = ` ${raw}`;
      }
      let value = raw.slice(0, remaining).replaceAll("\0", "");
      remaining -= Math.min(raw.length, remaining);
      if (cellDepth) {
        value = value.replaceAll(/\s+/g, " ");
        const trimmed = value.trim();
        if (trimmed) {
          const separator =
            started && (space || value.startsWith(" ")) ? " " : "";
          started = true;
          midLine = true;
          space = value.endsWith(" ");
          value = separator + trimmed;
        } else {
          space = value.endsWith(" ") || (!value && space);
          value = "";
        }
      } else {
        midLine = endsMidLine(value) ?? midLine;
      }
      result += value;
      if (dotted === ".epub") {
        let end = value.length;
        while (value[end - 1] === "\u00ad") end--;
        if (end > 0) {
          endsWithWord = /[\p{L}\p{M}\p{N}_]$/u.test(
            value.slice(Math.max(0, end - 2), end),
          );
          afterImageDescription = isImageDescription;
        }
      }
      if (remaining === 0) throw new Truncation("Output budget");
    }
  } catch (error) {
    if (!(error instanceof Truncation)) throw error;
    truncated = true;
  }
  result = result.replaceAll(/\n(?:[ \t]*\n){2,}/g, "\n\n").trim();
  if (!result && !truncated) throw new Error("No text extracted");
  return truncated
    ? result.replace(/[\uD800-\uDBFF]$/, "").trimEnd() + truncatedNote
    : result;
}

export function isDocument(path: string) {
  return documentExtensions.has(attachmentExtension(path));
}

export function sidecarPath(path: string) {
  return `${path}.txt`;
}

const lock = Semaphore.makeUnsafe(documentsAtOnce);
const failedUntil = new Map<string, number>();
let attempt = 0;

const extractOnce = (path: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const sidecar = sidecarPath(path);
    if (yield* fs.exists(sidecar)) return sidecar;
    if ((failedUntil.get(path) ?? 0) > Date.now()) return undefined;
    const info = yield* fs.stat(path);
    if (info.type !== "File" || Number(info.size) > maxDocumentBytes) {
      return undefined;
    }
    const bytes = yield* fs.readFile(path);
    const content = yield* Effect.try({
      try: () =>
        extractDocumentText(
          bytes,
          attachmentExtension(path),
          deadlineCheck(Date.now() + documentTimeoutMs),
        ),
      catch: (cause) => cause,
    }).pipe(
      Effect.tapError((cause) =>
        Effect.sync(() => {
          if (failedUntil.size >= 1024) {
            const oldest = failedUntil.keys().next().value;
            if (oldest !== undefined) failedUntil.delete(oldest);
          }
          failedUntil.set(
            path,
            cause instanceof DocumentTimeout
              ? Date.now() + 1_000
              : Number.POSITIVE_INFINITY,
          );
        }),
      ),
    );
    const pending = `${sidecar}.${attempt++}.part`;
    yield* fs
      .writeFileString(pending, content)
      .pipe(
        Effect.andThen(fs.rename(pending, sidecar)),
        Effect.ensuring(
          fs.remove(pending, { force: true }).pipe(Effect.ignore),
        ),
        Effect.uninterruptible,
      );
    return sidecar;
  });

export const ensureDocumentText = (
  path: string,
): Effect.Effect<string | undefined, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    if (!isDocument(path)) return undefined;
    const fs = yield* FileSystem.FileSystem;
    const sidecar = sidecarPath(path);
    if (yield* fs.exists(sidecar)) return sidecar;
    return yield* lock.withPermits(1)(extractOnce(path));
  }).pipe(Effect.orElseSucceed(() => undefined));
