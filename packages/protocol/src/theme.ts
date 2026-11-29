import { Schema } from "effect";

export const themeColorPattern = /^#[0-9a-fA-F]{6}$/;
export const themeIdPattern = /^[a-z0-9][a-z0-9-]{0,63}$/;

export const ThemeColor = Schema.String.check(
  Schema.isPattern(themeColorPattern),
);

export const ThemeHalf = Schema.Struct({
  accent: ThemeColor,
  background: ThemeColor,
});
export type ThemeHalf = typeof ThemeHalf.Type;

export const ThemeScheme = Schema.Literals(["system", "light", "dark"]);
export type ThemeScheme = typeof ThemeScheme.Type;

export const ThemeId = Schema.String.check(Schema.isPattern(themeIdPattern));

export const ThemeName = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(40),
);

export const SharedTheme = Schema.Struct({
  id: ThemeId,
  name: ThemeName,
  light: Schema.optionalKey(ThemeHalf),
  dark: Schema.optionalKey(ThemeHalf),
});
export type SharedTheme = typeof SharedTheme.Type;

export const maxReportedThemes = 100;

export const Appearance = Schema.TaggedStruct("Appearance", {
  scheme: ThemeScheme,
  light: ThemeId,
  dark: ThemeId,
  themes: Schema.Array(SharedTheme).check(
    Schema.isMaxLength(maxReportedThemes),
  ),
});
export type Appearance = typeof Appearance.Type;

export const ThemeChanged = Schema.TaggedStruct("ThemeChanged", {
  id: Schema.String,
  userId: Schema.String,
  taskId: Schema.String,
  identifier: Schema.String,
  theme: Schema.optionalKey(SharedTheme),
  light: Schema.optionalKey(ThemeId),
  dark: Schema.optionalKey(ThemeId),
  scheme: Schema.optionalKey(ThemeScheme),
});
export type ThemeChanged = typeof ThemeChanged.Type;

export const builtInThemeList: ReadonlyArray<
  SharedTheme & { light: ThemeHalf; dark: ThemeHalf }
> = [
  {
    id: "pogon",
    name: "Pogon",
    light: { accent: "#0090ff", background: "#ffffff" },
    dark: { accent: "#0090ff", background: "#0e0e0e" },
  },
  {
    id: "mono",
    name: "Mono",
    light: { accent: "#171717", background: "#ffffff" },
    dark: { accent: "#f5f5f5", background: "#0e0e0e" },
  },
  {
    id: "lilac",
    name: "Lilac",
    light: { accent: "#7c3aed", background: "#fcfaff" },
    dark: { accent: "#9b6cff", background: "#16121f" },
  },
  {
    id: "angel",
    name: "Angel",
    light: { accent: "#ff2e93", background: "#ffe6f2" },
    dark: { accent: "#ff5cb0", background: "#2a0d1d" },
  },
  {
    id: "ink",
    name: "Ink",
    light: { accent: "#4f46e5", background: "#f8f9ff" },
    dark: { accent: "#6d72ff", background: "#11131f" },
  },
  {
    id: "fjord",
    name: "Fjord",
    light: { accent: "#0e7490", background: "#f6fbfc" },
    dark: { accent: "#22b8cf", background: "#0b1619" },
  },
];

export function isCustomThemeId(id: string) {
  return id.startsWith("custom-");
}

function channel(value: number) {
  const unit = value / 255;
  return unit <= 0.04045 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
}

export function themeLuminance(hex: string) {
  const digits = hex.slice(1);
  const [r, g, b] = [0, 2, 4].map((at) =>
    channel(Number.parseInt(digits.slice(at, at + 2), 16)),
  ) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function themeContrast(a: string, b: string) {
  const [high, low] = [themeLuminance(a), themeLuminance(b)].sort(
    (left, right) => right - left,
  ) as [number, number];
  return (high + 0.05) / (low + 0.05);
}

export const minAccentContrast = 2.5;
export const minLightBackground = 0.45;
export const maxDarkBackground = 0.08;

export function themeHalfProblem(half: ThemeHalf, scheme: "light" | "dark") {
  const luminance = themeLuminance(half.background);
  if (scheme === "light" && luminance < minLightBackground) {
    return `The light half's background ${half.background} is too dark. Use a light background, with a relative luminance of at least ${minLightBackground} (#b3b3b3 or lighter).`;
  }
  if (scheme === "dark" && luminance > maxDarkBackground) {
    return `The dark half's background ${half.background} is too light. Use a dark background, with a relative luminance of at most ${maxDarkBackground} (#4f4f4f or darker).`;
  }
  const contrast = themeContrast(half.accent, half.background);
  if (contrast < minAccentContrast) {
    return `The ${scheme} half's accent ${half.accent} is hard to see on ${half.background} (${contrast.toFixed(2)}:1). Pick an accent with at least ${minAccentContrast}:1 contrast against the background.`;
  }
  return null;
}
