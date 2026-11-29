import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type FakeReply = { readonly ok: unknown } | { readonly error: string };

export type FakeMode = "answer" | "hang" | "silent";

export type FakeCall = {
  readonly argv: ReadonlyArray<string>;
  readonly apiKey: boolean;
  readonly configDir: string | null;
  readonly cwd: string;
  readonly request: { readonly subtype: string } & Record<string, unknown>;
};

const script = `#!${process.execPath}
const fs = require("node:fs");
const mode = process.env.FAKE_MODE ?? "answer";
const replies = JSON.parse(process.env.FAKE_REPLIES ?? "{}");
if (mode === "silent") process.exit(0);
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let end;
  while ((end = buffer.indexOf("\\n")) >= 0) {
    const line = buffer.slice(0, end);
    buffer = buffer.slice(end + 1);
    if (mode === "hang") continue;
    const message = JSON.parse(line);
    if (message.type !== "control_request") continue;
    if (process.env.FAKE_LOG) {
      fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({
        argv: process.argv.slice(2),
        apiKey: process.env.ANTHROPIC_API_KEY !== undefined,
        configDir: process.env.CLAUDE_CONFIG_DIR ?? null,
        cwd: process.cwd(),
        request: message.request,
      }) + "\\n");
    }
    const reply = replies[message.request.subtype];
    process.stdout.write(JSON.stringify({ type: "system", subtype: "status" }) + "\\n");
    process.stdout.write(JSON.stringify({
      type: "control_response",
      response: reply && "ok" in reply
        ? { subtype: "success", request_id: message.request_id, response: reply.ok }
        : { subtype: "error", request_id: message.request_id, error: reply?.error ?? "Unsupported control request" },
    }) + "\\n");
  }
});
setInterval(() => {}, 1000);
`;

export function makeFakeClaude() {
  const dir = mkdtempSync(join(tmpdir(), "pogon-fake-claude-"));
  const bin = join(dir, "claude");
  const log = join(dir, "calls.jsonl");
  writeFileSync(bin, script);
  chmodSync(bin, 0o755);
  return {
    dir,
    bin,
    env: (
      replies: Readonly<Record<string, FakeReply>>,
      mode: FakeMode = "answer",
      extra: Readonly<Record<string, string | undefined>> = {},
    ): Record<string, string | undefined> => ({
      PATH: process.env.PATH,
      FAKE_MODE: mode,
      FAKE_REPLIES: JSON.stringify(replies),
      FAKE_LOG: log,
      ...extra,
    }),
    calls: (): FakeCall[] =>
      existsSync(log)
        ? readFileSync(log, "utf8")
            .split("\n")
            .filter(Boolean)
            .map((line) => JSON.parse(line) as FakeCall)
        : [],
    reset: () => rmSync(log, { force: true }),
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}
