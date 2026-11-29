import { join } from "node:path";
import * as BunChildProcessSpawner from "@effect/platform-bun/BunChildProcessSpawner";
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import * as BunPath from "@effect/platform-bun/BunPath";
import type { RunnerMessage } from "@pogon/protocol";
import { Effect, Layer, Option, Queue } from "effect";
import { afterAll, describe, expect, it } from "vite-plus/test";
import {
  makeClaudeUsage,
  probeUsage,
  usageArgs,
  usageEnv,
  usageFromLine,
  usageFromResponse,
  usageMessages,
  usageRequest,
} from "./claude-usage";
import { type FakeMode, makeFakeClaude } from "./fake-claude";
import { spawnTimeout } from "./test-git";

const services = BunChildProcessSpawner.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
);

const sessionReset = "2026-11-17T15:00:00.000000+00:00";
const weekReset = "2026-11-21T09:00:00.000000+00:00";

const full = {
  session: {},
  subscription_type: "max",
  rate_limits_available: true,
  rate_limits: {
    five_hour: { utilization: 37.5, resets_at: sessionReset },
    seven_day: { utilization: 41, resets_at: weekReset, limit_dollars: null },
    seven_day_opus: { utilization: 12, resets_at: weekReset },
    seven_day_sonnet: null,
    seven_day_omelette: { utilization: 3, resets_at: weekReset },
    model_scoped: [
      { display_name: "Fable", utilization: 1, resets_at: weekReset },
      { display_name: "Opus", utilization: 12, resets_at: weekReset },
    ],
    extra_usage: {
      is_enabled: true,
      monthly_limit: 5000,
      used_credits: 1250,
      utilization: 20,
      currency: "USD",
    },
    limits: [],
  },
  behaviors: null,
};

describe("usageFromResponse", () => {
  it("reads the session, weekly, scoped weekly and extra windows", () => {
    expect(usageFromResponse(full)).toEqual({
      usage: {
        available: true,
        plan: "max",
        windows: [
          {
            id: "session",
            label: "Session",
            usedPercent: 37.5,
            resetsAt: Date.parse(sessionReset),
            minutes: 300,
          },
          {
            id: "weekly",
            label: "Weekly",
            usedPercent: 41,
            resetsAt: Date.parse(weekReset),
            minutes: 10080,
          },
          {
            id: "weekly-opus",
            label: "Weekly Opus",
            usedPercent: 12,
            resetsAt: Date.parse(weekReset),
            minutes: 10080,
          },
          {
            id: "weekly-fable",
            label: "Weekly Fable",
            usedPercent: 1,
            resetsAt: Date.parse(weekReset),
            minutes: 10080,
          },
          { id: "extra", label: "Extra usage", usedPercent: 25 },
        ],
      },
    });
  });

  it("leaves out the session when Claude sends no session window", () => {
    const result = usageFromResponse({
      subscription_type: "max",
      rate_limits_available: true,
      rate_limits: {
        five_hour: null,
        seven_day: { utilization: 8, resets_at: weekReset },
        extra_usage: { is_enabled: false, monthly_limit: 0 },
        limits: [{ kind: "weekly_all", group: "weekly", percent: 8 }],
      },
    });
    expect(result).toEqual({
      usage: {
        available: true,
        plan: "max",
        windows: [
          {
            id: "weekly",
            label: "Weekly",
            usedPercent: 8,
            resetsAt: Date.parse(weekReset),
            minutes: 10080,
          },
        ],
      },
    });
  });

  it("clamps percents and drops a reset time it can't read", () => {
    const result = usageFromResponse({
      rate_limits_available: true,
      rate_limits: {
        five_hour: { utilization: 104.26, resets_at: "soon" },
        seven_day: { utilization: -3, resets_at: null },
      },
    });
    expect(result).toEqual({
      usage: {
        available: true,
        windows: [
          { id: "session", label: "Session", usedPercent: 100, minutes: 300 },
          { id: "weekly", label: "Weekly", usedPercent: 0, minutes: 10080 },
        ],
      },
    });
  });

  it("reports no plan limits when signed out or on an API key", () => {
    expect(
      usageFromResponse({
        session: {},
        subscription_type: null,
        rate_limits_available: false,
        rate_limits: null,
        behaviors: null,
      }),
    ).toEqual({ usage: { available: false, windows: [] } });
  });

  it("fails when Claude has plan limits but couldn't load them", () => {
    expect(
      usageFromResponse({
        subscription_type: "max",
        rate_limits_available: true,
        rate_limits: null,
      }),
    ).toEqual({ error: usageMessages.unloaded });
  });

  it("rejects a malformed body and skips malformed windows", () => {
    expect(usageFromResponse(null)).toEqual({ error: usageMessages.malformed });
    expect(usageFromResponse("max")).toEqual({
      error: usageMessages.malformed,
    });
    expect(
      usageFromResponse({ rate_limits_available: "yes", rate_limits: {} }),
    ).toEqual({ error: usageMessages.malformed });
    expect(
      usageFromResponse({
        rate_limits_available: true,
        rate_limits: {
          five_hour: { utilization: "lots", resets_at: sessionReset },
          seven_day: { utilization: 20 },
          model_scoped: [
            { display_name: 4, utilization: 1 },
            { display_name: "   ", utilization: 1 },
            "Fable",
          ],
          extra_usage: { is_enabled: "true" },
        },
      }),
    ).toEqual({
      usage: {
        available: true,
        windows: [
          { id: "weekly", label: "Weekly", usedPercent: 20, minutes: 10080 },
        ],
      },
    });
  });
});

