import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as BunChildProcessSpawner from "@effect/platform-bun/BunChildProcessSpawner";
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import * as BunPath from "@effect/platform-bun/BunPath";
import { Effect, Layer } from "effect";
import { afterAll, describe, expect, it } from "vite-plus/test";
import {
  cleanOutput,
  directoryShell,
  heldBack,
  maskSecrets,
  passwdShell,
  runShell,
  secretValues,
  shellCandidates,
  shellEnv,
  type ShellOptions,
  type ShellSnapshot,
} from "./shell";

const services = BunChildProcessSpawner.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
);

const cwd = mkdtempSync(join(tmpdir(), "pogon-shell-"));
afterAll(() => rmSync(cwd, { recursive: true, force: true }));

const env = { PATH: process.env.PATH, SHELL: "/bin/sh", HOME: cwd };

function shell(command: string, options: Partial<ShellOptions> = {}) {
  const seen: ShellSnapshot[] = [];
  const outcome = Effect.runPromise(
    runShell({
      command,
      cwd,
      env,
      secrets: [],
      onOutput: (snapshot) => Effect.sync(() => seen.push(snapshot)),
      ...options,
    }).pipe(Effect.provide(services)),
  );
  return outcome.then((result) => ({ result, seen }));
}

describe("runShell", () => {
  it("runs the command in the worktree and reports the exit code", async () => {
    const { result } = await shell("pwd; echo oops >&2; exit 3");
    expect(result.exitCode).toBe(3);
    expect(result.output).toContain("pogon-shell-");
    expect(result.output).toContain("oops");
    expect(result.truncated).toBe(false);
  });

  it("streams output while the command runs", async () => {
    const { result, seen } = await shell("echo first; sleep 0.4; echo second", {
      flushEvery: 50,
    });
    expect(result.exitCode).toBe(0);
    expect(result.output).toBe("first\nsecond\n");
    expect(seen.some((snapshot) => snapshot.output === "first\n")).toBe(true);
  });

  it("stops a command that runs past the timeout", async () => {
    const started = Date.now();
    const { result } = await shell("echo begun; sleep 30", { timeout: 300 });
    expect(result.timedOut).toBe(true);
    expect(result.exitCode).toBeUndefined();
    expect(result.output).toBe("begun\n");
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it("keeps the tail of output past the cap", async () => {
    const { result } = await shell("seq 1 20000", { maxOutput: 1_000 });
    expect(result.exitCode).toBe(0);
    expect(result.truncated).toBe(true);
    expect(result.output.length).toBeLessThanOrEqual(1_000);
    expect(result.output.endsWith("19999\n20000\n")).toBe(true);
  });

  it("stops when asked", async () => {
    const { result } = await shell("sleep 30", {
      stop: Effect.sleep("200 millis"),
    });
    expect(result.stopped).toBe(true);
  });

  it("masks secret values in the output", async () => {
    const value = "northwind-secret-value";
    const { result } = await shell("echo $NORTHWIND_KEY", {
      env: { ...env, NORTHWIND_KEY: value },
      secrets: secretValues([value]),
    });
    expect(result.output).toBe("***\n");
  });
});

describe("account shell", () => {
  it("reads the login shell from the directory or passwd", () => {
    expect(directoryShell("UserShell: /opt/homebrew/bin/fish\n")).toBe(
      "/opt/homebrew/bin/fish",
    );
    expect(directoryShell("No such key: UserShell")).toBeNull();
    expect(
      passwdShell(
        "root:x:0:0::/root:/bin/bash\ndev:x:1000:1000::/home/dev:/usr/bin/fish\n",
        "dev",
      ),
    ).toBe("/usr/bin/fish");
    expect(passwdShell("root:x:0:0::/root:/bin/bash\n", "dev")).toBeNull();
  });
});

describe("shell helpers", () => {
  it("strips colours and keeps the last state of a rewritten line", () => {
    expect(cleanOutput("\u001b[32mok\u001b[0m\r\n")).toBe("ok\n");
    expect(cleanOutput("10%\r50%\r100%\ndone\n")).toBe("100%\ndone\n");
    expect(cleanOutput("\u001b]0;title\u0007hi")).toBe("hi");
  });

  it("masks secrets and holds back a partial one at the end", () => {
    const secrets = secretValues(["northwind-secret", "short"]);
    expect(secrets).toEqual(["northwind-secret"]);
    expect(maskSecrets("a northwind-secret b", secrets)).toBe("a *** b");
    expect(heldBack("token: northw", secrets)).toBe(6);
    expect(heldBack("token: done", secrets)).toBe(0);
  });

  it("uses the login shell, then falls back to sh", () => {
    expect(shellCandidates("ls", { SHELL: "/bin/zsh" }, "darwin")).toEqual([
      { bin: "/bin/zsh", args: ["-lc", "ls"] },
      { bin: "/bin/sh", args: ["-c", "ls"] },
    ]);
    expect(shellCandidates("ls", {}, "linux", null)).toEqual([
      { bin: "/bin/sh", args: ["-c", "ls"] },
    ]);
  });

  it("keeps Claude and Pogon credentials out of the shell", () => {
    const { env: built, secrets } = shellEnv(
      {
        PATH: "/usr/bin",
        ANTHROPIC_API_KEY: "sk-ant-northwind",
        CLAUDE_CODE_OAUTH_TOKEN: "oauth-northwind",
        GH_TOKEN: "ghs_northwind_token",
        POGON_CONFIG_HOME: "/tmp/pogon",
      },
      true,
    );
    expect(built).toEqual({
      PATH: "/usr/bin",
      GIT_TERMINAL_PROMPT: "0",
    });
    expect(secrets).toContain("sk-ant-northwind");
    expect(secrets).not.toContain("/tmp/pogon");
  });
});
