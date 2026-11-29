import { lstatSync, type Stats } from "node:fs";
import { chmod, lstat, mkdir } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

export type PrivatePlace = {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly platform: NodeJS.Platform;
  readonly home: string;
  readonly tmp: string;
  readonly uid: number | undefined;
};

export type PrivateRoot = {
  readonly base: string;
  readonly parts: ReadonlyArray<string>;
};

export class UnsafeFolder extends Error {}

export function currentPlace(): PrivatePlace {
  return {
    env: process.env,
    platform: process.platform,
    home: homedir(),
    tmp: tmpdir(),
    uid: process.getuid?.(),
  };
}

type FolderStats = Pick<Stats, "uid" | "mode"> & {
  readonly isDirectory: () => boolean;
  readonly isSymbolicLink: () => boolean;
};

export function ownedFolder(stats: FolderStats, uid: number | undefined) {
  return (
    stats.isDirectory() &&
    !stats.isSymbolicLink() &&
    (uid === undefined || stats.uid === uid)
  );
}

export function privateFolder(stats: FolderStats, uid: number | undefined) {
  return (
    ownedFolder(stats, uid) && (uid === undefined || (stats.mode & 0o077) === 0)
  );
}

function runtimeDir(place: PrivatePlace) {
  const dir = place.env.XDG_RUNTIME_DIR?.trim();
  if (!dir || !isAbsolute(dir)) return undefined;
  try {
    return privateFolder(lstatSync(dir), place.uid) ? dir : undefined;
  } catch {
    return undefined;
  }
}

export function privateRoot(
  name: string,
  place: PrivatePlace = currentPlace(),
): PrivateRoot {
  if (place.platform !== "linux") {
    return { base: place.tmp, parts: [`pogon-${name}`] };
  }
  const runtime = runtimeDir(place);
  if (runtime) return { base: runtime, parts: ["pogon", name] };
  const cache = place.env.XDG_CACHE_HOME?.trim();
  return {
    base: cache && isAbsolute(cache) ? cache : join(place.home, ".cache"),
    parts: ["pogon", name],
  };
}

export function rootPath(root: PrivateRoot) {
  return join(root.base, ...root.parts);
}

async function claim(dir: string, uid: number | undefined) {
  await mkdir(dir, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
  const stats = await lstat(dir);
  if (!ownedFolder(stats, uid)) {
    throw new UnsafeFolder(
      `${dir} is a link or belongs to another user, so Pogon won't keep secrets in it.`,
    );
  }
  if (uid !== undefined && (stats.mode & 0o077) !== 0) {
    await chmod(dir, 0o700);
  }
}

export async function ensurePrivateDir(
  root: PrivateRoot,
  child?: string,
  uid: number | undefined = process.getuid?.(),
) {
  if (child !== undefined && !/^(?!\.\.?$)[\w.-]+$/.test(child)) {
    throw new UnsafeFolder(`${child} is not a folder name Pogon makes.`);
  }
  await mkdir(root.base, { recursive: true, mode: 0o700 });
  let dir = root.base;
  for (const part of child === undefined
    ? root.parts
    : [...root.parts, child]) {
    dir = join(dir, part);
    await claim(dir, uid);
  }
  return dir;
}
