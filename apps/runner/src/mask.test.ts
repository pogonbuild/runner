import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { RunnerMessage } from "@pogon/protocol";
import { afterAll, describe, expect, it } from "vite-plus/test";
import {
  envSecrets,
  makeMasker,
  maskable,
  maskMessage,
  secretForms,
  taskMasks,
  treeSecrets,
} from "./mask";

const stripe = "sk_live_51NorthwindAbCdEf";
const database = "postgres://app:s3cr3t-Pa55word@db.northwind.dev:5432/app";

describe("maskable", () => {
  it("skips values too short or too common to mask safely", () => {
    for (const value of [
      "abc1234",
      "true",
      "FALSE",
      "undefined",
      "development",
      "production",
      "1234567890",
      "-12.5",
      "3.5e10",
      "http://localhost:3000",
      "postgres://postgres:postgres@localhost:5434/pogon",
      "http://127.0.0.1:8787/api",
      "http://northwind.localhost:5173",
      "redis://cache.local:6379",
      "         ",
    ]) {
      expect(maskable(value), value).toBe(false);
    }
  });

  it("masks keys, tokens and URLs elsewhere", () => {
    for (const value of [
      stripe,
      database,
      "https://hooks.slack.com/services/T000/B000/XXXX",
      "correct horse battery staple",
      "12345678a",
    ]) {
      expect(maskable(value), value).toBe(true);
    }
  });
});

describe("envSecrets", () => {
  it("reads values the way .env loaders do", () => {
    const secrets = envSecrets(
      [
        "# comment",
        `STRIPE_SECRET_KEY=${stripe}`,
        "export DATABASE_URL='postgres://x:y@db/app'",
        'QUOTED="has \\"quotes\\" inside"',
        "PLAIN=value-with-hash # and a comment",
        'PRIVATE_KEY="-----BEGIN KEY-----',
        "MIIEvQIBADANBgkqhkiG9w0BAQEFAASC",
        '-----END KEY-----"',
        "EMPTY=",
        "not a line",
      ].join("\n"),
    );
    expect(secrets).toEqual([
      { name: "STRIPE_SECRET_KEY", value: stripe },
      { name: "DATABASE_URL", value: "postgres://x:y@db/app" },
      { name: "QUOTED", value: 'has \\"quotes\\" inside' },
      { name: "QUOTED", value: 'has "quotes" inside' },
      { name: "PLAIN", value: "value-with-hash" },
      {
        name: "PRIVATE_KEY",
        value:
          "-----BEGIN KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END KEY-----",
      },
      { name: "EMPTY", value: "" },
    ]);
  });
});

describe("makeMasker", () => {
  const masker = makeMasker([
    { name: "STRIPE_SECRET_KEY", value: stripe },
    { name: "DATABASE_URL", value: database },
    { name: "QUOTED", value: 'pa"ss\\word!' },
    { name: "SPACED", value: "a b&c=d e f" },
    { name: "PORT", value: "3000" },
    { name: "NODE_ENV", value: "production" },
  ]);

  it("replaces known values with their name", () => {
    expect(masker.mask(`key=${stripe}\n`)).toBe(
      "key=[secret STRIPE_SECRET_KEY]\n",
    );
    expect(masker.mask(stripe)).toBe("[secret STRIPE_SECRET_KEY]");
    expect(masker.mask(`${stripe}${stripe}`)).toBe(
      "[secret STRIPE_SECRET_KEY][secret STRIPE_SECRET_KEY]",
    );
    expect(masker.mask(`connecting to ${database}`)).toBe(
      "connecting to [secret DATABASE_URL]",
    );
  });

  it("masks common encodings and a URL's password", () => {
    expect(masker.mask(JSON.stringify({ key: 'pa"ss\\word!' }))).toBe(
      '{"key":"[secret QUOTED]"}',
    );
    expect(masker.mask("?q=a%20b%26c%3Dd%20e%20f")).toBe("?q=[secret SPACED]");
    expect(masker.mask("password s3cr3t-Pa55word rejected")).toBe(
      "password [secret DATABASE_URL] rejected",
    );
    expect(secretForms(database)).toContain("s3cr3t-Pa55word");
  });

  it("leaves common values and unrelated text alone", () => {
    const text = "NODE_ENV=production PORT=3000 sk_live_51North";
    expect(masker.mask(text)).toBe(text);
    expect(masker.mask("")).toBe("");
    expect(masker.mask("short")).toBe("short");
    expect(makeMasker([]).size).toBe(0);
  });

  it("prefers the longest value that matches", () => {
    const nested = makeMasker([
      { name: "SHORT", value: "northwind-token" },
      { name: "LONG", value: "northwind-token-extended" },
    ]);
    expect(nested.mask("a northwind-token-extended b northwind-token")).toBe(
      "a [secret LONG] b [secret SHORT]",
    );
  });

  it("stays fast on large outputs", () => {
    const secrets = Array.from({ length: 300 }, (_, index) => ({
      name: `KEY_${index}`,
      value: `sk_${index}_${crypto.randomUUID()}`,
    }));
    const big = makeMasker(secrets);
    const filler =
      "npm warn deprecated something@1.2.3 lorem ipsum 0123456789\n";
    const blob = `${filler.repeat(80_000)}${secrets[42]?.value}\n${filler.repeat(10)}`;
    const started = process.cpuUsage();
    const masked = big.mask(blob);
    const spent = process.cpuUsage(started);
    expect(masked).toContain("[secret KEY_42]");
    expect(masked).not.toContain(secrets[42]?.value);
    expect(blob.length).toBeGreaterThan(4_000_000);
    expect((spent.user + spent.system) / 1000).toBeLessThan(400);
  });
});

