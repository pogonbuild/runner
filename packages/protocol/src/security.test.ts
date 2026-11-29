import { describe, expect, it } from "vite-plus/test";
import {
  alertTitle,
  countryName,
  eventLine,
  filterKinds,
  placeLine,
  type SecurityEventView,
  securityFilter,
  securityKinds,
} from "./security";

const task = { id: "t1", identifier: "PGN-12", title: "Fix checkout" };
const forbidden = new RegExp(
  `${String.fromCharCode(0x2014)}| ${String.fromCharCode(0xb7)} `,
);

function event(change: Partial<SecurityEventView>): SecurityEventView {
  return {
    id: "e1",
    kind: "sign_in",
    subject: null,
    at: 0,
    lastAt: 0,
    endedAt: null,
    count: 1,
    alerted: false,
    device: "Chrome on macOS",
    deviceId: null,
    place: null,
    task: null,
    detail: {},
    ...change,
  };
}

describe("eventLine", () => {
  it("words every kind of activity", () => {
    const lines = [
      eventLine(event({ kind: "sign_in", detail: { session: "new" } })),
      eventLine(event({ kind: "sign_in", detail: { session: "reused" } })),
      eventLine(
        event({
          kind: "sign_in",
          subject: "RS",
          detail: { session: "country" },
        }),
      ),
      eventLine(event({ kind: "terminal", detail: { where: "cloud" } })),
      eventLine(event({ kind: "terminal", task, detail: { where: "cloud" } })),
      eventLine(
        event({
          kind: "terminal",
          task,
          detail: { where: "mac", hostname: "northwind-mac" },
        }),
      ),
      eventLine(event({ kind: "wake", task, detail: { reason: "task" } })),
      eventLine(event({ kind: "wake", detail: { reason: "schedule" } })),
      eventLine(event({ kind: "wake", detail: { reason: "terminal" } })),
      eventLine(event({ kind: "wake", detail: { reason: "setup" } })),
      eventLine(event({ kind: "wake", detail: { reason: "owner" } })),
      eventLine(event({ kind: "wake", detail: { reason: "other" } })),
      eventLine(
        event({
          kind: "wake",
          task,
          detail: { reason: "task", by: "Angelica Tripp" },
        }),
      ),
      eventLine(event({ kind: "restore", detail: { savedAt: 1 } })),
      eventLine(event({ kind: "restore", detail: { fresh: true } })),
      eventLine(event({ kind: "claude_sign_in", detail: { plan: "max" } })),
      eventLine(event({ kind: "codex_sign_in" })),
      eventLine(event({ kind: "egress", subject: "webhook.site" })),
      eventLine(event({ kind: "egress", subject: "webhook.site", count: 4 })),
      eventLine(
        event({
          kind: "egress",
          subject: "registry.npmjs.org",
          detail: { upload: true },
        }),
      ),
      eventLine(event({ kind: "egress", subject: "*", count: 9 })),
      eventLine(
        event({
          kind: "secret_read",
          task,
          subject: "cat .env",
          detail: { tool: "Bash" },
        }),
      ),
      eventLine(
        event({
          kind: "secret_read",
          task,
          subject: "/work/api/.env",
          detail: { tool: "Read" },
        }),
      ),
      eventLine(
        event({ kind: "loosened", detail: { setting: "network_open" } }),
      ),
      eventLine(
        event({
          kind: "loosened",
          detail: {
            setting: "prod_env",
            repo: "northwind/api",
            path: ".env.production",
          },
        }),
      ),
      eventLine(
        event({ kind: "loosened", task, detail: { setting: "task_trusted" } }),
      ),
      eventLine(
        event({
          kind: "loosened",
          task,
          detail: { setting: "allow_everything" },
        }),
      ),
      eventLine(event({ kind: "lockdown", detail: { via: "email" } })),
      eventLine(event({ kind: "lockdown", detail: { via: "session" } })),
      eventLine(event({ kind: "unlock" })),
    ];
    expect(lines).toEqual([
      "Signed in on Chrome on macOS",
      "Your session was used on Chrome on macOS",
      "Used from Serbia for the first time",
      "Opened the terminal on your cloud machine",
      "Opened the terminal for PGN-12 Fix checkout on your cloud machine",
      "Opened the terminal for PGN-12 Fix checkout on northwind-mac",
      "Woke for PGN-12 Fix checkout",
      "Woke for a schedule",
      "Woke to open the terminal",
      "Woke to set up",
      "Woke when you asked from Pogon",
      "Woke, and Pogon couldn't tell why",
      "Woke for Angelica Tripp's task PGN-12 Fix checkout",
      "Started from the saved disk",
      "Couldn't restore the saved disk, so the machine started fresh",
      "Claude signed in on the machine, on a max plan",
      "Codex signed in on the machine",
      "Blocked a request to webhook.site",
      "Blocked 4 requests to webhook.site",
      "Blocked an upload to registry.npmjs.org",
      "Blocked 9 requests to more sites",
      "Allowed PGN-12 to run cat .env, which reads secrets",
      "Allowed PGN-12 to read /work/api/.env",
      "Switched the cloud machine to Open internet",
      "Turned on .env.production for northwind/api",
      "Trusted PGN-12 Fix checkout, which ran in the safer mode",
      "Chose Allow everything for PGN-12 Fix checkout on the cloud",
      "Locked down from the email link",
      "Locked down",
      "Unlocked after signing in again",
    ]);
    for (const line of lines) expect(line).not.toMatch(forbidden);
  });

  it("covers every kind", () => {
    for (const kind of securityKinds) {
      expect(eventLine(event({ kind })).length).toBeGreaterThan(5);
    }
  });
});

describe("places", () => {
  it("names countries and towns in plain words", () => {
    expect(countryName("RS")).toBe("Serbia");
    expect(countryName("XX")).toBeNull();
    expect(countryName("T1")).toBeNull();
    expect(countryName(null)).toBeNull();
    expect(placeLine("Belgrade", "RS")).toBe("Belgrade, Serbia");
    expect(placeLine(null, "DE")).toBe("Germany");
    expect(placeLine("Lagos", null)).toBe("Lagos");
    expect(placeLine(null, null)).toBeNull();
  });
});

describe("filters and titles", () => {
  it("reads a filter from the query and maps it to kinds", () => {
    expect(securityFilter("terminal")).toBe("terminal");
    expect(securityFilter("nope")).toBe("all");
    expect(filterKinds("all")).toEqual([]);
    expect(filterKinds("machine")).toEqual([
      "wake",
      "restore",
      "claude_sign_in",
      "codex_sign_in",
    ]);
  });

  it("titles an alerted event the way the alert did", () => {
    expect(alertTitle(event({ kind: "egress" }))).toBe(
      "A package or prompt may be trying to send data out",
    );
    expect(
      alertTitle(
        event({
          kind: "sign_in",
          subject: "NG",
          detail: { session: "country" },
        }),
      ),
    ).toBe("Pogon was used from Nigeria");
    expect(
      alertTitle(event({ kind: "sign_in", detail: { session: "reused" } })),
    ).toBe("Your Pogon session was used on another device");
  });
});
