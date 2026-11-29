import { describe, expect, it } from "vite-plus/test";
import {
  blockedHostOf,
  blockedLine,
  defaultSites,
  domainMatches,
  matchingSite,
  normalizeDomain,
} from "./network";

function domain(input: string) {
  const result = normalizeDomain(input);
  return result.ok ? result.domain : `error: ${result.error}`;
}

describe("normalizeDomain", () => {
  it("lowercases and trims", () => {
    expect(domain("  API.Example.COM ")).toBe("api.example.com");
  });

  it("takes the host out of a pasted URL", () => {
    expect(domain("https://api.example.com/v1/items?x=1")).toBe(
      "api.example.com",
    );
    expect(domain("api.example.com/v1")).toBe("api.example.com");
    expect(domain("https://user:pass@api.example.com")).toBe("api.example.com");
    expect(domain("example.com.")).toBe("example.com");
  });

  it("keeps a leading wildcard", () => {
    expect(domain("*.AmazonAWS.com")).toBe("*.amazonaws.com");
  });

  it("drops the default ports and refuses others", () => {
    expect(domain("api.example.com:443")).toBe("api.example.com");
    expect(domain("http://api.example.com:80/x")).toBe("api.example.com");
    expect(domain("db.example.com:5432")).toMatch(/ports 443 and 80/);
  });

  it("refuses what the machine can't allow", () => {
    expect(domain("")).toMatch(/^error/);
    expect(domain("*")).toMatch(/Open internet/);
    expect(domain("api.*.example.com")).toMatch(/only works at the start/);
    expect(domain("*.com")).toMatch(/whole domain/);
    expect(domain("localhost")).toMatch(/whole domain/);
    expect(domain("10.0.0.1")).toMatch(/IP address/);
    expect(domain("[::1]")).toMatch(/IP address/);
    expect(domain("exa mple.com")).toMatch(/^error/);
    expect(domain("-bad.example.com")).toMatch(/^error/);
  });

  it("turns international names into punycode", () => {
    expect(domain("bücher.example")).toBe("xn--bcher-kva.example");
  });
});

describe("domainMatches", () => {
  it("matches an exact domain whatever the case", () => {
    expect(domainMatches("api.example.com", "API.example.com")).toBe(true);
    expect(domainMatches("api.example.com", "api.example.com.")).toBe(true);
    expect(domainMatches("api.example.com", "example.com")).toBe(false);
    expect(domainMatches("example.com", "api.example.com")).toBe(false);
  });

  it("matches subdomains of a wildcard, not the domain itself", () => {
    expect(domainMatches("*.amazonaws.com", "s3.amazonaws.com")).toBe(true);
    expect(
      domainMatches("*.amazonaws.com", "bucket.s3.us-east-1.amazonaws.com"),
    ).toBe(true);
    expect(domainMatches("*.amazonaws.com", "amazonaws.com")).toBe(false);
    expect(domainMatches("*.amazonaws.com", "evilamazonaws.com")).toBe(false);
    expect(domainMatches("*.amazonaws.com", "amazonaws.com.evil.dev")).toBe(
      false,
    );
  });

  it("finds the default site for a host", () => {
    expect(
      matchingSite(defaultSites, "objects.githubusercontent.com")?.domain,
    ).toBe("*.githubusercontent.com");
    expect(matchingSite(defaultSites, "Registry.NPMJS.org")?.access).toBe(
      "read",
    );
    expect(matchingSite(defaultSites, "github.com.evil.dev")).toBeNull();
  });
});

describe("blocked lines", () => {
  it("round trips both reasons", () => {
    expect(blockedLine("api.example.com", "site")).toBe(
      "Blocked a request to api.example.com.",
    );
    expect(blockedLine("registry.npmjs.org", "upload")).toBe(
      "Blocked an upload to registry.npmjs.org.",
    );
    expect(blockedHostOf("Blocked a request to api.example.com.")).toEqual({
      host: "api.example.com",
      reason: "site",
    });
    expect(blockedHostOf("Blocked an upload to registry.npmjs.org.")).toEqual({
      host: "registry.npmjs.org",
      reason: "upload",
    });
  });

  it("ignores other text", () => {
    expect(blockedHostOf("Dependencies are up to date.")).toBeNull();
    expect(blockedHostOf("Blocked a request to *.example.com.")).toBeNull();
    expect(blockedHostOf("Blocked a request to Example.com.")).toBeNull();
    expect(
      blockedHostOf("Blocked a request to api.example.com. Allow it?"),
    ).toBeNull();
  });
});
