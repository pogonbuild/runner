import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  stat,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import {
  browserServer,
  contextSlotNames,
  envFileOn,
  envSwitchKey,
  type HeldEnvFile,
  heldEnvNames,
  isEnvPath,
  isMcpServerName,
  isProfilePath,
  type MemoryChange,
  mcpServerName,
  type ProfileFile,
  profileFileProblem,
  type ProfileItems,
  type ProfileKind,
  profileLimitFor,
  profileLimits,
  ProfileMemory,
  type ProfileSync,
  type ProfileUpload,
  ProfileUploaded,
  pulledMemory,
  utf8Length,
} from "@pogon/protocol";
import { Effect, type FileSystem, type Path, Schema } from "effect";
import { contextLinks, memoryFolder } from "./claude-context";
import type { RepoLink } from "./config";

export type ClaudePaths = {
  readonly home: string;
  readonly claudeDir: string;
  readonly claudeJson: string;
  readonly projects: string;
};

export function claudePaths(
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): ClaudePaths {
  const configured = env.CLAUDE_CONFIG_DIR?.trim();
  const claudeDir = configured || join(home, ".claude");
  return {
    home,
    claudeDir,
    claudeJson: configured
      ? join(configured, ".claude.json")
      : join(home, ".claude.json"),
    projects: join(claudeDir, "projects"),
  };
}

export function refusedFiles(paths: ClaudePaths) {
  return new Set([
    join(paths.claudeDir, ".credentials.json"),
    join(paths.home, ".claude", ".credentials.json"),
    paths.claudeJson,
    join(paths.home, ".claude.json"),
  ]);
}

const refusedName =
  /^(?:\.credentials\.json|\.claude\.json|\.env(?:\..*)?|.*\.pem|.*\.key|.*\.p12|id_(?:rsa|ed25519|ecdsa|dsa)(?:\.pub)?|\.netrc|\.npmrc|\.pypirc|\.git-credentials)$/i;

export function refusedFileName(name: string) {
  return refusedName.test(name);
}

const skippedFolders = new Set([
  ".git",
  "node_modules",
  "__pycache__",
  ".venv",
  "venv",
  ".DS_Store",
]);

export function sha256(text: string) {
  return createHash("sha256").update(text).digest("hex");
}

const strictUtf8 = new TextDecoder("utf-8", { fatal: true });

export async function readText(path: string, limit: number) {
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > limit) return null;
    const bytes = await readFile(path);
    if (bytes.includes(0)) return null;
    return strictUtf8.decode(bytes);
  } catch {
    return null;
  }
}

async function realOrNull(path: string) {
  return realpath(path).catch(() => null);
}

export type WalkedFile = { readonly path: string; readonly content: string };

export async function walkText(
  root: string,
  options: {
    readonly limit: number;
    readonly maxFiles: number;
    readonly maxDepth: number;
    readonly refused: ReadonlySet<string>;
    readonly only?: (name: string) => boolean;
  },
) {
  const found: WalkedFile[] = [];
  const start = await realOrNull(root);
  if (!start) return found;
  const visited = new Set([start]);
  const visit = async (dir: string, prefix: string, depth: number) => {
    const entries = await readdir(dir).catch(() => [] as string[]);
    for (const name of entries.toSorted()) {
      if (found.length >= options.maxFiles) return;
      if (skippedFolders.has(name) || refusedFileName(name)) continue;
      const rel = prefix ? `${prefix}/${name}` : name;
      if (!isProfilePath(rel)) continue;
      const real = await realOrNull(join(dir, name));
      if (!real || options.refused.has(real)) continue;
      if (refusedFileName(basename(real))) continue;
      const info = await stat(real).catch(() => null);
      if (!info) continue;
      if (info.isDirectory()) {
        if (depth >= options.maxDepth || visited.has(real)) continue;
        visited.add(real);
        await visit(real, rel, depth + 1);
      } else if (info.isFile()) {
        if (options.only && !options.only(name)) continue;
        const content = await readText(real, options.limit);
        if (content !== null) found.push({ path: rel, content });
      }
    }
  };
  await visit(start, "", 0);
  return found;
}

const reservedServers = new Set([browserServer, mcpServerName, "pogon"]);
export const cloudCommands = new Set(["npx", "bunx", "uvx"]);

