import { describe, expect, it } from "vite-plus/test";
import { serverLike } from "./claude";

describe("server-like background commands", () => {
  it("knows a dev server by its words", () => {
    expect(serverLike("Start the frontend dev server with CSS watch")).toBe(
      true,
    );
    expect(serverLike("pnpm dev")).toBe(true);
    expect(serverLike("npm run start")).toBe(true);
    expect(serverLike("bunx vite --host")).toBe(true);
  });

  it("leaves tests and other work alone", () => {
    expect(serverLike("Run the e2e tests against the dev server")).toBe(false);
    expect(serverLike("pnpm test --watch")).toBe(false);
    expect(serverLike("Build the docs")).toBe(false);
  });
});
