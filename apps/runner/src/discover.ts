import { homedir } from "node:os";
import { dirname, isAbsolute, join, sep } from "node:path";
import {
  Clock,
  Effect,
  FileSystem,
  Option,
  Path,
  Predicate,
  Ref,
  Schema,
  Semaphore,
} from "effect";
import type { RepoLink } from "./config";
import { parseGitHubRemote } from "./machine";

export type ScanRoot = { path: string; depth: number };

export type Found = RepoLink & { usedAt: number };

const skipped = new Set([
  "node_modules",
  "Library",
  "dist",
  "build",
  "vendor",
  "target",
  "tmp",
  "Applications",
  "Movies",
  "Music",
  "Pictures",
  "Public",
  "Caches",
  "DerivedData",
  "Pods",
  "venv",
  "__pycache__",
  "site-packages",
]);

const codeDepth = 3;
export const homeDepth = 6;
export const protectedFolders = ["Desktop", "Documents", "Downloads"] as const;
export const homeScanEvery = 6 * 60 * 60 * 1000;
const maxFolders = 80_000;
const maxHistory = 2_000;
const maxClimb = 12;

export function scanRoots(
  roots: ReadonlyArray<string> | undefined,
): ScanRoot[] {
  return (roots ?? []).map((root) => ({ path: root, depth: codeDepth }));
}

export function claudeJsonPath(
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
) {
  const configured = env.CLAUDE_CONFIG_DIR?.trim();
  return configured
    ? join(configured, ".claude.json")
    : join(home, ".claude.json");
}

export function homeSkips(
  home: string,
  pogonHome: string,
  platform: NodeJS.Platform = process.platform,
) {
  return [
    pogonHome,
    join(home, "Library"),
    join(home, "go", "pkg"),
    ...(platform === "darwin"
      ? protectedFolders.map((folder) => join(home, folder))
      : []),
  ];
}

export function discoveryFile(configFile: string) {
  return join(dirname(configFile), "discovered.json");
}

