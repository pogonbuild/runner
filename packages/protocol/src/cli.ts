export const cliPlatforms = [
  "darwin-arm64",
  "darwin-x64",
  "linux-x64",
  "linux-arm64",
] as const;

export type CliPlatform = (typeof cliPlatforms)[number];

export function isCliPlatform(value: string): value is CliPlatform {
  return (cliPlatforms as ReadonlyArray<string>).includes(value);
}

export function cliPlatformFor(
  platform: string,
  arch: string,
): CliPlatform | undefined {
  const name = `${platform}-${arch}`;
  return isCliPlatform(name) ? name : undefined;
}

export function isCliVersion(value: string) {
  return /^\d+\.\d+\.\d+$/.test(value);
}

export function cliChecksumLine(sha256: string, platform: CliPlatform) {
  return `${sha256}  pogon-${platform}\n`;
}

export function parseCliChecksum(text: string) {
  const hex = text.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  return /^[0-9a-f]{64}$/.test(hex) ? hex : undefined;
}