describe("maskMessage", () => {
  const masker = makeMasker([{ name: "STRIPE_SECRET_KEY", value: stripe }]);

  it("masks transcript items, log lines, asks, shells and the summary", () => {
    const messages: RunnerMessage[] = [
      {
        _tag: "TaskProgress",
        taskId: "t1",
        tool: {
          tool: "Bash",
          target: `echo ${stripe}`,
          id: "toolu_1",
          command: `echo ${stripe}`,
          output: `${stripe}\n`,
        },
      },
      {
        _tag: "TaskProgress",
        taskId: "t1",
        toolResult: { id: "toolu_1", output: `STRIPE_SECRET_KEY=${stripe}` },
      },
      { _tag: "TaskProgress", taskId: "t1", text: `The key is ${stripe}.` },
      { _tag: "TaskProgress", taskId: "t1", thought: `Use ${stripe}` },
      {
        _tag: "TaskAsked",
        taskId: "t1",
        ask: { id: "a1", tool: "Bash", detail: `curl -u ${stripe}: x` },
      },
      {
        _tag: "TaskShellOutput",
        taskId: "t1",
        shellId: "s1",
        output: `${stripe}\n`,
        truncated: false,
      },
      {
        _tag: "TaskFinished",
        taskId: "t1",
        outcome: "done",
        summary: `Set ${stripe} in the config.`,
        changes: [],
      },
    ];
    for (const message of messages) {
      const masked = maskMessage(message, masker);
      expect(JSON.stringify(masked)).not.toContain(stripe);
      expect(JSON.stringify(masked)).toContain("[secret STRIPE_SECRET_KEY]");
      expect(masked._tag).toBe(message._tag);
    }
    const tool = maskMessage(messages[0] as RunnerMessage, masker);
    expect(tool).toMatchObject({
      taskId: "t1",
      tool: { tool: "Bash", id: "toolu_1" },
    });
  });

  it("returns the same message when nothing changed", () => {
    const message: RunnerMessage = {
      _tag: "TaskProgress",
      taskId: "t1",
      text: "Nothing secret here.",
    };
    expect(maskMessage(message, masker)).toBe(message);
  });

  it("masks only the task it was built for", () => {
    const masks = taskMasks(2);
    masks.set("t1", masker);
    const own = masks.apply({
      _tag: "TaskProgress",
      taskId: "t1",
      text: stripe,
    });
    const other = masks.apply({
      _tag: "TaskProgress",
      taskId: "t2",
      text: stripe,
    });
    expect(own).toMatchObject({ text: "[secret STRIPE_SECRET_KEY]" });
    expect(other).toMatchObject({ text: stripe });
    masks.set("t2", masker);
    masks.set("t3", masker);
    expect(masks.has("t1")).toBe(false);
    expect(masks.has("t3")).toBe(true);
  });
});

let root = "";

afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

async function put(path: string, content: string) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
}

describe("treeSecrets", () => {
  it("reads the .env files in a worktree and the checkout it came from", async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), "pogon-mask-")));
    const checkout = join(root, "api");
    const tree = join(root, "tasks", "t1", "api");
    await mkdir(checkout, { recursive: true });
    const git = (cwd: string, ...args: string[]) =>
      execFileSync("git", args, { cwd, stdio: "ignore" });
    git(checkout, "init", "-q");
    await put(join(checkout, ".gitignore"), ".env\n.env.*\n");
    git(checkout, "add", ".gitignore");
    git(
      checkout,
      "-c",
      "user.name=Andrew Ackerman",
      "-c",
      "user.email=andrew@northwind.test",
      "commit",
      "-qm",
      "init",
    );
    await put(join(checkout, ".env"), `STRIPE_SECRET_KEY=${stripe}\n`);
    await mkdir(dirname(tree), { recursive: true });
    git(checkout, "worktree", "add", "-q", tree);
    await put(
      join(tree, "apps", "web", ".env.local"),
      "SESSION_SECRET=northwind-session-secret\n",
    );
    await put(join(tree, "notes.txt"), "NOT_AN_ENV=northwind-not-env\n");
    const secrets = await treeSecrets([{ path: tree }]);
    expect(secrets).toContainEqual({
      name: "STRIPE_SECRET_KEY",
      value: stripe,
    });
    expect(secrets).toContainEqual({
      name: "SESSION_SECRET",
      value: "northwind-session-secret",
    });
    expect(secrets.some((secret) => secret.name === "NOT_AN_ENV")).toBe(false);
  });
});
