export const maxImageAttachmentBytes = 10 * 1024 * 1024;
export const maxFileAttachmentBytes = 50 * 1024 * 1024;
export const maxAttachmentsPerMessage = 100;
export const pastedTextFoldBytes = 32 * 1024;
export const pastedTextName = "pasted-text.txt";
export const textPreviewMaxBytes = 1024 * 1024;

export type AttachmentKind =
  | "image"
  | "video"
  | "audio"
  | "pdf"
  | "html"
  | "markdown"
  | "mermaid"
  | "font"
  | "archive"
  | "sqlite"
  | "docx"
  | "xlsx"
  | "pptx"
  | "odt"
  | "ods"
  | "odp"
  | "rtf"
  | "epub"
  | "ipynb"
  | "text"
  | "unsupported";

export type AttachmentFamily =
  | "pdf"
  | "word"
  | "sheet"
  | "slides"
  | "epub"
  | "notebook"
  | "image"
  | "video"
  | "audio"
  | "archive"
  | "database"
  | "font"
  | "code"
  | "file";

const genericMimes = new Set([
  "",
  "application/octet-stream",
  "binary/octet-stream",
  "application/unknown",
  "video/mp2t",
  "video/vnd.dlna.mpeg-tts",
  "text/plain",
]);

const officeMimes: Record<string, AttachmentKind> = {
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    "docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation":
    "pptx",
  "application/vnd.oasis.opendocument.text": "odt",
  "application/vnd.oasis.opendocument.spreadsheet": "ods",
  "application/vnd.oasis.opendocument.presentation": "odp",
  "application/rtf": "rtf",
  "text/rtf": "rtf",
  "application/epub+zip": "epub",
  "application/x-ipynb+json": "ipynb",
};

