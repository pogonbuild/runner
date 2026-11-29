import { dirname, join } from "node:path";
import { attachmentKind, isAgentImage, type RunTask } from "@pogon/protocol";
import { Effect, FileSystem, Option, Path, Schema } from "effect";
import { ensureDocumentText, isDocument } from "./document-text";

export type AttachmentSource = {
  readonly url: string;
  readonly token: string;
};

export const attachedHeading = "Attached files:";

const attachmentPattern = /pogon:\/\/attachments\/([\w-]+)\/([\w.-]+)/g;
const attachmentRef = /^pogon:\/\/attachments\/[\w-]+\/([\w.-]+)$/;
const itemLine =
  /^- (.+?)(?: \((?:text extracted to: .+|could not be downloaded)\))?\s*$/;

export function attachmentsIn(text: string) {
  return Array.from(text.matchAll(attachmentPattern), (match) => ({
    key: match[1] ?? "",
    name: match[2] ?? "",
  }));
}

function listItems(lines: ReadonlyArray<string>) {
  const items = new Set<number>();
  let listing = false;
  for (const [index, line] of lines.entries()) {
    if (line.trim() === attachedHeading) {
      listing = true;
      continue;
    }
    if (listing && line.startsWith("- ")) {
      items.add(index);
      continue;
    }
    listing = false;
  }
  return items;
}

function itemPath(line: string) {
  return itemLine.exec(line)?.[1]?.trim() ?? "";
}

function isAbsolute(path: string) {
  return path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path);
}

export function attachmentItems(text: string) {
  const lines = text.split("\n");
  return [...listItems(lines)].map((index) => itemPath(lines[index] ?? ""));
}

export type AttachmentNotes = {
  readonly failed?: ReadonlySet<string>;
  readonly extracted?: ReadonlyMap<string, string>;
};

export function withLocalAttachments(
  text: string,
  dir: string,
  notes: AttachmentNotes = {},
) {
  const failed = notes.failed ?? new Set<string>();
  const extracted = notes.extracted ?? new Map<string, string>();
  const listed = (path: string) => {
    const sidecar = extracted.get(path);
    return sidecar ? `- ${path} (text extracted to: ${sidecar})` : `- ${path}`;
  };
  const lines = text.split("\n");
  const items = listItems(lines);
  return lines
    .map((line, index) => {
      if (items.has(index)) {
        const path = itemPath(line);
        const name = attachmentRef.exec(path)?.[1];
        if (name) {
          return failed.has(name)
            ? `- ${name} (could not be downloaded)`
            : listed(`${dir}/${name}`);
        }
        return isAbsolute(path) ? listed(path) : line;
      }
      return line.replace(attachmentPattern, (_match, _key, name: string) =>
        failed.has(name) ? name : `${dir}/${name}`,
      );
    })
    .join("\n");
}

export function attachedFiles(text: string, dir: string) {
  const prefix = `${dir}/`;
  const found = new Set<string>();
  for (const path of attachmentItems(text)) {
    const name = path.slice(prefix.length);
    if (path.startsWith(prefix) && name && !/[\\/]/.test(name)) found.add(path);
  }
  return [...found];
}

const download = (source: AttachmentSource, key: string, name: string) =>
  Effect.tryPromise(async () => {
    const response = await fetch(
      `${source.url}/api/runner/attachments/${key}/${name}`,
      { headers: { authorization: `Bearer ${source.token}` } },
    );
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
  }).pipe(Effect.option);

