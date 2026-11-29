import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import * as BunPath from "@effect/platform-bun/BunPath";
import type { RunTask } from "@pogon/protocol";
import { Effect, type FileSystem, Layer, type Path } from "effect";
import { afterAll, afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  attachedFiles,
  attachmentsIn,
  budgetFile,
  imageInfo,
  inlineFiles,
  inlineImage,
  loadBudget,
  localAttachments,
  localText,
  pdfPages,
  saveBudget,
  withLocalAttachments,
} from "./attachments";

const services = Layer.mergeAll(BunFileSystem.layer, BunPath.layer);
const run = <A, E>(
  effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
) => Effect.runPromise(effect.pipe(Effect.provide(services)));

function png(width: number, height: number) {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  bytes.set([8, 6, 0, 0, 0], 24);
  return bytes;
}

function jpeg(width: number, height: number) {
  const bytes = new Uint8Array(40);
  bytes.set([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  bytes.set([0x4a, 0x46, 0x49, 0x46, 0x00], 6);
  const view = new DataView(bytes.buffer);
  bytes.set([0xff, 0xc0, 0x00, 0x11, 0x08], 20);
  view.setUint16(25, height);
  view.setUint16(27, width);
  return bytes;
}

function gif(width: number, height: number) {
  const bytes = new Uint8Array(20);
  bytes.set(new TextEncoder().encode("GIF89a"));
  const view = new DataView(bytes.buffer);
  view.setUint16(6, width, true);
  view.setUint16(8, height, true);
  return bytes;
}

function webp(width: number, height: number) {
  const bytes = new Uint8Array(30);
  const text = new TextEncoder();
  bytes.set(text.encode("RIFF"));
  bytes.set(text.encode("WEBPVP8X"), 8);
  bytes.set([10, 0, 0, 0], 16);
  const w = width - 1;
  const h = height - 1;
  bytes.set([w & 0xff, (w >> 8) & 0xff, (w >> 16) & 0xff], 24);
  bytes.set([h & 0xff, (h >> 8) & 0xff, (h >> 16) & 0xff], 27);
  return bytes;
}

function pdf(pages: number, extra = "") {
  const kids = Array.from({ length: pages }, (_, index) => `${index + 3} 0 R`);
  const objects = [
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
    `2 0 obj << /Type /Pages /Kids [${kids.join(" ")}] /Count ${pages} ${extra}>> endobj`,
    ...kids.map(
      (_, index) =>
        `${index + 3} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${index + 40} 0 R >> endobj\n${index + 40} 0 obj << /Length 8 >> stream\nBT ET q\nendstream endobj`,
    ),
  ];
  return new TextEncoder().encode(
    `%PDF-1.4\n${objects.join("\n")}\ntrailer << /Root 1 0 R >>\n%%EOF\n`,
  );
}

const rtf = "{\\rtf1\\ansi Totals are off by a cent.\\par}";

const message =
  "Match this screen\n\nAttached files:\n- pogon://attachments/3f2a9c1e-77aa/ab12cd-screen.png\n- pogon://attachments/t1/x9y8z7-notes.txt";

describe("attachment references", () => {
  it("finds every attachment the message references", () => {
    expect(attachmentsIn(message)).toEqual([
      { key: "3f2a9c1e-77aa", name: "ab12cd-screen.png" },
      { key: "t1", name: "x9y8z7-notes.txt" },
    ]);
  });

  it("points the message at the downloaded copies", () => {
    expect(
      withLocalAttachments(message, "/Users/dev/Pogon/tasks/t1/attachments"),
    ).toBe(
      "Match this screen\n\nAttached files:\n- /Users/dev/Pogon/tasks/t1/attachments/ab12cd-screen.png\n- /Users/dev/Pogon/tasks/t1/attachments/x9y8z7-notes.txt",
    );
  });

  it("leaves messages without attachments alone", () => {
    expect(attachmentsIn("Fix the build")).toEqual([]);
    expect(withLocalAttachments("Fix the build", "/tmp")).toBe("Fix the build");
  });

  it("names a file it couldn't download instead of pointing at nothing", () => {
    expect(
      withLocalAttachments(message, "/T/attachments", {
        failed: new Set(["ab12cd-screen.png"]),
      }),
    ).toBe(
      "Match this screen\n\nAttached files:\n- ab12cd-screen.png (could not be downloaded)\n- /T/attachments/x9y8z7-notes.txt",
    );
  });

  it("says where a document's text was extracted to", () => {
    const text =
      "See the spec\n\nAttached files:\n- /work/.pogon/tasks/t1/attachments/ab12cd-spec.docx\n- /work/.pogon/tasks/t1/attachments/x9y8z7-shot.png";
    const extracted = new Map([
      [
        "/work/.pogon/tasks/t1/attachments/ab12cd-spec.docx",
        "/work/.pogon/tasks/t1/attachments/ab12cd-spec.docx.txt",
      ],
    ]);
    const once = withLocalAttachments(
      text,
      "/work/.pogon/tasks/t1/attachments",
      {
        extracted,
      },
    );
    expect(once).toBe(
      "See the spec\n\nAttached files:\n- /work/.pogon/tasks/t1/attachments/ab12cd-spec.docx (text extracted to: /work/.pogon/tasks/t1/attachments/ab12cd-spec.docx.txt)\n- /work/.pogon/tasks/t1/attachments/x9y8z7-shot.png",
    );
    expect(
      withLocalAttachments(once, "/work/.pogon/tasks/t1/attachments", {
        extracted,
      }),
    ).toBe(once);
  });

  it("lists the files attached in this message's folder, in order", () => {
    const text = [
      "Fix it, see /T/attachments/inline.png",
      "",
      "Attached files:",
      "- /T/attachments/ab-shot.png",
      "- /T/attachments/cd-spec.docx (text extracted to: /T/attachments/cd-spec.docx.txt)",
      "- gone.png (could not be downloaded)",
      "- /Users/dev/.ssh/id_ed25519.png",
      "- /T/attachments/nested/deep.png",
      "- /T/attachments/ab-shot.png",
      "",
      "- /T/attachments/after.png",
    ].join("\n");
    expect(attachedFiles(text, "/T/attachments")).toEqual([
      "/T/attachments/ab-shot.png",
      "/T/attachments/cd-spec.docx",
    ]);
    expect(attachedFiles("No files", "/T/attachments")).toEqual([]);
  });
});

describe("downloading attachments", () => {
  const root = mkdtempSync(join(tmpdir(), "pogon-attachments-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const source = { url: "https://pogon.test", token: "pgr_test" };

  it("downloads, extracts documents and marks what failed", async () => {
    const dir = join(root, "t1", "attachments");
    const requests: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      requests.push(
        `${url} ${new Headers(init?.headers).get("authorization")}`,
      );
      if (url.endsWith("ab12cd-shot.png")) return new Response(png(10, 10));
      if (url.endsWith("cd34ef-notes.rtf")) return new Response(rtf);
      return new Response("gone", { status: 404 });
    });
    const text = [
      "Fix it",
      "",
      "Attached files:",
      "- pogon://attachments/k1/ab12cd-shot.png",
      "- pogon://attachments/k1/cd34ef-notes.rtf",
      "- pogon://attachments/k1/ef56gh-gone.png",
    ].join("\n");
    const local = await run(localText(source, dir, text));
    expect(local).toBe(
      [
        "Fix it",
        "",
        "Attached files:",
        `- ${dir}/ab12cd-shot.png`,
        `- ${dir}/cd34ef-notes.rtf (text extracted to: ${dir}/cd34ef-notes.rtf.txt)`,
        "- ef56gh-gone.png (could not be downloaded)",
      ].join("\n"),
    );
    expect(requests).toEqual([
      "https://pogon.test/api/runner/attachments/k1/ab12cd-shot.png Bearer pgr_test",
      "https://pogon.test/api/runner/attachments/k1/cd34ef-notes.rtf Bearer pgr_test",
      "https://pogon.test/api/runner/attachments/k1/ef56gh-gone.png Bearer pgr_test",
    ]);
    expect(readFileSync(`${dir}/cd34ef-notes.rtf.txt`, "utf8")).toBe(
      "Totals are off by a cent.",
    );
    expect(existsSync(`${dir}/ef56gh-gone.png`)).toBe(false);
    expect(existsSync(`${dir}/ef56gh-gone.png.part`)).toBe(false);
    requests.length = 0;
    expect(await run(localText(source, dir, text))).toBe(local);
    expect(requests).toEqual([
      "https://pogon.test/api/runner/attachments/k1/ef56gh-gone.png Bearer pgr_test",
    ]);
  });

  it("extracts documents a cloud machine already has and rewrites the brief and follow-up", async () => {
    const dir = join(root, "t2", "attachments");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "ab12cd-notes.rtf"), rtf);
    const task: RunTask = {
      _tag: "RunTask",
      taskId: "t2",
      identifier: "NW-2",
      title: "Fix the export",
      brief: `Fix the export\n\nAttached files:\n- ${dir}/ab12cd-notes.rtf`,
      followUp: "Also check the totals",
      repos: [],
    };
    const local = await run(localAttachments(source, dir, task));
    expect(local.brief).toBe(
      `Fix the export\n\nAttached files:\n- ${dir}/ab12cd-notes.rtf (text extracted to: ${dir}/ab12cd-notes.rtf.txt)`,
    );
    expect(local.followUp).toBe("Also check the totals");
    const plain = { ...task, brief: "Fix it", followUp: "Again" };
    expect(await run(localAttachments(source, dir, plain))).toBe(plain);
  });

  it("reads only the images and PDFs small enough to send", async () => {
    const dir = join(root, "t3", "attachments");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "a-shot.png"), png(10, 10));
    writeFileSync(join(dir, "b-spec.pdf"), pdf(1));
    writeFileSync(join(dir, "c-notes.txt"), "notes");
    writeFileSync(join(dir, "d-huge.png"), new Uint8Array(3_750_001));
    const files = await run(
      inlineFiles([
        join(dir, "a-shot.png"),
        join(dir, "b-spec.pdf"),
        join(dir, "c-notes.txt"),
        join(dir, "d-huge.png"),
        join(dir, "e-missing.png"),
      ]),
    );
    expect(files.map((file) => [file.path, file.kind])).toEqual([
      [join(dir, "a-shot.png"), "image"],
      [join(dir, "b-spec.pdf"), "pdf"],
    ]);
  });

  it("keeps each Claude session's budget across restarts", async () => {
    const file = budgetFile(join(root, "t4", "attachments"));
    expect(file).toBe(join(root, "t4", ".pogon-attachment-budget.json"));
    mkdirSync(join(root, "t4"), { recursive: true });
    expect(await run(loadBudget(file, "s1"))).toEqual({
      pages: 0,
      bytes: 0,
      images: 0,
    });
    await run(saveBudget(file, "s1", { pages: 3, bytes: 4096, images: 1 }));
    await run(saveBudget(file, "s2", { pages: 1, bytes: 10, images: 0 }));
    expect(await run(loadBudget(file, "s1"))).toEqual({
      pages: 3,
      bytes: 4096,
      images: 1,
    });
    expect(await run(loadBudget(file, undefined))).toEqual({
      pages: 0,
      bytes: 0,
      images: 0,
    });
    for (let index = 0; index < 25; index++) {
      await run(
        saveBudget(file, `x${index}`, { pages: 0, bytes: 1, images: 0 }),
      );
    }
    expect(Object.keys(JSON.parse(readFileSync(file, "utf8")))).toHaveLength(
      20,
    );
    writeFileSync(file, "{broken");
    expect(await run(loadBudget(file, "s1"))).toEqual({
      pages: 0,
      bytes: 0,
      images: 0,
    });
  });
});

