import { describe, expect, it } from "vite-plus/test";
import {
  builtinFlows,
  describeFlow,
  type FlowStep,
  flowName,
  folderFinish,
  folderFlowDescription,
  folderFlowName,
} from "./flow";
import {
  cappedFiles,
  describedPaths,
  looksBinary,
  readablePath,
  maxListedFiles,
  repoCommandPath,
  repoSkillPath,
  skillDescription,
} from "./repo-files";

const claude = { harness: "claude", runOn: "task" } as const;
const custom: FlowStep[] = [
  { id: "plan", kind: "plan", agent: claude },
  { id: "build", kind: "build", agent: claude, repairs: 2 },
  { id: "test", kind: "test", agent: claude, rounds: 2 },
  { id: "pull_request", kind: "pull_request", agent: claude },
];

function builtin(key: string) {
  const found = builtinFlows.find((entry) => entry.key === key);
  if (!found) throw new Error(key);
  return found;
}

describe("how a folder task finishes", () => {
  it("pushes from a worktree of a folder with a remote, and commits otherwise", () => {
    expect(folderFinish({ git: true, remote: true, checkout: false })).toBe(
      "push",
    );
    expect(folderFinish({ git: true, remote: true, checkout: true })).toBe(
      "commit",
    );
    expect(folderFinish({ git: true, remote: false, checkout: false })).toBe(
      "commit",
    );
    expect(folderFinish({ git: false, remote: false, checkout: true })).toBe(
      "none",
    );
  });

  it("names the last step after what the folder does instead of a PR", () => {
    const flow = { name: flowName(custom), steps: custom };
    expect(flow.name).toBe("Plan, build, test, PR");
    expect(folderFlowName(flow, "push")).toBe("Plan, build, test, push");
    expect(folderFlowName(flow, "commit")).toBe("Plan, build, test, commit");
    expect(folderFlowName(flow, "none")).toBe("Plan, build, test");
    const review = builtin("build_review");
    expect(folderFlowName(review, "push")).toBe("Build, review, push");
    expect(folderFlowName(builtin("just_build"), "push")).toBe("Just build");
    expect(folderFlowName({ name: "Ship it", steps: custom }, "push")).toBe(
      "Ship it",
    );
  });

  it("describes the end of the run without a pull request", () => {
    const just = builtin("just_build");
    expect(folderFlowDescription(just, "push")).toBe(
      "One Build run, then Pogon pushes the task's branch.",
    );
    expect(folderFlowDescription(just, "none")).toBe("One Build run.");
    const review = builtin("build_review");
    expect(folderFlowDescription(review, "commit")).toBe(review.description);
    const flow = { description: describeFlow(custom), steps: custom };
    expect(folderFlowDescription(flow, "commit")).toBe(
      "You approve a plan first, Build repairs failing checks up to 2 times, a fresh session runs the checks, up to 2 rounds, then the work stays committed on the task's branch.",
    );
    expect(
      folderFlowDescription({ description: "Ours.", steps: custom }, "push"),
    ).toBe("Ours.");
  });
});

describe("repo files", () => {
  it("finds skills and commands once each and reads their descriptions", () => {
    const files = [
      ".claude/skills/release/SKILL.md",
      ".agents/skills/release/SKILL.md",
      ".claude/commands/ship.md",
      "src/app.ts",
    ];
    expect(describedPaths(files, repoSkillPath)).toEqual([
      { name: "release", path: ".claude/skills/release/SKILL.md" },
    ]);
    expect(describedPaths(files, repoCommandPath)).toEqual([
      { name: "ship", path: ".claude/commands/ship.md" },
    ]);
    expect(
      skillDescription(
        '---\nname: release\ndescription: "Cut a release"\n---\n',
      ),
    ).toBe("Cut a release");
  });

  it("caps the list by count and by size", () => {
    const many = Array.from(
      { length: maxListedFiles + 5 },
      (_, index) => `src/${index}.ts`,
    );
    const capped = cappedFiles(many);
    expect(capped.files).toHaveLength(maxListedFiles);
    expect(capped.truncated).toBe(true);
    const long = Array.from(
      { length: 2_000 },
      (_, index) => `${"deep/".repeat(100)}${index}.ts`,
    );
    expect(cappedFiles(long).truncated).toBe(true);
    expect(cappedFiles(["a.ts", "", "b.ts"])).toEqual({
      files: ["a.ts", "b.ts"],
      truncated: false,
    });
  });
});

describe("readable files", () => {
  it("only reads plain paths inside the folder", () => {
    expect(readablePath("src/totals.ts")).toBe(true);
    for (const path of [
      "",
      "/etc/hosts",
      "../x",
      "src//a",
      "./a",
      ".git/config",
      "a/.git/HEAD",
    ]) {
      expect(readablePath(path)).toBe(false);
    }
  });

  it("calls a file binary when it has a NUL byte near the start", () => {
    expect(looksBinary(new TextEncoder().encode("plain text"))).toBe(false);
    expect(looksBinary(new Uint8Array([137, 80, 78, 71, 0]))).toBe(true);
  });
});
