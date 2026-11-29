import { execFile } from "node:child_process";
import {
  appendFile,
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  rename,
  rm,
  rmdir,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  browserServer,
  CloudMemory,
  type CloudMemoryFile,
  CloudProfile,
  contextSlotNames,
  isEnvPath,
  isMcpServerName,
  isProfilePath,
  mcpServerName,
  profileLimits,
  reservedVariable,
} from "@pogon/protocol";
import { Effect, Redacted, Schema } from "effect";
import { memoryFolder } from "./claude-context";
import { envSecrets, type Secret } from "./mask";
import { ensurePrivateDir, privateRoot, rootPath } from "./private-dir";
import { repoRoot, sha256, walkText } from "./profile";

export const cloudEnvRoot = privateRoot("env");

export const setupManifest = ".pogon-setup.json";
export const linksManifest = ".pogon-env.json";

export type CloudTree = { readonly repo: string; readonly path: string };

export type CloudMemoryState = {
  readonly folder: string;
  readonly repo: string;
  readonly given: ReadonlyMap<string, string>;
  readonly written: ReadonlyMap<string, string>;
};

export type CloudSetup = {
  readonly taskId: string;
  readonly envDir: string;
  readonly variables: Readonly<Record<string, string>>;
  readonly secrets: ReadonlyArray<Secret>;
  readonly mcpFile?: string;
  readonly connectors: boolean;
  readonly memory?: CloudMemoryState;
  readonly links: ReadonlyArray<string>;
  readonly linksFile?: string;
  readonly note?: string;
};

export type Which = (command: string) => string | null;

export const defaultWhich: Which = (command) =>
  typeof Bun === "undefined" ? null : Bun.which(command);

const decodeProfile = Schema.decodeUnknownSync(CloudProfile);
const encodeMemory = Schema.encodeSync(CloudMemory);
const decodeManifest = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Schema.String)),
);

export type ProfileSource = { readonly url: string; readonly token: string };

export async function fetchCloudProfile(
  source: ProfileSource,
  taskId: string,
  fetcher: typeof fetch = fetch,
) {
  const response = await fetcher(
    `${source.url}/api/runner/profile?task=${encodeURIComponent(taskId)}`,
    { headers: { authorization: `Bearer ${source.token}` } },
  );
  if (!response.ok) throw new Error(`Pogon answered ${response.status}.`);
  return decodeProfile(await response.json());
}

export async function postCloudMemory(
  source: ProfileSource,
  memory: CloudMemory,
  fetcher: typeof fetch = fetch,
) {
  const response = await fetcher(`${source.url}/api/runner/profile/memory`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${source.token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(encodeMemory(memory)),
  });
  if (!response.ok) throw new Error(`Pogon answered ${response.status}.`);
}

function inside(root: string, path: string) {
  const rel = relative(root, path);
  return (
    rel !== "" &&
    !rel.startsWith(`..${sep}`) &&
    rel !== ".." &&
    !isAbsolute(rel)
  );
}

async function writeAtomic(path: string, content: string, mode = 0o644) {
  await mkdir(dirname(path), { recursive: true });
  const next = `${path}.pogon-${process.pid}-${Date.now()}`;
  await writeFile(next, content, { mode });
  await rename(next, path);
  if (content.startsWith("#!")) await chmod(path, 0o755);
}

async function removeEmptyParents(path: string, root: string) {
  let dir = dirname(path);
  while (inside(root, dir)) {
    const left = await readdir(dir).catch(() => ["?"]);
    if (left.length > 0) return;
    await rmdir(dir).catch(() => undefined);
    dir = dirname(dir);
  }
}

let managing: Promise<unknown> = Promise.resolve();

function serially<T>(work: () => Promise<T>) {
  const next = managing.then(work, work);
  managing = next.catch(() => undefined);
  return next;
}

