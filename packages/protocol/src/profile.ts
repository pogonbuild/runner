import { Schema } from "effect";

export const profileSyncFeature = "profile-sync";

export const profileKinds = [
  "instructions",
  "memory",
  "skill",
  "agent",
  "command",
  "env",
  "mcp",
] as const;
export const ProfileKind = Schema.Literals(profileKinds);
export type ProfileKind = typeof ProfileKind.Type;

export const profileItems = ["instructions", "tools", "mcp", "env"] as const;
export const ProfileItem = Schema.Literals(profileItems);
export type ProfileItem = typeof ProfileItem.Type;

export const ProfileItems = Schema.Struct({
  instructions: Schema.Boolean,
  tools: Schema.Boolean,
  mcp: Schema.Boolean,
  env: Schema.Boolean,
});
export type ProfileItems = typeof ProfileItems.Type;

export const allProfileItems: ProfileItems = {
  instructions: true,
  tools: true,
  mcp: true,
  env: true,
};

export function profileItemFor(kind: ProfileKind | "variable"): ProfileItem {
  switch (kind) {
    case "instructions":
    case "memory":
      return "instructions";
    case "skill":
    case "agent":
    case "command":
      return "tools";
    case "mcp":
      return "mcp";
    case "env":
    case "variable":
      return "env";
  }
}

export const profileLimits = {
  file: 256 * 1024,
  env: 64 * 1024,
  mcp: 16 * 1024,
  total: 4 * 1024 * 1024,
  files: 2000,
  variables: 200,
  value: 32 * 1024,
  memoryFiles: 200,
} as const;

export function profileLimitFor(kind: ProfileKind) {
  if (kind === "env") return profileLimits.env;
  if (kind === "mcp") return profileLimits.mcp;
  return profileLimits.file;
}

export const contextSlotNames = [
  "CLAUDE.md",
  ".claude/CLAUDE.md",
  "CLAUDE.local.md",
] as const;

const repoPattern = /^[\w-][\w.-]{0,99}\/(?!\.{1,2}$)[\w.-]{1,100}$/;
const segmentPattern = /^[\w.@+ -]{1,128}$/;
const serverPattern = /^[\w.-]{1,64}$/;
const variablePattern = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const digestPattern = /^[0-9a-f]{64}$/;

export function isProfileRepo(repo: string) {
  return repoPattern.test(repo);
}

export function isProfilePath(path: string) {
  if (path.length === 0 || path.length > 300) return false;
  const segments = path.split("/");
  if (segments.length > 8) return false;
  return segments.every(
    (segment) =>
      segment !== "." && segment !== ".." && segmentPattern.test(segment),
  );
}

export function isEnvPath(path: string) {
  if (!isProfilePath(path)) return false;
  const name = path.split("/").at(-1) ?? "";
  return name === ".env" || name.startsWith(".env.");
}

const productionParts = new Set(["prod", "production", "live"]);

export function productionEnvFile(path: string) {
  const name = path.split("/").at(-1) ?? "";
  return name
    .toLowerCase()
    .split(/[._-]/)
    .some((part) => productionParts.has(part));
}

export function isMcpServerName(name: string) {
  return serverPattern.test(name);
}

const reservedVariables = new Set([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "PWD",
  "OLDPWD",
  "LANG",
  "TERM",
  "TMPDIR",
  "HOSTNAME",
  "NODE_OPTIONS",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "CURL_CA_BUNDLE",
  "REQUESTS_CA_BUNDLE",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "BASH_ENV",
  "ENV",
  "GITHUB_TOKEN",
  "DISABLE_AUTOUPDATER",
  "CLAUDECODE",
]);

const reservedPrefixes = [
  "ANTHROPIC_",
  "CLAUDE_",
  "POGON_",
  "GH_",
  "GIT_",
  "LD_",
  "DYLD_",
  "BUN_",
];

export function reservedVariable(name: string) {
  const upper = name.toUpperCase();
  return (
    reservedVariables.has(upper) ||
    reservedPrefixes.some((prefix) => upper.startsWith(prefix))
  );
}

