import { Schema } from "effect";
import { Harness } from "./harness";

export const agentCommandsFeature = "agent-commands";

export const commandSources = ["builtin", "project", "user", "plugin"] as const;
export const CommandSource = Schema.Literals(commandSources);
export type CommandSource = typeof CommandSource.Type;

export const commandLimits = {
  count: 250,
  name: 100,
  description: 240,
  hint: 120,
} as const;

export const AgentCommand = Schema.Struct({
  name: Schema.String.check(Schema.isBetweenLength(1, commandLimits.name)),
  description: Schema.optional(
    Schema.String.check(Schema.isMaxLength(commandLimits.description)),
  ),
  hint: Schema.optional(
    Schema.String.check(Schema.isMaxLength(commandLimits.hint)),
  ),
  source: CommandSource,
  skill: Schema.optional(Schema.Boolean),
});
export type AgentCommand = typeof AgentCommand.Type;

export const RunnerCommands = Schema.TaggedStruct("RunnerCommands", {
  harness: Harness,
  commands: Schema.Array(AgentCommand).check(
    Schema.isMaxLength(commandLimits.count),
  ),
});
export type RunnerCommands = typeof RunnerCommands.Type;

export type HarnessCommands = Partial<
  Record<Harness, ReadonlyArray<AgentCommand>>
>;

export const commandName = /^[A-Za-z0-9][\w.:-]*$/;

const leading = /^\s*\/([A-Za-z0-9][\w.:-]*)(?=\s|$)/;

export type LeadingCommand = { readonly name: string; readonly args: string };

export function leadingCommand(text: string): LeadingCommand | null {
  const match = leading.exec(text);
  const name = match?.[1];
  if (!match || !name) return null;
  return { name, args: text.slice(match[0].length).trim() };
}

export function clipText(value: string | undefined, max: number) {
  const text = (value ?? "").replace(/\s+/g, " ").trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

export type CommandDraft = {
  readonly name: string;
  readonly description?: string | undefined;
  readonly hint?: string | undefined;
  readonly source: CommandSource;
  readonly skill?: boolean | undefined;
};

export function cleanCommand(draft: CommandDraft): AgentCommand | null {
  const name = draft.name.trim().replace(/^\//, "");
  if (!commandName.test(name) || name.length > commandLimits.name) {
    return null;
  }
  const description = clipText(draft.description, commandLimits.description);
  const hint = clipText(draft.hint, commandLimits.hint);
  return {
    name,
    ...(description ? { description } : {}),
    ...(hint ? { hint } : {}),
    source: draft.source,
    ...(draft.skill ? { skill: true } : {}),
  };
}

export function mergeCommands(
  ...lists: ReadonlyArray<ReadonlyArray<CommandDraft>>
): AgentCommand[] {
  const merged = new Map<string, AgentCommand>();
  for (const list of lists) {
    for (const draft of list) {
      const command = cleanCommand(draft);
      if (!command) continue;
      const key = `${command.skill ? "$" : "/"}${command.name.toLowerCase()}`;
      const known = merged.get(key);
      if (!known) {
        merged.set(key, command);
        continue;
      }
      merged.set(key, {
        ...known,
        ...(known.description || !command.description
          ? {}
          : { description: command.description }),
        ...(known.hint || !command.hint ? {} : { hint: command.hint }),
      });
    }
  }
  return [...merged.values()].slice(0, commandLimits.count);
}

export function findCommand(
  commands: ReadonlyArray<AgentCommand>,
  name: string,
) {
  const wanted = name.toLowerCase();
  return (
    commands.find(
      (command) => !command.skill && command.name.toLowerCase() === wanted,
    ) ?? null
  );
}
