import { describe, expect, it } from "vite-plus/test";
import {
  isReservedSlug,
  reservedSlugs,
  settingsPath,
  slugProblem,
  taskPath,
  workspacePath,
  workspaceSlugPattern,
} from "./workspace-paths";

describe("workspace paths", () => {
  it("puts the slug first", () => {
    expect(workspacePath("sundial")).toBe("/sundial");
    expect(workspacePath("sundial", "/queue")).toBe("/sundial/queue");
    expect(settingsPath("sundial", "integrations")).toBe(
      "/sundial/settings/integrations",
    );
  });

  it("encodes task refs", () => {
    expect(taskPath("sundial", "PGN-12")).toBe("/sundial/task/PGN-12");
    expect(taskPath("sundial", "pogon#12")).toBe("/sundial/task/pogon%2312");
  });
});

describe("workspace slugs", () => {
  it("rejects every reserved slug", () => {
    for (const slug of reservedSlugs) {
      expect(workspaceSlugPattern.test(slug)).toBe(true);
      expect(isReservedSlug(slug)).toBe(true);
      expect(slugProblem(slug)).toBe(
        `Pogon uses /${slug} for its own pages. Pick another URL.`,
      );
    }
  });

  it("covers the top-level pages", () => {
    for (const slug of [
      "api",
      "assets",
      "sign-in",
      "welcome",
      "onboarding",
      "new-workspace",
      "join",
      "device",
      "download",
      "settings",
      "task",
      "queue",
      "issues",
      "usage",
      "waiting",
      "schedules",
      "flows",
      "demo",
    ]) {
      expect(isReservedSlug(slug)).toBe(true);
    }
  });

  it("accepts ordinary slugs and explains bad ones", () => {
    expect(slugProblem("sundial")).toBeNull();
    expect(slugProblem("settings-2")).toBeNull();
    expect(slugProblem("Sundial")).toBe(
      "Use 3 to 32 lowercase letters, numbers or dashes.",
    );
    expect(slugProblem("ab")).toBe(
      "Use 3 to 32 lowercase letters, numbers or dashes.",
    );
  });
});
