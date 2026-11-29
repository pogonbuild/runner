import { Schema } from "effect";

export const localProjectsFeature = "local-projects";

const localOwner = /^local\.([0-9a-z]{6,12})$/;

export function runnerTag(runnerId: string) {
  return runnerId
    .toLowerCase()
    .replace(/[^0-9a-z]/g, "")
    .slice(0, 8);
}

export function folderSlug(name: string) {
  const slug = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^\w.-]+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "")
    .slice(0, 80);
  return slug && slug !== "." && slug !== ".." ? slug : "folder";
}

export function localRepoKey(runnerId: string, slug: string) {
  return `local.${runnerTag(runnerId)}/${folderSlug(slug)}`;
}

export function isLocalRepo(repo: string) {
  const owner = repo.split("/")[0] ?? "";
  return localOwner.test(owner.toLowerCase());
}

export function localRepoRunner(repo: string) {
  const owner = repo.split("/")[0] ?? "";
  return localOwner.exec(owner.toLowerCase())?.[1] ?? null;
}

export function repoLabel(repo: string) {
  return repo.slice(repo.indexOf("/") + 1);
}

export function displayRepo(repo: string) {
  return isLocalRepo(repo) ? repoLabel(repo) : repo;
}

const remotePattern =
  /^(?:(?:[a-z][a-z0-9+.-]*):\/\/)?(?:[^@/\s]+@)?([^/:\s]+)(?::\d+)?[:/](.+?)(?:\.git)?\/?$/i;

export function remotePlace(url: string) {
  const match = remotePattern.exec(url.trim());
  const host = match?.[1]?.toLowerCase();
  const path = match?.[2]
    ?.split("/")
    .filter((part) => part && part !== "." && part !== "..");
  if (!host || !path || path.length === 0) return null;
  const name = path.at(-1) ?? "";
  const owner = path.length > 1 ? path.at(-2) : undefined;
  return {
    host,
    path: path.join("/"),
    name,
    label: owner ? `${owner}/${name}` : name,
  };
}

export const LocalFolder = Schema.Struct({
  repo: Schema.String,
  name: Schema.String,
  path: Schema.String,
  git: Schema.Boolean,
  remote: Schema.optional(Schema.String),
  github: Schema.optional(Schema.String),
  branch: Schema.optional(Schema.String),
  icon: Schema.optional(Schema.String),
});
export type LocalFolder = typeof LocalFolder.Type;

export const maxFolderPath = 1024;

export const LinkFolder = Schema.TaggedStruct("LinkFolder", {
  requestId: Schema.String,
  path: Schema.String.check(Schema.isMaxLength(maxFolderPath)),
  local: Schema.optional(Schema.Boolean),
});
export type LinkFolder = typeof LinkFolder.Type;

export const FolderLinked = Schema.TaggedStruct("FolderLinked", {
  requestId: Schema.String,
  folder: Schema.optional(LocalFolder),
  error: Schema.optional(Schema.String),
});
export type FolderLinked = typeof FolderLinked.Type;

export const RecentFolder = Schema.Struct({
  path: Schema.String,
  name: Schema.String,
  git: Schema.Boolean,
});
export type RecentFolder = typeof RecentFolder.Type;

export const ListFolders = Schema.TaggedStruct("ListFolders", {
  requestId: Schema.String,
  path: Schema.optional(Schema.String.check(Schema.isMaxLength(maxFolderPath))),
});
export type ListFolders = typeof ListFolders.Type;

export const maxListedFolders = 200;

export const FoldersListed = Schema.TaggedStruct("FoldersListed", {
  requestId: Schema.String,
  home: Schema.optional(Schema.String),
  path: Schema.optional(Schema.String),
  folders: Schema.Array(RecentFolder),
  error: Schema.optional(Schema.String),
});
export type FoldersListed = typeof FoldersListed.Type;

export const ListBranches = Schema.TaggedStruct("ListBranches", {
  requestId: Schema.String,
  repo: Schema.String,
});
export type ListBranches = typeof ListBranches.Type;

export const BranchesListed = Schema.TaggedStruct("BranchesListed", {
  requestId: Schema.String,
  current: Schema.optional(Schema.String),
  branches: Schema.Array(Schema.String),
  error: Schema.optional(Schema.String),
});
export type BranchesListed = typeof BranchesListed.Type;

export const InitGit = Schema.TaggedStruct("InitGit", {
  requestId: Schema.String,
  repo: Schema.String,
});
export type InitGit = typeof InitGit.Type;

export const GitInitialized = Schema.TaggedStruct("GitInitialized", {
  requestId: Schema.String,
  folder: Schema.optional(LocalFolder),
  error: Schema.optional(Schema.String),
});
export type GitInitialized = typeof GitInitialized.Type;
