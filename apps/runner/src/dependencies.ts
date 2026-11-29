import {
  constants,
  copyFile,
  link,
  lstat,
  mkdir,
  readdir,
  readlink,
  symlink,
  utimes,
} from "node:fs/promises";
import { join } from "node:path";
import { Effect, FileSystem, Path } from "effect";
import type { ChildProcessSpawner } from "effect/process";
import { run } from "./git";

type Clone = (from: string, to: string) => boolean;

let native: Promise<Clone | null> | undefined;

const nativeClone = () => {
  native ??= (async (): Promise<Clone | null> => {
    if (process.platform !== "darwin" || typeof Bun === "undefined") {
      return null;
    }
    const { dlopen, FFIType } = await import("bun:ffi");
    const libc = dlopen("/usr/lib/libSystem.B.dylib", {
      clonefile: {
        args: [FFIType.cstring, FFIType.cstring, FFIType.u32],
        returns: FFIType.i32,
      },
    });
    return (from, to) =>
      libc.symbols.clonefile(
        Buffer.from(`${from}\0`),
        Buffer.from(`${to}\0`),
        0,
      ) === 0;
  })().catch(() => null);
  return native;
};

function listedPaths(listing: string) {
  return listing.split("\0").map((entry) => entry.replace(/\/$/, ""));
}

const lastName = (entry: string) => entry.split("/").at(-1) ?? "";

export function sharedPaths(listing: string) {
  return listedPaths(listing).filter((entry) => {
    const name = lastName(entry);
    return (
      name === "node_modules" || name === ".env" || name.startsWith(".env.")
    );
  });
}

export function dependencyPaths(listing: string) {
  return listedPaths(listing).filter(
    (entry) => lastName(entry) === "node_modules",
  );
}

export const ignoredPaths = (cwd: string) =>
  run(
    "git",
    [
      "ls-files",
      "-z",
      "--others",
      "--ignored",
      "--exclude-standard",
      "--directory",
    ],
    cwd,
  ).pipe(
    Effect.map((output) => (output.code === 0 ? output.stdout : null)),
    Effect.orElseSucceed(() => null),
  );

const free = Effect.fnUntraced(function* (to: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return (
    !(yield* fs.exists(to).pipe(Effect.orElseSucceed(() => true))) &&
    (yield* fs.exists(path.dirname(to)).pipe(Effect.orElseSucceed(() => false)))
  );
});

export const seedDependencies = Effect.fnUntraced(function* (
  checkout: string,
  tree: string,
) {
  const path = yield* Path.Path;
  const listing = yield* ignoredPaths(checkout);
  if (listing === null) return [];
  const clone = yield* Effect.promise(nativeClone);
  const seeded: string[] = [];
  for (const entry of sharedPaths(listing)) {
    const to = path.join(tree, entry);
    if (!(yield* free(to))) continue;
    const from = path.join(checkout, entry);
    const copied = clone
      ? clone(from, to)
      : yield* run("cp", [
          "-R",
          process.platform === "darwin" ? "-c" : "--reflink=auto",
          from,
          to,
        ]).pipe(
          Effect.map((output) => output.code === 0),
          Effect.orElseSucceed(() => false),
        );
    if (copied) seeded.push(entry);
  }
  return seeded;
});

type Job = { readonly from: string; readonly to: string };

async function lanes<T>(
  items: ReadonlyArray<T>,
  width: number,
  work: (item: T) => Promise<void>,
) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(width, items.length) }, async () => {
      while (next < items.length) {
        const item = items[next];
        next += 1;
        if (item !== undefined) await work(item);
      }
    }),
  );
}

async function placeFile(job: Job) {
  const stat = await lstat(job.from);
  if (stat.isSymbolicLink()) {
    await symlink(await readlink(job.from), job.to);
    return;
  }
  if (stat.nlink > 1) {
    const linked = await link(job.from, job.to).then(
      () => true,
      () => false,
    );
    if (linked) return;
  }
  await copyFile(job.from, job.to, constants.COPYFILE_FICLONE);
  await utimes(job.to, stat.atime, stat.mtime);
}

export async function linkTree(from: string, to: string, width = 32) {
  let dirs: Job[] = [{ from, to }];
  while (dirs.length > 0) {
    const level = dirs;
    const files: Job[] = [];
    dirs = [];
    await lanes(level, width, async (dir) => {
      const stat = await lstat(dir.from);
      await mkdir(dir.to, { mode: stat.mode & 0o7777 });
      for (const entry of await readdir(dir.from, { withFileTypes: true })) {
        const job = {
          from: join(dir.from, entry.name),
          to: join(dir.to, entry.name),
        };
        if (entry.isDirectory()) dirs.push(job);
        else files.push(job);
      }
    });
    await lanes(files, width, placeFile);
  }
}

type Services =
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | Path.Path;

export type Copier = {
  readonly name: string;
  readonly copy: (
    from: string,
    to: string,
  ) => Effect.Effect<boolean, never, Services>;
};

const copied = (bin: string, args: ReadonlyArray<string>) =>
  run(bin, args).pipe(
    Effect.map((output) => output.code === 0),
    Effect.orElseSucceed(() => false),
  );

let reflinks: boolean | undefined;

export const canReflink = Effect.fnUntraced(function* (beside: string) {
  if (reflinks !== undefined) return reflinks;
  const fs = yield* FileSystem.FileSystem;
  const probe = `${beside}.pogon-reflink`;
  const wrote = yield* fs.writeFileString(probe, "pogon\n").pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );
  if (!wrote) return false;
  const works = yield* copied("cp", [
    "--reflink=always",
    probe,
    `${probe}-copy`,
  ]);
  yield* fs.remove(probe).pipe(Effect.ignore);
  yield* fs.remove(`${probe}-copy`).pipe(Effect.ignore);
  reflinks = works;
  return works;
});

export const reflinkCopier: Copier = {
  name: "reflink",
  copy: (from, to) =>
    canReflink(to).pipe(
      Effect.andThen((works) =>
        works
          ? copied("cp", ["-a", "--reflink=always", from, to])
          : Effect.succeed(false),
      ),
    ),
};

export const linkCopier: Copier = {
  name: "hardlink",
  copy: (from, to) =>
    Effect.promise(() =>
      linkTree(from, to).then(
        () => true,
        () => false,
      ),
    ),
};

export const machineCopiers: ReadonlyArray<Copier> = [
  reflinkCopier,
  linkCopier,
];

export const seedFolders = Effect.fnUntraced(function* (
  clone: string,
  tree: string,
  entries: ReadonlyArray<string>,
  copiers: ReadonlyArray<Copier> = machineCopiers,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let chain = copiers;
  const seeded: string[] = [];
  for (const entry of entries) {
    const to = path.join(tree, entry);
    if (!(yield* free(to))) continue;
    const from = path.join(clone, entry);
    for (const [index, copier] of chain.entries()) {
      if (yield* copier.copy(from, to)) {
        seeded.push(entry);
        chain = chain.slice(index);
        break;
      }
      yield* fs.remove(to, { recursive: true }).pipe(Effect.ignore);
    }
  }
  return { seeded, copier: seeded.length > 0 ? chain[0]?.name : undefined };
});
