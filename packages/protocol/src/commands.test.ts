import { Option, Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";
import {
  clipText,
  commandLimits,
  findCommand,
  leadingCommand,
  mergeCommands,
  RunnerCommands,
} from "./commands";
import { RunnerMessageJson } from "./index";

const decode = Schema.decodeUnknownOption(RunnerCommands);

describe("leadingCommand", () => {
  it("reads the command that opens the message and its arguments", () => {
    expect(leadingCommand("/review-pr 42 focus on tests")).toEqual({
      name: "review-pr",
      args: "42 focus on tests",
    });
    expect(leadingCommand("  /oh-my-claude:prime --quick\nmore")).toEqual({
      name: "oh-my-claude:prime",
      args: "--quick\nmore",
    });
    expect(leadingCommand("/compact")).toEqual({ name: "compact", args: "" });
  });

  it("leaves paths and mid-message slashes alone", () => {
    expect(leadingCommand("/Users/pogi/notes.md is wrong")).toBeNull();
    expect(leadingCommand("please run /compact")).toBeNull();
    expect(leadingCommand("/")).toBeNull();
  });
});

describe("mergeCommands", () => {
  it("keeps the first copy of a name and fills in what it lacks", () => {
    const merged = mergeCommands(
      [{ name: "review", source: "builtin" }],
      [
        { name: "Review", description: "Review the branch", source: "project" },
        { name: "/deploy", hint: "<env>", source: "project" },
      ],
    );
    expect(merged).toEqual([
      { name: "review", description: "Review the branch", source: "builtin" },
      { name: "deploy", hint: "<env>", source: "project" },
    ]);
  });

  it("keeps a skill and a command with the same name apart", () => {
    const merged = mergeCommands([
      { name: "release-notes", source: "user", skill: true },
      { name: "release-notes", source: "project" },
    ]);
    expect(merged).toHaveLength(2);
  });

  it("drops names a harness can't run and caps the list", () => {
    const many = Array.from({ length: commandLimits.count + 10 }, (_, i) => ({
      name: `c${i}`,
      source: "user" as const,
    }));
    const merged = mergeCommands([{ name: "bad name", source: "user" }], many);
    expect(merged).toHaveLength(commandLimits.count);
    expect(merged[0]?.name).toBe("c0");
  });

  it("clips long text to one tidy line", () => {
    const long = `${"word ".repeat(80)}end`;
    const [command] = mergeCommands([
      { name: "x", description: `first\n\nsecond ${long}`, source: "user" },
    ]);
    expect(command?.description?.length).toBeLessThanOrEqual(
      commandLimits.description,
    );
    expect(command?.description).toMatch(/^first second word/);
    expect(command?.description?.endsWith("…")).toBe(true);
    expect(clipText("  a \n b ", 10)).toBe("a b");
  });
});

describe("findCommand", () => {
  it("matches commands by name, never skills", () => {
    const list = mergeCommands([
      { name: "Compact", source: "builtin" },
      { name: "lint", source: "user", skill: true },
    ]);
    expect(findCommand(list, "compact")?.name).toBe("Compact");
    expect(findCommand(list, "lint")).toBeNull();
  });
});

describe("RunnerCommands", () => {
  it("decodes a runner's list inside a runner message", () => {
    const message = {
      _tag: "RunnerCommands",
      harness: "claude",
      commands: [{ name: "compact", source: "builtin" }],
    };
    expect(Option.isSome(decode(message))).toBe(true);
    expect(
      Option.isSome(
        Schema.decodeUnknownOption(RunnerMessageJson)(JSON.stringify(message)),
      ),
    ).toBe(true);
  });

  it("refuses oversized lists and fields", () => {
    expect(
      Option.isNone(
        decode({
          _tag: "RunnerCommands",
          harness: "codex",
          commands: [
            {
              name: "x",
              description: "y".repeat(commandLimits.description + 1),
              source: "user",
            },
          ],
        }),
      ),
    ).toBe(true);
    expect(
      Option.isNone(
        decode({
          _tag: "RunnerCommands",
          harness: "claude",
          commands: [{ name: "x", source: "somewhere" }],
        }),
      ),
    ).toBe(true);
  });
});
