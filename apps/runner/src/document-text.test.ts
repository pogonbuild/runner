import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import { Effect } from "effect";
import { afterAll, describe, expect, it } from "vite-plus/test";
import {
  deadlineCheck,
  DocumentTimeout,
  ensureDocumentText,
  extractDocumentText,
  maxDocumentChars,
  truncatedNote,
  unzipText,
} from "./document-text";

function zip(files: Record<string, string>, flags = 0) {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = Buffer.from(content, "utf8");
    const packed = deflateRawSync(raw);
    const nameBytes = Buffer.from(name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(20, 6);
    head.writeUInt16LE(flags, 8);
    head.writeUInt16LE(8, 10);
    head.writeUInt32LE(packed.length, 20);
    head.writeUInt32LE(raw.length, 24);
    head.writeUInt16LE(nameBytes.length, 28);
    head.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, packed);
    central.push(head, nameBytes);
    offset += 30 + nameBytes.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, directory, end]));
}

const word =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const run = (text: string) =>
  `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const cell = (text: string) => `<w:tc><w:p>${run(text)}</w:p></w:tc>`;

const docx = zip({
  "[Content_Types].xml": "<Types/>",
  "word/document.xml": [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    `<w:document ${word}><w:body>`,
    `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${run("Shipping &amp; returns")}</w:p>`,
    `<w:p>${run("Totals are ")}<w:del><w:r><w:delText>wrong</w:delText></w:r></w:del>`,
    `<w:r><w:rPr><w:vanish/></w:rPr><w:t>secret</w:t></w:r>${run("off by a cent.")}</w:p>`,
    `<w:tbl><w:tr>${cell("Item")}${cell("Price")}</w:tr><w:tr>${cell("Tea")}${cell("4.20")}</w:tr></w:tbl>`,
    "</w:body></w:document>",
  ].join(""),
  "word/media/image1.png": "not text",
});

const xlsx = zip({
  "xl/workbook.xml": `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Orders" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>`,
  "xl/sharedStrings.xml": `<sst><si><t>Customer</t></si><si><t>Total</t></si><si><t>Northwind</t></si></sst>`,
  "xl/worksheets/sheet1.xml": `<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="inlineStr"><is><t>Paid</t></is></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>12.5</v></c><c r="C2" t="b"><v>1</v></c></row></sheetData></worksheet>`,
});

