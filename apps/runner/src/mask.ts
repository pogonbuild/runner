import { join } from "node:path";
import type { RunnerMessage } from "@pogon/protocol";
import { Effect } from "effect";
import { envFiles, readText, repoRoot } from "./profile";

export type Secret = { readonly name: string; readonly value: string };

export type Masker = {
  readonly size: number;
  readonly mask: (text: string) => string;
};

export const minSecretLength = 8;

const plainWords = new Set([
  "true",
  "false",
  "yes",
  "no",
  "on",
  "off",
  "null",
  "none",
  "undefined",
  "development",
  "production",
  "staging",
  "preview",
  "test",
  "localhost",
]);

const number = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?$/i;

const localHosts = new Set([
  "localhost",
  "127.0.0.1",
  "0.0.0.0",
  "[::1]",
  "host.docker.internal",
]);

function hostUrl(value: string) {
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return null;
  const url = URL.parse(value);
  return url?.hostname ? url : null;
}

function localHost(hostname: string) {
  const host = hostname.toLowerCase();
  return (
    localHosts.has(host) ||
    host.endsWith(".localhost") ||
    host.endsWith(".local")
  );
}

export function maskable(value: string) {
  const trimmed = value.trim();
  if (trimmed.length < minSecretLength) return false;
  if (plainWords.has(trimmed.toLowerCase())) return false;
  if (number.test(trimmed)) return false;
  const url = hostUrl(trimmed);
  return !(url && localHost(url.hostname));
}

function decoded(text: string) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

export function secretForms(value: string) {
  const plain = value.trim();
  const forms = new Set([plain, JSON.stringify(plain).slice(1, -1)]);
  try {
    forms.add(encodeURIComponent(plain));
  } catch {}
  const lines = plain.split(/\r?\n/);
  if (lines.length > 1) {
    for (const line of lines) if (maskable(line)) forms.add(line.trim());
  }
  const password = hostUrl(plain)?.password;
  if (password && maskable(decoded(password))) {
    forms.add(password);
    forms.add(decoded(password));
  }
  return [...forms].filter((form) => form.length >= minSecretLength);
}

const assignment = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=(.*)$/;

function closing(text: string, quote: string, from: number) {
  for (let index = from; index < text.length; index++) {
    if (text[index] === "\\" && quote === '"') {
      index += 1;
      continue;
    }
    if (text[index] === quote) return index;
  }
  return -1;
}

