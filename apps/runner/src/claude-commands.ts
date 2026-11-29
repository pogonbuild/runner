import { readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import {
  type CommandDraft,
  type CommandSource,
  mergeCommands,
} from "@pogon/protocol";
import { Effect, Option, Schema } from "effect";
import { askClaude, type ControlOptions } from "./claude-control";
import { type CommandList, commandList } from "./commands";
import { firstLine, frontmatter } from "./frontmatter";
import { type ClaudePaths, readText, refusedFileName } from "./profile";

export const hiddenBuiltins: ReadonlySet<string> = new Set([
  "add-dir",
  "advisor",
  "agents",
  "auto-mode-setup",
  "autocompact",
  "bashes",
  "btw",
  "bug",
  "clear",
  "color",
  "config",
  "design",
  "design-consent",
  "design-revoke",
  "desktop",
  "effort",
  "exit",
  "export",
  "extra-usage",
  "fast",
  "feedback",
  "focus",
  "heapdump",
  "help",
  "hooks",
  "ide",
  "import",
  "install-github-app",
  "list-agents",
  "login",
  "logout",
  "loop",
  "mcp",
  "memory",
  "mobile",
  "model",
  "output-style",
  "permissions",
  "plugin",
  "plugins",
  "privacy-settings",
  "release-notes",
  "reload-plugins",
  "reload-skills",
  "remote-control",
  "rename",
  "resume",
  "sandbox",
  "status",
  "statusline",
  "stickers",
  "tasks",
  "teleport",
  "terminal-setup",
  "theme",
  "todos",
  "upgrade",
  "usage-credits",
  "vim",
  "workflow-launch-exec",
]);

const InitCommand = Schema.Struct({
  name: Schema.String,
  description: Schema.optional(Schema.NullOr(Schema.String)),
  argumentHint: Schema.optional(Schema.NullOr(Schema.String)),
  aliases: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  builtin: Schema.optional(Schema.NullOr(Schema.Boolean)),
});
type InitCommand = typeof InitCommand.Type;
const decodeEntry = Schema.decodeUnknownOption(InitCommand);
const decodeList = Schema.decodeUnknownOption(
  Schema.Struct({ commands: Schema.Array(Schema.Unknown) }),
);

const sourceTag =
  /\s*\((?:user|project|claude\.ai sync|dynamic workflow|managed|bundled)(?::[^)]*)?\)\s*$/i;

function described(entry: InitCommand): {
  readonly source: CommandSource;
  readonly description: string;
} {
  const text = (entry.description ?? "").trim();
  if (entry.builtin) {
    return { source: "builtin", description: text.replace(sourceTag, "") };
  }
  const plugin = entry.name.includes(":")
    ? entry.name.slice(0, entry.name.indexOf(":"))
    : null;
  if (plugin && text.startsWith(`(${plugin}) `)) {
    return {
      source: "plugin",
      description: text.slice(plugin.length + 3).replace(sourceTag, ""),
    };
  }
  const project = /\(project(?::[^)]*)?\)\s*$/i.test(text);
  return {
    source: project ? "project" : "user",
    description: text.replace(sourceTag, ""),
  };
}

function hidden(entry: InitCommand) {
  if (entry.name.startsWith("__")) return true;
  const text = (entry.description ?? "").trim();
  if (/^\(removed\)/i.test(text) || /^renamed to /i.test(text)) return true;
  return entry.builtin === true && hiddenBuiltins.has(entry.name);
}

export function claudeCommandsFrom(body: unknown): CommandList | null {
  const list = decodeList(body);
  if (Option.isNone(list)) return null;
  const drafts: CommandDraft[] = [];
  const aliases: Array<readonly [string, string]> = [];
  for (const raw of list.value.commands) {
    const decoded = decodeEntry(raw);
    if (Option.isNone(decoded)) continue;
    const entry = decoded.value;
    if (hidden(entry)) continue;
    const { source, description } = described(entry);
    drafts.push({
      name: entry.name,
      description,
      hint: entry.argumentHint ?? undefined,
      source,
    });
    for (const alias of entry.aliases ?? []) aliases.push([alias, entry.name]);
  }
  return commandList(mergeCommands(drafts), aliases);
}

export type ClaudeProbe =
  | { readonly kind: "listed"; readonly list: CommandList }
  | { readonly kind: "unlisted" }
  | { readonly kind: "missing" }
  | { readonly kind: "slow" };

