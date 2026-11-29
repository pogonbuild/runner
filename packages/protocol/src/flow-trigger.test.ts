import { Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";
import {
  FlowTrigger,
  readTriggerDraft,
  triggerFromDraft,
  triggerRepoMatch,
  triggerText,
} from "./flow-trigger";

const base = { id: "t1", owner: "u1", createdAt: 1 };

function draft(body: unknown) {
  const read = readTriggerDraft(body);
  if (!read.ok) throw new Error(read.message);
  return read.draft;
}

describe("trigger drafts", () => {
  it("reads each kind and builds a stored trigger", () => {
    const status = triggerFromDraft(
      draft({ kind: "linear_status", state: " Ready ", teams: ["team-1"] }),
      base,
    );
    expect(status).toEqual({
      ...base,
      enabled: true,
      kind: "linear_status",
      state: "Ready",
      teams: ["team-1"],
    });
    const label = triggerFromDraft(
      draft({
        kind: "label",
        source: "github",
        label: "agent",
        repos: ["northwind/api"],
        teams: ["ignored"],
        push: true,
      }),
      base,
    );
    expect(label).toMatchObject({
      kind: "label",
      source: "github",
      repos: ["northwind/api"],
      teams: [],
      push: true,
    });
    const linearLabel = triggerFromDraft(
      draft({ kind: "label", source: "linear", label: "agent", push: true }),
      base,
    );
    expect(linearLabel).toMatchObject({ repos: [], teams: [] });
    expect(linearLabel).not.toHaveProperty("push");
    expect(
      triggerFromDraft(
        draft({ kind: "pull_request", repos: ["northwind/api"] }),
        base,
      ),
    ).toEqual({
      ...base,
      enabled: true,
      kind: "pull_request",
      by: "teammate",
      repos: ["northwind/api"],
    });
    expect(
      triggerFromDraft(
        draft({
          kind: "merge",
          repos: ["northwind/docs"],
          prompt: "Update the docs for what changed.",
        }),
        base,
      ),
    ).toMatchObject({ kind: "merge", into: "work_branch" });
    for (const trigger of [status, label, linearLabel]) {
      expect(Schema.is(FlowTrigger)(trigger)).toBe(true);
    }
  });

  it("says what is missing", () => {
    expect(readTriggerDraft({ kind: "linear_status" })).toEqual({
      ok: false,
      message: "Name the Linear status, like Ready.",
    });
    expect(readTriggerDraft({ kind: "label", source: "jira" }).ok).toBe(false);
    expect(readTriggerDraft({ kind: "pull_request", repos: [] })).toEqual({
      ok: false,
      message: "Pick the repos to watch.",
    });
    expect(
      readTriggerDraft({ kind: "merge", repos: ["northwind/api"], prompt: "" })
        .ok,
    ).toBe(false);
    expect(
      readTriggerDraft({ kind: "pull_request", repos: ["not a repo"] }),
    ).toEqual({ ok: false, message: "Pick repos as owner/name." });
    expect(readTriggerDraft({ kind: "schedule" }).ok).toBe(false);
  });

  it("describes a trigger in words and matches repos without case", () => {
    const label = triggerFromDraft(
      draft({ kind: "label", source: "github", label: "agent" }),
      base,
    );
    expect(triggerText(label)).toBe(
      "The agent label is added to a GitHub issue or pull request in any repo",
    );
    const status = triggerFromDraft(
      draft({ kind: "linear_status", state: "Ready", teams: ["a", "b"] }),
      base,
    );
    expect(
      triggerText(status, (id) => (id === "a" ? "Engineering" : "Design")),
    ).toBe("A Linear issue moves to Ready in Engineering and Design");
    expect(triggerRepoMatch([], "northwind/api")).toBe(true);
    expect(triggerRepoMatch(["Northwind/API"], "northwind/api")).toBe(true);
    expect(triggerRepoMatch(["northwind/web"], "northwind/api")).toBe(false);
  });
});