export const localText = Effect.fnUntraced(function* (
  source: AttachmentSource | undefined,
  dir: string,
  text: string,
) {
  const wanted = attachmentsIn(text);
  if (wanted.length === 0 && !text.includes(attachedHeading)) return text;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const failed = new Set<string>();
  if (wanted.length > 0) {
    yield* fs.makeDirectory(dir, { recursive: true }).pipe(Effect.ignore);
  }
  const seen = new Set<string>();
  for (const { key, name } of wanted) {
    if (seen.has(name)) continue;
    seen.add(name);
    const target = path.join(dir, name);
    if (yield* fs.exists(target).pipe(Effect.orElseSucceed(() => false))) {
      continue;
    }
    const bytes = source
      ? yield* download(source, key, name)
      : Option.none<Uint8Array>();
    const partial = `${target}.part`;
    const saved = Option.isSome(bytes)
      ? yield* fs.writeFile(partial, bytes.value).pipe(
          Effect.andThen(fs.rename(partial, target)),
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        )
      : false;
    if (!saved) {
      failed.add(name);
      yield* fs.remove(partial, { force: true }).pipe(Effect.ignore);
    }
  }
  const local = withLocalAttachments(text, dir, { failed });
  const extracted = new Map<string, string>();
  for (const file of attachedFiles(local, dir)) {
    if (!isDocument(file)) continue;
    const sidecar = yield* ensureDocumentText(file);
    if (sidecar) extracted.set(file, sidecar);
  }
  return extracted.size > 0
    ? withLocalAttachments(local, dir, { extracted })
    : local;
});

export const localAttachments = Effect.fnUntraced(function* (
  source: AttachmentSource | undefined,
  dir: string,
  message: RunTask,
) {
  const brief = yield* localText(source, dir, message.brief);
  const followUp =
    message.followUp === undefined
      ? undefined
      : yield* localText(source, dir, message.followUp);
  if (brief === message.brief && followUp === message.followUp) return message;
  return {
    ...message,
    brief,
    ...(followUp !== undefined ? { followUp } : {}),
  };
});

export type AttachmentBudget = {
  readonly pages: number;
  readonly bytes: number;
  readonly images: number;
};

export const noBudgetUsed: AttachmentBudget = { pages: 0, bytes: 0, images: 0 };

export const budgetLimit: AttachmentBudget = {
  pages: 100,
  bytes: 28 * 1024 * 1024,
  images: 20,
};

export const maxInlinePdfBytes = 20 * 1024 * 1024;
export const maxInlineImageBytes = 3_750_000;
export const maxInlineImageEdge = 3000;

export function inlineBytes(size: number) {
  return 4 * Math.ceil(size / 3) + 128;
}

export function addBudget(a: AttachmentBudget, b: AttachmentBudget) {
  return {
    pages: a.pages + b.pages,
    bytes: a.bytes + b.bytes,
    images: a.images + b.images,
  };
}

export function lessBudget(a: AttachmentBudget, b: AttachmentBudget) {
  return {
    pages: Math.max(0, a.pages - b.pages),
    bytes: Math.max(0, a.bytes - b.bytes),
    images: Math.max(0, a.images - b.images),
  };
}

export function budgetUsed(budget: AttachmentBudget) {
  return budget.pages > 0 || budget.bytes > 0 || budget.images > 0;
}

export type ImageType = "image/png" | "image/jpeg" | "image/gif" | "image/webp";

export type ImageInfo = {
  readonly type: ImageType;
  readonly width: number;
  readonly height: number;
};

function ascii(bytes: Uint8Array, start: number, length: number) {
  return String.fromCharCode(...bytes.subarray(start, start + length));
}

function jpegSize(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1] ?? 0;
    if (marker === 0xff) {
      at++;
      continue;
    }
    if (
      marker === 0xd8 ||
      marker === 0x01 ||
      (marker >= 0xd0 && marker <= 0xd7)
    ) {
      at += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return null;
    const length = view.getUint16(at + 2);
    if (length < 2) return null;
    const frame =
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc;
    if (frame) {
      if (at + 9 > bytes.length) return null;
      return { height: view.getUint16(at + 5), width: view.getUint16(at + 7) };
    }
    at += 2 + length;
  }
  return null;
}