export function originUrl(gitConfig: string) {
  const section = gitConfig.match(/\[remote "origin"\]([\s\S]*?)(?=\n\[|$)/);
  const url = section?.[1]?.match(/^\s*url\s*=\s*(\S+)/m)?.[1];
  return Option.fromNullishOr(url);
}

export function projectFolders(text: string): string[] {
  let keys: string[];
  try {
    const parsed: unknown = JSON.parse(text);
    const projects = Predicate.isObject(parsed)
      ? (parsed as { readonly projects?: unknown }).projects
      : undefined;
    keys =
      Predicate.isObject(projects) && !Array.isArray(projects)
        ? Object.keys(projects)
        : [];
  } catch {
    return [];
  }
  return keys
    .filter((key) => isAbsolute(key) && !key.includes("\0"))
    .slice(0, maxHistory);
}

function folderOf(path: string) {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? "";
}

function named(entry: Found) {
  const name = entry.repo.split("/")[1] ?? "";
  return folderOf(entry.path).toLowerCase() === name.toLowerCase();
}

export function preferCheckout(current: Found | undefined, next: Found) {
  if (!current) return next;
  const ours = named(current);
  const theirs = named(next);
  if (ours !== theirs) return ours ? current : next;
  if (current.usedAt !== next.usedAt) {
    return current.usedAt > next.usedAt ? current : next;
  }
  return next.path.length < current.path.length ? next : current;
}

export function rankFound(
  tiers: ReadonlyArray<ReadonlyArray<Found>>,
): RepoLink[] {
  const chosen = new Map<string, { entry: Found; tier: number }>();
  tiers.forEach((tier, index) => {
    for (const entry of tier) {
      const key = entry.repo.toLowerCase();
      const current = chosen.get(key);
      if (!current) chosen.set(key, { entry, tier: index });
      else if (current.tier === index) {
        chosen.set(key, {
          entry: preferCheckout(current.entry, entry),
          tier: index,
        });
      }
    }
  });
  return [...chosen.values()]
    .map(({ entry }) => entry)
    .sort((a, b) => b.usedAt - a.usedAt)
    .map(({ repo, path }): RepoLink => ({ repo, path }));
}

function denial(error: unknown) {
  return (
    Predicate.hasProperty(error, "reason") &&
    Predicate.hasProperty(error.reason, "_tag") &&
    error.reason._tag === "PermissionDenied"
  );
}

function within(path: string, folders: Iterable<string>) {
  for (const folder of folders) {
    if (path === folder || path.startsWith(`${folder}${sep}`)) return true;
  }
  return false;
}

const readCheckout = Effect.fnUntraced(function* (dir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* fs
    .readFileString(path.join(dir, ".git", "config"))
    .pipe(Effect.option);
  const repo = Option.flatMap(Option.flatMap(config, originUrl), (url) =>
    parseGitHubRemote(url),
  );
  if (Option.isNone(repo)) return Option.none<Found>();
  const index = yield* fs
    .stat(path.join(dir, ".git", "index"))
    .pipe(Effect.option);
  const usedAt = Option.match(
    Option.flatMap(index, (info) => info.mtime),
    { onNone: () => 0, onSome: (date) => date.getTime() },
  );
  return Option.some<Found>({ repo: repo.value, path: dir, usedAt });
});

export type ScanOptions = {
  readonly skip?: ReadonlyArray<string>;
  readonly denied?: ReadonlyArray<string>;
};

export type ScanResult = {
  readonly found: Found[];
  readonly denied: string[];
  readonly folders: number;
};

export const scanFolders = Effect.fn("scanFolders")(function* (
  roots: ReadonlyArray<ScanRoot>,
  options: ScanOptions = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const found = new Map<string, Found>();
  const seen = new Set<string>();
  const skip = new Set(options.skip ?? []);
  const known = options.denied ?? [];
  const denied: string[] = [];
  let folders = 0;

  const visit = (
    dir: string,
    depth: number,
    maxDepth: number,
  ): Effect.Effect<void, never, FileSystem.FileSystem | Path.Path> =>
    Effect.gen(function* () {
      if (seen.has(dir) || skip.has(dir) || folders >= maxFolders) return;
      if (within(dir, known)) return;
      seen.add(dir);
      folders += 1;
      const entries = yield* fs.readDirectoryEntries(dir).pipe(
        Effect.catch((error) => {
          if (denial(error)) denied.push(dir);
          return Effect.succeed([]);
        }),
      );
      const git = entries.find((entry) => entry.name === ".git");
      if (git?.type === "Directory") {
        const checkout = yield* readCheckout(dir);
        if (Option.isSome(checkout)) {
          const key = checkout.value.repo.toLowerCase();
          found.set(key, preferCheckout(found.get(key), checkout.value));
        }
        return;
      }
      if (git) return;
      if (depth >= maxDepth) return;
      for (const entry of entries) {
        if (
          entry.type === "Directory" &&
          !entry.name.startsWith(".") &&
          !skipped.has(entry.name)
        ) {
          yield* visit(path.join(dir, entry.name), depth + 1, maxDepth);
        }
      }
    });

  const tops = new Set<string>();
  for (const root of roots) {
    const info = yield* fs.stat(root.path).pipe(
      Effect.catch((error) => {
        if (denial(error)) denied.push(root.path);
        return Effect.succeed(null);
      }),
    );
    if (!info || info.type !== "Directory") continue;
    const top = Option.isSome(info.ino)
      ? `${info.dev}:${info.ino.value}`
      : yield* fs
          .realPath(root.path)
          .pipe(Effect.orElseSucceed(() => root.path));
    if (tops.has(top)) continue;
    tops.add(top);
    yield* visit(root.path, 0, root.depth);
  }
  return {
    found: [...found.values()],
    denied,
    folders,
  } satisfies ScanResult;
});

export const discoverRepos = (roots: ReadonlyArray<ScanRoot>) =>
  scanFolders(roots).pipe(Effect.map((result) => rankFound([result.found])));

const gitToplevel = Effect.fnUntraced(function* (
  folder: string,
  denied: string[],
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let dir = folder;
  for (let climbed = 0; climbed < maxClimb; climbed += 1) {
    const info = yield* fs.stat(path.join(dir, ".git")).pipe(
      Effect.catch((error) => {
        if (denial(error)) denied.push(dir);
        return Effect.succeed(null);
      }),
    );
    if (info?.type === "Directory") return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
});

export const historyCheckouts = Effect.fn("historyCheckouts")(function* (
  claudeJson: string,
  options: {
    readonly denied?: ReadonlyArray<string>;
    readonly skip?: ReadonlyArray<string>;
  } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const folders = projectFolders(
    yield* fs.readFileString(claudeJson).pipe(Effect.orElseSucceed(() => "")),
  );
  const known = [...(options.denied ?? []), ...(options.skip ?? [])];
  const denied: string[] = [];
  const found = new Map<string, Found>();
  const tops = new Set<string>();
  for (const folder of folders) {
    if (within(folder, known) || within(folder, denied)) continue;
    const top = yield* gitToplevel(folder, denied);
    if (!top || tops.has(top)) continue;
    tops.add(top);
    const checkout = yield* readCheckout(top);
    if (Option.isNone(checkout)) continue;
    const key = checkout.value.repo.toLowerCase();
    found.set(key, preferCheckout(found.get(key), checkout.value));
  }
  return { found: [...found.values()], denied } satisfies Omit<
    ScanResult,
    "folders"
  >;
});

const FoundEntry = Schema.Struct({
  repo: Schema.String,
  path: Schema.String,
  usedAt: Schema.Number,
});

const DiscoveryCache = Schema.Struct({
  version: Schema.Literal(1),
  scannedAt: Schema.Number,
  found: Schema.Array(FoundEntry),
  denied: Schema.Array(Schema.String),
});
export type DiscoveryCache = typeof DiscoveryCache.Type;

const DiscoveryJson = Schema.fromJsonString(DiscoveryCache);

export const loadDiscovery = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs
    .readFileString(file)
    .pipe(Effect.orElseSucceed(() => ""));
  if (!text) return null;
  return yield* Schema.decodeUnknownEffect(DiscoveryJson)(text).pipe(
    Effect.orElseSucceed(() => null),
  );
});

