import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  applyModelPrefs,
  cleanSettings,
  type Harness as HarnessId,
  type HarnessInfo,
  HarnessSettings,
  harnesses,
  isHarness,
} from "@pogon/protocol";
import { Effect, FileSystem, Option, Schema } from "effect";
import { configFile } from "../config";

export type HarnessSettingsMap = Partial<Record<HarnessId, HarnessSettings>>;

const SettingsJson = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Unknown),
);

let current: HarnessSettingsMap = {};
let generation = 0;

export function harnessSettings(id: HarnessId): HarnessSettings {
  return current[id] ?? {};
}

export function settingsGeneration() {
  return generation;
}

export function useHarnessSettings(next: HarnessSettingsMap) {
  current = next;
  generation++;
}

export function requestReprobe() {
  generation++;
}

export function expandHome(path: string, home = homedir()) {
  if (path === "~") return home;
  return path.startsWith("~/") ? join(home, path.slice(2)) : path;
}

export function settingBinary(id: HarnessId) {
  const binary = harnessSettings(id).binary;
  return binary ? expandHome(binary) : null;
}

export function settingHome(id: HarnessId) {
  const home = harnessSettings(id).home;
  return home ? expandHome(home) : null;
}

export function launchArgs(id: HarnessId): string[] {
  return [...(harnessSettings(id).args ?? [])];
}

export function harnessOff(id: HarnessId) {
  return harnessSettings(id).enabled === false;
}

export function decodeSettingsMap(text: string): HarnessSettingsMap {
  const raw = Schema.decodeUnknownOption(SettingsJson)(text);
  if (Option.isNone(raw)) return {};
  const map: HarnessSettingsMap = {};
  for (const [key, value] of Object.entries(raw.value)) {
    if (!isHarness(key)) continue;
    const decoded = Schema.decodeUnknownOption(HarnessSettings)(value);
    if (Option.isSome(decoded)) map[key] = cleanSettings(decoded.value);
  }
  return map;
}

export const harnessSettingsFile = configFile.pipe(
  Effect.map((file) => join(dirname(file), "harnesses.json")),
);

export const loadHarnessSettings = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const file = yield* harnessSettingsFile;
  if (!(yield* fs.exists(file))) return;
  useHarnessSettings(decodeSettingsMap(yield* fs.readFileString(file)));
}).pipe(Effect.ignore);

export const saveHarnessSettings = Effect.fn("saveHarnessSettings")(function* (
  id: HarnessId,
  settings: HarnessSettings,
) {
  const fs = yield* FileSystem.FileSystem;
  const file = yield* harnessSettingsFile;
  const next: HarnessSettingsMap = { ...current };
  const cleaned = cleanSettings(settings);
  if (Object.keys(cleaned).length > 0) next[id] = cleaned;
  else delete next[id];
  yield* fs.makeDirectory(dirname(file), { recursive: true, mode: 0o700 });
  const ordered = Object.fromEntries(
    harnesses.flatMap((key) => (next[key] ? [[key, next[key]]] : [])),
  );
  yield* fs.writeFileString(file, `${JSON.stringify(ordered, null, 2)}\n`, {
    mode: 0o600,
  });
  yield* fs.chmod(file, 0o600);
  useHarnessSettings(next);
});

export function decorateHarness(info: HarnessInfo): HarnessInfo {
  const settings = harnessSettings(info.id);
  const models = info.models ?? [];
  const decorated = applyModelPrefs(models, settings);
  return {
    ...info,
    enabled: settings.enabled !== false,
    ...(Object.keys(settings).length > 0 ? { settings } : {}),
    ...(info.models || decorated.length > 0 ? { models: decorated } : {}),
  };
}
