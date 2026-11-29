import { stat } from "node:fs/promises";
import { join } from "node:path";
import {
  type AgentCommand,
  findCommand,
  type Harness,
  type LeadingCommand,
} from "@pogon/protocol";
import { codexPromptText, promptPrefix } from "./codex/prompts";

export type CommandList = {
  readonly commands: ReadonlyArray<AgentCommand>;
  readonly aliases: ReadonlyMap<string, string>;
};

export const noCommands: CommandList = { commands: [], aliases: new Map() };

export function commandList(
  commands: ReadonlyArray<AgentCommand>,
  aliases: ReadonlyArray<readonly [string, string]> = [],
): CommandList {
  const map = new Map<string, string>();
  for (const command of commands) {
    if (!command.skill) map.set(command.name.toLowerCase(), command.name);
  }
  for (const [alias, name] of aliases) {
    if (!map.has(alias.toLowerCase())) map.set(alias.toLowerCase(), name);
  }
  return { commands, aliases: map };
}

export function sameCommands(
  left: ReadonlyArray<AgentCommand> | undefined,
  right: ReadonlyArray<AgentCommand>,
) {
  return JSON.stringify(left ?? null) === JSON.stringify(right);
}

export type CommandMatch =
  | { readonly kind: "slash"; readonly builtin: boolean }
  | { readonly kind: "prompt"; readonly text: string };

export type CommandHomes = {
  readonly claude: string;
  readonly codex: string;
};

export async function matchCommand(input: {
  readonly harness: Harness;
  readonly command: LeadingCommand;
  readonly list: CommandList | undefined;
  readonly cwd: string;
  readonly homes: CommandHomes;
}): Promise<CommandMatch | null> {
  const { command, list } = input;
  if (input.harness === "codex") {
    if (!command.name.startsWith(promptPrefix)) return null;
    const text = await codexPromptText(
      input.homes.codex,
      command.name,
      command.args,
    );
    return text === null ? null : { kind: "prompt", text };
  }
  const name = list?.aliases.get(command.name.toLowerCase());
  if (name) {
    const found = list ? findCommand(list.commands, name) : null;
    return { kind: "slash", builtin: found?.source === "builtin" };
  }
  const known = await claudeCommandFile(command.name, [
    join(input.cwd, ".claude"),
    input.homes.claude,
  ]);
  return known ? { kind: "slash", builtin: false } : null;
}

async function exists(path: string) {
  return (await stat(path).catch(() => null)) !== null;
}

export async function claudeCommandFile(
  name: string,
  roots: ReadonlyArray<string>,
) {
  if (!/^[A-Za-z0-9][\w.-]*$/.test(name)) return false;
  for (const root of roots) {
    if (await exists(join(root, "commands", `${name}.md`))) return true;
    if (await exists(join(root, "skills", name, "SKILL.md"))) return true;
  }
  return false;
}