export const probeClaudeCommands = (options: ControlOptions = {}) =>
  askClaude({ subtype: "initialize" }, options).pipe(
    Effect.map((outcome): ClaudeProbe => {
      if (outcome.kind === "missing" || outcome.kind === "slow") {
        return { kind: outcome.kind };
      }
      const list =
        outcome.kind === "reply" && outcome.reply.ok
          ? claudeCommandsFrom(outcome.reply.body)
          : null;
      return list && list.commands.length > 0
        ? { kind: "listed", list }
        : { kind: "unlisted" };
    }),
  );

const fileLimit = 64 * 1024;
const folderLimit = 400;

async function entries(dir: string) {
  return (await readdir(dir).catch(() => [] as string[]))
    .filter((name) => !name.startsWith(".") && !refusedFileName(name))
    .toSorted()
    .slice(0, folderLimit);
}

async function isFolder(path: string) {
  return (await stat(path).catch(() => null))?.isDirectory() === true;
}

async function markdownCommands(
  dir: string,
  source: CommandSource,
  prefix = "",
  depth = 0,
): Promise<CommandDraft[]> {
  const found: CommandDraft[] = [];
  for (const name of await entries(dir)) {
    const path = join(dir, name);
    if (await isFolder(path)) {
      if (depth < 1) {
        found.push(
          ...(await markdownCommands(path, source, prefix, depth + 1)),
        );
      }
      continue;
    }
    if (!name.endsWith(".md")) continue;
    const text = await readText(path, fileLimit);
    if (text === null) continue;
    const { fields, body } = frontmatter(text);
    found.push({
      name: `${prefix}${basename(name, ".md")}`,
      description: fields.description || firstLine(body),
      hint: fields["argument-hint"],
      source,
    });
  }
  return found;
}

async function skillCommands(
  dir: string,
  source: CommandSource,
  prefix = "",
): Promise<CommandDraft[]> {
  const found: CommandDraft[] = [];
  for (const name of await entries(dir)) {
    const text = await readText(join(dir, name, "SKILL.md"), fileLimit);
    if (text === null) continue;
    const { fields } = frontmatter(text);
    if (fields["user-invocable"] === "false") continue;
    found.push({
      name: `${prefix}${fields.name || name}`,
      description: fields.description,
      hint: fields["argument-hint"],
      source,
    });
  }
  return found;
}

async function jsonFile(path: string) {
  const text = await readText(path, 4 * 1024 * 1024);
  if (text === null) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

const objectOf = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

export async function enabledPlugins(paths: ClaudePaths) {
  const settings = objectOf(
    await jsonFile(join(paths.claudeDir, "settings.json")),
  );
  const enabled = Object.entries(objectOf(settings.enabledPlugins))
    .filter(([, on]) => on === true)
    .map(([key]) => key);
  const installed = objectOf(
    objectOf(
      await jsonFile(
        join(paths.claudeDir, "plugins", "installed_plugins.json"),
      ),
    ).plugins,
  );
  return enabled.flatMap((key) => {
    const [install] = Array.isArray(installed[key]) ? installed[key] : [];
    const path = objectOf(install).installPath;
    const name = key.split("@")[0] ?? "";
    return typeof path === "string" && name ? [{ name, path }] : [];
  });
}

export const fallbackBuiltins: ReadonlyArray<CommandDraft> = [
  {
    name: "compact",
    description: "Summarize the conversation so far to free up context",
    hint: "<optional custom summarization instructions>",
    source: "builtin",
  },
  {
    name: "init",
    description: "Initialize a new CLAUDE.md file with codebase documentation",
    source: "builtin",
  },
];

export async function claudeFileCommands(
  paths: ClaudePaths,
): Promise<CommandList> {
  const plugins = await enabledPlugins(paths);
  const lists = [
    await skillCommands(join(paths.claudeDir, "skills"), "user"),
    await markdownCommands(join(paths.claudeDir, "commands"), "user"),
    ...(await Promise.all(
      plugins.map(async (plugin) => [
        ...(await markdownCommands(
          join(plugin.path, "commands"),
          "plugin",
          `${plugin.name}:`,
        )),
        ...(await skillCommands(
          join(plugin.path, "skills"),
          "plugin",
          `${plugin.name}:`,
        )),
      ]),
    )),
    fallbackBuiltins,
  ];
  return commandList(mergeCommands(...lists));
}
