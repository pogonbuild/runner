import { type RunStepKind, type StepReport, stepLabels } from "./flow";
import type { ToolLine, TranscriptItem } from "./transcript";

export const maxProofChecks = 10;
export const maxProofScreenshots = 3;
export const maxCheckLabel = 120;

export type AgentCheck = {
  readonly label: string;
  readonly passed: boolean;
  readonly exit?: number;
  readonly runs: number;
};

export type AgentChecks = {
  readonly checks: ReadonlyArray<AgentCheck>;
  readonly commands: number;
};

const checkTools = new Set([
  "vitest",
  "jest",
  "pytest",
  "eslint",
  "biome",
  "ruff",
  "mypy",
  "pyright",
  "tsc",
  "vue-tsc",
  "svelte-check",
  "playwright",
  "cypress",
  "mocha",
  "oxlint",
  "rspec",
  "phpunit",
  "tox",
  "golangci-lint",
  "swiftlint",
  "rubocop",
  "flake8",
  "pylint",
]);

const subcommandChecks: Record<string, ReadonlySet<string>> = {
  go: new Set(["test", "vet", "build"]),
  cargo: new Set(["test", "check", "build", "clippy", "nextest"]),
  swift: new Set(["test", "build"]),
  dotnet: new Set(["test", "build"]),
  mix: new Set(["test", "compile"]),
  deno: new Set(["test", "lint", "check"]),
  xcodebuild: new Set(["test", "build"]),
  bazel: new Set(["test", "build"]),
  zig: new Set(["test", "build"]),
  mvn: new Set(["test", "verify"]),
  gradle: new Set(["test", "build", "check"]),
  gradlew: new Set(["test", "build", "check"]),
};

const scriptRunners = new Set([
  "pnpm",
  "npm",
  "yarn",
  "bun",
  "vp",
  "npx",
  "pnpx",
  "bunx",
  "uv",
  "uvx",
  "poetry",
  "pipenv",
  "hatch",
  "nx",
  "turbo",
  "lerna",
  "make",
  "just",
  "task",
  "rake",
  "bundle",
  "python",
  "python3",
]);

const notChecks = new Set([
  "install",
  "i",
  "ci",
  "add",
  "remove",
  "rm",
  "uninstall",
  "un",
  "update",
  "up",
  "upgrade",
  "outdated",
  "info",
  "view",
  "why",
  "link",
  "unlink",
  "init",
  "create",
  "publish",
  "pack",
  "config",
  "cache",
  "store",
  "list",
  "ls",
  "audit",
  "dedupe",
  "prune",
  "version",
  "login",
  "whoami",
  "help",
]);

const checkWord =
  /\b(?:test|tests|vitest|jest|pytest|unittest|lint|eslint|biome|ruff|mypy|pyright|tsc|typecheck|type-check|check|build|playwright|e2e|rspec)\b/i;