export function variableProblem(name: string) {
  if (!variablePattern.test(name)) {
    return "Use letters, digits and underscores, starting with a letter or underscore.";
  }
  if (reservedVariable(name)) {
    return `Pogon sets ${name} itself, so it can't be a variable here.`;
  }
  return null;
}

export function profileFileProblem(file: {
  readonly kind: ProfileKind;
  readonly repo?: string | undefined;
  readonly path: string;
}) {
  const { kind, repo, path } = file;
  if (repo !== undefined && !isProfileRepo(repo)) return "Bad repo name.";
  switch (kind) {
    case "instructions":
      if (repo === undefined) {
        return path === "CLAUDE.md" ? null : "Bad instruction file.";
      }
      return contextSlotNames.some((slot) => slot === path)
        ? null
        : "Bad instruction file.";
    case "memory":
      if (repo === undefined) return "A memory needs its repo.";
      return isProfilePath(path) ? null : "Bad memory file name.";
    case "skill":
    case "agent":
    case "command":
      if (repo !== undefined) return "Skills, agents and commands are global.";
      return isProfilePath(path) ? null : "Bad file name.";
    case "env":
      if (repo === undefined) return "An .env file needs its repo.";
      return isEnvPath(path) ? null : "Bad .env file name.";
    case "mcp":
      return isMcpServerName(path) ? null : "Bad MCP server name.";
  }
}

export function utf8Length(text: string) {
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      index += 1;
    } else bytes += 3;
  }
  return bytes;
}

const RepoName = Schema.String.check(Schema.isPattern(repoPattern));
const FilePath = Schema.String.check(Schema.isBetweenLength(1, 300));
const Digest = Schema.String.check(Schema.isPattern(digestPattern));
const Revision = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));

export const maxProfileRepos = 2000;

export const ProfileFile = Schema.Struct({
  kind: ProfileKind,
  repo: Schema.optional(RepoName),
  path: FilePath,
  content: Schema.String.check(Schema.isMaxLength(profileLimits.file)),
});
export type ProfileFile = typeof ProfileFile.Type;

export const maxEnvNames = 500;
const envNamePattern = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;

export const HeldEnvFile = Schema.Struct({
  repo: RepoName,
  path: FilePath,
  names: Schema.Array(
    Schema.String.check(Schema.isPattern(envNamePattern)),
  ).check(Schema.isMaxLength(maxEnvNames)),
  fingerprint: Digest,
});
export type HeldEnvFile = typeof HeldEnvFile.Type;

export const EnvSwitch = Schema.Struct({
  repo: RepoName,
  path: FilePath,
  on: Schema.Boolean,
});
export type EnvSwitch = typeof EnvSwitch.Type;

export function envSwitchKey(repo: string, path: string) {
  return `${repo.toLowerCase()}\0${path}`;
}

export function envFileOn(
  switches: ReadonlyMap<string, boolean>,
  repo: string,
  path: string,
) {
  return switches.get(envSwitchKey(repo, path)) ?? !productionEnvFile(path);
}

export const ProfileUpload = Schema.Struct({
  hostname: Schema.String.check(Schema.isBetweenLength(1, 120)),
  cursor: Revision,
  repos: Schema.Array(RepoName).check(Schema.isMaxLength(maxProfileRepos)),
  files: Schema.Array(ProfileFile).check(
    Schema.isMaxLength(profileLimits.files),
  ),
  held: Schema.optional(
    Schema.Array(HeldEnvFile).check(Schema.isMaxLength(profileLimits.files)),
  ),
});
export type ProfileUpload = typeof ProfileUpload.Type;

export const ProfileRef = Schema.Struct({
  repo: RepoName,
  path: FilePath,
});
export type ProfileRef = typeof ProfileRef.Type;

export const ProfileUploaded = Schema.Struct({
  stored: Schema.Int,
  skipped: Schema.Array(ProfileRef),
  memory: Revision,
});
export type ProfileUploaded = typeof ProfileUploaded.Type;

