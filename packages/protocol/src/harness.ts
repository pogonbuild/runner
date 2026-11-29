import { Schema } from "effect";
import {
  type ClaudeModel,
  claudeModels,
  defaultClaudeModel,
  Effort,
  isClaudeModel,
} from "./models";

export const harnesses = ["claude", "codex"] as const;
export const Harness = Schema.Literals(harnesses);
export type Harness = typeof Harness.Type;
export const defaultHarness: Harness = "claude";

export function isHarness(value: unknown): value is Harness {
  return harnesses.some((harness) => harness === value);
}

export const harnessLabels: Readonly<Record<Harness, string>> = {
  claude: "Claude Code",
  codex: "Codex",
};

export function harnessLabel(harness: Harness | undefined | null) {
  return harnessLabels[harness ?? defaultHarness];
}

export const harnessCapabilities = [
  "steer",
  "queue",
  "backgroundWork",
  "commandApproval",
  "fileChangeApproval",
  "structuredQuestions",
  "planMode",
  "sessionResume",
  "sessionFork",
  "budget",
  "usage",
  "cost",
] as const;
export type HarnessCapability = (typeof harnessCapabilities)[number];
export type HarnessCapabilities = Readonly<Record<HarnessCapability, boolean>>;

export function capabilityList(capabilities: HarnessCapabilities) {
  return harnessCapabilities.filter((name) => capabilities[name]);
}

export const HarnessModel = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  efforts: Schema.Array(Effort),
  defaultEffort: Schema.optional(Effort),
  isDefault: Schema.optional(Schema.Boolean),
  favorite: Schema.optional(Schema.Boolean),
  hidden: Schema.optional(Schema.Boolean),
  custom: Schema.optional(Schema.Boolean),
});
export type HarnessModel = typeof HarnessModel.Type;

export const maxSettingPath = 512;
export const maxLaunchArgs = 16;
export const maxLaunchArg = 256;
export const maxModelPrefs = 200;
export const maxCustomModels = 50;
export const maxModelLabel = 80;

const SettingPath = Schema.String.check(Schema.isMaxLength(maxSettingPath));
const ModelId = Schema.String.check(Schema.isMaxLength(120));

export const CustomModel = Schema.Struct({
  id: ModelId,
  label: Schema.optional(
    Schema.String.check(Schema.isMaxLength(maxModelLabel)),
  ),
});
export type CustomModel = typeof CustomModel.Type;

export const HarnessSettings = Schema.Struct({
  enabled: Schema.optional(Schema.Boolean),
  binary: Schema.optional(SettingPath),
  home: Schema.optional(SettingPath),
  args: Schema.optional(
    Schema.Array(Schema.String.check(Schema.isMaxLength(maxLaunchArg))).check(
      Schema.isMaxLength(maxLaunchArgs),
    ),
  ),
  favorites: Schema.optional(
    Schema.Array(ModelId).check(Schema.isMaxLength(maxModelPrefs)),
  ),
  hidden: Schema.optional(
    Schema.Array(ModelId).check(Schema.isMaxLength(maxModelPrefs)),
  ),
  order: Schema.optional(
    Schema.Array(ModelId).check(Schema.isMaxLength(maxModelPrefs)),
  ),
  custom: Schema.optional(
    Schema.Array(CustomModel).check(Schema.isMaxLength(maxCustomModels)),
  ),
});
export type HarnessSettings = typeof HarnessSettings.Type;

export const harnessUpdaters = ["self", "npm", "brew", "app"] as const;
export const HarnessUpdater = Schema.Literals(harnessUpdaters);
export type HarnessUpdater = typeof HarnessUpdater.Type;

export const HarnessInfo = Schema.Struct({
  id: Harness,
  version: Schema.optional(Schema.String),
  signedIn: Schema.optional(Schema.Boolean),
  models: Schema.optional(Schema.Array(HarnessModel)),
  features: Schema.optional(Schema.Array(Schema.String)),
  enabled: Schema.optional(Schema.Boolean),
  plan: Schema.optional(Schema.String),
  method: Schema.optional(Schema.String),
  path: Schema.optional(Schema.String),
  latest: Schema.optional(Schema.String),
  updater: Schema.optional(HarnessUpdater),
  settings: Schema.optional(HarnessSettings),
});
export type HarnessInfo = typeof HarnessInfo.Type;

export function harnessOn(info: HarnessInfo | undefined) {
  return info?.enabled !== false;
}

export const claudeModelLabels: Readonly<Record<ClaudeModel, string>> = {
  "claude-opus-5-5": "Claude Opus 5.5",
  "claude-sonnet-5-5": "Claude Sonnet 5.5",
  "claude-fable-5-2": "Claude Fable 5.2",
  "claude-fable-5-1": "Claude Fable 5.1",
  "claude-haiku-5-5": "Claude Haiku 5.5",
};

const claudeEfforts = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultracode",
] as const satisfies ReadonlyArray<Effort>;

export const claudeCatalog: ReadonlyArray<HarnessModel> = claudeModels.map(
  (id) => ({
    id,
    label: claudeModelLabels[id],
    efforts: [...claudeEfforts],
    defaultEffort: id === "claude-sonnet-5-5" ? "high" : "medium",
    ...(id === defaultClaudeModel ? { isDefault: true } : {}),
  }),
);

export function runsInCloud(
  harness: Harness | undefined | null,
  cloud: ReadonlyArray<HarnessInfo> | null | undefined,
) {
  const wanted = harness ?? defaultHarness;
  if (wanted === defaultHarness) return true;
  return Boolean(
    cloud?.some(
      (info) => info.id === wanted && harnessOn(info) && info.signedIn === true,
    ),
  );
}

