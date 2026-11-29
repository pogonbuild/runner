export const networkModes = ["allowed", "open"] as const;
export type NetworkMode = (typeof networkModes)[number];

export type SiteAccess = "full" | "read" | "app-token";
export type SiteGroup = "github" | "packages" | "claude" | "codex";

export type DefaultSite = {
  readonly domain: string;
  readonly group: SiteGroup;
  readonly access: SiteAccess;
};

export const defaultSites: ReadonlyArray<DefaultSite> = [
  { domain: "github.com", group: "github", access: "read" },
  { domain: "api.github.com", group: "github", access: "app-token" },
  { domain: "codeload.github.com", group: "github", access: "read" },
  { domain: "gist.github.com", group: "github", access: "read" },
  { domain: "*.githubusercontent.com", group: "github", access: "read" },
  { domain: "registry.npmjs.org", group: "packages", access: "read" },
  { domain: "registry.yarnpkg.com", group: "packages", access: "read" },
  { domain: "repo.yarnpkg.com", group: "packages", access: "read" },
  { domain: "nodejs.org", group: "packages", access: "read" },
  { domain: "pypi.org", group: "packages", access: "read" },
  { domain: "files.pythonhosted.org", group: "packages", access: "read" },
  { domain: "astral.sh", group: "packages", access: "read" },
  { domain: "releases.astral.sh", group: "packages", access: "read" },
  { domain: "deb.debian.org", group: "packages", access: "read" },
  { domain: "archive.ubuntu.com", group: "packages", access: "read" },
  { domain: "security.ubuntu.com", group: "packages", access: "read" },
  { domain: "api.anthropic.com", group: "claude", access: "full" },
  { domain: "claude.ai", group: "claude", access: "full" },
  { domain: "claude.com", group: "claude", access: "full" },
  { domain: "platform.claude.com", group: "claude", access: "full" },
  { domain: "downloads.claude.ai", group: "claude", access: "read" },
  { domain: "auth.openai.com", group: "codex", access: "full" },
  { domain: "chatgpt.com", group: "codex", access: "full" },
];

export const connectorSite = "mcp-proxy.anthropic.com";

export const quietSites: ReadonlyArray<string> = [
  "http-intake.logs.us5.datadoghq.com",
  "browser-intake-us5-datadoghq.com",
];

export const maxAddedSites = 200;

export type BlockReason = "site" | "upload";

export type DomainResult =
  | { readonly ok: true; readonly domain: string }
  | { readonly ok: false; readonly error: string };

const label = /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/;
const ipv4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;

function refuse(error: string): DomainResult {
  return { ok: false, error };
}

export function hostName(host: string) {
  return host.trim().toLowerCase().replace(/\.$/, "");
}

export function normalizeDomain(input: string): DomainResult {
  let value = input.trim().toLowerCase();
  if (!value) return refuse("Enter a domain, like api.example.com.");
  if (value.includes("://")) {
    const url = URL.parse(value);
    if (!url || !url.host) return refuse("That isn't a domain name.");
    value = url.host;
  }
  value = value.split(/[/?#]/)[0] ?? "";
  value = value.slice(value.lastIndexOf("@") + 1);
  if (value.startsWith("[") || (value.match(/:/g)?.length ?? 0) > 1) {
    return refuse("Add a domain name, not an IP address.");
  }
  const port = /:(\d*)$/.exec(value);
  if (port) {
    if (port[1] !== "443" && port[1] !== "80") {
      return refuse(
        "Only ports 443 and 80 reach the internet from the machine, so leave out the port.",
      );
    }
    value = value.slice(0, port.index);
  }
  value = value.replace(/\.$/, "");
  if (value === "*" || value === "*.") {
    return refuse("To allow every site, switch to Open internet.");
  }
  const wildcard = value.startsWith("*.");
  const rest = wildcard ? value.slice(2) : value;
  if (rest.includes("*")) {
    return refuse("A * only works at the start, like *.example.com.");
  }
  if (ipv4.test(rest)) return refuse("Add a domain name, not an IP address.");
  const host = URL.parse(`http://${rest}`)?.hostname;
  if (!host || host.length > 253) return refuse("That isn't a domain name.");
  const labels = host.split(".");
  if (labels.length < 2) {
    return refuse("Add the whole domain, like example.com.");
  }
  if (!labels.every((part) => label.test(part))) {
    return refuse("That isn't a domain name.");
  }
  return { ok: true, domain: wildcard ? `*.${host}` : host };
}

export function domainMatches(pattern: string, host: string) {
  const name = hostName(host);
  if (pattern.startsWith("*.")) return name.endsWith(pattern.slice(1));
  return name === pattern;
}

export function matchingSite<T extends { readonly domain: string }>(
  sites: ReadonlyArray<T>,
  host: string,
) {
  return sites.find((site) => domainMatches(site.domain, host)) ?? null;
}

export function blockedLine(host: string, reason: BlockReason) {
  return reason === "upload"
    ? `Blocked an upload to ${host}.`
    : `Blocked a request to ${host}.`;
}

const blockedPattern = /^Blocked (a request|an upload) to (\S+)\.$/;

export function blockedHostOf(
  text: string,
): { readonly host: string; readonly reason: BlockReason } | null {
  const match = blockedPattern.exec(text.trim());
  if (!match?.[1] || !match[2] || match[2].startsWith("*")) return null;
  const domain = normalizeDomain(match[2]);
  if (!domain.ok || domain.domain !== match[2]) return null;
  return {
    host: domain.domain,
    reason: match[1] === "an upload" ? "upload" : "site",
  };
}
