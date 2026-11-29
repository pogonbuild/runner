import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as BunChildProcessSpawner from "@effect/platform-bun/BunChildProcessSpawner";
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import * as BunPath from "@effect/platform-bun/BunPath";
import { Effect, type FileSystem, Layer, type Path } from "effect";
import type { ChildProcessSpawner } from "effect/process";
import { afterAll } from "vite-plus/test";

export const spawnTimeout = 60_000;

export const gitServices = BunChildProcessSpawner.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
);

type GitServices =
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | Path.Path;

export const runGit = <A, E>(effect: Effect.Effect<A, E, GitServices>) =>
  Effect.runPromise(effect.pipe(Effect.provide(gitServices)));

export function gitSandbox(prefix: string) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const config = join(root, "gitconfig");
  const outer = {
    global: process.env.GIT_CONFIG_GLOBAL,
    system: process.env.GIT_CONFIG_NOSYSTEM,
  };
  writeFileSync(
    config,
    "[user]\n\tname = Sundial\n\temail = dev@sundial.test\n[commit]\n\tgpgsign = false\n[init]\n\tdefaultBranch = main\n",
  );
  process.env.GIT_CONFIG_GLOBAL = config;
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
    if (outer.global === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = outer.global;
    if (outer.system === undefined) delete process.env.GIT_CONFIG_NOSYSTEM;
    else process.env.GIT_CONFIG_NOSYSTEM = outer.system;
  }, spawnTimeout);

  const sh = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

  const write = (dir: string, files: Readonly<Record<string, string>>) => {
    for (const [file, text] of Object.entries(files)) {
      const target = join(dir, file);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, text);
    }
  };

  const commit = (dir: string, file: string, text: string) => {
    write(dir, { [file]: text });
    sh(dir, "add", "-A");
    sh(dir, "commit", "-q", "-m", `Change ${file}`);
    return sh(dir, "rev-parse", "HEAD");
  };

  const folder = (
    name: string,
    files: Readonly<Record<string, string>> = {},
  ) => {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    write(dir, files);
    return dir;
  };

  const repo = (
    name: string,
    options: {
      readonly remote?: string;
      readonly files?: Readonly<Record<string, string>>;
    } = {},
  ) => {
    const dir = folder(name, options.files);
    sh(dir, "init", "-q");
    commit(dir, "README.md", "hello\n");
    if (options.remote) sh(dir, "remote", "add", "origin", options.remote);
    return dir;
  };

  const bare = (name: string) => {
    const dir = join(root, `${name}.git`);
    mkdirSync(dir, { recursive: true });
    sh(dir, "init", "-q", "--bare");
    return dir;
  };

  return { root, sh, write, commit, folder, repo, bare };
}
