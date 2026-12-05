import { describe, expect, it } from "vite-plus/test";
import {
  agentChecks,
  checkLabel,
  checksSummary,
  isCheckCommand,
  proofScreenshots,
  shownChecks,
  stepReportLine,
  type ToolLine,
  type TranscriptItem,
} from "./index";

const bash = (
  command: string,
  extra: Partial<ToolLine> = {},
): TranscriptItem => ({
  kind: "tool",
  tool: { tool: "Bash", target: command, done: true, ...extra },
});

describe("check commands", () => {
  it("counts tests, linters, type checks and builds", () => {
    for (const command of [
      "pnpm test",
      "pnpm test reminders",
      "npm run test:unit",
      "yarn lint",
      "bun test",
      "bun run build",
      "pnpm --filter @sundial/web typecheck",
      "npx vitest run app/jobs",
      "npx tsc --noEmit",
      "./node_modules/.bin/eslint .",
      "vp check --fix apps/web/app/pricing.tsx",
      "vp test run apps/web",
      "pytest -q",
      "python -m pytest tests/test_invoices.py",
      "uv run mypy src",
      "ruff check .",
      "go test ./...",
      "cargo test --workspace",
      "cargo clippy",
      "swift test",
      "npx playwright test",
      "pnpm test:e2e",
      "make test",
      "CI=1 pnpm test",
      "timeout 300 pnpm test",
      "cd apps/web && pnpm test 2>&1 | tail -40",
      "(cd apps/api && pnpm lint)",
    ]) {
      expect(isCheckCommand(command), command).toBe(true);
    }
  });

  it("leaves other commands out", () => {
    for (const command of [
      "ls tests",
      "cat test/fixtures/invoice.json",
      "git checkout -b test",
      'git commit -m "fix lint"',
      "grep -rn build src",
      "pnpm install",
      "pnpm add -D vitest",
      "npm i jest",
      "pnpm dev",
      "node scripts/seed.js",
      "rg check apps",
      "echo test",
      "pnpm",
    ]) {
      expect(isCheckCommand(command), command).toBe(false);
    }
  });

  it("labels a command by its first line without the machine's folders", () => {
    expect(
      checkLabel("cd /Users/pogi/Pogon/tasks/SUN-39/sundial && pnpm test"),
    ).toBe("pnpm test");
    expect(checkLabel("cd apps/web && pnpm test")).toBe(
      "cd apps/web && pnpm test",
    );
    expect(checkLabel("pnpm test\npnpm lint")).toBe("pnpm test");
    expect(checkLabel("STRIPE_API_KEY=sk_live_1 CI=1 pnpm test")).toBe(
      "STRIPE_API_KEY=*** CI=1 pnpm test",
    );
    const long = checkLabel(`pnpm test ${"a".repeat(200)}`);
    expect(long.length).toBe(120);
    expect(long.endsWith("…")).toBe(true);
  });
});

describe("agentChecks", () => {
  it("keeps the latest result of each check and counts every command", () => {
    const found = agentChecks([
      bash("pnpm test", { failed: true, exit: 1 }),
      bash("ls app/jobs"),
      { kind: "text", text: "Fixed the test." },
      bash("pnpm lint", { failed: true }),
      bash("pnpm test", { output: "Tests  3 passed (3)" }),
      bash("git status"),
      { kind: "tool", tool: { tool: "Read", target: "app/jobs/reminders.ts" } },
    ]);
    expect(found.commands).toBe(5);
    expect(found.checks).toEqual([
      { label: "pnpm lint", passed: false, runs: 1 },
      { label: "pnpm test", passed: true, runs: 2 },
    ]);
    expect(shownChecks(found)).toEqual({ checks: found.checks, others: 2 });
  });

  it("treats a nonzero exit as a failure, as Codex reports every exit", () => {
    const found = agentChecks([
      bash("cargo test", { exit: 101 }),
      bash("cargo build", { exit: 0 }),
    ]);
    expect(found.checks).toEqual([
      { label: "cargo test", passed: false, exit: 101, runs: 1 },
      { label: "cargo build", passed: true, runs: 1 },
    ]);
  });

  it("uses the full command when the line shows only part of it", () => {
    const found = agentChecks([
      bash("Run the reminder tests", { command: "pnpm test reminders" }),
    ]);
    expect(found.checks.map((check) => check.label)).toEqual([
      "pnpm test reminders",
    ]);
  });

  it("shows the latest checks and counts the rest as other commands", () => {
    const items = Array.from({ length: 12 }, (_, index) =>
      bash(`pnpm test suite-${index}`),
    );
    const shown = shownChecks(agentChecks(items));
    expect(shown.checks).toHaveLength(10);
    expect(shown.checks[0]?.label).toBe("pnpm test suite-2");
    expect(shown.others).toBe(2);
  });

  it("sums up the checks", () => {
    const pass = { label: "pnpm test", passed: true, runs: 1 };
    const fail = { label: "pnpm lint", passed: false, runs: 1 };
    expect(checksSummary([])).toBeNull();
    expect(checksSummary([pass])).toBe("Ran 1 check, it passed");
    expect(checksSummary([fail])).toBe("Ran 1 check, it failed");
    expect(checksSummary([pass, pass, pass])).toBe("Ran 3 checks, all passed");
    expect(checksSummary([pass, fail, pass, pass])).toBe(
      "Ran 4 checks, 1 failed",
    );
  });
});

describe("proofScreenshots", () => {
  it("takes the latest screenshots of the run, not a subagent's", () => {
    const shot = (
      name: string,
      extra: Partial<ToolLine> = {},
    ): TranscriptItem => ({
      kind: "tool",
      tool: {
        tool: "mcp__browser__take_screenshot",
        target: "localhost:3000",
        image: { name },
        ...extra,
      },
    });
    const lines = proofScreenshots([
      shot("screenshot-00000001.jpg"),
      shot("screenshot-00000002.jpg"),
      shot("screenshot-00000003.jpg", { agent: "a1" }),
      shot("screenshot-00000004.jpg"),
      shot("screenshot-00000005.jpg"),
    ]);
    expect(lines.map((line) => line.image?.name)).toEqual([
      "screenshot-00000002.jpg",
      "screenshot-00000004.jpg",
      "screenshot-00000005.jpg",
    ]);
  });
});

describe("stepReportLine", () => {
  it("names the step, its checks and its findings", () => {
    expect(
      stepReportLine("review", { checks: "passed", findings: [], at: 1 }),
    ).toEqual({ step: "Review", text: "checks passed, no findings" });
    expect(
      stepReportLine("test", {
        checks: "failed",
        findings: [{ severity: "high", title: "Totals drift" }],
        at: 1,
      }),
    ).toEqual({ step: "Test", text: "checks failed, 1 finding" });
  });
});
