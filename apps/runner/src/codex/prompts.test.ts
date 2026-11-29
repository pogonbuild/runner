import { afterAll, describe, expect, it } from "vite-plus/test";
import { makeTree } from "../test-tree";
import {
  codexHome,
  codexPrompts,
  codexPromptText,
  expandPrompt,
  splitArgs,
} from "./prompts";

describe("expandPrompt", () => {
  it("fills positional, named and whole-argument placeholders", () => {
    expect(
      expandPrompt(
        "Fix $1 in $FILE, then $2.\nAll: $ARGUMENTS. Price $$5",
        'rounding FILE=src/totals.ts "add a test"',
      ),
    ).toBe(
      'Fix rounding in src/totals.ts, then add a test.\nAll: rounding FILE=src/totals.ts "add a test". Price $5',
    );
  });

  it("keeps unknown words and appends arguments a prompt doesn't place", () => {
    expect(expandPrompt("Check $HOME first.", "")).toBe("Check $HOME first.");
    expect(expandPrompt("Review the branch.", "focus on tax")).toBe(
      "Review the branch.\n\nfocus on tax",
    );
  });

  it("splits quoted arguments like a shell", () => {
    expect(splitArgs(`a "b c" 'd e' f\\"g`)).toEqual([
      "a",
      "b c",
      "d e",
      'f\\"g',
    ]);
  });
});

describe("codexPrompts", () => {
  const tree = makeTree({
    "prompts/close-month.md":
      "---\ndescription: Close the books for the month\nargument-hint: <month>\n---\nClose $1 and post the totals.\n",
    "prompts/notes.md": "# Draft release notes\n\nList what changed.",
    "prompts/.hidden.md": "skip",
    "prompts/readme.txt": "skip",
  });
  afterAll(tree.remove);

  it("lists the prompts folder as prompts: commands", async () => {
    expect(await codexPrompts(tree.root)).toEqual([
      {
        name: "prompts:close-month",
        description: "Close the books for the month",
        hint: "<month>",
        source: "user",
      },
      {
        name: "prompts:notes",
        description: "Draft release notes",
        source: "user",
      },
    ]);
  });

  it("expands one prompt without its frontmatter", async () => {
    expect(
      await codexPromptText(tree.root, "prompts:close-month", "October"),
    ).toBe("Close October and post the totals.");
    expect(await codexPromptText(tree.root, "prompts:missing", "")).toBeNull();
    expect(await codexPromptText(tree.root, "prompts:../notes", "")).toBeNull();
    expect(await codexPromptText(tree.root, "close-month", "")).toBeNull();
  });

  it("follows CODEX_HOME", () => {
    expect(codexHome({ CODEX_HOME: "/srv/codex" })).toBe("/srv/codex");
    expect(codexHome({})).toMatch(/\.codex$/);
  });
});