export async function manageFiles(
  root: string,
  wanted: ReadonlyMap<string, string>,
) {
  return serially(async () => {
    const manifest = join(root, setupManifest);
    const text = await readFile(manifest, "utf8").catch(() => null);
    const decoded = text === null ? null : decodeManifest(text);
    const before = decoded?._tag === "Some" ? decoded.value : [];
    for (const rel of before) {
      if (wanted.has(rel) || !isProfilePath(rel)) continue;
      const path = join(root, rel);
      if (!inside(root, path)) continue;
      await rm(path, { force: true });
      await removeEmptyParents(path, root);
    }
    for (const [rel, content] of wanted) {
      const path = join(root, rel);
      if (!isProfilePath(rel) || !inside(root, path)) continue;
      await writeAtomic(path, content);
    }
    if (wanted.size === 0 && before.length === 0) return 0;
    if (wanted.size === 0) await rm(manifest, { force: true });
    else await writeAtomic(manifest, JSON.stringify([...wanted.keys()]));
    return wanted.size;
  });
}

const folders = {
  skill: "skills",
  agent: "agents",
  command: "commands",
} as const;

export function globalFiles(profile: CloudProfile | null) {
  const wanted = new Map<string, string>();
  if (!profile?.enabled) return wanted;
  for (const file of profile.files) {
    if (file.repo) continue;
    if (file.kind === "instructions" && profile.items.instructions) {
      wanted.set("CLAUDE.md", file.content);
    } else if (
      (file.kind === "skill" ||
        file.kind === "agent" ||
        file.kind === "command") &&
      profile.items.tools
    ) {
      wanted.set(`${folders[file.kind]}/${file.path}`, file.content);
    }
  }
  return wanted;
}

export function taskInstructions(
  profile: CloudProfile | null,
  repo: string | undefined,
) {
  const wanted = new Map<string, string>();
  if (!profile?.enabled || !profile.items.instructions || !repo) return wanted;
  const key = repo.toLowerCase();
  for (const file of profile.files) {
    if (
      file.kind === "instructions" &&
      file.repo?.toLowerCase() === key &&
      contextSlotNames.some((slot) => slot === file.path)
    ) {
      wanted.set(file.path, file.content);
    }
  }
  return wanted;
}

const reservedServers = new Set([browserServer, mcpServerName, "pogon"]);

export function mcpServers(
  profile: CloudProfile,
  repos: ReadonlyArray<string>,
  which: Which,
) {
  const keys = new Set(repos.map((repo) => repo.toLowerCase()));
  const servers: Record<string, unknown> = {};
  const skipped: string[] = [];
  const ordered = profile.files
    .filter((file) => file.kind === "mcp")
    .toSorted((a, b) => Number(Boolean(a.repo)) - Number(Boolean(b.repo)));
  for (const file of ordered) {
    if (file.repo && !keys.has(file.repo.toLowerCase())) continue;
    if (!isMcpServerName(file.path) || reservedServers.has(file.path)) continue;
    let config: unknown;
    try {
      config = JSON.parse(file.content);
    } catch {
      continue;
    }
    if (config === null || typeof config !== "object") continue;
    const command = (config as { command?: unknown }).command;
    if (typeof command === "string" && !which(command)) {
      skipped.push(file.path);
      continue;
    }
    servers[file.path] = config;
  }
  return { servers, skipped };
}

export function cloudVariables(
  profile: CloudProfile,
  repos: ReadonlyArray<string>,
) {
  const keys = new Set(repos.map((repo) => repo.toLowerCase()));
  const variables: Record<string, string> = {};
  const ordered = profile.variables.toSorted(
    (a, b) => Number(Boolean(a.repo)) - Number(Boolean(b.repo)),
  );
  for (const variable of ordered) {
    if (variable.repo && !keys.has(variable.repo.toLowerCase())) continue;
    if (reservedVariable(variable.name)) continue;
    variables[variable.name] = Redacted.value(variable.value);
  }
  return variables;
}

function gitIn(cwd: string, args: ReadonlyArray<string>) {
  return new Promise<{ code: number; stdout: string }>((done) => {
    execFile(
      "git",
      ["-C", cwd, ...args],
      { timeout: 10_000 },
      (error, stdout) =>
        done({
          code: error ? (typeof error.code === "number" ? error.code : 1) : 0,
          stdout: String(stdout).trim(),
        }),
    );
  });
}

