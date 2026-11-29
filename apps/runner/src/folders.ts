import { open } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import {
  type BranchesListed,
  cappedFiles,
  describedPaths,
  type FileProblem,
  type FileRead,
  type FilesListed,
  folderSlug,
  type GitInitialized,
  type InitGit,
  isBranchName,
  type ListFiles,
  iconDataUrl,
  iconLimit,
  isLocalRepo,
  type LinkFolder,
  type ListBranches,
  type ListFolders,
  type LocalFolder,
  localRepoKey,
  looksBinary,
  maxFileBytes,
  maxListedFolders,
  pickIconPath,
  readablePath,
  type ReadFile,
  type RecentFolder,
  remotePlace,
  repoCommandPath,
  repoSkillPath,
  skillDescription,
  type RunnerMessage,
} from "@pogon/protocol";
import {
  Effect,
  FileSystem,
  Option,
  Path,
  Predicate,
  Queue,
  Semaphore,
} from "effect";
import type { ChildProcessSpawner } from "effect/process";
import type { RepoLink } from "./config";
import { projectFolders, protectedFolders } from "./discover";
import { gitOk, gitValue, run, runBytes } from "./git";
import { parseGitHubRemote } from "./machine";

type Services =
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | Path.Path;

export const computerWord = process.platform === "darwin" ? "Mac" : "computer";

export function tildePath(path: string, home = homedir()) {
  if (path === home) return "~";
  return path.startsWith(`${home}${sep}`)
    ? `~${path.slice(home.length)}`
    : path;
}

export function expandFolder(input: string, home = homedir()) {
  const text = input.trim();
  if (!text || text.includes("\0")) return null;
  const expanded =
    text === "~" || text.startsWith("~/") ? `${home}${text.slice(1)}` : text;
  if (!isAbsolute(expanded)) return null;
  return resolve(expanded);
}

export const folderErrors = {
  relative: "Enter a full path, like ~/projects/my-app.",
  missing: (path: string) =>
    `${path} doesn't exist on this ${computerWord}. Check the path and try again.`,
  file: (path: string) => `${path} is a file. Pick a folder instead.`,
  unreadable: (path: string) =>
    process.platform === "darwin"
      ? `Pogon can't read ${path}. Give Pogon access in System Settings, Privacy & Security, Files and Folders, then try again.`
      : `Pogon can't read ${path}. Check its permissions, then try again.`,
  pogon: (path: string) =>
    `${path} holds Pogon's own task worktrees. Pick the project's folder instead.`,
  notLinked: (repo: string) =>
    `${repo} isn't linked on this ${computerWord} anymore. Add the folder again with Add project, Local folder.`,
} as const;

export function localName(input: {
  readonly path: string;
  readonly remote: string | null;
}) {
  const place = input.remote ? remotePlace(input.remote) : null;
  return {
    name: place?.label ?? basename(input.path),
    slug: place?.name ?? basename(input.path),
    remote: place ? `${place.host}/${place.path}` : undefined,
  };
}

export function localKey(
  links: ReadonlyArray<RepoLink>,
  runnerId: string,
  slug: string,
  path: string,
) {
  const mine = links.find(
    (entry) => entry.path === path && isLocalRepo(entry.repo),
  );
  if (mine) return mine.repo;
  const taken = new Set(
    links
      .filter((entry) => entry.path !== path)
      .map((entry) => entry.repo.toLowerCase()),
  );
  const base = folderSlug(slug);
  for (let attempt = 1; attempt < 100; attempt += 1) {
    const key = localRepoKey(
      runnerId,
      attempt === 1 ? base : `${base}-${attempt}`,
    );
    if (!taken.has(key.toLowerCase())) return key;
  }
  return localRepoKey(runnerId, `${base}-${Date.now().toString(36)}`);
}

export function withLink(links: ReadonlyArray<RepoLink>, link: RepoLink) {
  const key = link.repo.toLowerCase();
  return [
    ...links.filter(
      (entry) =>
        entry.repo.toLowerCase() !== key &&
        !(
          entry.path === link.path &&
          isLocalRepo(entry.repo) === isLocalRepo(link.repo)
        ),
    ),
    link,
  ];
}

