export const workspaceSlugPattern = /^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/;

export const reservedSlugs: ReadonlySet<string> = new Set([
  "api",
  "assets",
  "src",
  "sign-in",
  "welcome",
  "onboarding",
  "new-workspace",
  "new-task",
  "join",
  "device",
  "desktop",
  "download",
  "mcp",
  "settings",
  "task",
  "queue",
  "issues",
  "usage",
  "waiting",
  "schedules",
  "flows",
  "lockdown",
  "slack-link",
  "demo",
]);

export function isReservedSlug(slug: string) {
  return reservedSlugs.has(slug.toLowerCase());
}

export function slugProblem(slug: string) {
  if (!workspaceSlugPattern.test(slug)) {
    return "Use 3 to 32 lowercase letters, numbers or dashes.";
  }
  if (isReservedSlug(slug)) {
    return `Pogon uses /${slug} for its own pages. Pick another URL.`;
  }
  return null;
}

export function workspacePath(slug: string, page = "") {
  return `/${encodeURIComponent(slug)}${page}`;
}

export function taskPath(slug: string, ref: string) {
  return workspacePath(slug, `/task/${encodeURIComponent(ref)}`);
}

export function settingsPath(slug: string, section: string) {
  return workspacePath(slug, `/settings/${encodeURIComponent(section)}`);
}
