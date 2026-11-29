import { join } from "node:path";
import type { GitHubAccess } from "@pogon/protocol";
import { Effect, FileSystem, Path, Redacted } from "effect";
import {
  ensurePrivateDir,
  type PrivateRoot,
  privateRoot,
  rootPath,
} from "./private-dir";

export const refreshBefore = 10 * 60_000;
export const retryEvery = 60_000;

export const githubConfigRoot = privateRoot("gh");

export function githubConfigDir(taskId: string) {
  return join(rootPath(githubConfigRoot), taskId);
}

export function refreshDelay(expiresAt: number, now: number) {
  return Math.max(expiresAt - refreshBefore - now, retryEvery);
}

export const ghConfig = 'version: "1"\n';

export function ghHosts(token: string) {
  return [
    "github.com:",
    "    users:",
    "        x-access-token:",
    `            oauth_token: ${token}`,
    "    git_protocol: https",
    "    user: x-access-token",
    `    oauth_token: ${token}`,
    "",
  ].join("\n");
}

export const writeGitHubConfig = Effect.fnUntraced(function* (
  taskId: string,
  access: GitHubAccess,
  root: PrivateRoot = githubConfigRoot,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* Effect.tryPromise(() => ensurePrivateDir(root, taskId));
  yield* fs.writeFileString(path.join(dir, "config.yml"), ghConfig, {
    mode: 0o600,
  });
  const next = path.join(dir, "hosts.yml.next");
  yield* fs.writeFileString(next, ghHosts(Redacted.value(access.token)), {
    mode: 0o600,
  });
  yield* fs.rename(next, path.join(dir, "hosts.yml"));
  return dir;
});

export const removeGitHubConfig = (dir: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    yield* fs.remove(dir, { recursive: true, force: true });
  }).pipe(Effect.ignore);