export const MemoryChange = Schema.Struct({
  repo: RepoName,
  path: FilePath,
  content: Schema.String.check(Schema.isMaxLength(profileLimits.file)),
  revision: Revision,
});
export type MemoryChange = typeof MemoryChange.Type;

export const ProfileMemory = Schema.Struct({
  changes: Schema.Array(MemoryChange),
  memory: Revision,
});
export type ProfileMemory = typeof ProfileMemory.Type;

export const ProfileSync = Schema.TaggedStruct("ProfileSync", {
  enabled: Schema.Boolean,
  items: ProfileItems,
  repos: Schema.optional(
    Schema.Array(RepoName).check(Schema.isMaxLength(maxProfileRepos)),
  ),
  upload: Schema.optional(Schema.Boolean),
  memory: Schema.optional(Revision),
  envFiles: Schema.optional(
    Schema.Array(EnvSwitch).check(Schema.isMaxLength(profileLimits.files)),
  ),
});
export type ProfileSync = typeof ProfileSync.Type;

const VariableName = Schema.String.check(Schema.isPattern(variablePattern));

export const ProfileVariable = Schema.Struct({
  name: VariableName,
  value: Schema.RedactedFromValue(
    Schema.String.check(Schema.isMaxLength(profileLimits.value)),
  ),
  repo: Schema.optional(RepoName),
});
export type ProfileVariable = typeof ProfileVariable.Type;

export const CloudProfile = Schema.Struct({
  enabled: Schema.Boolean,
  items: ProfileItems,
  files: Schema.Array(ProfileFile).check(
    Schema.isMaxLength(profileLimits.files),
  ),
  variables: Schema.Array(ProfileVariable).check(
    Schema.isMaxLength(profileLimits.variables),
  ),
});
export type CloudProfile = typeof CloudProfile.Type;

export const CloudMemoryFile = Schema.Struct({
  path: FilePath,
  content: Schema.String.check(Schema.isMaxLength(profileLimits.file)),
  base: Schema.optional(Digest),
});
export type CloudMemoryFile = typeof CloudMemoryFile.Type;

export const CloudMemory = Schema.Struct({
  task: Schema.String.check(Schema.isBetweenLength(1, 128)),
  repo: RepoName,
  files: Schema.Array(CloudMemoryFile).check(
    Schema.isMaxLength(profileLimits.memoryFiles),
  ),
});
export type CloudMemory = typeof CloudMemory.Type;

export const CloudMemorySaved = Schema.Struct({
  saved: Schema.Int,
  memory: Revision,
});
export type CloudMemorySaved = typeof CloudMemorySaved.Type;

export const ProfileSettingsChange = Schema.Struct({
  enabled: Schema.optional(Schema.Boolean),
  items: Schema.optional(
    Schema.Struct({
      instructions: Schema.optional(Schema.Boolean),
      tools: Schema.optional(Schema.Boolean),
      mcp: Schema.optional(Schema.Boolean),
      env: Schema.optional(Schema.Boolean),
    }),
  ),
});
export type ProfileSettingsChange = typeof ProfileSettingsChange.Type;

export const VariableInput = Schema.Struct({
  name: Schema.String.check(Schema.isBetweenLength(1, 128)),
  value: Schema.String.check(Schema.isMaxLength(profileLimits.value)),
  repo: Schema.optional(Schema.NullOr(RepoName)),
});
export type VariableInput = typeof VariableInput.Type;

export const VariableChange = Schema.Struct({
  name: Schema.optional(Schema.String.check(Schema.isBetweenLength(1, 128))),
  value: Schema.optional(
    Schema.String.check(Schema.isMaxLength(profileLimits.value)),
  ),
  repo: Schema.optional(Schema.NullOr(RepoName)),
});
export type VariableChange = typeof VariableChange.Type;

export const EnvFileInput = Schema.Struct({
  repo: RepoName,
  path: FilePath,
  content: Schema.String.check(Schema.isMaxLength(profileLimits.env)),
});
export type EnvFileInput = typeof EnvFileInput.Type;

export const EnvFileChange = Schema.Struct({ enabled: Schema.Boolean });
export type EnvFileChange = typeof EnvFileChange.Type;