export function imageInfo(bytes: Uint8Array): ImageInfo | null {
  if (bytes.length < 16) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (
    bytes[0] === 0x89 &&
    ascii(bytes, 1, 3) === "PNG" &&
    ascii(bytes, 12, 4) === "IHDR" &&
    bytes.length >= 24
  ) {
    return {
      type: "image/png",
      width: view.getUint32(16),
      height: view.getUint32(20),
    };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    const size = jpegSize(bytes);
    return size ? { type: "image/jpeg", ...size } : null;
  }
  if (ascii(bytes, 0, 6) === "GIF87a" || ascii(bytes, 0, 6) === "GIF89a") {
    return {
      type: "image/gif",
      width: view.getUint16(6, true),
      height: view.getUint16(8, true),
    };
  }
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") {
    const chunk = ascii(bytes, 12, 4);
    if (chunk === "VP8 " && bytes.length >= 30) {
      return {
        type: "image/webp",
        width: view.getUint16(26, true) & 0x3fff,
        height: view.getUint16(28, true) & 0x3fff,
      };
    }
    if (chunk === "VP8L" && bytes.length >= 25 && bytes[20] === 0x2f) {
      const b0 = bytes[21] ?? 0;
      const b1 = bytes[22] ?? 0;
      const b2 = bytes[23] ?? 0;
      const b3 = bytes[24] ?? 0;
      return {
        type: "image/webp",
        width: 1 + (((b1 & 0x3f) << 8) | b0),
        height: 1 + (((b3 & 0xf) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)),
      };
    }
    if (chunk === "VP8X" && bytes.length >= 30) {
      const width =
        (bytes[24] ?? 0) | ((bytes[25] ?? 0) << 8) | ((bytes[26] ?? 0) << 16);
      const height =
        (bytes[27] ?? 0) | ((bytes[28] ?? 0) << 8) | ((bytes[29] ?? 0) << 16);
      return { type: "image/webp", width: width + 1, height: height + 1 };
    }
  }
  return null;
}

export function inlineImage(bytes: Uint8Array) {
  if (bytes.length > maxInlineImageBytes) return null;
  const info = imageInfo(bytes);
  if (!info || info.width < 1 || info.height < 1) return null;
  if (Math.max(info.width, info.height) > maxInlineImageEdge) return null;
  return info;
}

const pdfDelimiters = new Set(
  [..."()<>[]{}/%"].map((char) => char.charCodeAt(0)),
);

export function pdfPages(input: Uint8Array): number | null {
  const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (
    bytes.length > maxInlinePdfBytes ||
    bytes.subarray(0, 5).toString() !== "%PDF-"
  ) {
    return null;
  }
  if (!bytes.subarray(-1024).includes("%%EOF")) return null;
  let pages = 0;
  let count = 0;
  let catalog = false;
  let pageTree = false;
  let previous = "";
  const delimiter = (byte: number) => byte <= 32 || pdfDelimiters.has(byte);
  for (let at = 0; at < bytes.length;) {
    const byte = bytes[at] ?? 0;
    if (byte === 37) {
      while (at < bytes.length && bytes[at] !== 10 && bytes[at] !== 13) at++;
      continue;
    }
    if (byte <= 32) {
      at++;
      continue;
    }
    if (previous === "/Type" && byte !== 47) return null;
    if (previous === "/Kids") {
      if (byte !== 91) return null;
      previous = "";
    }
    if (byte === 40) {
      let depth = 1;
      for (at++; at < bytes.length && depth > 0; at++) {
        if (bytes[at] === 92) at++;
        else if (bytes[at] === 40) depth++;
        else if (bytes[at] === 41) depth--;
      }
      if (depth !== 0) return null;
      previous = "";
      continue;
    }
    if (byte === 60 && bytes[at + 1] !== 60) {
      at = bytes.indexOf(62, at + 1);
      if (at < 0) return null;
      at++;
      previous = "";
      continue;
    }
    if (byte === 60 && bytes[at + 1] === 60) {
      at += 2;
      previous = "";
      continue;
    }
    if (delimiter(byte) && byte !== 47) {
      at++;
      continue;
    }
    const start = at++;
    while (at < bytes.length && !delimiter(bytes[at] ?? 0)) at++;
    if (at - start > 64) return null;
    const token = bytes.toString("latin1", start, at);
    if (
      token.includes("#") ||
      ["/ObjStm", "/XRef", "/Encrypt", "/Prev"].includes(token)
    ) {
      return null;
    }
    if (token === "stream") {
      at = bytes.indexOf("endstream", at);
      if (at < 0) return null;
      at += 9;
      previous = "";
      continue;
    }
    if (previous === "/Type") {
      if (token === "/Page") pages++;
      if (token === "/Catalog") catalog = true;
      if (token === "/Pages") pageTree = true;
    }
    if (previous === "/Count") {
      if (!/^[1-9]\d{0,8}$/.test(token)) return null;
      let next = at;
      while (next < bytes.length) {
        if ((bytes[next] ?? 0) <= 32) next++;
        else if (bytes[next] === 37) {
          while (
            next < bytes.length &&
            bytes[next] !== 10 &&
            bytes[next] !== 13
          ) {
            next++;
          }
        } else break;
      }
      if (next < bytes.length && !delimiter(bytes[next] ?? 0)) return null;
      count = Math.max(count, Number(token));
    }
    previous = token;
  }
  return catalog && pageTree && pages > 0 && count === pages ? pages : null;
}