async function ensureIgnored(tree: string, rel: string) {
  const ignored = await gitIn(tree, ["check-ignore", "-q", "--", rel]);
  if (ignored.code === 0) return;
  const exclude = await gitIn(tree, [
    "rev-parse",
    "--git-path",
    "info/exclude",
  ]);
  if (exclude.code !== 0 || !exclude.stdout) return;
  const file = resolve(tree, exclude.stdout);
  await mkdir(dirname(file), { recursive: true });
  const current = await readFile(file, "utf8").catch(() => "");
  const line = `/${rel}`;
  if (current.split("\n").includes(line)) return;
  await appendFile(
    file,
    `${current && !current.endsWith("\n") ? "\n" : ""}${line}\n`,
  );
}

export async function linkEnvFiles(
  profile: CloudProfile,
  envDir: string,
  trees: ReadonlyArray<CloudTree>,
) {
  const links: string[] = [];
  const files = join(envDir, "files");
  for (const [index, tree] of trees.entries()) {
    const key = tree.repo.toLowerCase();
    for (const file of profile.files) {
      if (file.kind !== "env" || file.repo?.toLowerCase() !== key) continue;
      if (!isEnvPath(file.path)) continue;
      const target = join(files, String(index), file.path);
      const link = join(tree.path, file.path);
      if (!inside(tree.path, link)) continue;
      const found = await lstat(link).catch(() => null);
      if (found && !found.isSymbolicLink()) continue;
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      await writeFile(target, file.content, { mode: 0o600 });
      if (found) await unlink(link).catch(() => undefined);
      await mkdir(dirname(link), { recursive: true });
      await symlink(target, link);
      links.push(link);
      await ensureIgnored(tree.path, file.path);
    }
  }
  return links;
}

async function readManifest(file: string) {
  const text = await readFile(file, "utf8").catch(() => null);
  const decoded = text === null ? null : decodeManifest(text);
  return decoded?._tag === "Some" ? decoded.value : [];
}

export async function unlinkEnvFiles(
  links: ReadonlyArray<string>,
  envRoot: string,
) {
  for (const link of links) {
    const found = await lstat(link).catch(() => null);
    if (!found?.isSymbolicLink()) continue;
    const target = await readlink(link).catch(() => "");
    if (target.startsWith(`${envRoot}${sep}`)) {
      await unlink(link).catch(() => undefined);
    }
  }
}

export async function memorySnapshot(folder: string) {
  const files = await walkText(folder, {
    limit: profileLimits.file,
    maxFiles: profileLimits.memoryFiles,
    maxDepth: 2,
    refused: new Set(),
  });
  return new Map(files.map((file) => [file.path, file.content]));
}

export async function writeMemory(
  profile: CloudProfile,
  folder: string,
  repo: string,
): Promise<CloudMemoryState> {
  const key = repo.toLowerCase();
  const given = new Map<string, string>();
  for (const file of profile.files) {
    if (file.kind === "memory" && file.repo?.toLowerCase() === key) {
      given.set(file.path, file.content);
    }
  }
  for (const [path, content] of given) {
    const target = join(folder, path);
    if (isProfilePath(path) && inside(folder, target)) {
      await writeAtomic(target, content);
    }
  }
  const written = new Map(
    [...(await memorySnapshot(folder))].map(([path, content]) => [
      path,
      sha256(content),
    ]),
  );
  return { folder, repo: key, given, written };
}

export async function memoryChanges(state: CloudMemoryState) {
  const now = await memorySnapshot(state.folder);
  const changes: CloudMemoryFile[] = [];
  for (const [path, content] of now) {
    if (state.written.get(path) === sha256(content)) continue;
    const given = state.given.get(path);
    changes.push({
      path,
      content,
      ...(given !== undefined ? { base: sha256(given) } : {}),
    });
  }
  return changes;
}

