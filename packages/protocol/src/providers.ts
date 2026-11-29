import { Schema } from "effect";
import {
  Harness,
  type HarnessInfo,
  type HarnessModel,
  HarnessSettings,
  maxModelName,
} from "./harness";

export const providersFeature = "providers";

export const ConfigureHarness = Schema.TaggedStruct("ConfigureHarness", {
  requestId: Schema.String,
  harness: Harness,
  settings: HarnessSettings,
});
export type ConfigureHarness = typeof ConfigureHarness.Type;

export const UpdateHarness = Schema.TaggedStruct("UpdateHarness", {
  requestId: Schema.String,
  harness: Harness,
});
export type UpdateHarness = typeof UpdateHarness.Type;

export const HarnessReply = Schema.TaggedStruct("HarnessReply", {
  requestId: Schema.String,
  ok: Schema.Boolean,
  message: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
});
export type HarnessReply = typeof HarnessReply.Type;

const customName = /^[^\s\p{Cc}]+$/u;

export function customModelOk(id: string) {
  return id.length > 0 && id.length <= maxModelName && customName.test(id);
}

function cleanList(values: ReadonlyArray<string> | undefined) {
  if (!values) return undefined;
  const seen = new Set<string>();
  const kept = values
    .map((value) => value.trim())
    .filter((value) => {
      if (!value || seen.has(value)) return false;
      seen.add(value);
      return true;
    });
  return kept.length > 0 ? kept : undefined;
}

function cleanText(value: string | undefined) {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

export function cleanSettings(settings: HarnessSettings): HarnessSettings {
  const custom = settings.custom
    ?.map((model) => ({
      id: model.id.trim(),
      label: cleanText(model.label),
    }))
    .filter(
      (model, index, all) =>
        customModelOk(model.id) &&
        all.findIndex((other) => other.id === model.id) === index,
    )
    .map((model) => (model.label ? model : { id: model.id }));
  const args = settings.args
    ?.map((arg) => arg.trim())
    .filter((arg) => arg.length > 0);
  const cleaned: HarnessSettings = {
    ...(settings.enabled === false ? { enabled: false } : {}),
    ...(cleanText(settings.binary)
      ? { binary: cleanText(settings.binary) }
      : {}),
    ...(cleanText(settings.home) ? { home: cleanText(settings.home) } : {}),
    ...(args && args.length > 0 ? { args } : {}),
    ...(cleanList(settings.favorites)
      ? { favorites: cleanList(settings.favorites) }
      : {}),
    ...(cleanList(settings.hidden)
      ? { hidden: cleanList(settings.hidden) }
      : {}),
    ...(cleanList(settings.order) ? { order: cleanList(settings.order) } : {}),
    ...(custom && custom.length > 0 ? { custom } : {}),
  };
  return cleaned;
}

export function applyModelPrefs(
  models: ReadonlyArray<HarnessModel>,
  settings: HarnessSettings | undefined,
): HarnessModel[] {
  const known = new Set(models.map((model) => model.id));
  const custom = (settings?.custom ?? [])
    .filter((model) => !known.has(model.id))
    .map((model): HarnessModel => ({
      id: model.id,
      label: model.label ?? model.id,
      efforts: [],
      custom: true,
    }));
  const favorites = new Set(settings?.favorites ?? []);
  const hidden = new Set(settings?.hidden ?? []);
  const order = new Map(
    (settings?.order ?? []).map((id, index) => [id, index] as const),
  );
  const marked = [...models, ...custom].map((model, index) => ({
    index,
    model: {
      ...model,
      ...(favorites.has(model.id) ? { favorite: true } : {}),
      ...(hidden.has(model.id) && !favorites.has(model.id)
        ? { hidden: true }
        : {}),
    },
  }));
  const rank = (entry: (typeof marked)[number]) =>
    order.get(entry.model.id) ?? order.size + entry.index;
  return marked
    .toSorted((left, right) => {
      const pinned =
        Number(right.model.favorite === true) -
        Number(left.model.favorite === true);
      return pinned !== 0 ? pinned : rank(left) - rank(right);
    })
    .map((entry) => entry.model);
}

export function publicHarness(info: HarnessInfo): HarnessInfo {
  const { settings: _settings, path: _path, ...rest } = info;
  return rest;
}