function denied(error: unknown) {
  return (
    Predicate.hasProperty(error, "reason") &&
    Predicate.hasProperty(error.reason, "_tag") &&
    error.reason._tag === "PermissionDenied"
  );
}

const readable = Effect.fnUntraced(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  const info = yield* fs.stat(path).pipe(
    Effect.map((value) => ({ ok: true as const, value })),
    Effect.catch((error) =>
      Effect.succeed({ ok: false as const, denied: denied(error) }),
    ),
  );
  if (!info.ok) return info.denied ? "unreadable" : "missing";
  if (info.value.type !== "Directory") return "file";
  return yield* fs.readDirectory(path).pipe(
    Effect.as("ok" as const),
    Effect.orElseSucceed(() => "unreadable" as const),
  );
});

const iconHomes = [
  ":(glob)**/favicon.*",
  ":(glob)**/icon.*",
  ":(glob)**/apple-icon.*",
  ":(glob)**/apple-touch-icon.*",
];

const walkSkipped = new Set([
  "node_modules",
  "dist",
  "build",
  "vendor",
  "coverage",
  "target",
  "Pods",
]);

const walkIcons = Effect.fnUntraced(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const found: string[] = [];
  const visit = (
    dir: string,
    depth: number,
  ): Effect.Effect<void, never, FileSystem.FileSystem> =>
    Effect.gen(function* () {
      const entries = yield* fs
        .readDirectoryEntries(join(root, dir))
        .pipe(Effect.orElseSucceed(() => []));
      for (const entry of entries.slice(0, 400)) {
        const relative = dir ? `${dir}/${entry.name}` : entry.name;
        if (entry.type === "File" && /icon|favicon/i.test(entry.name)) {
          found.push(relative);
        } else if (
          entry.type === "Directory" &&
          depth < 3 &&
          !entry.name.startsWith(".") &&
          !walkSkipped.has(entry.name)
        ) {
          yield* visit(relative, depth + 1);
        }
      }
    });
  yield* visit("", 0);
  return found;
});

export const folderIcon = Effect.fnUntraced(function* (
  root: string,
  git: boolean,
) {
  const fs = yield* FileSystem.FileSystem;
  const listed = git
    ? ((yield* gitValue(["ls-files", "--", ...iconHomes], root)) ?? "")
        .split("\n")
        .filter(Boolean)
    : yield* walkIcons(root);
  const picked = pickIconPath(listed);
  if (!picked) return undefined;
  const file = join(root, picked);
  const info = yield* fs.stat(file).pipe(Effect.option);
  if (Option.isNone(info) || Number(info.value.size) > iconLimit) {
    return undefined;
  }
  const bytes = yield* fs.readFile(file).pipe(Effect.option);
  if (Option.isNone(bytes)) return undefined;
  return iconDataUrl(picked, bytes.value) ?? undefined;
});

const firstRemote = Effect.fnUntraced(function* (root: string) {
  const origin = yield* gitValue(["remote", "get-url", "origin"], root);
  if (origin) return origin;
  const names = (yield* gitValue(["remote"], root))?.split("\n") ?? [];
  const name = names.map((entry) => entry.trim()).find(Boolean);
  return name ? yield* gitValue(["remote", "get-url", name], root) : null;
});

const userForm = Effect.fnUntraced(function* (picked: string, top: string) {
  const fs = yield* FileSystem.FileSystem;
  const real = yield* fs
    .realPath(picked)
    .pipe(Effect.orElseSucceed(() => picked));
  if (real === top) return picked;
  if (!within(real, top)) return top;
  const below = relative(top, real);
  return picked.endsWith(`${sep}${below}`)
    ? picked.slice(0, -below.length - 1)
    : top;
});

export type LinkInput = {
  readonly path: string;
  readonly local: boolean;
  readonly runnerId: string;
  readonly links: ReadonlyArray<RepoLink>;
  readonly skip: ReadonlyArray<string>;
  readonly home?: string;
};

