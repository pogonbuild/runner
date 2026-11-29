import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { Option } from "effect";
import type { RepoLink } from "./config";

export type WorkLayout = {
  readonly mode: "machine" | "local";
  readonly clones: string;
  readonly tasks: string;
  readonly folders?: Map<string, string>;
};

export const taskMarker = ".pogon-task";

export const machineLayout: WorkLayout = {
  mode: "machine",
  clones: "/work",
  tasks: "/work/.pogon/tasks",
};

export function localRoot(value: string | undefined, home = homedir()) {
  const trimmed = value?.trim();
  if (!trimmed) return join(home, "Pogon");
  return resolve(trimmed.replace(/^~(?=$|[/\\])/, home));
}

export function localLayout(root: string): WorkLayout {
  return {
    mode: "local",
    clones: join(root, "repos"),
    tasks: join(root, "tasks"),
    folders: new Map(),
  };
}

const segment = /^[\w.-]+$/;

export function safeSegment(value: string) {
  return segment.test(value) && value !== "." && value !== "..";
}

export function repoParts(repo: string) {
  const parts = repo.split("/");
  const [owner = "", name = ""] = parts;
  return parts.length === 2 && safeSegment(owner) && safeSegment(name)
    ? Option.some({ owner, name })
    : Option.none<{ owner: string; name: string }>();
}

export function clonePath(layout: WorkLayout, repo: string) {
  return Option.map(repoParts(repo), ({ owner, name }) =>
    join(layout.clones, owner, name),
  );
}

export function worktreeFolder(
  repos: ReadonlyArray<{ repo: string }>,
  repo: string,
) {
  const [owner = "", name = ""] = repo.split("/");
  return repos.filter((entry) => entry.repo.endsWith(`/${name}`)).length > 1
    ? `${owner}-${name}`
    : name;
}

export function taskFolder(layout: WorkLayout, taskId: string) {
  return join(layout.tasks, layout.folders?.get(taskId) ?? taskId);
}

export function folderTask(layout: WorkLayout, folder: string) {
  for (const [taskId, name] of layout.folders ?? []) {
    if (name === folder) return taskId;
  }
  return folder;
}

export function folderName(identifier: string) {
  const name = identifier
    .trim()
    .replace(/[^\w.-]+/g, "-")
    .replace(/^[.-]+|-+$/g, "");
  return safeSegment(name) ? name : null;
}

export function loadTaskFolders(layout: WorkLayout) {
  const { folders } = layout;
  if (!folders) return;
  let entries: string[];
  try {
    entries = readdirSync(layout.tasks);
  } catch {
    return;
  }
  for (const entry of entries) {
    try {
      const taskId = readFileSync(
        join(layout.tasks, entry, taskMarker),
        "utf8",
      ).trim();
      if (safeSegment(taskId) && taskId !== entry) folders.set(taskId, entry);
    } catch {}
  }
}

export function nameTaskFolder(
  layout: WorkLayout,
  taskId: string,
  identifier: string,
) {
  const { folders } = layout;
  if (!folders || folders.has(taskId) || !safeSegment(taskId)) return;
  if (existsSync(join(layout.tasks, taskId))) return;
  const base = folderName(identifier);
  if (!base) return;
  const used = new Set(folders.values());
  const taken = (name: string) =>
    used.has(name) || existsSync(join(layout.tasks, name));
  const name = taken(base) ? `${base}-${taskId.slice(0, 8)}` : base;
  if (taken(name)) return;
  try {
    mkdirSync(join(layout.tasks, name), { recursive: true });
    writeFileSync(join(layout.tasks, name, taskMarker), `${taskId}\n`);
    folders.set(taskId, name);
  } catch {}
}

export function taskTree(
  layout: WorkLayout,
  taskId: string,
  repos: ReadonlyArray<{ repo: string }>,
  repo: string,
) {
  if (!safeSegment(taskId) || Option.isNone(repoParts(repo))) {
    return Option.none<string>();
  }
  return Option.some(
    join(taskFolder(layout, taskId), worktreeFolder(repos, repo)),
  );
}

export function findCheckout(checkouts: ReadonlyArray<RepoLink>, repo: string) {
  const key = repo.toLowerCase();
  return Option.fromUndefinedOr(
    checkouts.find((entry) => entry.repo.toLowerCase() === key),
  ).pipe(Option.map((entry) => entry.path));
}
