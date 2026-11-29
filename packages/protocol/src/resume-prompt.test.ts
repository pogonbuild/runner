import { describe, expect, it } from "vite-plus/test";
import {
  automaticFollowUp,
  automaticFollowUpLabel,
  continuePrompt,
  retryPrompt,
} from "./resume-prompt";

describe("automatic follow-ups", () => {
  it("writes the continue and retry prompts", () => {
    expect(continuePrompt).toBe("Continue where you left off.");
    expect(retryPrompt("Tests failed", "Fix the export")).toBe(
      "The last run failed: Tests failed\n\nTry again:\n\nFix the export",
    );
    expect(retryPrompt()).toBe("The last run failed.\n\nTry again.");
  });

  it("recognises the prompts Pogon sends for you", () => {
    expect(automaticFollowUp(continuePrompt)).toBe("continue");
    expect(automaticFollowUp(retryPrompt("x", "y"))).toBe("retry");
    expect(automaticFollowUp(retryPrompt())).toBe("retry");
    expect(automaticFollowUp("Continue where you left off, but faster.")).toBe(
      null,
    );
    expect(automaticFollowUp("The last run failed and I know why")).toBe(null);
    expect(automaticFollowUp(null)).toBe(null);
    expect(automaticFollowUpLabel("continue")).toBe(
      "Continued where it left off",
    );
  });
});
