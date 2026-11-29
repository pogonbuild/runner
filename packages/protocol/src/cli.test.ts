import { describe, expect, it } from "vite-plus/test";
import {
  cliChecksumLine,
  cliPlatformFor,
  isCliVersion,
  parseCliChecksum,
} from "./cli";

describe("CLI downloads", () => {
  it("names the platforms pogon is built for", () => {
    expect(cliPlatformFor("darwin", "arm64")).toBe("darwin-arm64");
    expect(cliPlatformFor("linux", "x64")).toBe("linux-x64");
    expect(cliPlatformFor("win32", "x64")).toBeUndefined();
    expect(cliPlatformFor("linux", "ia32")).toBeUndefined();
  });

  it("reads the checksum it writes", () => {
    const hex = "ab".repeat(32);
    const line = cliChecksumLine(hex, "linux-arm64");
    expect(line).toBe(`${hex}  pogon-linux-arm64\n`);
    expect(parseCliChecksum(line)).toBe(hex);
    expect(parseCliChecksum(hex.toUpperCase())).toBe(hex);
    expect(parseCliChecksum("not a checksum")).toBeUndefined();
  });

  it("only takes plain versions", () => {
    expect(isCliVersion("0.1.9")).toBe(true);
    expect(isCliVersion("v0.1.9")).toBe(false);
    expect(isCliVersion("../latest")).toBe(false);
  });
});