export function envSecrets(content: string): Secret[] {
  const lines = content.split(/\r?\n/);
  const secrets: Secret[] = [];
  for (let index = 0; index < lines.length; index++) {
    const match = assignment.exec(lines[index] ?? "");
    const name = match?.[1];
    if (!match || !name) continue;
    const rest = (match[2] ?? "").trim();
    const quote = rest[0];
    if (quote === '"' || quote === "'" || quote === "`") {
      let text = rest.slice(1);
      let end = closing(text, quote, 0);
      while (end < 0 && index + 1 < lines.length) {
        index += 1;
        text = `${text}\n${lines[index] ?? ""}`;
        end = closing(text, quote, 0);
      }
      const raw = end < 0 ? text : text.slice(0, end);
      secrets.push({ name, value: raw });
      if (quote === '"') {
        const expanded = raw.replace(/\\n/g, "\n").replace(/\\(["\\])/g, "$1");
        if (expanded !== raw) secrets.push({ name, value: expanded });
      }
      continue;
    }
    secrets.push({ name, value: rest.replace(/\s+#.*$/, "").trim() });
  }
  return secrets;
}

const base = 0x01000193;
const filterBits = 16;
const filterMask = (1 << filterBits) - 1;

function hashAt(text: string, at: number) {
  let hash = 0;
  for (let index = at; index < at + minSecretLength; index++) {
    hash = (Math.imul(hash, base) + text.charCodeAt(index)) | 0;
  }
  return hash;
}

type Pattern = { readonly text: string; readonly replacement: string };

export const noMasker: Masker = { size: 0, mask: (text) => text };

export function makeMasker(secrets: ReadonlyArray<Secret>): Masker {
  const replacements = new Map<string, string>();
  for (const secret of secrets) {
    if (!maskable(secret.value)) continue;
    for (const form of secretForms(secret.value)) {
      if (!replacements.has(form)) {
        replacements.set(form, `[secret ${secret.name}]`);
      }
    }
  }
  if (replacements.size === 0) return noMasker;
  const buckets = new Map<number, Pattern[]>();
  const filter = new Uint8Array(1 << filterBits);
  for (const [text, replacement] of replacements) {
    const hash = hashAt(text, 0);
    const bucket = buckets.get(hash) ?? [];
    bucket.push({ text, replacement });
    buckets.set(hash, bucket);
    filter[hash & filterMask] = 1;
  }
  for (const bucket of buckets.values()) {
    bucket.sort((a, b) => b.text.length - a.text.length);
  }
  let power = 1;
  for (let index = 1; index < minSecretLength; index++) {
    power = Math.imul(power, base);
  }
  const mask = (text: string) => {
    const last = text.length - minSecretLength;
    if (last < 0) return text;
    let parts: string[] | null = null;
    let kept = 0;
    let at = 0;
    let hash = hashAt(text, 0);
    while (at <= last) {
      if (filter[hash & filterMask] === 1) {
        const found = buckets
          .get(hash)
          ?.find((pattern) => text.startsWith(pattern.text, at));
        if (found) {
          parts ??= [];
          parts.push(text.slice(kept, at), found.replacement);
          at += found.text.length;
          kept = at;
          if (at > last) break;
          hash = hashAt(text, at);
          continue;
        }
      }
      if (at === last) break;
      hash =
        (Math.imul(hash - Math.imul(text.charCodeAt(at), power), base) +
          text.charCodeAt(at + minSecretLength)) |
        0;
      at += 1;
    }
    if (!parts) return text;
    parts.push(text.slice(kept));
    return parts.join("");
  };
  return { size: replacements.size, mask };
}

const keptKeys = new Set([
  "_tag",
  "taskId",
  "shellId",
  "requestId",
  "id",
  "sessionId",
  "repo",
  "tool",
  "phase",
  "outcome",
  "type",
  "data",
  "agentType",
  "commit",
  "branch",
  "base",
  "via",
]);

function plainObject(value: object) {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function maskValue(value: unknown, masker: Masker, key: string): unknown {
  if (typeof value === "string") {
    return keptKeys.has(key) ? value : masker.mask(value);
  }
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((item) => {
      const masked = maskValue(item, masker, key);
      if (masked !== item) changed = true;
      return masked;
    });
    return changed ? next : value;
  }
  if (value !== null && typeof value === "object" && plainObject(value)) {
    let next: Record<string, unknown> | null = null;
    for (const [name, item] of Object.entries(value)) {
      const masked = maskValue(item, masker, name);
      if (masked !== item) {
        next ??= { ...(value as Record<string, unknown>) };
        next[name] = masked;
      }
    }
    return next ?? value;
  }
  return value;
}

export function maskMessage<T extends RunnerMessage>(
  message: T,
  masker: Masker,
): T {
  if (masker.size === 0) return message;
  return maskValue(message, masker, "") as T;
}

export function taskMasks(limit = 200) {
  const masks = new Map<string, Masker>();
  return {
    set(taskId: string, masker: Masker) {
      masks.delete(taskId);
      masks.set(taskId, masker);
      for (const oldest of masks.keys()) {
        if (masks.size <= limit) break;
        masks.delete(oldest);
      }
    },
    has: (taskId: string) => masks.has(taskId),
    get: (taskId: string) => masks.get(taskId),
    apply<T extends RunnerMessage>(message: T): T {
      const taskId = "taskId" in message ? message.taskId : undefined;
      const masker = typeof taskId === "string" ? masks.get(taskId) : undefined;
      return masker ? maskMessage(message, masker) : message;
    },
  };
}

export async function treeSecrets(
  trees: ReadonlyArray<{ readonly path: string }>,
) {
  const folders = new Set<string>();
  for (const tree of trees) {
    folders.add(tree.path);
    const root = await repoRoot(tree.path).catch(() => null);
    if (root) folders.add(root);
  }
  const found = await Promise.all(
    [...folders].map(async (folder) => {
      const secrets: Secret[] = [];
      for (const path of await envFiles(folder, undefined)) {
        const content = await readText(join(folder, path), 256 * 1024);
        if (content !== null) secrets.push(...envSecrets(content));
      }
      return secrets;
    }),
  );
  return found.flat();
}

export const runMasker = (
  trees: ReadonlyArray<{ readonly path: string }>,
  known: ReadonlyArray<Secret> = [],
) =>
  Effect.promise(async () => {
    const found = await treeSecrets(trees).catch((): Secret[] => []);
    return makeMasker([...known, ...found]);
  });
