import { Schema } from "effect";

export const repoSkillPath =
  /^\.(?:claude|agents)\/skills\/([^/]+)\/SKILL\.md$/;
export const repoCommandPath =
  /^\.(?:claude|agents)\/commands\/([a-z0-9][\w:-]*)\.md$/i;
export const maxDescribed = 24;

export function skillDescription(markdown: string) {
  const frontmatter = /^---\n([\s\S]*?)\n---/.exec(markdown)?.[1] ?? "";
  const line = /^description:\s*(.+)$/m.exec(frontmatter)?.[1] ?? "";
  return line
    .replace(/^["']|["']$/g, "")
    .trim()
    .slice(0, 200);
}

export function describedPaths(files: ReadonlyArray<string>, pattern: RegExp) {
  return files
    .flatMap((path) => {
      const name = pattern.exec(path)?.[1];
      return name ? [{ name, path }] : [];
    })
    .filter(
      (entry, index, list) =>
        list.findIndex((other) => other.name === entry.name) === index,
    )
    .slice(0, maxDescribed);
}

export const maxListedFiles = 25_000;
export const maxListedChars = 900_000;

export function cappedFiles(paths: ReadonlyArray<string>) {
  const files: string[] = [];
  let size = 0;
  for (const path of paths) {
    if (!path) continue;
    if (files.length >= maxListedFiles || size + path.length > maxListedChars) {
      return { files, truncated: true };
    }
    files.push(path);
    size += path.length + 1;
  }
  return { files, truncated: false };
}

export const RepoEntry = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
});
export type RepoEntry = typeof RepoEntry.Type;

export const ListFiles = Schema.TaggedStruct("ListFiles", {
  requestId: Schema.String,
  repo: Schema.String,
});
export type ListFiles = typeof ListFiles.Type;

export const FilesListed = Schema.TaggedStruct("FilesListed", {
  requestId: Schema.String,
  files: Schema.Array(Schema.String),
  skills: Schema.Array(RepoEntry),
  commands: Schema.Array(RepoEntry),
  truncated: Schema.Boolean,
  error: Schema.optional(Schema.String),
});
export type FilesListed = typeof FilesListed.Type;

export const maxFileBytes = 512 * 1024;

export function readablePath(path: string) {
  return (
    path.length > 0 &&
    path.length <= 1024 &&
    !path.startsWith("/") &&
    !path.includes("\0") &&
    path
      .split("/")
      .every(
        (part) =>
          part !== "" && part !== "." && part !== ".." && part !== ".git",
      )
  );
}

export function looksBinary(bytes: Uint8Array) {
  const head = bytes.subarray(0, 8000);
  return head.includes(0);
}

export const FileProblem = Schema.Literals(["missing", "binary", "failed"]);
export type FileProblem = typeof FileProblem.Type;

export const ReadFile = Schema.TaggedStruct("ReadFile", {
  requestId: Schema.String,
  repo: Schema.String,
  path: Schema.String,
  ref: Schema.optional(Schema.String),
});
export type ReadFile = typeof ReadFile.Type;

export const FileRead = Schema.TaggedStruct("FileRead", {
  requestId: Schema.String,
  content: Schema.optional(Schema.String),
  truncated: Schema.optional(Schema.Boolean),
  problem: Schema.optional(FileProblem),
  error: Schema.optional(Schema.String),
});
export type FileRead = typeof FileRead.Type;