export type LinkOutcome =
  | { readonly folder: LocalFolder; readonly links: RepoLink[] }
  | { readonly error: string };

const within = (path: string, folder: string) =>
  path === folder || path.startsWith(`${folder}${sep}`);

export const linkFolder: (
  input: LinkInput,
) => Effect.Effect<LinkOutcome, never, Services> = Effect.fnUntraced(function* (
  input: LinkInput,
) {
  const home = input.home ?? homedir();
  const picked = expandFolder(input.path, home);
  if (!picked) return { error: folderErrors.relative } satisfies LinkOutcome;
  const shown = tildePath(picked, home);
  if (input.skip.some((folder) => within(picked, folder))) {
    return { error: folderErrors.pogon(shown) } satisfies LinkOutcome;
  }
  const state = yield* readable(picked);
  if (state !== "ok") {
    return { error: folderErrors[state](shown) } satisfies LinkOutcome;
  }
  const top = yield* gitValue(["rev-parse", "--show-toplevel"], picked);
  const found = top ? yield* userForm(picked, top) : null;
  const root =
    found && (found === picked || (found !== home && found !== sep))
      ? found
      : null;
  const path = root ?? picked;
  const remote = root ? yield* firstRemote(root) : null;
  const github = remote
    ? Option.getOrUndefined(parseGitHubRemote(remote))
    : undefined;
  const named = localName({ path, remote: github ? null : remote });
  const repo =
    github && !input.local
      ? github
      : localKey(
          input.links,
          input.runnerId,
          github ? (github.split("/")[1] ?? named.slug) : named.slug,
          path,
        );
  const branch = root
    ? yield* gitValue(["symbolic-ref", "--quiet", "--short", "HEAD"], root)
    : null;
  const icon = yield* folderIcon(path, Boolean(root)).pipe(
    Effect.orElseSucceed(() => undefined),
  );
  const folder: LocalFolder = {
    repo,
    name: github ?? named.name,
    path,
    git: Boolean(root),
    ...(github ? { github, remote: `github.com/${github}` } : {}),
    ...(!github && named.remote ? { remote: named.remote } : {}),
    ...(branch ? { branch } : {}),
    ...(icon ? { icon } : {}),
  };
  return {
    folder,
    links: withLink(input.links, { repo, path }),
  } satisfies LinkOutcome;
});

export function guardedFolders(home: string) {
  return process.platform === "darwin"
    ? protectedFolders.map((folder) => join(home, folder))
    : [];
}

export type RecentInput = {
  readonly links: ReadonlyArray<RepoLink>;
  readonly claudeJson: string;
  readonly skip: ReadonlyArray<string>;
  readonly home?: string;
  readonly temps?: ReadonlyArray<string>;
};

const maxRecent = 40;
const maxStats = 300;

export function tempFolders() {
  return [
    ...new Set([
      tmpdir(),
      "/tmp",
      "/private/tmp",
      "/var/folders",
      "/private/var/folders",
    ]),
  ];
}

const agentTrees = [
  [".claude", "worktrees"],
  [".codex"],
  [".t3", "worktrees"],
] as const;

export function throwawayFolder(
  path: string,
  options: {
    readonly home: string;
    readonly skip: ReadonlyArray<string>;
    readonly temps: ReadonlyArray<string>;
  },
) {
  if (path === options.home || path === sep) return true;
  if (options.skip.some((folder) => within(path, folder))) return true;
  if (options.temps.some((folder) => within(path, folder))) return true;
  const parts = path.split(sep).filter(Boolean);
  if (parts.some((part) => part.startsWith("."))) return true;
  return agentTrees.some((tree) =>
    parts.some((_, index) =>
      tree.every((name, offset) => parts[index + offset] === name),
    ),
  );
}

