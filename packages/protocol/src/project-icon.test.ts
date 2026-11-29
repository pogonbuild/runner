import { describe, expect, it } from "vite-plus/test";
import { iconDataUrl, iconLimit, pickIconPath } from "./project-icon";

describe("pickIconPath", () => {
  it("prefers a shallow favicon in a web folder", () => {
    expect(
      pickIconPath([
        "README.md",
        "apps/web/public/favicon.ico",
        "public/favicon.svg",
        "public/icon.png",
        "src/logo.svg",
      ]),
    ).toBe("public/favicon.svg");
  });

  it("finds a Next.js app icon in a monorepo", () => {
    expect(
      pickIconPath(["apps/web/src/app/icon.png", "apps/web/src/app/page.tsx"]),
    ).toBe("apps/web/src/app/icon.png");
  });

  it("skips icons in dependencies, tests and examples", () => {
    expect(
      pickIconPath([
        "node_modules/next/favicon.ico",
        "examples/demo/public/favicon.ico",
        "test/fixtures/favicon.png",
      ]),
    ).toBeNull();
  });

  it("ignores files that only look like icons", () => {
    expect(pickIconPath(["favicon.ts", "icons/favicon", "logo.png"])).toBe(
      null,
    );
  });
});

describe("iconDataUrl", () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
  const ico = new Uint8Array([0x00, 0x00, 0x01, 0x00, 0x01]);
  const svg = new TextEncoder().encode(
    '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"></svg>',
  );

  it("encodes images whose bytes match their type", () => {
    expect(iconDataUrl("public/icon.png", png)).toMatch(
      /^data:image\/png;base64,/,
    );
    expect(iconDataUrl("favicon.ico", ico)).toMatch(
      /^data:image\/x-icon;base64,/,
    );
    expect(iconDataUrl("app/icon.svg", svg)).toMatch(
      /^data:image\/svg\+xml;base64,/,
    );
  });

  it("rejects mismatched, empty and oversized files", () => {
    expect(iconDataUrl("favicon.png", ico)).toBeNull();
    expect(iconDataUrl("favicon.svg", png)).toBeNull();
    expect(iconDataUrl("favicon.ico", new Uint8Array())).toBeNull();
    expect(
      iconDataUrl("favicon.png", new Uint8Array(iconLimit + 1).fill(0x89)),
    ).toBeNull();
  });
});