export const ProfileSource = Schema.Literals(["mac", "cloud", "web"]);
export type ProfileSource = typeof ProfileSource.Type;

export type ProfileCounts = {
  readonly memories: number;
  readonly instructions: number;
  readonly skills: number;
  readonly agents: number;
  readonly commands: number;
  readonly mcp: number;
  readonly envFiles: number;
  readonly variables: number;
};

export type ProfileEnvFile = {
  readonly id: string;
  readonly repo: string;
  readonly path: string;
  readonly names: ReadonlyArray<string>;
  readonly source: ProfileSource;
  readonly updatedAt: number;
  readonly enabled: boolean;
  readonly held: boolean;
};

export type ProfileVariableRow = {
  readonly id: string;
  readonly name: string;
  readonly repo: string | null;
  readonly updatedAt: number;
};

export type ProfileMacs = {
  readonly total: number;
  readonly online: number;
  readonly supported: number;
};

export type ProfileSummary = {
  readonly enabled: boolean;
  readonly enabledAt: number | null;
  readonly items: ProfileItems;
  readonly syncedAt: number | null;
  readonly syncedFrom: string | null;
  readonly error: string | null;
  readonly counts: ProfileCounts;
  readonly bytes: number;
  readonly limit: number;
  readonly envFiles: ReadonlyArray<ProfileEnvFile>;
  readonly variables: ReadonlyArray<ProfileVariableRow>;
  readonly servers: ReadonlyArray<{
    readonly name: string;
    readonly repo: string | null;
  }>;
  readonly macs: ProfileMacs;
};

export type ProfileSyncAnswer = {
  readonly state: "sent" | "offline" | "outdated" | "off";
};

const envLine = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=/;

export function envNames(content: string) {
  const names: string[] = [];
  for (const line of content.split(/\r?\n/)) {
    const name = envLine.exec(line)?.[1];
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

export function heldEnvNames(content: string) {
  return envNames(content)
    .filter((name) => envNamePattern.test(name))
    .slice(0, maxEnvNames);
}

function frontmatterEnd(lines: ReadonlyArray<string>) {
  if (lines[0]?.trim() !== "---") return 0;
  for (let index = 1; index < lines.length; index++) {
    if (lines[index]?.trim() === "---") return index + 1;
  }
  return 0;
}

const indexTarget = /^\s*[-*]\s+\[[^\]]*\]\(([^)\s]+)\)/;

export function memoryIndexTarget(line: string) {
  return indexTarget.exec(line)?.[1] ?? null;
}

export function mergeMemory(path: string, kept: string, incoming: string) {
  if (kept === incoming) return kept;
  const keptLines = kept.split(/\r?\n/);
  const incomingLines = incoming.split(/\r?\n/);
  const body = incomingLines.slice(frontmatterEnd(incomingLines));
  const index = (path.split("/").at(-1) ?? "") === "MEMORY.md";
  const seen = new Set(keptLines.map((line) => line.trim()));
  const targets = new Set(
    index
      ? keptLines.flatMap((line) => {
          const target = memoryIndexTarget(line);
          return target ? [target] : [];
        })
      : [],
  );
  const added: string[] = [];
  for (const line of body) {
    const trimmed = line.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    if (index) {
      const target = memoryIndexTarget(line);
      if (target && targets.has(target)) continue;
      if (target) targets.add(target);
    }
    seen.add(trimmed);
    added.push(line);
  }
  if (added.length === 0) return kept;
  const base = kept === "" || kept.endsWith("\n") ? kept : `${kept}\n`;
  return `${base}${added.join("\n")}\n`;
}

export type MemoryPull = {
  readonly local: string | null;
  readonly synced: string | undefined;
  readonly localDigest: string | null;
  readonly incoming: string;
};

export function pulledMemory(path: string, pull: MemoryPull) {
  if (pull.local === null) return pull.incoming;
  if (pull.synced !== undefined && pull.localDigest === pull.synced) {
    return pull.incoming;
  }
  return mergeMemory(path, pull.local, pull.incoming);
}