const gitKind = Effect.fnUntraced(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  const info = yield* fs.stat(join(path, ".git")).pipe(Effect.option);
  if (Option.isNone(info)) return { kind: "none" as const };
  return {
    kind:
      info.value.type === "Directory"
        ? ("repo" as const)
        : ("worktree" as const),
    usedAt: Option.match(info.value.mtime, {
      onNone: () => 0,
      onSome: (date) => date.getTime(),
    }),
  };
});

const mainRoot = (path: string) =>
  gitValue(
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    path,
  ).pipe(
    Effect.map((common) =>
      common && basename(common) === ".git" ? dirname(common) : null,
    ),
  );

export const recentFolders = Effect.fnUntraced(function* (input: RecentInput) {
  const fs = yield* FileSystem.FileSystem;
  const home = input.home ?? homedir();
  const history = projectFolders(
    yield* fs
      .readFileString(input.claudeJson)
      .pipe(Effect.orElseSucceed(() => "")),
  );
  const guarded = guardedFolders(home);
  const rules = {
    home,
    skip: input.skip,
    temps: input.temps ?? tempFolders(),
  };
  const linked = [...new Set(input.links.map((entry) => entry.path))];
  const candidates = [
    ...linked.map((path) => ({ path, linked: true })),
    ...history
      .toReversed()
      .filter(
        (path) =>
          !linked.includes(path) &&
          !guarded.some((folder) => within(path, folder)) &&
          !throwawayFolder(path, rules),
      )
      .map((path) => ({ path, linked: false })),
  ].slice(0, maxStats);
  const seen = new Map<
    string,
    RecentFolder & {
      readonly usedAt: number;
      readonly linked: boolean;
      readonly mapped: boolean;
    }
  >();
  for (const candidate of candidates) {
    const info = yield* fs.stat(candidate.path).pipe(Effect.option);
    if (Option.isNone(info) || info.value.type !== "Directory") continue;
    let path = candidate.path;
    let git = yield* gitKind(path);
    if (git.kind === "worktree") {
      const root = yield* mainRoot(path);
      if (!root || (!candidate.linked && throwawayFolder(root, rules))) {
        continue;
      }
      path = root;
      git = yield* gitKind(path);
      if (git.kind !== "repo") continue;
    }
    const real = yield* fs
      .realPath(path)
      .pipe(Effect.orElseSucceed(() => path));
    const mapped = path !== candidate.path;
    const known = seen.get(real);
    if (known) {
      const better =
        (known.mapped && !mapped) ||
        (basename(known.path) !== basename(real) &&
          basename(path) === basename(real));
      if (better) {
        seen.set(real, { ...known, path, name: basename(path), mapped });
      }
      continue;
    }
    seen.set(real, {
      path,
      name: basename(path),
      git: git.kind === "repo",
      linked: candidate.linked,
      mapped,
      usedAt:
        git.kind === "repo"
          ? git.usedAt
          : Option.match(info.value.mtime, {
              onNone: () => 0,
              onSome: (date) => date.getTime(),
            }),
    });
  }
  return [...seen.values()]
    .toSorted(
      (a, b) => Number(b.linked) - Number(a.linked) || b.usedAt - a.usedAt,
    )
    .slice(0, maxRecent)
    .map(({ path, name, git }): RecentFolder => ({ path, name, git }));
});

export type Browsed = {
  readonly path?: string;
  readonly folders: ReadonlyArray<RecentFolder>;
  readonly error?: string;
};