export function offersHarness(
  listed: ReadonlyArray<HarnessInfo> | undefined,
  harness: Harness | undefined | null,
) {
  const wanted = harness ?? defaultHarness;
  if (!listed) return wanted === defaultHarness;
  return listed.some(
    (info) =>
      info.id === wanted &&
      harnessOn(info) &&
      (wanted === defaultHarness || info.signedIn !== false),
  );
}

export function runsHarness(
  listed: ReadonlyArray<HarnessInfo> | undefined,
  harness: Harness | undefined,
) {
  const wanted = harness ?? defaultHarness;
  if (wanted === defaultHarness) {
    return !listed?.some((info) => info.id === wanted && !harnessOn(info));
  }
  return Boolean(
    listed?.some(
      (info) =>
        info.id === wanted && harnessOn(info) && info.signedIn !== false,
    ),
  );
}

export const runTargets = ["local", "cloud", "fallback"] as const;
export type RunTarget = (typeof runTargets)[number];

export type HarnessPlaces = {
  readonly mac?: ReadonlyArray<HarnessInfo> | null;
  readonly cloud?: ReadonlyArray<HarnessInfo> | null;
};

export type HarnessGap = "off" | "signIn" | "install";

export const harnessSettings = "Settings, Agents";

const signInCommands: Readonly<Partial<Record<Harness, string>>> = {
  codex: "codex login",
};

export function signInCommand(harness: Harness | undefined | null) {
  return signInCommands[harness ?? defaultHarness] ?? null;
}

function entriesFor(
  listed: ReadonlyArray<HarnessInfo> | null | undefined,
  harness: Harness,
) {
  return (listed ?? []).filter((info) => info.id === harness);
}

function allOff(entries: ReadonlyArray<HarnessInfo>) {
  return entries.length > 0 && entries.every((info) => !harnessOn(info));
}

export function macGap(
  harness: Harness | undefined | null,
  listed: ReadonlyArray<HarnessInfo> | null | undefined,
): HarnessGap | null {
  const wanted = harness ?? defaultHarness;
  const entries = entriesFor(listed, wanted);
  const runs =
    wanted === defaultHarness
      ? entries.length === 0 || entries.some(harnessOn)
      : entries.some((info) => harnessOn(info) && info.signedIn !== false);
  if (runs) return null;
  if (allOff(entries)) return "off";
  return entries.length > 0 && signInCommand(wanted) ? "signIn" : "install";
}

export function cloudGap(
  harness: Harness | undefined | null,
  listed: ReadonlyArray<HarnessInfo> | null | undefined,
): HarnessGap | null {
  if (runsInCloud(harness, listed)) return null;
  return allOff(entriesFor(listed, harness ?? defaultHarness))
    ? "off"
    : "signIn";
}

export function macBlock(
  harness: Harness | undefined | null,
  listed: ReadonlyArray<HarnessInfo> | null | undefined,
  computer = "Mac",
): string | null {
  const wanted = harness ?? defaultHarness;
  const gap = macGap(wanted, listed);
  if (gap === null) return null;
  if (gap === "off") return `Turned off in ${harnessSettings}`;
  const command = signInCommand(wanted);
  if (gap === "signIn" && command) return `Run ${command} on your ${computer}`;
  return `Install ${harnessLabel(wanted)} on your ${computer}`;
}

export function cloudBlock(
  harness: Harness | undefined | null,
  listed: ReadonlyArray<HarnessInfo> | null | undefined,
): string | null {
  const gap = cloudGap(harness, listed);
  if (gap === null) return null;
  const name = harnessLabel(harness);
  return gap === "off"
    ? `${name} is turned off on your cloud machine. Turn it on under ${harnessSettings}.`
    : `${name} isn't signed in on your cloud machine. Sign in under ${harnessSettings}.`;
}

export function harnessBlock(
  harness: Harness | undefined | null,
  target: RunTarget,
  places: HarnessPlaces,
  computer = "Mac",
): string | null {
  if (target === "cloud") return cloudBlock(harness, places.cloud);
  const mac = macBlock(harness, places.mac, computer);
  if (target === "local" || mac === null) return mac;
  const cloud = cloudBlock(harness, places.cloud);
  if (cloud === null) return null;
  return places.mac ? mac : cloud;
}

export const maxModelName = 120;

const modelName = /^[^\s\p{Cc}]+$/u;

export function modelNameOk(harness: Harness | undefined, model: string) {
  if ((harness ?? defaultHarness) === "claude") return isClaudeModel(model);
  return model.length <= maxModelName && modelName.test(model);
}

export function reportedModels(
  listed: ReadonlyArray<HarnessInfo>,
  harness: Harness,
): ReadonlyArray<HarnessModel> {
  const seen = new Set<string>();
  return listed
    .filter((info) => info.id === harness)
    .flatMap((info) => info.models ?? [])
    .filter((model) => {
      if (seen.has(model.id)) return false;
      seen.add(model.id);
      return true;
    });
}

export function settledModel(
  harness: Harness,
  model: string | null,
  listed: ReadonlyArray<HarnessInfo>,
): string | null {
  if (harness === "claude") return model;
  const known = reportedModels(listed, harness);
  if (known.length === 0 || model === null) return model;
  if (known.some((entry) => entry.id === model)) return model;
  return known.find((entry) => entry.isDefault)?.id ?? null;
}

export function harnessModel(
  harness: Harness | undefined,
  model: string | undefined,
): string | undefined {
  if ((harness ?? defaultHarness) !== "claude")
    return model?.trim() || undefined;
  if (model === undefined) return undefined;
  return isClaudeModel(model) ? model : defaultClaudeModel;
}
