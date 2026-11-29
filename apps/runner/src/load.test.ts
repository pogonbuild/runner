import { describe, expect, it } from "vite-plus/test";
import { cgroupUse, cpuPercent, meminfoUse, vmStatUsed } from "./load";

describe("cpuPercent", () => {
  it("reads the busy share between two samples", () => {
    expect(
      cpuPercent({ idle: 1_000, total: 2_000 }, { idle: 1_300, total: 3_000 }),
    ).toBe(70);
  });

  it("stays at zero when no time passed", () => {
    expect(cpuPercent({ idle: 5, total: 10 }, { idle: 5, total: 10 })).toBe(0);
  });
});

describe("vmStatUsed", () => {
  const text = [
    "Mach Virtual Memory Statistics: (page size of 16384 bytes)",
    "Pages free:                                     9120.",
    "Pages active:                                 172226.",
    "Pages wired down:                             235072.",
    "Pages purgeable:                                   2.",
    "Anonymous pages:                              237682.",
    "Pages occupied by compressor:                 419976.",
  ].join("\n");

  it("adds app, wired and compressed memory like Activity Monitor", () => {
    expect(vmStatUsed(text)).toBe((237_680 + 235_072 + 419_976) * 16_384);
  });

  it("falls back to active pages on older macOS", () => {
    const old = text.replace(/^Anonymous pages:.*$/m, "");
    expect(vmStatUsed(old)).toBe((172_226 + 235_072 + 419_976) * 16_384);
  });

  it("gives up on output it can't read", () => {
    expect(vmStatUsed("")).toBeNull();
  });
});

describe("meminfoUse", () => {
  it("counts what isn't available as used", () => {
    expect(
      meminfoUse("MemTotal:       8000000 kB\nMemAvailable:   6000000 kB\n"),
    ).toEqual({ used: 2_000_000 * 1024, total: 8_000_000 * 1024 });
  });
});

describe("cgroupUse", () => {
  it("reads a container's memory limit", () => {
    expect(cgroupUse("1073741824\n", "4294967296\n")).toEqual({
      used: 1_073_741_824,
      total: 4_294_967_296,
    });
  });

  it("ignores a container without a limit", () => {
    expect(cgroupUse("1073741824\n", "max\n")).toBeNull();
  });
});