export const saveDiscovery = Effect.fnUntraced(function* (
  file: string,
  cache: DiscoveryCache,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const next = `${file}.${process.pid}.tmp`;
  yield* fs.makeDirectory(path.dirname(file), { recursive: true, mode: 0o700 });
  yield* fs.writeFileString(next, JSON.stringify(cache), { mode: 0o600 });
  yield* fs.rename(next, file);
});

export type DiscoveryInput = {
  readonly home: string;
  readonly claudeJson: string;
  readonly cacheFile: string;
  readonly skip: ReadonlyArray<string>;
  readonly roots: Effect.Effect<
    ReadonlyArray<string> | undefined,
    never,
    FileSystem.FileSystem | Path.Path
  >;
  readonly depth?: number;
};

export const makeDiscovery = Effect.fnUntraced(function* (
  input: DiscoveryInput,
) {
  const stored = yield* loadDiscovery(input.cacheFile);
  const state = yield* Ref.make({
    scannedAt: stored?.scannedAt ?? 0,
    home: [...(stored?.found ?? [])] as Found[],
    denied: [...(stored?.denied ?? [])],
    rooted: [] as Found[],
    history: [] as Found[],
  });
  const lock = yield* Semaphore.make(1);

  const ranked = Ref.get(state).pipe(
    Effect.map((current) =>
      rankFound([current.rooted, current.history, current.home]),
    ),
  );

  const quick = Effect.gen(function* () {
    const current = yield* Ref.get(state);
    const roots = yield* input.roots;
    const rooted = (yield* scanFolders(scanRoots(roots)).pipe(
      Effect.orElseSucceed(() => ({ found: [], denied: [], folders: 0 })),
    )).found;
    const history = yield* historyCheckouts(input.claudeJson, {
      denied: current.denied,
      skip: input.skip,
    }).pipe(Effect.orElseSucceed(() => ({ found: [], denied: [] })));
    yield* Ref.update(state, (value) => ({
      ...value,
      rooted,
      history: history.found,
      denied: [...new Set([...value.denied, ...history.denied])],
    }));
    return yield* ranked;
  });

  const scanHome = Effect.gen(function* () {
    const current = yield* Ref.get(state);
    const result = yield* scanFolders(
      [{ path: input.home, depth: input.depth ?? homeDepth }],
      { skip: input.skip, denied: current.denied },
    );
    const scannedAt = yield* Clock.currentTimeMillis;
    const denied = [...new Set([...current.denied, ...result.denied])];
    yield* Ref.update(state, (value) => ({
      ...value,
      scannedAt,
      home: result.found,
      denied,
    }));
    yield* saveDiscovery(input.cacheFile, {
      version: 1,
      scannedAt,
      found: result.found,
      denied,
    }).pipe(Effect.ignore);
  });

  const full = Effect.gen(function* () {
    const asked = yield* Clock.currentTimeMillis;
    yield* lock.withPermits(1)(
      Effect.gen(function* () {
        if ((yield* Ref.get(state)).scannedAt >= asked) return;
        yield* scanHome.pipe(Effect.ignore);
      }),
    );
    return yield* quick;
  });

  const due = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    return now - (yield* Ref.get(state)).scannedAt >= homeScanEvery;
  });

  return {
    ranked,
    quick,
    full,
    due,
    scannedAt: Ref.get(state).pipe(Effect.map((value) => value.scannedAt)),
  };
});

export type Discovery = Effect.Success<ReturnType<typeof makeDiscovery>>;

export function mergeRepos(
  linked: ReadonlyArray<RepoLink>,
  discovered: ReadonlyArray<RepoLink>,
) {
  const merged = new Map<string, RepoLink & { source: "linked" | "found" }>();
  for (const entry of linked) {
    merged.set(entry.repo.toLowerCase(), { ...entry, source: "linked" });
  }
  for (const entry of discovered) {
    const key = entry.repo.toLowerCase();
    if (!merged.has(key)) merged.set(key, { ...entry, source: "found" });
  }
  return [...merged.values()];
}
