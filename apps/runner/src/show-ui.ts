import {
  maxUiHtml,
  maxUiLabel,
  maxUiNote,
  maxUiOptions,
  maxUiRunHtml,
  maxUiTitle,
  UiCard,
  type UiOption,
  uiHtmlLength,
  uiLetter,
  uiThemeVariables,
} from "@pogon/protocol";
import { Option, Schema } from "effect";

export const showUiToolName = "mcp__pogon__show_ui";

const decodeCard = Schema.decodeUnknownOption(UiCard);

export const showUiTool = {
  name: "show_ui",
  description: [
    "Shows live UI in the person's Pogon thread: mockups, layouts, components, or a few design ideas to pick from. Use it whenever the person asks to see UI, a layout, ideas or options here or inline, instead of describing them, sending screenshots or starting a server.",
    `For choices, pass options: up to ${maxUiOptions}, each with a short label ("Ring tiles"), an optional one-line note and its HTML. Pogon letters them A, B, C, so don't put letters in the labels, and gives each a Use button that sends you "Go with option B (Ring tiles)." as the person's next message. For one preview, pass title and html instead.`,
    `Each HTML is a self-contained fragment shown in a sandboxed frame with no network: inline <style> and <script> only, no external URLs, stylesheets, fonts or images (use inline SVG or data: URLs), no iframes, <link>, workers or WebRTC, and forms can't submit. Up to ${maxUiHtml} characters of HTML in total.`,
    "The frame is the thread's width, about 680px on a laptop and 320px on a phone, so use fluid widths. It grows to fit its content: don't use vh units or height: 100% on html or body. Pogon already sets the frame on a padded card, so leave html and body transparent, with no border, padding or outer card. Put the product's own surfaces, like a page background or its cards, on your top element.",
    "Make the mockup look like the person's product, not like Pogon. First read the repo's design system: its Tailwind config, CSS variables or theme files, component library and fonts. Then inline its real colours, radii, spacing and type. Fonts can't load, so name the product's font first in font-family, with a system fallback.",
    `Only if the repo has no UI and the person describes no look, use Pogon's theme, which is on :root as CSS variables that follow the person's light or dark theme: ${uiThemeVariables.join(", ")}.`,
  ].join("\n\n"),
  inputSchema: {
    type: "object",
    properties: {
      title: {
        type: "string",
        description: 'What the UI is, like "Usage widget".',
      },
      html: {
        type: "string",
        description: "One preview's HTML. Leave it out when you pass options.",
      },
      options: {
        type: "array",
        maxItems: maxUiOptions,
        items: {
          type: "object",
          properties: {
            label: { type: "string", description: "A short name." },
            note: {
              type: "string",
              description: "One line on what sets it apart.",
            },
            html: { type: "string" },
          },
          required: ["label", "html"],
        },
      },
    },
  },
};

export type ShowUiRead =
  | { readonly ok: true; readonly card: UiCard }
  | { readonly ok: false; readonly message: string };

function oneLine(value: unknown, max: number) {
  if (typeof value !== "string") return "";
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

const lettered = /^(?:option\s+)?[a-f](?:\s*[.:)·|]|\s+-)\s*/i;

function html(value: unknown) {
  return typeof value === "string" && value.trim() ? value : null;
}

const fail = (message: string): ShowUiRead => ({ ok: false, message });

export function readShowUi(
  input: Record<string, unknown>,
  id: string,
  shown = 0,
): ShowUiRead {
  const title = oneLine(input.title, maxUiTitle);
  const single = html(input.html);
  const listed = input.options;
  if (single && listed !== undefined) {
    return fail("Pass html for one preview or options for choices, not both.");
  }
  let options: UiOption[];
  if (single) {
    options = [{ html: single }];
  } else if (Array.isArray(listed)) {
    if (listed.length === 0) {
      return fail("Pass at least one option, each with a label and its html.");
    }
    if (listed.length > maxUiOptions) {
      return fail(
        `Show at most ${maxUiOptions} options at once. Pick the strongest and show the rest later if the person asks.`,
      );
    }
    options = [];
    for (const [index, entry] of listed.entries()) {
      const option = (entry ?? {}) as Record<string, unknown>;
      const label = oneLine(option.label, maxUiLabel).replace(lettered, "");
      const markup = html(option.html);
      if (!label || !markup) {
        return fail(
          `Option ${index + 1} needs a label and its html. Every option has both.`,
        );
      }
      const note = oneLine(option.note, maxUiNote);
      options.push({ label, ...(note ? { note } : {}), html: markup });
    }
  } else {
    return fail(
      "Pass html for one preview, or options with a label and html each.",
    );
  }
  const size = uiHtmlLength(options);
  if (size > maxUiHtml) {
    return fail(
      `That is ${size} characters of HTML. Keep it under ${maxUiHtml} in total: drop an option or trim repeated markup.`,
    );
  }
  if (shown + size > maxUiRunHtml) {
    return fail(
      `This run already showed ${shown} characters of UI, and a run can show ${maxUiRunHtml}. Show fewer or smaller options, or describe the rest.`,
    );
  }
  const card = decodeCard({ id, ...(title ? { title } : {}), options });
  return Option.isSome(card)
    ? { ok: true, card: card.value }
    : fail("Pogon couldn't read that UI. Check each label, note and html.");
}

export function showUiReply(card: UiCard) {
  return card.options.length > 1
    ? `Pogon shows the person ${card.options.length} options in the thread, lettered A to ${uiLetter(card.options.length - 1)}, each with a Use button. Don't describe them again. End your turn with a short question about which one they want; a pick arrives as a message like "Go with option B (${card.options[1]?.label ?? "Ring tiles"})."`
    : "Pogon shows the person the preview in the thread. Don't describe it again; reply with only what it doesn't already show.";
}

export const showUiLine = `When the person asks to see UI, a layout, mockups or a few ideas to pick from, show them in the thread with ${showUiToolName} instead of describing them or starting a server.`;
