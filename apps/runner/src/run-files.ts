import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";
import { TaskError } from "./git";
import {
  ensurePrivateDir,
  type PrivateRoot,
  privateRoot,
  rootPath,
} from "./private-dir";

export const runFilesRoot = privateRoot("run");

export type RunFiles = Readonly<Record<string, string>>;

export function processAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function runDirOwner(name: string) {
  const pid = Number(/^(\d+)-/.exec(name)?.[1]);
  return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
}

export async function openRunFiles(
  files: RunFiles,
  root: PrivateRoot = runFilesRoot,
) {
  const base = await ensurePrivateDir(root);
  const dir = join(base, `${process.pid}-${crypto.randomUUID()}`);
  await mkdir(dir, { mode: 0o700 });
  try {
    for (const [name, text] of Object.entries(files)) {
      await writeFile(join(dir, name), text, { mode: 0o600, flag: "wx" });
    }
  } catch (error) {
    await closeRunFiles(dir);
    throw error;
  }
  return dir;
}

export function closeRunFiles(dir: string) {
  return rm(dir, { recursive: true, force: true }).catch(() => undefined);
}

export async function clearRunFiles(
  root: PrivateRoot = runFilesRoot,
  alive: (pid: number) => boolean = processAlive,
) {
  const base = rootPath(root);
  const names = await readdir(base).catch(() => []);
  for (const name of names) {
    const owner = runDirOwner(name);
    if (owner !== undefined && owner !== process.pid && alive(owner)) continue;
    await closeRunFiles(join(base, name));
  }
}

export const runFiles = (files: RunFiles, root: PrivateRoot = runFilesRoot) =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: () => openRunFiles(files, root),
      catch: () =>
        new TaskError({
          message:
            "Pogon couldn't write this run's settings to a private folder.",
        }),
    }),
    (dir) => Effect.promise(() => closeRunFiles(dir)),
  );
