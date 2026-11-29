import { Option } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { normalizeServer } from "./config";
import { osReleaseName, parseGitHubRemote } from "./machine";

describe("parseGitHubRemote", () => {
  it.each([
    ["git@github.com:northwind/api.git", "northwind/api"],
    ["git@github.com:northwind/api", "northwind/api"],
    ["https://github.com/northwind/web-app.git", "northwind/web-app"],
    ["https://github.com/northwind/web-app/", "northwind/web-app"],
    ["https://token@github.com/northwind/api", "northwind/api"],
    ["ssh://git@github.com/northwind/api.git", "northwind/api"],
    ["ssh://git@github.com:22/northwind/my.repo.git", "northwind/my.repo"],
  ])("reads %s", (url, repo) => {
    expect(parseGitHubRemote(url)).toEqual(Option.some(repo));
  });

  it.each([
    "git@gitlab.com:northwind/api.git",
    "https://github.com/northwind",
    "https://github.com.evil.dev/northwind/api",
    "/Users/dev/api",
  ])("rejects %s", (url) => {
    expect(Option.isNone(parseGitHubRemote(url))).toBe(true);
  });
});

describe("normalizeServer", () => {
  it("keeps https servers and local http", () => {
    expect(normalizeServer("https://pogon.build/")).toEqual(
      Option.some("https://pogon.build"),
    );
    expect(normalizeServer("http://localhost:5173")).toEqual(
      Option.some("http://localhost:5173"),
    );
  });

  it("refuses plain http to other hosts", () => {
    expect(Option.isNone(normalizeServer("http://pogon.build"))).toBe(true);
    expect(Option.isNone(normalizeServer("ftp://pogon.build"))).toBe(true);
    expect(Option.isNone(normalizeServer("nope"))).toBe(true);
  });
});

describe("osReleaseName", () => {
  it("reads the distro's pretty name", () => {
    expect(
      osReleaseName(
        'NAME="Ubuntu"\nPRETTY_NAME="Ubuntu 24.04.1 LTS"\nID=ubuntu\n',
      ),
    ).toBe("Ubuntu 24.04.1 LTS");
    expect(osReleaseName("PRETTY_NAME=Arch Linux\n")).toBe("Arch Linux");
    expect(osReleaseName("ID=alpine\n")).toBeNull();
  });
});