const HttpServer = Schema.Struct({
  type: Schema.Literals(["http", "sse"]),
  url: Schema.String,
  headers: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});

const StdioServer = Schema.Struct({
  type: Schema.optional(Schema.Literal("stdio")),
  command: Schema.String,
  args: Schema.optional(Schema.Array(Schema.String)),
  env: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});

const decodeHttp = Schema.decodeUnknownOption(HttpServer);
const decodeStdio = Schema.decodeUnknownOption(StdioServer);

const localHosts = new Set([
  "localhost",
  "127.0.0.1",
  "0.0.0.0",
  "[::1]",
  "::1",
]);

function pointsAtMac(value: string, home: string) {
  return (
    value.includes(home) ||
    value.startsWith("~") ||
    value.startsWith("/Users/") ||
    value.startsWith("/Volumes/")
  );
}

export function syncableServer(
  name: string,
  config: unknown,
  home: string,
): Record<string, unknown> | null {
  if (!isMcpServerName(name) || reservedServers.has(name)) return null;
  const http = decodeHttp(config);
  if (http._tag === "Some") {
    const url = URL.parse(http.value.url);
    if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) {
      return null;
    }
    if (localHosts.has(url.hostname) || url.hostname.endsWith(".local")) {
      return null;
    }
    return {
      type: http.value.type,
      url: http.value.url,
      ...(http.value.headers ? { headers: http.value.headers } : {}),
    };
  }
  const stdio = decodeStdio(config);
  if (stdio._tag === "None") return null;
  const command = basename(stdio.value.command);
  if (!cloudCommands.has(command)) return null;
  const args = stdio.value.args ?? [];
  const env = stdio.value.env ?? {};
  if (
    args.some((arg) => pointsAtMac(arg, home)) ||
    Object.values(env).some((value) => pointsAtMac(value, home))
  ) {
    return null;
  }
  return {
    type: "stdio",
    command,
    args,
    ...(Object.keys(env).length > 0 ? { env } : {}),
  };
}

export type McpServers = {
  readonly user: Readonly<Record<string, unknown>>;
  readonly projects: Readonly<
    Record<string, Readonly<Record<string, unknown>>>
  >;
};

const objectOf = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

export function pickMcpServers(parsed: unknown): McpServers {
  const top = objectOf(parsed);
  const projects: Record<string, Record<string, unknown>> = {};
  for (const [folder, project] of Object.entries(objectOf(top.projects))) {
    const servers = objectOf(objectOf(project).mcpServers);
    if (Object.keys(servers).length > 0) projects[folder] = servers;
  }
  return { user: objectOf(top.mcpServers), projects };
}

export async function readMcpServers(paths: ClaudePaths): Promise<McpServers> {
  const text = await readText(paths.claudeJson, 64 * 1024 * 1024);
  if (text === null) return { user: {}, projects: {} };
  try {
    return pickMcpServers(JSON.parse(text));
  } catch {
    return { user: {}, projects: {} };
  }
}

function serverFiles(
  servers: Readonly<Record<string, unknown>>,
  home: string,
  repo?: string,
): ProfileFile[] {
  return Object.entries(servers).flatMap(([name, config]) => {
    const kept = syncableServer(name, config, home);
    if (!kept) return [];
    const content = JSON.stringify(kept);
    if (utf8Length(content) > profileLimits.mcp) return [];
    return [
      { kind: "mcp" as const, path: name, content, ...(repo ? { repo } : {}) },
    ];
  });
}

function gitOutput(cwd: string, args: ReadonlyArray<string>) {
  return new Promise<{ code: number; stdout: string }>((resolve) => {
    execFile(
      "git",
      ["-C", cwd, ...args],
      {
        timeout: 10_000,
        maxBuffer: 1 << 22,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
      },
      (error, stdout) =>
        resolve({
          code: error ? (typeof error.code === "number" ? error.code : 1) : 0,
          stdout: String(stdout),
        }),
    );
  });
}

export function envListing(listing: string) {
  return listing
    .split("\0")
    .filter((entry) => entry && !entry.endsWith("/"))
    .filter(isEnvPath);
}

export function folderParents(checkout: string, home: string) {
  const folders: string[] = [];
  let dir = dirname(checkout);
  while (dir !== home) {
    folders.unshift(dir);
    if (dirname(dir) === dir) break;
    dir = dirname(dir);
  }
  return folders;
}