const pptx = zip({
  "ppt/presentation.xml": `<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst></p:presentation>`,
  "ppt/_rels/presentation.xml.rels": `<Relationships><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>`,
  "ppt/slides/slide1.xml": `<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Q3 roadmap</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
  "ppt/slides/_rels/slide1.xml.rels": `<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/></Relationships>`,
  "ppt/notesSlides/notesSlide1.xml": `<p:notes xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Mention the export fix</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>`,
});

const odt = zip({
  "content.xml": `<office:document-content xmlns:office="o" xmlns:text="t"><office:body><office:text><text:h text:outline-level="2">Release   notes</text:h><text:p>Fixed<text:s text:c="2"/>rounding<text:tab/>in exports</text:p></office:text></office:body></office:document-content>`,
});

const epub = zip({
  "META-INF/container.xml": `<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>`,
  "OEBPS/content.opf": `<package><manifest><item id="c1" href="chapter%201.xhtml"/></manifest><spine><itemref idref="c1"/></spine></package>`,
  "OEBPS/chapter 1.xhtml": `<!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Hidden</title></head><body><h1>Chapter&nbsp;one</h1><p>A receipt <img src="r.png" alt="receipt scan"/> follows.</p></body></html>`,
});

const notebook = JSON.stringify({
  cells: [
    { cell_type: "markdown", source: ["# Totals\n", "Check rounding"] },
    {
      cell_type: "code",
      source: "print(round(2.675, 2))",
      outputs: [
        { output_type: "stream", text: ["10%\r50%\r100%\n"] },
        { output_type: "execute_result", data: { "text/plain": "2.67" } },
      ],
    },
  ],
});

const rtf =
  "{\\rtf1\\ansi\\ansicpg1252{\\fonttbl\\f0\\fswiss Helvetica;}{\\info{\\title Hidden}}\\f0 Totals are off\\par \\b by a cent\\b0 \\u8364? today\\par}";

const bytes = (text: string) => new TextEncoder().encode(text);

describe("document text", () => {
  it("reads Word paragraphs, headings and tables, without deletions or hidden runs", () => {
    expect(extractDocumentText(docx, "docx")).toBe(
      "# Shipping & returns\nTotals are off by a cent.\nItem\tPrice\nTea\t4.20",
    );
  });

  it("reads spreadsheet cells by sheet", () => {
    expect(extractDocumentText(xlsx, "xlsx")).toBe(
      "## Sheet: Orders\nCustomer\tTotal\tPaid\nNorthwind\t12.5\ttrue",
    );
  });

  it("reads slides and their speaker notes", () => {
    expect(extractDocumentText(pptx, "pptx")).toBe(
      "## Slide 1\nQ3 roadmap\nNotes:\nMention the export fix",
    );
  });

  it("collapses OpenDocument whitespace except explicit spaces and tabs", () => {
    expect(extractDocumentText(odt, ".odt")).toBe(
      "## Release notes\nFixed  rounding\tin exports",
    );
  });

  it("reads EPUB chapters with HTML entities and image descriptions", () => {
    expect(extractDocumentText(epub, "epub")).toBe(
      "## Chapter 1\n# Chapter\u00a0one\nA receipt receipt scan follows.",
    );
  });

  it("reads notebook cells and their outputs", () => {
    expect(extractDocumentText(bytes(notebook), "ipynb")).toBe(
      "## Cell 1 (markdown)\n# Totals\nCheck rounding\n\n## Cell 2 (code)\nprint(round(2.675, 2))\nOutput:\n100%\n\n2.67",
    );
  });

  it("reads RTF text without its tables of fonts and metadata", () => {
    expect(extractDocumentText(bytes(rtf), "rtf")).toBe(
      "Totals are off\nby a cent\u20ac today",
    );
  });

  it("decodes raw 8-bit RTF text with the document's code page", () => {
    const raw = new Uint8Array([
      ...bytes("{\\rtf1\\ansi\\ansicpg1252 Price 5"),
      0x80,
      ...bytes("}"),
    ]);
    expect(extractDocumentText(raw, "rtf")).toBe("Price 5\u20ac");
  });

  it("stops at a million characters and says so", () => {
    let seed = 7;
    const long = Array.from({ length: maxDocumentChars + 10 }, () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return String.fromCharCode(97 + (seed % 26));
    }).join("");
    const text = extractDocumentText(
      zip({ "content.xml": `<doc><p>${long}</p></doc>` }),
      "odt",
    );
    expect(text.endsWith(truncatedNote)).toBe(true);
    expect(text.length).toBe(maxDocumentChars + truncatedNote.length);
  });

  it("refuses encrypted archives and documents with no text", () => {
    expect(() =>
      extractDocumentText(
        zip({ "word/document.xml": "<w:document/>" }, 1),
        "docx",
      ),
    ).toThrow("Encrypted archive");
    expect(() =>
      extractDocumentText(
        zip({ "word/document.xml": "<w:document/>" }),
        "docx",
      ),
    ).toThrow("No text extracted");
    expect(() => extractDocumentText(bytes("plain"), "rtf")).toThrow();
  });

  it("notes a broken part and keeps the rest", () => {
    const text = extractDocumentText(
      zip({
        "ppt/presentation.xml": `<p:presentation xmlns:p="p" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId r:id="rId1"/><p:sldId r:id="rId2"/></p:sldIdLst></p:presentation>`,
        "ppt/_rels/presentation.xml.rels": `<Relationships><Relationship Id="rId1" Target="slides/slide1.xml"/><Relationship Id="rId2" Target="slides/slide2.xml"/></Relationships>`,
        "ppt/slides/slide1.xml": "<p:sld><a:t>Kept</a:t></p:sld>",
        "ppt/slides/slide2.xml": "<p:sld><a:t>Broken</p:sld>",
      }),
      "pptx",
    );
    expect(text).toContain("Kept");
    expect(text).toContain(
      "[Skipped document part: ppt/slides/slide2.xml (missing or invalid XML).]",
    );
  });

  it("only unpacks the XML parts of an archive", () => {
    expect([...unzipText(docx).keys()]).toEqual([
      "[Content_Types].xml",
      "word/document.xml",
    ]);
  });

  it("gives up once its time is up", () => {
    expect(() => extractDocumentText(docx, "docx", deadlineCheck(0))).toThrow(
      DocumentTimeout,
    );
  });
});

describe("document text sidecars", () => {
  const root = mkdtempSync(join(tmpdir(), "pogon-document-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const ensure = (path: string) =>
    Effect.runPromise(
      ensureDocumentText(path).pipe(Effect.provide(BunFileSystem.layer)),
    );

  it("writes the text next to the document once", async () => {
    const path = join(root, "ab12cd-notes.docx");
    writeFileSync(path, docx);
    expect(await ensure(path)).toBe(`${path}.txt`);
    expect(readFileSync(`${path}.txt`, "utf8")).toContain("Shipping & returns");
    writeFileSync(`${path}.txt`, "kept");
    expect(await ensure(path)).toBe(`${path}.txt`);
    expect(readFileSync(`${path}.txt`, "utf8")).toBe("kept");
  });

  it("skips files it can't read or that aren't documents", async () => {
    const broken = join(root, "broken.xlsx");
    writeFileSync(broken, "not a zip");
    expect(await ensure(broken)).toBeUndefined();
    expect(existsSync(`${broken}.txt`)).toBe(false);
    const image = join(root, "shot.png");
    writeFileSync(image, "png");
    expect(await ensure(image)).toBeUndefined();
    expect(await ensure(join(root, "missing.docx"))).toBeUndefined();
  });
});