export type InlineFile = {
  readonly path: string;
  readonly kind: "image" | "pdf";
  readonly bytes: Uint8Array;
};

export function inlineKind(path: string) {
  if (isAgentImage(path)) return "image" as const;
  return attachmentKind(path) === "pdf" ? ("pdf" as const) : null;
}

export const inlineFiles = (
  paths: ReadonlyArray<string>,
): Effect.Effect<ReadonlyArray<InlineFile>, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const files: InlineFile[] = [];
    for (const path of paths) {
      const kind = inlineKind(path);
      if (!kind) continue;
      const info = yield* fs.stat(path).pipe(Effect.option);
      if (Option.isNone(info) || info.value.type !== "File") continue;
      const limit = kind === "image" ? maxInlineImageBytes : maxInlinePdfBytes;
      if (Number(info.value.size) > limit) continue;
      const bytes = yield* fs.readFile(path).pipe(Effect.option);
      if (Option.isSome(bytes)) files.push({ path, kind, bytes: bytes.value });
    }
    return files;
  });

export const budgetFileName = ".pogon-attachment-budget.json";
const keptSessions = 20;

export function budgetFile(attachmentDir: string) {
  return join(dirname(attachmentDir), budgetFileName);
}

const BudgetRecord = Schema.Struct({
  pages: Schema.Number,
  bytes: Schema.Number,
  images: Schema.Number,
});

const decodeBudgets = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, BudgetRecord)),
);

const readBudgets = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const raw = yield* fs
      .readFileString(file)
      .pipe(Effect.orElseSucceed(() => ""));
    return Option.getOrElse(
      decodeBudgets(raw),
      (): Readonly<Record<string, AttachmentBudget>> => ({}),
    );
  });

export const loadBudget = (
  file: string,
  session: string | undefined,
): Effect.Effect<AttachmentBudget, never, FileSystem.FileSystem> =>
  session
    ? readBudgets(file).pipe(
        Effect.map((budgets) => budgets[session] ?? noBudgetUsed),
      )
    : Effect.succeed(noBudgetUsed);

export const saveBudget = (
  file: string,
  session: string,
  budget: AttachmentBudget,
): Effect.Effect<void, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const budgets = yield* readBudgets(file);
    const { [session]: _previous, ...others } = budgets;
    const kept = Object.entries(others).slice(-(keptSessions - 1));
    const next = Object.fromEntries([
      ...kept,
      [
        session,
        { pages: budget.pages, bytes: budget.bytes, images: budget.images },
      ],
    ]);
    const partial = `${file}.${process.pid}.part`;
    yield* fs
      .writeFileString(partial, JSON.stringify(next))
      .pipe(
        Effect.andThen(fs.rename(partial, file)),
        Effect.ensuring(
          fs.remove(partial, { force: true }).pipe(Effect.ignore),
        ),
      );
  }).pipe(Effect.ignore);