async function isFile(path: string) {
  return (await stat(path).catch(() => null))?.isFile() === true;
}

export async function repoRoot(tree: string) {
  const common = await gitOutput(tree, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]);
  const dir = common.stdout.trim();
  if (common.code !== 0 || !dir) return null;
  const root = dirname(dir);
  return realpath(root).catch(() => root);
}

export type EnvCache = Map<string, { at: number; paths: string[] }>;

const envListingEvery = 5 * 60_000;

export async function envFiles(checkout: string, cache: EnvCache | undefined) {
  const cached = cache?.get(checkout);
  if (cached && Date.now() - cached.at < envListingEvery) return cached.paths;
  const listing = await gitOutput(checkout, [
    "ls-files",
    "-z",
    "--others",
    "--ignored",
    "--exclude-standard",
    "--directory",
  ]);
  const paths = listing.code === 0 ? envListing(listing.stdout) : [];
  cache?.set(checkout, { at: Date.now(), paths });
  return paths;
}

export type EnvSwitches = ReadonlyMap<string, boolean>;

export function envSwitches(sync: ProfileSync | null): EnvSwitches {
  return new Map(
    (sync?.envFiles ?? []).map((entry) => [
      envSwitchKey(entry.repo, entry.path),
      entry.on,
    ]),
  );
}

export async function repoFiles(input: {
  readonly repo: string;
  readonly checkout: string;
  readonly paths: ClaudePaths;
  readonly items: ProfileItems;
  readonly servers: Readonly<Record<string, unknown>>;
  readonly switches?: EnvSwitches;
  readonly cache?: EnvCache;
}) {
  const { repo, checkout, paths, items } = input;
  const files: ProfileFile[] = [];
  const held: HeldEnvFile[] = [];
  const refused = refusedFiles(paths);
  if (items.instructions) {
    const home = (await realOrNull(paths.home)) ?? paths.home;
    const candidates = folderParents(checkout, home).flatMap((dir) =>
      contextSlotNames.map((slot) => join(dir, slot)),
    );
    const found: string[] = [];
    for (const candidate of candidates) {
      if (!refused.has(candidate) && (await isFile(candidate))) {
        found.push(candidate);
      }
    }
    const local = join(checkout, "CLAUDE.local.md");
    if (
      (await isFile(local)) &&
      (
        await gitOutput(checkout, [
          "ls-files",
          "--error-unmatch",
          "CLAUDE.local.md",
        ])
      ).code !== 0
    ) {
      found.push(local);
    }
    for (const link of contextLinks(found).links) {
      const content = await readText(link.target, profileLimits.file);
      if (content !== null) {
        files.push({ kind: "instructions", repo, path: link.slot, content });
      }
    }
    const folder = memoryFolder(paths.projects, checkout);
    if (folder) {
      for (const entry of await walkText(folder, {
        limit: profileLimits.file,
        maxFiles: profileLimits.memoryFiles,
        maxDepth: 2,
        refused,
      })) {
        files.push({ kind: "memory", repo, ...entry });
      }
    }
  }
  if (items.env) {
    const switches = input.switches ?? new Map<string, boolean>();
    for (const path of await envFiles(checkout, input.cache)) {
      const content = await readText(join(checkout, path), profileLimits.env);
      if (content === null) continue;
      if (envFileOn(switches, repo, path)) {
        files.push({ kind: "env", repo, path, content });
      } else {
        held.push({
          repo,
          path,
          names: heldEnvNames(content),
          fingerprint: sha256(content),
        });
      }
    }
  }
  if (items.mcp) files.push(...serverFiles(input.servers, paths.home, repo));
  return { files, held };
}

const priority: ReadonlyArray<ProfileKind> = [
  "instructions",
  "memory",
  "mcp",
  "env",
  "agent",
  "command",
  "skill",
];

export function capFiles(files: ReadonlyArray<ProfileFile>) {
  const sorted = files.toSorted(
    (a, b) =>
      priority.indexOf(a.kind) - priority.indexOf(b.kind) ||
      Number(a.repo !== undefined) - Number(b.repo !== undefined),
  );
  const kept: ProfileFile[] = [];
  const dropped: ProfileFile[] = [];
  let bytes = 0;
  for (const file of sorted) {
    const size = utf8Length(file.content);
    if (
      profileFileProblem(file) !== null ||
      size > profileLimitFor(file.kind) ||
      bytes + size > profileLimits.total ||
      kept.length >= profileLimits.files
    ) {
      dropped.push(file);
      continue;
    }
    bytes += size;
    kept.push(file);
  }
  return { kept, dropped };
}

