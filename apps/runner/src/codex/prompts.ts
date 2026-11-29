import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { CommandDraft } from "@pogon/protocol";
import { firstLine, frontmatter } from "../frontmatter";
import { readText, refusedFileName } from "../profile";

export const promptPrefix = "prompts:";

const promptLimit = 64 * 1024;
const promptName = /^[A-Za-z0-9][\w.-]*$/;

export function codexHome(env: Readonly<Record<string, string | undefined>>) {
  return env.CODEX_HOME?.trim() || join(homedir(), ".codex");
}

export async function codexPrompts(home: string): Promise<CommandDraft[]> {
  const folder = join(home, "prompts");
  const names = (await readdir(folder).catch(() => [] as string[]))
    .filter(
      (name) =>
        name.endsWith(".md") && !name.startsWith(".") && !refusedFileName(name),
    )
    .toSorted()
    .slice(0, 200);
  const found: CommandDraft[] = [];
  for (const name of names) {
    const text = await readText(join(folder, name), promptLimit);
    if (text === null) continue;
    const { fields, body } = frontmatter(text);
    found.push({
      name: `${promptPrefix}${basename(name, ".md")}`,
      description: fields.description || firstLine(body),
      hint: fields["argument-hint"],
      source: "user",
    });
  }
  return found;
}

export function splitArgs(args: string) {
  const words: string[] = [];
  const pattern = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g;
  for (const match of args.matchAll(pattern)) {
    words.push(match[1]?.replace(/\\(.)/g, "$1") ?? match[2] ?? match[3] ?? "");
  }
  return words;
}

export function expandPrompt(template: string, args: string) {
  const words = splitArgs(args);
  const named = new Map<string, string>();
  const positional: string[] = [];
  for (const word of words) {
    const pair = /^([A-Z][A-Z0-9_]*)=([\s\S]*)$/.exec(word);
    if (pair?.[1]) named.set(pair[1], pair[2] ?? "");
    else positional.push(word);
  }
  let used = false;
  const text = template.replace(
    /\$(\$|[1-9]|ARGUMENTS|[A-Z][A-Z0-9_]*)/g,
    (whole, key: string) => {
      if (key === "$") return "$";
      if (key === "ARGUMENTS") {
        used = true;
        return args.trim();
      }
      if (/^[1-9]$/.test(key)) {
        used = true;
        return positional[Number(key) - 1] ?? "";
      }
      const value = named.get(key);
      if (value === undefined) return whole;
      used = true;
      return value;
    },
  );
  const body = text.trim();
  return !used && args.trim() ? `${body}\n\n${args.trim()}` : body;
}

export async function codexPromptText(
  home: string,
  name: string,
  args: string,
) {
  if (!name.startsWith(promptPrefix)) return null;
  const file = name.slice(promptPrefix.length);
  if (!promptName.test(file)) return null;
  const text = await readText(join(home, "prompts", `${file}.md`), promptLimit);
  if (text === null) return null;
  return expandPrompt(frontmatter(text).body, args);
}