export function knownSecrets(
  profile: CloudProfile,
  repos: ReadonlyArray<string>,
  variables: Readonly<Record<string, string>>,
): Secret[] {
  const keys = new Set(repos.map((repo) => repo.toLowerCase()));
  return [
    ...Object.entries(variables).map(([name, value]) => ({ name, value })),
    ...profile.files.flatMap((file) =>
      file.kind === "env" && keys.has(file.repo?.toLowerCase() ?? "")
        ? envSecrets(file.content)
        : [],
    ),
  ];
}

function counted(count: number, one: string, many: string) {
  return count > 0 ? [`${count} ${count === 1 ? one : many}`] : [];
}

function joined(parts: ReadonlyArray<string>) {
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

export function setupNote(input: {
  readonly memories: number;
  readonly instructions: number;
  readonly skills: number;
  readonly agents: number;
  readonly commands: number;
  readonly servers: number;
  readonly envFiles: number;
  readonly variables: number;
  readonly skippedServers: ReadonlyArray<string>;
}) {
  const parts = [
    ...counted(input.memories, "memory", "memories"),
    ...counted(input.instructions, "instruction file", "instruction files"),
    ...counted(input.skills, "skill", "skills"),
    ...counted(input.agents, "agent", "agents"),
    ...counted(input.commands, "command", "commands"),
    ...counted(input.servers, "MCP server", "MCP servers"),
    ...counted(input.envFiles, ".env file", ".env files"),
    ...counted(input.variables, "variable", "variables"),
  ];
  const lines =
    parts.length > 0 ? [`Using your Mac's setup: ${joined(parts)}.`] : [];
  if (input.skippedServers.length > 0) {
    lines.push(
      `${joined(input.skippedServers)} can't start on the cloud machine, since its command isn't installed there.`,
    );
  }
  return lines.join(" ");
}

export type ApplyInput = {
  readonly profile: CloudProfile | null;
  readonly taskId: string;
  readonly taskFolder: string;
  readonly trees: ReadonlyArray<CloudTree>;
  readonly claudeDir?: string;
  readonly projects?: string;
  readonly envRoot?: string;
  readonly which?: Which;
};

export function cloudClaudeDir(env: NodeJS.ProcessEnv = process.env) {
  return env.CLAUDE_CONFIG_DIR?.trim() || join(homedir(), ".claude");
}

export async function applyCloudProfile(
  input: ApplyInput,
): Promise<CloudSetup> {
  const claudeDir = input.claudeDir ?? cloudClaudeDir();
  const projects = input.projects ?? join(claudeDir, "projects");
  const envDir = join(input.envRoot ?? rootPath(cloudEnvRoot), input.taskId);
  const profile = input.profile;
  const [primary] = input.trees;
  const repos = input.trees.map((tree) => tree.repo);
  const global = globalFiles(profile);
  await manageFiles(claudeDir, global);
  const slots = taskInstructions(profile, primary?.repo);
  if (primary) await manageFiles(input.taskFolder, slots);
  const off: CloudSetup = {
    taskId: input.taskId,
    envDir,
    variables: {},
    secrets: [],
    connectors: false,
    links: [],
  };
  const linked = join(input.taskFolder, linksManifest);
  await unlinkEnvFiles(await readManifest(linked), envDir);
  await rm(linked, { force: true });
  await rm(envDir, { recursive: true, force: true });
  if (!profile?.enabled) return off;
  if (input.envRoot) await mkdir(envDir, { recursive: true, mode: 0o700 });
  else await ensurePrivateDir(cloudEnvRoot, input.taskId);
  let memory: CloudMemoryState | undefined;
  if (profile.items.instructions && primary) {
    const root = await repoRoot(primary.path);
    const folder = root ? memoryFolder(projects, root) : undefined;
    if (folder) memory = await writeMemory(profile, folder, primary.repo);
  }
  const links = profile.items.env
    ? await linkEnvFiles(profile, envDir, input.trees)
    : [];
  if (links.length > 0) await writeAtomic(linked, JSON.stringify(links));
  const variables = profile.items.env ? cloudVariables(profile, repos) : {};
  const which = input.which ?? defaultWhich;
  const mcp = profile.items.mcp
    ? mcpServers(profile, repos, which)
    : { servers: {}, skipped: [] };
  let mcpFile: string | undefined;
  if (Object.keys(mcp.servers).length > 0) {
    mcpFile = join(envDir, "mcp.json");
    await writeFile(mcpFile, JSON.stringify({ mcpServers: mcp.servers }), {
      mode: 0o600,
    });
  }
  const tools = [...global.keys()];
  const note = setupNote({
    memories: memory?.given.size ?? 0,
    instructions: (global.has("CLAUDE.md") ? 1 : 0) + slots.size,
    skills: new Set(
      tools
        .filter((rel) => rel.startsWith("skills/"))
        .map((rel) => rel.split("/")[1]),
    ).size,
    agents: tools.filter((rel) => rel.startsWith("agents/")).length,
    commands: tools.filter((rel) => rel.startsWith("commands/")).length,
    servers: Object.keys(mcp.servers).length,
    envFiles: links.length,
    variables: Object.keys(variables).length,
    skippedServers: mcp.skipped,
  });
  return {
    taskId: input.taskId,
    envDir,
    variables,
    secrets: profile.items.env ? knownSecrets(profile, repos, variables) : [],
    connectors: profile.items.mcp,
    links,
    ...(links.length > 0 ? { linksFile: linked } : {}),
    ...(mcpFile ? { mcpFile } : {}),
    ...(memory ? { memory } : {}),
    ...(note ? { note } : {}),
  };
}

export async function finishCloudSetup(
  setup: CloudSetup,
  post?: (memory: CloudMemory) => Promise<void>,
) {
  await unlinkEnvFiles(setup.links, setup.envDir);
  if (setup.linksFile) await rm(setup.linksFile, { force: true });
  await rm(setup.envDir, { recursive: true, force: true });
  if (!setup.memory || !post) return 0;
  const changes = await memoryChanges(setup.memory);
  for (
    let start = 0;
    start < changes.length;
    start += profileLimits.memoryFiles
  ) {
    await post({
      task: setup.taskId,
      repo: setup.memory.repo,
      files: changes.slice(start, start + profileLimits.memoryFiles),
    });
  }
  return changes.length;
}

export async function clearCloudEnv(root = rootPath(cloudEnvRoot)) {
  await rm(root, { recursive: true, force: true });
}

export const setupUnavailable =
  "Pogon couldn't load your setup for this run, so it uses what's already on the cloud machine.";

export const setupNoteFile = ".pogon-setup-note";

export const newSetupNote = (folder: string, note: string | undefined) =>
  Effect.promise(async (): Promise<string | undefined> => {
    if (!note || note === setupUnavailable) return note;
    const file = join(folder, setupNoteFile);
    const shown = await readFile(file, "utf8").catch(() => null);
    if (shown === note) return undefined;
    await mkdir(folder, { recursive: true })
      .then(() => writeFile(file, note))
      .catch(() => undefined);
    return note;
  });

export const cloudSetup = (
  source: ProfileSource | undefined,
  input: Omit<ApplyInput, "profile">,
) =>
  Effect.promise(async (): Promise<{ setup?: CloudSetup; note?: string }> => {
    if (!source) return {};
    let profile: CloudProfile;
    try {
      profile = await fetchCloudProfile(source, input.taskId);
    } catch {
      return { note: setupUnavailable };
    }
    try {
      const setup = await applyCloudProfile({ ...input, profile });
      return { setup, ...(setup.note ? { note: setup.note } : {}) };
    } catch {
      return { note: setupUnavailable };
    }
  });

export const endCloudSetup = (
  source: ProfileSource | undefined,
  setup: CloudSetup,
) =>
  Effect.promise(async () => {
    try {
      await finishCloudSetup(
        setup,
        source ? (memory) => postCloudMemory(source, memory) : undefined,
      );
    } catch {
      await rm(setup.envDir, { recursive: true, force: true }).catch(
        () => undefined,
      );
    }
  });

export const clearCloudSetups = Effect.promise(() =>
  clearCloudEnv().catch(() => undefined),
);