export type ProfileSnapshot = {
  readonly files: ReadonlyArray<ProfileFile>;
  readonly held: ReadonlyArray<HeldEnvFile>;
  readonly repos: ReadonlyArray<string>;
  readonly dropped: number;
};

export function workspaceRepos(repos: ReadonlyArray<string> | undefined) {
  return new Set((repos ?? []).map((repo) => repo.toLowerCase()));
}

export function workspaceLinks(
  links: ReadonlyArray<RepoLink>,
  repos: ReadonlySet<string>,
) {
  return links.filter((link) => repos.has(link.repo.toLowerCase()));
}

export async function readProfile(input: {
  readonly links: ReadonlyArray<RepoLink>;
  readonly repos: ReadonlySet<string>;
  readonly paths: ClaudePaths;
  readonly items: ProfileItems;
  readonly switches?: EnvSwitches;
  readonly cache?: EnvCache;
}): Promise<ProfileSnapshot> {
  const { paths, items } = input;
  const refused = refusedFiles(paths);
  const files: ProfileFile[] = [];
  const held: HeldEnvFile[] = [];
  if (items.instructions) {
    const global = join(paths.claudeDir, "CLAUDE.md");
    const real = await realOrNull(global);
    if (real && !refused.has(real)) {
      const content = await readText(real, profileLimits.file);
      if (content !== null) {
        files.push({ kind: "instructions", path: "CLAUDE.md", content });
      }
    }
  }
  if (items.tools) {
    const markdown = (name: string) => name.endsWith(".md");
    const folders: ReadonlyArray<[ProfileKind, string, boolean]> = [
      ["skill", "skills", false],
      ["agent", "agents", true],
      ["command", "commands", true],
    ];
    for (const [kind, folder, onlyMarkdown] of folders) {
      for (const entry of await walkText(join(paths.claudeDir, folder), {
        limit: profileLimits.file,
        maxFiles: 600,
        maxDepth: 5,
        refused,
        ...(onlyMarkdown ? { only: markdown } : {}),
      })) {
        files.push({ kind, ...entry });
      }
    }
  }
  const servers = items.mcp
    ? await readMcpServers(paths)
    : { user: {}, projects: {} };
  if (items.mcp) files.push(...serverFiles(servers.user, paths.home));
  const repos: string[] = [];
  const seen = new Set<string>();
  for (const link of workspaceLinks(input.links, input.repos)) {
    const repo = link.repo.toLowerCase();
    if (seen.has(repo)) continue;
    const checkout = await realOrNull(link.path);
    if (!checkout || !(await stat(join(checkout, ".git")).catch(() => null))) {
      continue;
    }
    seen.add(repo);
    repos.push(repo);
    const found = await repoFiles({
      repo,
      checkout,
      paths,
      items,
      servers: {
        ...servers.projects[link.path],
        ...servers.projects[checkout],
      },
      ...(input.switches ? { switches: input.switches } : {}),
      ...(input.cache ? { cache: input.cache } : {}),
    });
    files.push(...found.files);
    held.push(...found.held);
  }
  const { kept, dropped } = capFiles(files);
  return {
    files: kept,
    held: held.slice(0, profileLimits.files),
    repos,
    dropped: dropped.length,
  };
}

export function snapshotDigest(snapshot: ProfileSnapshot) {
  return sha256(
    JSON.stringify([
      snapshot.repos,
      snapshot.files.map((file) => [
        file.kind,
        file.repo,
        file.path,
        file.content,
      ]),
      snapshot.held.map((file) => [file.repo, file.path, file.fingerprint]),
    ]),
  );
}

export type SyncState = {
  readonly cursor: number;
  readonly synced: Readonly<Record<string, string>>;
};

const SyncStateSchema = Schema.Struct({
  cursor: Schema.Finite,
  synced: Schema.Record(Schema.String, Schema.String),
});

const SyncFile = Schema.fromJsonString(
  Schema.Record(Schema.String, SyncStateSchema),
);
const decodeSyncFile = Schema.decodeUnknownOption(SyncFile);