describe("inline attachments", () => {
  it("reads image types and sizes from their bytes", () => {
    expect(imageInfo(png(1280, 800))).toEqual({
      type: "image/png",
      width: 1280,
      height: 800,
    });
    expect(imageInfo(jpeg(640, 480))).toEqual({
      type: "image/jpeg",
      width: 640,
      height: 480,
    });
    expect(imageInfo(gif(32, 16))).toEqual({
      type: "image/gif",
      width: 32,
      height: 16,
    });
    expect(imageInfo(webp(3000, 20))).toEqual({
      type: "image/webp",
      width: 3000,
      height: 20,
    });
    expect(
      imageInfo(new TextEncoder().encode("not an image at all")),
    ).toBeNull();
  });

  it("keeps images Claude might refuse path-only", () => {
    expect(inlineImage(png(3000, 1964))).not.toBeNull();
    expect(inlineImage(png(3024, 1964))).toBeNull();
    expect(inlineImage(webp(20, 3001))).toBeNull();
    expect(inlineImage(png(0, 10))).toBeNull();
  });

  it("counts the pages of a plain PDF", () => {
    expect(pdfPages(pdf(2))).toBe(2);
    expect(pdfPages(pdf(1))).toBe(1);
  });

  it("gives up on PDFs whose page count it can't trust", () => {
    expect(pdfPages(pdf(2, "/Encrypt 9 0 R "))).toBeNull();
    const indirect = new TextDecoder()
      .decode(pdf(2))
      .replace("/Count 2", "/Count 7 0 R");
    expect(pdfPages(new TextEncoder().encode(indirect))).toBeNull();
    const wrong = new TextDecoder()
      .decode(pdf(2))
      .replace("/Count 2", "/Count 3");
    expect(pdfPages(new TextEncoder().encode(wrong))).toBeNull();
    const cut = new TextDecoder().decode(pdf(2)).replace("%%EOF", "");
    expect(pdfPages(new TextEncoder().encode(cut))).toBeNull();
    expect(pdfPages(new TextEncoder().encode("hello"))).toBeNull();
  });
});
