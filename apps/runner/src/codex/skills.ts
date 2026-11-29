import {
  type AgentCommand,
  type CommandSource,
  mergeCommands,
} from "@pogon/protocol";
import { Effect, Option, Schema } from "effect";
import type { Rpc } from "./rpc";

const Text = Schema.optional(Schema.NullOr(Schema.String));

const SkillEntry = Schema.Struct({
  name: Schema.String,
  description: Text,
  shortDescription: Text,
  interface: Schema.optional(
    Schema.NullOr(Schema.Struct({ shortDescription: Text })),
  ),
  scope: Text,
  enabled: Schema.optional(Schema.Boolean),
  pluginId: Text,
});
type SkillEntry = typeof SkillEntry.Type;
const decodeSkill = Schema.decodeUnknownOption(SkillEntry);

const SkillsResponse = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({ cwd: Schema.String, skills: Schema.Array(Schema.Unknown) }),
  ),
});

function sourceOf(skill: SkillEntry): CommandSource {
  if (skill.pluginId) return "plugin";
  switch (skill.scope) {
    case "repo":
      return "project";
    case "system":
    case "admin":
      return "builtin";
    default:
      return "user";
  }
}

export function codexSkillsFrom(
  response: typeof SkillsResponse.Type,
): AgentCommand[] {
  const drafts = response.data.flatMap((entry) =>
    entry.skills.flatMap((raw) => {
      const skill = Option.getOrNull(decodeSkill(raw));
      if (!skill || skill.enabled === false) return [];
      return [
        {
          name: skill.name,
          description:
            skill.shortDescription ??
            skill.interface?.shortDescription ??
            skill.description ??
            undefined,
          source: sourceOf(skill),
          skill: true,
        },
      ];
    }),
  );
  return mergeCommands(drafts);
}

export const listSkills = (rpc: Rpc, cwd: string) =>
  rpc.call("skills/list", { cwds: [cwd] }, SkillsResponse).pipe(
    Effect.map(codexSkillsFrom),
    Effect.orElseSucceed((): AgentCommand[] => []),
  );