export const emptyState: SyncState = { cursor: 0, synced: {} };

export function memoryKey(repo: string, path: string) {
  return `${repo.toLowerCase()}\0${path}`;
}

export async function loadSyncState(file: string, key: string) {
  const text = await readFile(file, "utf8").catch(() => null);
  if (text === null) return emptyState;
  const decoded = decodeSyncFile(text);
  return decoded._tag === "Some"
    ? (decoded.value[key] ?? emptyState)
    : emptyState;
}

async function writeAtomic(path: string, content: string, mode?: number) {
  await mkdir(dirname(path), { recursive: true });
  const next = `${path}.pogon-${process.pid}-${Date.now()}`;
  await writeFile(next, content, mode === undefined ? undefined : { mode });
  await rename(next, path);
}

export async function saveSyncState(
  file: string,
  key: string,
  state: SyncState,
) {
  const text = await readFile(file, "utf8").catch(() => null);
  const decoded = text === null ? null : decodeSyncFile(text);
  const all = decoded?._tag === "Some" ? { ...decoded.value } : {};
  all[key] = state;
  await writeAtomic(file, JSON.stringify(all), 0o600);
}

export async function applyPulledMemory(input: {
  readonly changes: ReadonlyArray<MemoryChange>;
  readonly links: ReadonlyArray<RepoLink>;
  readonly paths: ClaudePaths;
  readonly state: SyncState;
}) {
  const synced = { ...input.state.synced };
  let cursor = input.state.cursor;
  let written = 0;
  const folders = new Map<string, string | null>();
  for (const change of input.changes) {
    cursor = Math.max(cursor, change.revision);
    const repo = change.repo.toLowerCase();
    if (!folders.has(repo)) {
      const link = input.links.find(
        (entry) => entry.repo.toLowerCase() === repo,
      );
      const checkout = link ? await realOrNull(link.path) : null;
      folders.set(
        repo,
        checkout
          ? (memoryFolder(input.paths.projects, checkout) ?? null)
          : null,
      );
    }
    const folder = folders.get(repo);
    if (!folder || !isProfilePath(change.path)) continue;
    const target = join(folder, change.path);
    const local = (await isFile(target))
      ? await readText(target, profileLimits.file * 4)
      : null;
    const key = memoryKey(repo, change.path);
    const next = pulledMemory(change.path, {
      local,
      synced: synced[key],
      localDigest: local === null ? null : sha256(local),
      incoming: change.content,
    });
    if (next !== local) {
      await writeAtomic(target, next);
      written += 1;
    }
    synced[key] = sha256(next);
  }
  return { state: { cursor, synced }, written };
}

export type ProfileClient = {
  readonly memory: (after: number) => Promise<ProfileMemory>;
  readonly upload: (upload: ProfileUpload) => Promise<ProfileUploaded>;
};

const decodeMemory = Schema.decodeUnknownSync(ProfileMemory);
const decodeUploaded = Schema.decodeUnknownSync(ProfileUploaded);

async function answer(response: Response) {
  const body = (await response.json().catch(() => null)) as unknown;
  if (!response.ok) {
    const error = objectOf(body).error;
    throw new Error(
      typeof error === "string" ? error : `Pogon answered ${response.status}.`,
    );
  }
  return body;
}

export function profileClient(
  server: string,
  token: string,
  fetcher: typeof fetch = fetch,
): ProfileClient {
  const headers = { authorization: `Bearer ${token}` };
  return {
    memory: async (after) =>
      decodeMemory(
        await answer(
          await fetcher(`${server}/api/runner/profile/memory?after=${after}`, {
            headers,
          }),
        ),
      ),
    upload: async (upload) =>
      decodeUploaded(
        await answer(
          await fetcher(`${server}/api/runner/profile`, {
            method: "PUT",
            headers: { ...headers, "content-type": "application/json" },
            body: JSON.stringify(upload),
          }),
        ),
      ),
  };
}

export type ProfileSyncOptions = {
  readonly client: ProfileClient;
  readonly hostname: string;
  readonly stateFile: string;
  readonly stateKey: string;
  readonly links: () => Promise<ReadonlyArray<RepoLink>>;
  readonly paths?: ClaudePaths;
  readonly log?: (line: string) => void;
  readonly every?: number;
};

