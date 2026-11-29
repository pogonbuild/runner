import { describe, expect, it } from "vite-plus/test";
import {
  attachmentFamily,
  attachmentKind,
  attachmentLabel,
  attachmentLimit,
  formatBytes,
  isAgentImage,
  maxFileAttachmentBytes,
  maxImageAttachmentBytes,
} from "./attachments";

describe("attachment kinds", () => {
  it("reads the kind from the name when the type is generic", () => {
    expect(attachmentKind("PayPal-FX-changes.pdf")).toBe("pdf");
    expect(attachmentKind("report.docx", "application/octet-stream")).toBe(
      "docx",
    );
    expect(attachmentKind("data.xlsx")).toBe("xlsx");
    expect(attachmentKind("deck.pptx")).toBe("pptx");
    expect(attachmentKind("book.epub")).toBe("epub");
    expect(attachmentKind("analysis.ipynb", "application/json")).toBe("ipynb");
    expect(attachmentKind("notes.md")).toBe("markdown");
    expect(attachmentKind("flow.mmd")).toBe("mermaid");
    expect(attachmentKind("index.html")).toBe("html");
    expect(attachmentKind("main.ts", "video/mp2t")).toBe("text");
    expect(attachmentKind("Dockerfile")).toBe("text");
    expect(attachmentKind("app.sqlite")).toBe("sqlite");
    expect(attachmentKind("src.tgz")).toBe("archive");
    expect(attachmentKind("Inter.woff2")).toBe("font");
    expect(attachmentKind("clip.mov")).toBe("video");
    expect(attachmentKind("voice.m4a")).toBe("audio");
    expect(attachmentKind("photo.HEIC")).toBe("image");
    expect(attachmentKind("blob.bin")).toBe("unsupported");
  });

  it("trusts a specific type over the name", () => {
    expect(attachmentKind("file", "application/pdf")).toBe("pdf");
    expect(attachmentKind("x.txt", "image/png")).toBe("image");
    expect(attachmentKind("data", "application/json")).toBe("text");
  });

  it("groups kinds for icons and labels them", () => {
    expect(attachmentFamily("a.pdf")).toBe("pdf");
    expect(attachmentFamily("a.rtf")).toBe("word");
    expect(attachmentFamily("a.csv")).toBe("sheet");
    expect(attachmentFamily("a.doc")).toBe("word");
    expect(attachmentFamily("a.ts")).toBe("code");
    expect(attachmentFamily("a.bin")).toBe("file");
    expect(attachmentLabel("a.pdf")).toBe("PDF");
    expect(attachmentLabel("a.csv")).toBe("CSV");
    expect(attachmentLabel("pasted-text-2.txt")).toBe("Pasted text");
    expect(attachmentLabel("a.bin")).toBe("BIN file");
    expect(attachmentLabel("README")).toBe("File");
  });

  it("knows which images agents read natively", () => {
    expect(isAgentImage("a.PNG")).toBe(true);
    expect(isAgentImage("a.jpeg")).toBe(true);
    expect(isAgentImage("a.avif")).toBe(false);
    expect(isAgentImage("a.svg")).toBe(false);
    expect(isAgentImage("x", "image/webp")).toBe(true);
  });

  it("formats sizes and limits", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("2 KB");
    expect(formatBytes(1.25 * 1024 * 1024)).toBe("1.3 MB");
    expect(formatBytes(23 * 1024 * 1024)).toBe("23 MB");
    expect(attachmentLimit("a.png")).toBe(maxImageAttachmentBytes);
    expect(attachmentLimit("a.svg")).toBe(maxFileAttachmentBytes);
    expect(attachmentLimit("a.pdf")).toBe(maxFileAttachmentBytes);
  });
});
