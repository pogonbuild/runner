import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { Effect, FileSystem, Option } from "effect";
import {
  claudeProjects,
  projectName,
  projectNameLimit,
} from "./claude-sessions";
import { gitValue } from "./git";

export const contextSlots = [
  "CLAUDE.md",
  ".claude/CLAUDE.md",
  "CLAUDE.local.md",
] as const;

export type ContextSlot = (typeof contextSlots)[number];

export type ContextLink = {
  readonly slot: ContextSlot;
  readonly target: string;
};

export type UserContext = {
  readonly memory?: string;
  readonly links: ReadonlyArray<ContextLink>;
  readonly dropped: ReadonlyArray<string>;
};

function contains(dir: string, path: string) {
  const rel = relative(dir, path);
  return (
    rel === "" ||
    (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
  );
}

export function parentFolders(
  checkout: string,
  taskFolder: string,
  home: string,
) {
  const folders: string[] = [];
  let dir = dirname(checkout);
  while (dir !== home && !contains(dir, taskFolder)) {
    folders.unshift(dir);
    if (dirname(dir) === dir) break;
    dir = dirname(dir);
  }
  return folders;
}

export function parentFiles(folders: ReadonlyArray<string>) {
  return folders.flatMap((dir) => contextSlots.map((slot) => join(dir, slot)));
}

function slotsFor(count: number): ReadonlyArray<ContextSlot> {
  if (count >= contextSlots.length) return contextSlots;
  return count === 2
    ? ["CLAUDE.md", "CLAUDE.local.md"]
    : contextSlots.slice(0, count);
}

export function contextLinks(files: ReadonlyArray<string>) {
  const kept = files.slice(-contextSlots.length);
  const links = slotsFor(kept.length).flatMap((slot, index) => {
    const target = kept[index];
    return target ? [{ slot, target }] : [];
  });
  return { links, dropped: files.slice(0, files.length - kept.length) };
}

export function memoryFolder(projects: string, root: string) {
  const name = projectName(root);
  return name.length > projectNameLimit
    ? undefined
    : join(projects, name, "memory");
}

export function droppedNote(dropped: ReadonlyArray<string>, home: string) {
  if (dropped.length === 0) return [];
  const shown = dropped.map((file) =>
    contains(home, file) ? join("~", relative(home, file)) : file,
  );
  return [
    `In a worktree Claude gets up to three of the CLAUDE.md files around your checkout, so it doesn't see ${shown.join(", ")}.`,
  ];
}

export const findUserContext = Effect.fnUntraced(function* (input: {
  readonly checkout: string;
  readonly tree: string;
  readonly home: string;
  readonly projects: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const real = (path: string) =>
    fs.realPath(path).pipe(Effect.orElseSucceed(() => path));
  const exists = (path: string) =>
    fs.exists(path).pipe(Effect.orElseSucceed(() => false));
  const checkout = yield* real(input.checkout);
  const folders = parentFolders(
    checkout,
    yield* real(dirname(input.tree)),
    yield* real(input.home),
  );
  const parents = yield* Effect.filter(parentFiles(folders), exists);
  const local = join(checkout, "CLAUDE.local.md");
  const own =
    (yield* exists(local)) &&
    !(yield* exists(join(input.tree, "CLAUDE.local.md")))
      ? [local]
      : [];
  const commonDir = (cwd: string) =>
    gitValue(
      ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      cwd,
    ).pipe(Effect.flatMap((dir) => (dir ? real(dir) : Effect.succeed(null))));
  const ours = yield* commonDir(input.tree);
  const theirs = yield* commonDir(checkout);
  const memory =
    ours && theirs && ours !== theirs && basename(theirs) === ".git"
      ? memoryFolder(input.projects, dirname(theirs))
      : undefined;
  const context: UserContext = {
    ...contextLinks([...parents, ...own]),
    ...(memory ? { memory } : {}),
  };
  return context;
});

export const linkUserContext = Effect.fnUntraced(function* (
  taskFolder: string,
  links: ReadonlyArray<ContextLink>,
) {
  const fs = yield* FileSystem.FileSystem;
  for (const slot of contextSlots) {
    const path = join(taskFolder, slot);
    const target = links.find((link) => link.slot === slot)?.target;
    const found = yield* fs.lstat(path).pipe(Effect.option);
    if (Option.isSome(found)) {
      if (found.value.type !== "SymbolicLink") continue;
      const current = yield* fs
        .readLink(path)
        .pipe(Effect.orElseSucceed(() => ""));
      if (current === target) continue;
      yield* fs.remove(path);
    }
    if (!target) continue;
    yield* fs.makeDirectory(dirname(path), { recursive: true });
    yield* fs.symlink(target, path);
  }
  const extra = join(taskFolder, ".claude");
  const left = yield* fs
    .readDirectory(extra)
    .pipe(Effect.orElseSucceed(() => ["?"]));
  if (left.length === 0) yield* fs.remove(extra, { recursive: true });
});

export const userContext = Effect.fnUntraced(function* (input: {
  readonly checkout: string | undefined;
  readonly tree: string;
  readonly home?: string;
  readonly projects?: string;
}) {
  const home = input.home ?? homedir();
  const found: UserContext = input.checkout
    ? yield* findUserContext({
        checkout: input.checkout,
        tree: input.tree,
        home,
        projects: input.projects ?? claudeProjects(),
      })
    : { links: [], dropped: [] };
  yield* linkUserContext(dirname(input.tree), found.links).pipe(Effect.ignore);
  return {
    ...(found.memory ? { memory: found.memory } : {}),
    notes: droppedNote(found.dropped, home),
  };
});