const wrapper =
  /^(?:\(|\{|\w+=\S*\s+|(?:time|env|nice|nohup|command|exec|xvfb-run)\s+|timeout\s+\S+\s+)/;

function program(segment: string) {
  let rest = segment.trim();
  for (let step = 0; step < 12; step++) {
    const found = wrapper.exec(rest);
    if (!found) break;
    rest = rest.slice(found[0].length).trimStart();
  }
  const words = rest.split(/\s+/).filter(Boolean);
  const first = words[0] ?? "";
  return {
    name: first.slice(first.lastIndexOf("/") + 1),
    args: words.slice(1),
  };
}

function segmentIsCheck(segment: string) {
  const { name, args } = program(segment);
  if (!name) return false;
  if (checkTools.has(name)) return true;
  const subcommands = subcommandChecks[name];
  if (subcommands) {
    const sub = args.find((arg) => !arg.startsWith("-"));
    return sub !== undefined && subcommands.has(sub);
  }
  if (!scriptRunners.has(name)) return false;
  const words = args.filter((arg) => !arg.startsWith("-"));
  const lead = words[0];
  if (lead === undefined || notChecks.has(lead)) return false;
  return words.some((word) => checkWord.test(word));
}

export function isCheckCommand(command: string) {
  return command
    .split(/&&|\|\||;|\||\n/)
    .some((segment) => segmentIsCheck(segment));
}

const secretName = /(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|AUTH|CREDENTIALS?)$/i;
const absoluteCd = /^\s*cd\s+(?:"\/[^"]*"|'\/[^']*'|\/\S*)\s*(?:&&|;)\s*/;

export function checkLabel(command: string) {
  let line = (command.trim().split("\n")[0] ?? "").trim();
  for (let step = 0; step < 4; step++) {
    const found = absoluteCd.exec(line);
    if (!found) break;
    line = line.slice(found[0].length);
  }
  line = line.replace(
    /(^|\s)(\w+)=(\S+)/g,
    (all, space: string, name: string) =>
      secretName.test(name) ? `${space}${name}=***` : all,
  );
  return line.length > maxCheckLabel
    ? `${line.slice(0, maxCheckLabel - 1).trimEnd()}…`
    : line;
}

export function commandOf(line: ToolLine) {
  return (line.command ?? line.target).trim();
}

export function lineFailed(line: ToolLine) {
  return line.failed === true || (line.exit !== undefined && line.exit !== 0);
}

function transcriptTools(items: ReadonlyArray<TranscriptItem> | undefined) {
  return (items ?? []).flatMap((item) =>
    item.kind === "tool" ? [item.tool] : [],
  );
}

export function agentChecks(
  items: ReadonlyArray<TranscriptItem> | undefined,
): AgentChecks {
  const commands = transcriptTools(items).filter(
    (line) => line.tool === "Bash" && commandOf(line),
  );
  const latest = new Map<string, AgentCheck>();
  for (const line of commands) {
    const command = commandOf(line);
    if (!isCheckCommand(command)) continue;
    const label = checkLabel(command);
    const runs = (latest.get(label)?.runs ?? 0) + 1;
    latest.delete(label);
    const failed = lineFailed(line);
    latest.set(label, {
      label,
      passed: !failed,
      ...(failed && line.exit !== undefined && line.exit !== 0
        ? { exit: line.exit }
        : {}),
      runs,
    });
  }
  return { checks: [...latest.values()], commands: commands.length };
}

export function shownChecks(found: AgentChecks, max = maxProofChecks) {
  const checks = found.checks.slice(-max);
  const counted = checks.reduce((sum, check) => sum + check.runs, 0);
  return { checks, others: Math.max(0, found.commands - counted) };
}

export function checksSummary(checks: ReadonlyArray<AgentCheck>) {
  if (checks.length === 0) return null;
  const failed = checks.filter((check) => !check.passed).length;
  if (checks.length === 1) {
    return failed > 0 ? "Ran 1 check, it failed" : "Ran 1 check, it passed";
  }
  return failed > 0
    ? `Ran ${checks.length} checks, ${failed} failed`
    : `Ran ${checks.length} checks, all passed`;
}

export function proofScreenshots(
  items: ReadonlyArray<TranscriptItem> | undefined,
  max = maxProofScreenshots,
) {
  return transcriptTools(items)
    .filter((line) => line.image && !line.agent)
    .slice(-max);
}

export function stepReportLine(
  kind: RunStepKind | undefined,
  report: StepReport,
) {
  const step = kind === "test" ? stepLabels.test : stepLabels.review;
  const checks =
    report.checks === "passed"
      ? "checks passed"
      : report.checks === "failed"
        ? "checks failed"
        : "checks not run";
  const count = report.findings.length;
  const findings =
    count === 0
      ? "no findings"
      : count === 1
        ? "1 finding"
        : `${count} findings`;
  return { step, text: `${checks}, ${findings}` };
}
