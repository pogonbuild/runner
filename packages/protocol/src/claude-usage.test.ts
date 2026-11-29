import { Option, Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";
import {
  claudeUsageFeature,
  ClaudeUsageReport,
  maxUsageWindows,
  protocolVersion,
  RoomMessageJson,
  RunnerMessageJson,
} from "./index";

const roundTrip = <A>(schema: Schema.Codec<A, string>, value: A) =>
  Schema.decodeUnknownSync(schema)(Schema.encodeSync(schema)(value));

const decodeRunner = Schema.decodeUnknownOption(RunnerMessageJson);

const usage = {
  available: true,
  plan: "max",
  windows: [
    {
      id: "session",
      label: "Session",
      usedPercent: 37.5,
      resetsAt: 1_795_446_000_000,
      minutes: 300,
    },
    {
      id: "weekly-opus",
      label: "Weekly Opus",
      usedPercent: 12,
      minutes: 10080,
    },
    { id: "extra", label: "Extra usage", usedPercent: 0 },
  ],
};

const read = (value: unknown) =>
  JSON.stringify({ _tag: "ClaudeUsageRead", requestId: "r1", usage: value });

describe("claude usage protocol", () => {
  it("round-trips the room's request and the runner's answer", () => {
    const ask = { _tag: "GetClaudeUsage", requestId: "r1" } as const;
    expect(roundTrip(RoomMessageJson, ask)).toEqual(ask);
    const answer = { _tag: "ClaudeUsageRead", requestId: "r1", usage } as const;
    expect(roundTrip(RunnerMessageJson, answer)).toEqual(answer);
    const failed = {
      _tag: "ClaudeUsageRead",
      requestId: "r1",
      error: "Claude Code didn't report your usage in time.",
    } as const;
    expect(roundTrip(RunnerMessageJson, failed)).toEqual(failed);
    const signedOut = {
      _tag: "ClaudeUsageRead",
      requestId: "r1",
      usage: { available: false, windows: [] },
    } as const;
    expect(roundTrip(RunnerMessageJson, signedOut)).toEqual(signedOut);
  });

  it("rejects windows it can't show", () => {
    const window = usage.windows[0];
    for (const bad of [
      { ...window, usedPercent: 101 },
      { ...window, usedPercent: -1 },
      { ...window, usedPercent: Number.NaN },
      { ...window, id: "Weekly Opus" },
      { ...window, label: "" },
      { ...window, minutes: 0 },
    ]) {
      expect(
        Option.isNone(decodeRunner(read({ ...usage, windows: [bad] }))),
      ).toBe(true);
    }
    expect(
      Option.isNone(
        decodeRunner(
          read({
            ...usage,
            windows: Array.from({ length: maxUsageWindows + 1 }, (_, i) => ({
              ...window,
              id: `w-${i}`,
            })),
          }),
        ),
      ),
    ).toBe(true);
    expect(Option.isNone(decodeRunner(read({ windows: [] })))).toBe(true);
  });

  it("announces the feature on the hello", () => {
    const hello = {
      _tag: "RunnerHello",
      protocol: protocolVersion,
      runnerVersion: "0.1.9",
      hostname: "northwind-mbp",
      os: "macOS 26.2",
      arch: "arm64",
      slots: 2,
      repos: [],
      features: [claudeUsageFeature],
    } as const;
    expect(roundTrip(RunnerMessageJson, hello)).toEqual(hello);
    expect(claudeUsageFeature).toBe("claude-usage");
  });

  it("decodes the report the Worker gives the Usage page", () => {
    const decode = Schema.decodeUnknownOption(ClaudeUsageReport);
    const checked = {
      ...usage,
      checkedAt: 1_795_440_000_000,
      hostname: "northwind-mbp",
      kind: "local",
    };
    expect(
      decode({ state: "ready", hostname: "northwind-mbp", usage: checked }),
    ).toEqual(
      Option.some({
        state: "ready",
        hostname: "northwind-mbp",
        usage: checked,
      }),
    );
    expect(decode({ state: "offline", usage: null })).toEqual(
      Option.some({ state: "offline", usage: null }),
    );
    expect(Option.isNone(decode({ state: "asleep", usage: null }))).toBe(true);
    expect(
      Option.isNone(
        decode({ state: "ready", usage: { ...checked, kind: "vm" } }),
      ),
    ).toBe(true);
  });
});