export const browseFolder: (
  input: string,
  home?: string,
  temps?: ReadonlyArray<string>,
) => Effect.Effect<Browsed, never, Services> = Effect.fnUntraced(function* (
  input: string,
  home: string = homedir(),
  temps: ReadonlyArray<string> = tempFolders(),
) {
  const fs = yield* FileSystem.FileSystem;
  const path = expandFolder(input, home);
  if (!path) return { folders: [], error: folderErrors.relative };
  const state = yield* readable(path);
  if (state !== "ok") {
    return {
      path,
      folders: [],
      error: folderErrors[state](tildePath(path, home)),
    };
  }
  const entries = yield* fs
    .readDirectoryEntries(path)
    .pipe(Effect.orElseSucceed(() => []));
  const guarded = guardedFolders(home);
  const typedInto = throwawayFolder(path, { home: "", skip: [], temps });
  const folders: RecentFolder[] = [];
  for (const entry of entries
    .filter((item) => item.type === "Directory" || item.type === "SymbolicLink")
    .toSorted((a, b) => a.name.localeCompare(b.name))
    .slice(0, maxListedFolders)) {
    const full = join(path, entry.name);
    if (entry.type === "SymbolicLink") {
      const target = yield* fs.stat(full).pipe(Effect.option);
      if (Option.isNone(target) || target.value.type !== "Directory") continue;
    }
    const git = guarded.includes(full)
      ? { kind: "none" as const }
      : yield* gitKind(full);
    if (git.kind === "worktree" && !typedInto) continue;
    folders.push({ path: full, name: entry.name, git: git.kind !== "none" });
  }
  return { path, folders };
});

export const localBranches = Effect.fnUntraced(function* (dir: string) {
  const refs = yield* gitValue(
    [
      "for-each-ref",
      "--sort=-committerdate",
      "--format=%(refname:short)",
      "--count=200",
      "refs/heads",
    ],
    dir,
  );
  const current = yield* gitValue(
    ["symbolic-ref", "--quiet", "--short", "HEAD"],
    dir,
  );
  return {
    branches: (refs ?? "").split("\n").filter(Boolean),
    ...(current ? { current } : {}),
  };
});

export const fileErrors = {
  slow: (path: string) =>
    `Listing the files in ${path} took longer than 15 seconds, so Pogon stopped.`,
  failed: (path: string) => `Pogon couldn't list the files in ${path}.`,
} as const;

const plainExcludes = ["--exclude=node_modules/", "--exclude=.DS_Store"];

export function fileArgs(dir: string, git: boolean, scratchGit: string) {
  return git
    ? [
        "-c",
        "core.fsmonitor=false",
        "ls-files",
        "--cached",
        "--others",
        "--exclude-standard",
        "-z",
      ]
    : [
        "--git-dir",
        scratchGit,
        "--work-tree",
        dir,
        "-c",
        "core.fsmonitor=false",
        "ls-files",
        "--others",
        "--exclude-standard",
        ...plainExcludes,
        "-z",
      ];
}

export const listFiles = Effect.fnUntraced(function* (
  dir: string,
  scratchGit: string,
  home: string = homedir(),
) {
  const fs = yield* FileSystem.FileSystem;
  const git = yield* fs
    .exists(join(dir, ".git"))
    .pipe(Effect.orElseSucceed(() => false));
  const shown = tildePath(dir, home);
  const empty = { files: [], skills: [], commands: [], truncated: false };
  if (
    !git &&
    !(yield* fs
      .exists(join(scratchGit, "HEAD"))
      .pipe(Effect.orElseSucceed(() => false)))
  ) {
    yield* run("git", ["init", "-q", "--bare", scratchGit]).pipe(Effect.ignore);
  }
  const listed = yield* run("git", fileArgs(dir, git, scratchGit), dir).pipe(
    Effect.timeoutOption("15 seconds"),
    Effect.orElseSucceed(() => Option.none()),
  );
  if (Option.isNone(listed)) return { ...empty, error: fileErrors.slow(shown) };
  if (listed.value.code !== 0) {
    return { ...empty, error: fileErrors.failed(shown) };
  }
  const { files, truncated } = cappedFiles([
    ...new Set(listed.value.stdout.split("\0")),
  ]);
  const describe = (pattern: RegExp) =>
    Effect.forEach(describedPaths(files, pattern), ({ name, path }) =>
      fs.readFileString(join(dir, path)).pipe(
        Effect.map((text) => ({
          name,
          description: skillDescription(text.slice(0, 64_000)),
        })),
        Effect.orElseSucceed(() => ({ name, description: "" })),
      ),
    );
  return {
    files,
    skills: yield* describe(repoSkillPath),
    commands: yield* describe(repoCommandPath),
    truncated,
  };
});

