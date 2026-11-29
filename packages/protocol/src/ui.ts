import { Schema } from "effect";

export const maxUiOptions = 6;
export const maxUiHtml = 200_000;
export const maxUiRunHtml = 400_000;
export const maxUiTitle = 120;
export const maxUiLabel = 80;
export const maxUiNote = 200;

export const uiThemeVariables = [
  "--background",
  "--panel",
  "--raised",
  "--foreground",
  "--muted-foreground",
  "--subtle-foreground",
  "--border",
  "--input",
  "--ring",
  "--accent",
  "--secondary",
  "--code",
  "--primary",
  "--primary-foreground",
  "--destructive",
  "--online",
  "--waiting",
  "--diff-add",
  "--diff-del",
  "--radius-sm",
  "--radius-md",
  "--radius-lg",
  "--radius-xl",
  "--font-sans",
  "--font-mono",
] as const;
export type UiThemeVariable = (typeof uiThemeVariables)[number];

function boundedText(max: number) {
  return Schema.String.check(
    Schema.makeFilter((value: string) => {
      if (!value.trim()) return "Leave it out or write something.";
      if (value.length > max) return `Keep it under ${max} characters.`;
      return undefined;
    }),
  );
}

export const UiOption = Schema.Struct({
  label: Schema.optional(boundedText(maxUiLabel)),
  note: Schema.optional(boundedText(maxUiNote)),
  html: boundedText(maxUiHtml),
});
export type UiOption = typeof UiOption.Type;

export function uiHtmlLength(options: ReadonlyArray<{ html: string }>) {
  return options.reduce((sum, option) => sum + option.html.length, 0);
}

export const UiCard = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^[\w-]{1,64}$/)),
  title: Schema.optional(boundedText(maxUiTitle)),
  options: Schema.Array(UiOption).check(
    Schema.makeFilter((options: ReadonlyArray<UiOption>) => {
      if (options.length === 0) return "Show at least one option.";
      if (options.length > maxUiOptions) {
        return `Show at most ${maxUiOptions} options.`;
      }
      if (options.length > 1 && options.some((option) => !option.label)) {
        return "Give every option a label.";
      }
      if (uiHtmlLength(options) > maxUiHtml) {
        return `Keep the HTML under ${maxUiHtml} characters in total.`;
      }
      return undefined;
    }),
  ),
});
export type UiCard = typeof UiCard.Type;

export function uiLetter(index: number) {
  return String.fromCharCode(65 + index);
}

export function uiPickMessage(option: UiOption, index: number) {
  return option.label
    ? `Go with option ${uiLetter(index)} (${option.label}).`
    : `Go with option ${uiLetter(index)}.`;
}

function listed(labels: ReadonlyArray<string>) {
  if (labels.length <= 1) return labels.join("");
  return `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}`;
}

export function uiSummary(card: Pick<UiCard, "title" | "options">) {
  if (card.options.length === 1) {
    const name = card.title ?? card.options[0]?.label;
    return `Showed a UI preview${name ? `: ${name}` : ""}. Open the task in Pogon on the web to see it.`;
  }
  const labels = card.options.map((option, index) =>
    `${uiLetter(index)} ${option.label ?? ""}`.trim(),
  );
  return `Showed ${card.options.length} UI options${card.title ? ` for ${card.title}` : ""}: ${listed(labels)}. Open the task in Pogon on the web to see them.`;
}