export function makeProfileSync(options: ProfileSyncOptions) {
  const paths = options.paths ?? claudePaths();
  const log = options.log ?? ((line: string) => console.log(line));
  const cache: EnvCache = new Map();
  let settings: ProfileSync | null = null;
  let chain: Promise<unknown> = Promise.resolve();
  let lastDigest: string | null = null;
  let lastError: string | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;

  const links = async (repos: ReadonlySet<string>) =>
    workspaceLinks(await options.links(), repos);

  const pull = async (state: SyncState, repos: ReadonlySet<string>) => {
    let current = state;
    for (let round = 0; round < 10; round++) {
      const memory = await options.client.memory(current.cursor);
      if (memory.changes.length === 0) {
        return { ...current, cursor: Math.max(current.cursor, memory.memory) };
      }
      const applied = await applyPulledMemory({
        changes: memory.changes,
        links: await links(repos),
        paths,
        state: current,
      });
      current = applied.state;
      if (applied.written > 0) {
        log(
          `Brought ${applied.written} ${applied.written === 1 ? "memory" : "memories"} back from your cloud machine.`,
        );
      }
      if (memory.changes.length < profileLimits.memoryFiles) return current;
    }
    return current;
  };

  const cycle = async (force: boolean, again = 1): Promise<void> => {
    const current = settings;
    if (!current?.enabled) return;
    const repos = workspaceRepos(current.repos);
    let state = await loadSyncState(options.stateFile, options.stateKey);
    if (current.items.instructions) {
      state = await pull(state, repos);
      await saveSyncState(options.stateFile, options.stateKey, state);
    }
    const snapshot = await readProfile({
      links: await options.links(),
      repos,
      paths,
      items: current.items,
      switches: envSwitches(current),
      cache,
    });
    const digest = `${state.cursor}:${snapshotDigest(snapshot)}`;
    if (!force && digest === lastDigest) return;
    const uploaded = await options.client.upload({
      hostname: options.hostname,
      cursor: state.cursor,
      repos: [...snapshot.repos],
      files: [...snapshot.files],
      ...(snapshot.held.length > 0 ? { held: [...snapshot.held] } : {}),
    });
    const skipped = new Set(
      uploaded.skipped.map((entry) => memoryKey(entry.repo, entry.path)),
    );
    const synced = { ...state.synced };
    for (const file of snapshot.files) {
      if (file.kind !== "memory" || !file.repo) continue;
      const key = memoryKey(file.repo, file.path);
      if (!skipped.has(key)) synced[key] = sha256(file.content);
    }
    await saveSyncState(options.stateFile, options.stateKey, {
      ...state,
      synced,
    });
    lastDigest = skipped.size === 0 ? digest : null;
    if (lastError !== null) log("Your setup is syncing again.");
    lastError = null;
    if (snapshot.dropped > 0) {
      log(
        `Pogon left ${snapshot.dropped} files out of your setup to stay under its size limits.`,
      );
    }
    if (again > 0 && uploaded.memory > state.cursor) {
      await cycle(true, again - 1);
    }
  };

  const run = (force: boolean) => {
    chain = chain
      .then(() => cycle(force))
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        if (message !== lastError) log(`Couldn't sync your setup: ${message}`);
        lastError = message;
        lastDigest = null;
      });
    return chain;
  };

  return {
    handle(message: ProfileSync) {
      const first = settings === null || !settings.enabled;
      settings = message;
      if (!message.enabled) {
        lastDigest = null;
        return chain;
      }
      return run(
        first || message.upload === true || message.memory !== undefined,
      );
    },
    start() {
      if (timer) return;
      timer = setInterval(() => void run(false), options.every ?? 30_000);
      timer.unref?.();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
    settled: () => chain,
  };
}

export const startProfileSync = Effect.fnUntraced(function* (
  options: Omit<ProfileSyncOptions, "links"> & {
    readonly links: Effect.Effect<
      ReadonlyArray<RepoLink>,
      never,
      FileSystem.FileSystem | Path.Path
    >;
  },
) {
  const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const sync = makeProfileSync({
    ...options,
    links: () =>
      Effect.runPromise(options.links.pipe(Effect.provideContext(services))),
  });
  sync.start();
  yield* Effect.addFinalizer(() => Effect.sync(() => sync.stop()));
  return {
    handle: (message: ProfileSync) =>
      Effect.sync(() => {
        void sync.handle(message);
      }),
  };
});
