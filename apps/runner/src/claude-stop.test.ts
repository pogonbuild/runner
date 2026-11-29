import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as BunChildProcessSpawner from "@effect/platform-bun/BunChildProcessSpawner";
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import * as BunPath from "@effect/platform-bun/BunPath";
import { Deferred, type Duration, Effect, Fiber, Layer, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { afterAll, describe, expect, it } from "vite-plus/test";
import { makeSession } from "./claude-session";
import { stopOnInterrupt } from "./claude-stop";

const services = BunChildProcessSpawner.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
);

const root = mkdtempSync(join(tmpdir(), "pogon-claude-stop-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const fakeClaude = join(root, "claude.mjs");
writeFileSync(
  fakeClaude,
  `import { appendFileSync } from "node:fs";
import { spawn } from "node:child_process";
const [behaviour, heard] = process.argv.slice(2);
const stubborn = behaviour === "stubborn";
const tool = stubborn
  ? spawn(process.execPath, ["-e", "for (const s of ['SIGINT','SIGTERM']) process.on(s, () => {}); setInterval(() => {}, 1000)"], { stdio: "ignore" })
  : spawn("sleep", ["60"], { stdio: "ignore" });
if (stubborn) {
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => {});
}
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let at;
  while ((at = buffer.indexOf("\\n")) >= 0) {
    const line = buffer.slice(0, at);
    buffer = buffer.slice(at + 1);
    appendFileSync(heard, line + "\\n");
  }
});
process.stdin.on("end", () => {
  if (!stubborn) setTimeout(() => process.exit(0), 50);
});
console.log(JSON.stringify({ type: "system", tool: tool.pid }));
setInterval(() => console.log(JSON.stringify({ type: "assistant" })), 20);
`,
);

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

let runs = 0;

const stopRun = (
  behaviour: "polite" | "stubborn",
  grace: Duration.Input,
  options: { closed?: boolean } = {},
) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const started = yield* Deferred.make<{ claude: number; tool: number }>();
    const heard = join(root, `heard-${(runs += 1)}.jsonl`);
    writeFileSync(heard, "");
    const fiber = yield* Effect.scoped(
      Effect.gen(function* () {
        const session = yield* makeSession();
        const handle = yield* spawner.spawn(
          ChildProcess.make(process.execPath, [fakeClaude, behaviour, heard], {
            stdin: { stream: session.stdin, endOnDone: true },
          }),
        );
        if (options.closed) yield* session.close;
        yield* stopOnInterrupt({
          session,
          handle,
          live: () => ["b1"],
          grace,
          killGrace: "300 millis",
        });
        yield* Stream.decodeText(handle.stdout).pipe(
          Stream.splitLines,
          Stream.runForEach((line) =>
            Effect.gen(function* () {
              const event = JSON.parse(line) as { type: string; tool?: number };
              if (event.type === "system" && event.tool) {
                yield* Deferred.succeed(started, {
                  claude: Number(handle.pid),
                  tool: event.tool,
                });
              }
            }),
          ),
        );
      }),
    ).pipe(Effect.forkDetach);
    const pids = yield* Deferred.await(started);
    yield* Effect.sleep("100 millis");
    const at = Date.now();
    yield* Fiber.interrupt(fiber);
    const took = Date.now() - at;
    const lines = readFileSync(heard, "utf8")
      .split("\n")
      .filter(Boolean)
      .map(
        (line) =>
          (JSON.parse(line) as { request?: { subtype?: string } }).request
            ?.subtype,
      );
    return { took, pids, lines };
  }).pipe(Effect.provide(services), Effect.runPromise);

describe("stopOnInterrupt", () => {
  it("interrupts Claude, stops its background work and lets it exit on its own", async () => {
    const result = await stopRun("polite", "5 seconds");
    expect(result.lines).toEqual(["interrupt", "stop_task"]);
    expect(result.took).toBeLessThan(1_500);
    expect(alive(result.pids.claude)).toBe(false);
    expect(alive(result.pids.tool)).toBe(false);
  });

  it("falls back to SIGINT, then SIGKILL, when Claude ignores the interrupt", async () => {
    const result = await stopRun("stubborn", "300 millis");
    expect(result.lines).toEqual(["interrupt", "stop_task"]);
    expect(result.took).toBeLessThan(2_500);
    expect(alive(result.pids.claude)).toBe(false);
    expect(alive(result.pids.tool)).toBe(false);
  });

  it("goes straight to the signals once Claude's input is closed", async () => {
    const result = await stopRun("stubborn", "5 seconds", { closed: true });
    expect(result.lines).toEqual([]);
    expect(result.took).toBeLessThan(2_500);
    expect(alive(result.pids.claude)).toBe(false);
  });
});