export type FileOutcome =
  | { readonly content: string; readonly truncated: boolean }
  | { readonly problem: FileProblem; readonly error: string };

export const fileReadErrors = {
  missing: (path: string) => `${path} isn't in this folder.`,
  binary: (path: string) => `${path} is a binary file, so Pogon can't show it.`,
  failed: (path: string) => `Pogon couldn't read ${path}.`,
} as const;

const fileProblem = (problem: FileProblem, path: string): FileOutcome => ({
  problem,
  error: fileReadErrors[problem](path),
});

export function decodeFile(bytes: Uint8Array, size: number, path: string) {
  if (looksBinary(bytes)) return fileProblem("binary", path);
  const text = new TextDecoder().decode(bytes.subarray(0, maxFileBytes));
  return {
    content: text,
    truncated: size > maxFileBytes,
  } satisfies FileOutcome;
}

export function worktreeFor(porcelain: string, branch: string) {
  let path: string | null = null;
  for (const line of porcelain.split("\n")) {
    if (line.startsWith("worktree ")) path = line.slice("worktree ".length);
    else if (line === `branch refs/heads/${branch}` && path) return path;
  }
  return null;
}

const ignored = Effect.fnUntraced(function* (
  dir: string,
  path: string,
  git: boolean,
  scratchGit: string,
) {
  if (!git && path.split("/").includes("node_modules")) return true;
  const args = git
    ? ["check-ignore", "-q", "--", path]
    : [
        "--git-dir",
        scratchGit,
        "--work-tree",
        dir,
        "check-ignore",
        "-q",
        "--",
        path,
      ];
  const checked = yield* run("git", args, dir).pipe(
    Effect.orElseSucceed(() => null),
  );
  return checked?.code === 0;
});

