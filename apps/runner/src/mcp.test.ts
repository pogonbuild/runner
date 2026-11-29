import { describe, expect, it } from "vite-plus/test";
import {
  mcpGate,
  mcpGrants,
  mcpHost,
  mcpSecretHeaders,
  mcpUrls,
  planReminder,
} from "./mcp";

describe("the local MCP server's door", () => {
  const port = 4000;
  const post = (
    path: string,
    headers: Record<string, string> = {},
    method = "POST",
  ) =>
    new Request(`http://${mcpHost}:${port}${path}`, {
      method,
      headers: { "content-type": "application/json", ...headers },
      ...(method === "POST" ? { body: "{}" } : {}),
    });

  it("listens on the loopback address only", () => {
    expect(mcpHost).toBe("127.0.0.1");
    expect(mcpUrls(port, "t1")).toEqual({
      url: "http://127.0.0.1:4000/mcp/t1",
      hookUrl: "http://127.0.0.1:4000/hook/t1",
    });
  });

  it("lets in a run that sends its own secret", () => {
    const grants = mcpGrants();
    const secret = grants.grant("t1");
    expect(secret).toMatch(/^[\w-]{43}$/);
    expect(mcpGate(post("/mcp/t1", mcpSecretHeaders(secret)), grants)).toEqual({
      route: "mcp",
      taskId: "t1",
    });
    expect(mcpGate(post("/hook/t1", mcpSecretHeaders(secret)), grants)).toEqual(
      { route: "hook", taskId: "t1" },
    );
  });

  it("turns away a request without the task's secret", () => {
    const grants = mcpGrants();
    const secret = grants.grant("t1");
    const other = grants.grant("t2");
    for (const request of [
      post("/mcp/t1"),
      post("/hook/t1"),
      post("/mcp/t1", { Authorization: "Bearer guess" }),
      post("/mcp/t1", { Authorization: secret }),
      post("/mcp/t1", mcpSecretHeaders(other)),
      post("/mcp/t3", mcpSecretHeaders(secret)),
    ]) {
      const answer = mcpGate(request, grants);
      expect(answer).toBeInstanceOf(Response);
      expect((answer as Response).status).toBe(403);
    }
  });

  it("turns away anything a browser sends, even with the secret", () => {
    const grants = mcpGrants();
    const secret = grants.grant("t1");
    for (const origin of [
      "https://evil.example",
      "null",
      "http://127.0.0.1:4000",
    ]) {
      const answer = mcpGate(
        post("/mcp/t1", { ...mcpSecretHeaders(secret), Origin: origin }),
        grants,
      );
      expect((answer as Response).status).toBe(403);
    }
  });

  it("stops letting a run in once it ends", () => {
    const grants = mcpGrants();
    const first = grants.grant("t1");
    const second = grants.grant("t1");
    expect(first).not.toBe(second);
    grants.revoke("t1", first);
    expect(grants.allows("t1", first)).toBe(false);
    expect(grants.allows("t1", second)).toBe(true);
    grants.revoke("t1", second);
    expect(grants.allows("t1", second)).toBe(false);
  });

  it("answers only the MCP and hook routes, and only to POST", () => {
    const grants = mcpGrants();
    const secret = grants.grant("t1");
    const headers = mcpSecretHeaders(secret);
    expect(
      (mcpGate(post("/other/t1", headers), grants) as Response).status,
    ).toBe(404);
    expect(
      (mcpGate(post("/mcp/t1", headers, "GET"), grants) as Response).status,
    ).toBe(405);
  });
});

describe("planReminder", () => {
  it("names the step the plan still shows as current", () => {
    expect(
      planReminder([
        { title: "Read the diff", status: "active" },
        { title: "Report findings", status: "pending" },
      ]),
    ).toBe(
      'Your Pogon plan still shows "Read the diff" as the current step. If that step is done or you have moved on, call mcp__pogon__plan with the full updated list now.',
    );
  });

  it("asks for a current step when none is marked", () => {
    expect(
      planReminder([
        { title: "Read the diff", status: "done" },
        { title: "Report findings", status: "pending" },
      ]),
    ).toContain("has no current step");
  });

  it("stays quiet once every step is done", () => {
    expect(
      planReminder([{ title: "Read the diff", status: "done" }]),
    ).toBeNull();
    expect(planReminder([])).toBeNull();
  });
});