describe("usageFromLine", () => {
  const reply = (requestId: string, response: object) =>
    JSON.stringify({
      type: "control_response",
      response: { request_id: requestId, ...response },
    });

  it("answers only the probe's own control response", () => {
    expect(Option.isNone(usageFromLine('{"type":"system"}', "r1"))).toBe(true);
    expect(Option.isNone(usageFromLine("not json", "r1"))).toBe(true);
    expect(
      Option.isNone(
        usageFromLine(
          reply("r2", { subtype: "success", response: full }),
          "r1",
        ),
      ),
    ).toBe(true);
    expect(
      usageFromLine(reply("r1", { subtype: "success", response: full }), "r1"),
    ).toEqual(Option.some(usageFromResponse(full)));
  });

  it("asks for an update when the CLI doesn't know get_usage", () => {
    expect(
      usageFromLine(
        reply("r1", {
          subtype: "error",
          error: "Unsupported control request subtype: get_usage",
        }),
        "r1",
      ),
    ).toEqual(Option.some({ error: usageMessages.outdated }));
    expect(
      usageFromLine(reply("r1", { subtype: "error", error: "boom" }), "r1"),
    ).toEqual(Option.some({ error: usageMessages.failed }));
  });

  it("writes one get_usage request that skips the transcript scan", () => {
    const line = usageRequest("r1");
    expect(line.endsWith("\n")).toBe(true);
    expect(JSON.parse(line)).toEqual({
      type: "control_request",
      request_id: "r1",
      request: { subtype: "get_usage", skip_behaviors: true },
    });
  });

  it("runs Claude on the plan, not an API key", () => {
    const env = usageEnv({ PATH: "/usr/bin", ANTHROPIC_API_KEY: "sk-test" });
    expect(env.PATH).toBe("/usr/bin");
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.ENABLE_CLAUDEAI_MCP_SERVERS).toBe("false");
  });
});

const fake = makeFakeClaude();
afterAll(fake.remove);

const usageReply = {
  get_usage: {
    ok: {
      subscription_type: "max",
      rate_limits_available: true,
      rate_limits: {
        five_hour: { utilization: 50, resets_at: null },
        seven_day: null,
      },
    },
  },
};

function probe(
  mode: FakeMode,
  overrides: { bin?: string; timeout?: number } = {},
) {
  return Effect.runPromise(
    probeUsage({
      bin: overrides.bin ?? fake.bin,
      env: fake.env(usageReply, mode, { ANTHROPIC_API_KEY: "sk-test" }),
      cwd: fake.dir,
      timeout: overrides.timeout ?? 5_000,
    }).pipe(Effect.provide(services)),
  );
}

describe("probeUsage", { timeout: spawnTimeout }, () => {
  it("asks the CLI for usage over stream-json and reads the answer", async () => {
    fake.reset();
    expect(await probe("answer")).toEqual({
      usage: {
        available: true,
        plan: "max",
        windows: [
          { id: "session", label: "Session", usedPercent: 50, minutes: 300 },
        ],
      },
    });
    const [call] = fake.calls();
    expect(call?.request).toEqual({
      subtype: "get_usage",
      skip_behaviors: true,
    });
    expect(call?.apiKey).toBe(false);
    expect(call?.argv).toEqual(expect.arrayContaining([...usageArgs]));
  });

  it("says when the CLI doesn't know get_usage", async () => {
    const answer = await Effect.runPromise(
      probeUsage({
        bin: fake.bin,
        env: fake.env({ get_usage: { error: "Unknown subtype get_usage" } }),
        cwd: fake.dir,
      }).pipe(Effect.provide(services)),
    );
    expect(answer).toEqual({ error: usageMessages.outdated });
  });

  it("gives up when the CLI never answers", async () => {
    const started = Date.now();
    expect(await probe("hang", { timeout: 300 })).toEqual({
      error: usageMessages.slow,
    });
    expect(Date.now() - started).toBeLessThan(4_000);
  });

  it("says so when the CLI exits without answering", async () => {
    expect(await probe("silent")).toEqual({ error: usageMessages.silent });
  });

  it("says so when Claude Code isn't installed", async () => {
    expect(
      await probe("answer", { bin: join(fake.dir, "missing-claude") }),
    ).toEqual({
      error: usageMessages.missing,
    });
  });

  it("answers the room with the request's id", async () => {
    const reply = await Effect.runPromise(
      Effect.gen(function* () {
        const outbox = yield* Queue.unbounded<RunnerMessage>();
        const usage = yield* makeClaudeUsage({
          outbox,
          probe: { bin: fake.bin, env: fake.env(usageReply), cwd: fake.dir },
        });
        yield* usage.handle({ _tag: "GetClaudeUsage", requestId: "r9" });
        return yield* Queue.take(outbox);
      }).pipe(Effect.provide(services)),
    );
    expect(reply).toMatchObject({
      _tag: "ClaudeUsageRead",
      requestId: "r9",
      usage: { available: true, plan: "max" },
    });
  });
});