const readHead = (file: string, size: number) =>
  Effect.tryPromise(async () => {
    const handle = await open(file, "r");
    try {
      const bytes = new Uint8Array(Math.min(size, maxFileBytes + 1));
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
      return bytes.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  });

const readOnDisk = Effect.fnUntraced(function* (root: string, path: string) {
  const fs = yield* FileSystem.FileSystem;
  const full = join(root, path);
  const [real, top] = yield* Effect.all([
    fs.realPath(full).pipe(Effect.option),
    fs.realPath(root).pipe(Effect.orElseSucceed(() => root)),
  ]);
  if (Option.isNone(real) || !within(real.value, top)) {
    return fileProblem("missing", path);
  }
  const info = yield* fs.stat(real.value).pipe(Effect.option);
  if (Option.isNone(info) || info.value.type !== "File") {
    return fileProblem("missing", path);
  }
  const size = Number(info.value.size);
  const bytes = yield* readHead(real.value, size).pipe(Effect.option);
  if (Option.isNone(bytes)) return fileProblem("failed", path);
  return decodeFile(bytes.value, size, path);
});

const readCommitted = Effect.fnUntraced(function* (
  dir: string,
  ref: string,
  path: string,
) {
  const object = `${ref}:${path}`;
  const size = Number(yield* gitValue(["cat-file", "-s", object], dir));
  if (!Number.isFinite(size) || size <= 0) {
    return size === 0
      ? ({ content: "", truncated: false } satisfies FileOutcome)
      : fileProblem("missing", path);
  }
  const shown = yield* runBytes(["cat-file", "blob", object], dir);
  if (!shown) return fileProblem("failed", path);
  return decodeFile(shown, size, path);
});

export const readFolderFile = Effect.fnUntraced(function* (input: {
  readonly dir: string;
  readonly path: string;
  readonly ref?: string | undefined;
  readonly scratchGit: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const { dir, path, ref } = input;
  if (!readablePath(path)) return fileProblem("missing", path);
  const git = yield* fs
    .exists(join(dir, ".git"))
    .pipe(Effect.orElseSucceed(() => false));
  let root = dir;
  if (git && ref && isBranchName(ref)) {
    const listed = yield* gitValue(["worktree", "list", "--porcelain"], dir);
    const tree = listed ? worktreeFor(listed, ref) : null;
    if (tree) root = tree;
    else if (
      yield* gitOk(
        ["rev-parse", "--verify", "--quiet", `refs/heads/${ref}`],
        dir,
      )
    ) {
      return yield* readCommitted(dir, `refs/heads/${ref}`, path);
    }
  }
  if (yield* ignored(root, path, git, input.scratchGit)) {
    return fileProblem("missing", path);
  }
  return yield* readOnDisk(root, path);
});

export const initGit = Effect.fnUntraced(function* (dir: string) {
  const done = yield* run("git", ["init", "-q"], dir).pipe(
    Effect.timeoutOption("10 seconds"),
    Effect.orElseSucceed(() => Option.none()),
  );
  if (Option.isNone(done)) return "git init took longer than 10 seconds.";
  if (done.value.code === 0) return null;
  return (
    done.value.stderr
      .trim()
      .split("\n")
      .at(-1)
      ?.replace(/^fatal:\s*/, "") || "git init failed."
  );
});

export type FolderOptions = {
  readonly outbox: Queue.Queue<RunnerMessage>;
  readonly runnerId: string;
  readonly links: Effect.Effect<ReadonlyArray<RepoLink>, never, Services>;
  readonly saveLinks: (
    links: ReadonlyArray<RepoLink>,
  ) => Effect.Effect<void, unknown, Services>;
  readonly checkout: (
    repo: string,
  ) => Effect.Effect<Option.Option<string>, never, Services>;
  readonly claudeJson: string;
  readonly skip: ReadonlyArray<string>;
  readonly scratchGit: string;
  readonly linked?: Effect.Effect<void>;
};

export const makeFolders = Effect.fnUntraced(function* (
  options: FolderOptions,
) {
  const services = yield* Effect.context<Services>();
  const lock = yield* Semaphore.make(1);
  const reply = (message: RunnerMessage) =>
    Queue.offer(options.outbox, message).pipe(Effect.asVoid);

  const link = (message: LinkFolder) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const outcome = yield* linkFolder({
          path: message.path,
          local: message.local === true,
          runnerId: options.runnerId,
          links: yield* options.links,
          skip: options.skip,
        });
        if ("error" in outcome) {
          return yield* reply({
            _tag: "FolderLinked",
            requestId: message.requestId,
            error: outcome.error,
          });
        }
        yield* options.saveLinks(outcome.links);
        if (options.linked) yield* options.linked;
        yield* reply({
          _tag: "FolderLinked",
          requestId: message.requestId,
          folder: outcome.folder,
        });
      }),
    );

  const list = (message: ListFolders) =>
    Effect.gen(function* () {
      const home = homedir();
      if (message.path !== undefined) {
        const browsed = yield* browseFolder(message.path, home);
        return yield* reply({
          _tag: "FoldersListed",
          requestId: message.requestId,
          home,
          ...(browsed.path ? { path: browsed.path } : {}),
          folders: browsed.folders,
          ...(browsed.error ? { error: browsed.error } : {}),
        });
      }
      const folders = yield* recentFolders({
        links: yield* options.links,
        claudeJson: options.claudeJson,
        skip: options.skip,
        home,
      });
      yield* reply({
        _tag: "FoldersListed",
        requestId: message.requestId,
        home,
        folders,
      });
    });

  const branches = (message: ListBranches) =>
    Effect.gen(function* () {
      const found = yield* options.checkout(message.repo);
      if (Option.isNone(found)) {
        return yield* reply({
          _tag: "BranchesListed",
          requestId: message.requestId,
          branches: [],
          error: folderErrors.notLinked(message.repo),
        } satisfies BranchesListed);
      }
      const listed = yield* localBranches(found.value);
      yield* reply({
        _tag: "BranchesListed",
        requestId: message.requestId,
        ...listed,
      } satisfies BranchesListed);
    });

  const files = (message: ListFiles) =>
    Effect.gen(function* () {
      const found = yield* options.checkout(message.repo);
      if (Option.isNone(found)) {
        return yield* reply({
          _tag: "FilesListed",
          requestId: message.requestId,
          files: [],
          skills: [],
          commands: [],
          truncated: false,
          error: folderErrors.notLinked(message.repo),
        } satisfies FilesListed);
      }
      const listed = yield* listFiles(found.value, options.scratchGit);
      yield* reply({
        _tag: "FilesListed",
        requestId: message.requestId,
        ...listed,
      } satisfies FilesListed);
    });

  const init = (message: InitGit) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const answer = (rest: Omit<GitInitialized, "_tag" | "requestId">) =>
          reply({
            _tag: "GitInitialized",
            requestId: message.requestId,
            ...rest,
          });
        const found = yield* options.checkout(message.repo);
        if (Option.isNone(found)) {
          return yield* answer({ error: folderErrors.notLinked(message.repo) });
        }
        const fs = yield* FileSystem.FileSystem;
        const already = yield* fs
          .exists(join(found.value, ".git"))
          .pipe(Effect.orElseSucceed(() => false));
        if (!already) {
          const problem = yield* initGit(found.value);
          if (problem) return yield* answer({ error: problem });
        }
        const outcome = yield* linkFolder({
          path: found.value,
          local: true,
          runnerId: options.runnerId,
          links: yield* options.links,
          skip: options.skip,
        });
        if ("error" in outcome) return yield* answer({ error: outcome.error });
        yield* options.saveLinks(outcome.links);
        yield* answer({ folder: outcome.folder });
      }),
    );

  const failures = {
    FolderLinked: { error: "Pogon couldn't read that folder." },
    FoldersListed: { folders: [], error: "Pogon couldn't list folders." },
    BranchesListed: { branches: [], error: "Pogon couldn't list branches." },
    FilesListed: {
      files: [],
      skills: [],
      commands: [],
      truncated: false,
      error: "Pogon couldn't list the folder's files.",
    },
    GitInitialized: { error: "git init failed." },
    FileRead: { problem: "failed", error: "Pogon couldn't read the file." },
  } as const;

  const failed = (requestId: string, tag: keyof typeof failures) =>
    reply({ _tag: tag, requestId, ...failures[tag] } as RunnerMessage);

  const readFile = (message: ReadFile) =>
    Effect.gen(function* () {
      const found = yield* options.checkout(message.repo);
      const outcome = Option.isNone(found)
        ? {
            problem: "missing" as const,
            error: folderErrors.notLinked(message.repo),
          }
        : yield* readFolderFile({
            dir: found.value,
            path: message.path,
            ref: message.ref,
            scratchGit: options.scratchGit,
          });
      yield* reply({
        _tag: "FileRead",
        requestId: message.requestId,
        ...outcome,
      } satisfies FileRead);
    });

  const handle = (
    message:
      | LinkFolder
      | ListFolders
      | ListBranches
      | ListFiles
      | InitGit
      | ReadFile,
  ) => {
    const work: Effect.Effect<void, unknown, Services> =
      message._tag === "LinkFolder"
        ? link(message).pipe(
            Effect.catch(() => failed(message.requestId, "FolderLinked")),
          )
        : message._tag === "ListFolders"
          ? list(message).pipe(
              Effect.catch(() => failed(message.requestId, "FoldersListed")),
            )
          : message._tag === "ListBranches"
            ? branches(message).pipe(
                Effect.catch(() => failed(message.requestId, "BranchesListed")),
              )
            : message._tag === "ListFiles"
              ? files(message).pipe(
                  Effect.catch(() => failed(message.requestId, "FilesListed")),
                )
              : message._tag === "ReadFile"
                ? readFile(message).pipe(
                    Effect.catch(() => failed(message.requestId, "FileRead")),
                  )
                : init(message).pipe(
                    Effect.catch(() =>
                      failed(message.requestId, "GitInitialized"),
                    ),
                  );
    return Effect.forkDetach(
      work.pipe(Effect.ignore, Effect.provideContext(services)),
    ).pipe(Effect.asVoid);
  };

  return { handle };
});