const officeExtensions = new Set([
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

const archiveMimes = new Set([
  "application/zip",
  "application/x-zip-compressed",
  "application/java-archive",
  "application/x-java-archive",
  "application/x-tar",
  "application/gzip",
  "application/x-gzip",
  "application/x-compressed-tar",
]);

const sqliteMimes = new Set([
  "application/vnd.sqlite3",
  "application/x-sqlite3",
  "application/x-sqlite",
]);

const imageExtensions = new Set([
  "avif",
  "bmp",
  "gif",
  "ico",
  "heic",
  "heif",
  "jpeg",
  "jpg",
  "png",
  "svg",
  "tif",
  "tiff",
  "webp",
]);

const videoExtensions = new Set([
  "mp4",
  "m4v",
  "mov",
  "webm",
  "mkv",
  "avi",
  "ogv",
]);

const audioExtensions = new Set([
  "mp3",
  "wav",
  "ogg",
  "oga",
  "flac",
  "aac",
  "m4a",
  "opus",
  "aiff",
  "weba",
]);

const textExtensions = new Set(
  "txt log json jsonc jsonl ndjson yaml yml toml ini conf config env csv tsv xml css scss sass less js jsx mjs cjs ts tsx mts cts py pyi rb go rs swift kt kts java c h cc cpp hpp cs php sh bash zsh fish sql graphql gql vue svelte r lua ex exs erl hs clj dart diff patch lock properties gradle".split(
    " ",
  ),
);

const textNames =
  /^(dockerfile|makefile|gemfile|rakefile|license|readme|\.gitignore|\.gitattributes|\.editorconfig|\.env)(\.|$)/i;

function baseName(name: string) {
  return name.slice(name.lastIndexOf("/") + 1);
}

export function attachmentExtension(name: string) {
  const base = baseName(name).toLowerCase();
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1) : "";
}

function cleanMime(mime?: string) {
  return mime?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
}

export function attachmentKind(name: string, mime?: string): AttachmentKind {
  const type = cleanMime(mime);
  const extension = attachmentExtension(name);
  const generic = genericMimes.has(type);
  const office = officeMimes[type];
  if (office) return office;
  if (
    (generic || (extension === "ipynb" && type === "application/json")) &&
    officeExtensions.has(extension)
  )
    return extension as AttachmentKind;
  if (sqliteMimes.has(type)) return "sqlite";
  if (archiveMimes.has(type)) return "archive";
  if (type === "application/pdf") return "pdf";
  if (type === "text/html") return "html";
  if (type === "text/markdown" || type === "text/x-markdown") return "markdown";
  if (type === "text/vnd.mermaid") return "mermaid";
  if (type.startsWith("font/")) return "font";
  if (type.startsWith("image/")) return "image";
  if (type.startsWith("video/") && !generic) return "video";
  if (type.startsWith("audio/")) return "audio";
  if (generic) {
    if (["sqlite", "sqlite3", "db"].includes(extension)) return "sqlite";
    if (["zip", "jar", "tar", "gz", "tgz"].includes(extension))
      return "archive";
    if (extension === "pdf") return "pdf";
    if (extension === "html" || extension === "htm") return "html";
    if (["md", "markdown", "mdown", "mkd", "mdx"].includes(extension))
      return "markdown";
    if (extension === "mmd" || extension === "mermaid") return "mermaid";
    if (["ttf", "otf", "woff", "woff2"].includes(extension)) return "font";
    if (imageExtensions.has(extension)) return "image";
    if (videoExtensions.has(extension)) return "video";
    if (audioExtensions.has(extension)) return "audio";
    if (textExtensions.has(extension) || textNames.test(baseName(name)))
      return "text";
  }
  if (
    type.startsWith("text/") ||
    /^application\/(json|.*\+json|xml|.*\+xml|javascript|x-javascript|yaml|x-yaml|toml|sql)$/.test(
      type,
    )
  )
    return "text";
  return "unsupported";
}

export function attachmentFamily(
  name: string,
  mime?: string,
): AttachmentFamily {
  const extension = attachmentExtension(name);
  switch (attachmentKind(name, mime)) {
    case "pdf":
      return "pdf";
    case "docx":
    case "odt":
    case "rtf":
      return "word";
    case "xlsx":
    case "ods":
      return "sheet";
    case "pptx":
    case "odp":
      return "slides";
    case "epub":
      return "epub";
    case "ipynb":
      return "notebook";
    case "image":
      return "image";
    case "video":
      return "video";
    case "audio":
      return "audio";
    case "archive":
      return "archive";
    case "sqlite":
      return "database";
    case "font":
      return "font";
    case "text":
      return extension === "csv" || extension === "tsv" ? "sheet" : "code";
    case "html":
    case "markdown":
    case "mermaid":
      return "code";
    default:
      return extension === "doc"
        ? "word"
        : extension === "xls"
          ? "sheet"
          : extension === "ppt"
            ? "slides"
            : "file";
  }
}

const kindLabels: Record<AttachmentKind, string | null> = {
  image: "Image",
  video: "Video",
  audio: "Audio",
  pdf: "PDF",
  html: "Web page",
  markdown: "Markdown",
  mermaid: "Diagram",
  font: "Font",
  archive: "Archive",
  sqlite: "Database",
  docx: "Word document",
  xlsx: "Spreadsheet",
  pptx: "Presentation",
  odt: "Document",
  ods: "Spreadsheet",
  odp: "Presentation",
  rtf: "Rich text",
  epub: "EPUB",
  ipynb: "Notebook",
  text: null,
  unsupported: null,
};

export function attachmentLabel(name: string, mime?: string) {
  const kind = attachmentKind(name, mime);
  const extension = attachmentExtension(name);
  if (
    baseName(name) === pastedTextName ||
    /^pasted-text-\d+\.txt$/.test(baseName(name))
  )
    return "Pasted text";
  if (kind === "text" && (extension === "csv" || extension === "tsv"))
    return extension.toUpperCase();
  if (kind === "text" && extension === "txt") return "Text";
  return (
    kindLabels[kind] ?? (extension ? `${extension.toUpperCase()} file` : "File")
  );
}

export function isAgentImage(name: string, mime?: string) {
  const type = cleanMime(mime);
  if (/^image\/(png|jpeg|gif|webp)$/.test(type)) return true;
  if (type && !genericMimes.has(type)) return false;
  return /^(png|jpe?g|gif|webp)$/.test(attachmentExtension(name));
}

export function isPastedTextName(name: string) {
  return /^pasted-text(-\d+)?\.txt$/.test(baseName(name));
}

export function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  const mb = bytes / (1024 * 1024);
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

export function attachmentLimit(name: string, mime?: string) {
  return attachmentKind(name, mime) === "image" &&
    attachmentExtension(name) !== "svg"
    ? maxImageAttachmentBytes
    : maxFileAttachmentBytes;
}
