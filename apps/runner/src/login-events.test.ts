import { describe, expect, it } from "vite-plus/test";
import { approvedEvent, codeEvent, loginLine } from "./login-events";

describe("login --json events", () => {
  it("prints the code and where to approve it", () => {
    const line = loginLine(
      codeEvent({
        deviceCode: "secret-device-code",
        userCode: "WDJB-MJHT",
        verificationUrl: "https://pogon.build/device?code=WDJB-MJHT",
        interval: 5,
        expiresIn: 600,
      }),
    );
    expect(line).toBe(
      '{"event":"code","code":"WDJB-MJHT","url":"https://pogon.build/device?code=WDJB-MJHT","expiresIn":600}',
    );
    expect(line).not.toContain("secret-device-code");
  });

  it("prints the runner and workspace once approved, never the token", () => {
    const approved = {
      token: "runner-token",
      runnerId: "r1",
      hostname: "build-mac",
      workspace: { id: "w1", name: "Northwind", slug: "northwind" },
    };
    const line = loginLine(approvedEvent(approved));
    expect(JSON.parse(line)).toEqual({
      event: "approved",
      runnerId: "r1",
      hostname: "build-mac",
      workspace: { id: "w1", name: "Northwind", slug: "northwind" },
    });
    expect(line).not.toContain("runner-token");
  });

  it("prints failures as one line", () => {
    expect(
      loginLine({
        event: "error",
        message: "The request was denied in the browser.",
      }),
    ).toBe(
      '{"event":"error","message":"The request was denied in the browser."}',
    );
  });
});
