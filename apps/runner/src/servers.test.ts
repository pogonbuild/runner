import { describe, expect, it } from "vite-plus/test";
import {
  descendsFrom,
  framable,
  parseCwds,
  parseListeners,
  parseProcesses,
  redirectsAway,
  serversByTask,
  serverTree,
  shell,
  taskOf,
} from "./servers";

const tasks = "/Users/dev/Pogon/tasks";

describe("parseListeners", () => {
  it("reads loopback and wildcard listeners once per port", () => {
    expect(
      parseListeners(
        [
          "p52811",
          "cnode",
          "f20",
          "n*:3001",
          "f21",
          "n*:3001",
          "p53184",
          "cnode",
          "f18",
          "n127.0.0.1:5173",
          "f19",
          "n[::1]:5173",
          "p700",
          "cpostgres",
          "f7",
          "n192.168.1.20:5432",
        ].join("\n"),
      ),
    ).toEqual([
      { pid: 52811, command: "node", port: 3001 },
      { pid: 53184, command: "node", port: 5173 },
    ]);
  });
});

describe("serversByTask", () => {
  it("groups servers by the task folder they run in", () => {
    const cwds = parseCwds(
      [
        "p1",
        `n${tasks}/abc/sundial-api`,
        "p2",
        `n${tasks}/abc/web`,
        "p3",
        "n/Users/dev/projects/other",
        "p4",
        `n${tasks}/xyz`,
      ].join("\n"),
    );
    const found = serversByTask(
      [
        { pid: 2, command: "node", port: 5173 },
        { pid: 1, command: "node", port: 3001 },
        { pid: 3, command: "node", port: 8080 },
        { pid: 4, command: "Google Chrome", port: 9222 },
        { pid: 9, command: "node", port: 4000 },
      ],
      cwds,
      tasks,
      new Set([9]),
    );
    expect([...found]).toEqual([
      [
        "abc",
        [
          { port: 3001, pids: [1], cwd: `${tasks}/abc/sundial-api` },
          { port: 5173, pids: [2], cwd: `${tasks}/abc/web` },
        ],
      ],
    ]);
  });

  it("only matches folders inside the tasks folder", () => {
    expect(taskOf(`${tasks}/abc/repo/src`, tasks)).toBe("abc");
    expect(taskOf(`${tasks}-old/abc`, tasks)).toBeNull();
    expect(taskOf(tasks, tasks)).toBeNull();
  });
});

describe("serverTree", () => {
  it("walks up to the shell that started the server", () => {
    const procs = parseProcesses(
      [
        "  10     1 /bin/zsh",
        "  11    10 npm",
        "  12    11 sh",
        "  13    12 node",
        "  20     1 /Users/dev/.local/bin/claude",
        "  21    20 node",
      ].join("\n"),
    );
    expect(serverTree([13], procs, new Set())).toEqual([13, 12, 11]);
    expect(serverTree([21], procs, new Set())).toEqual([21]);
    expect(serverTree([13], procs, new Set([11]))).toEqual([13, 12]);
  });

  it("treats login and interactive shells as the boundary", () => {
    expect(shell("-zsh")).toBe(true);
    expect(shell("/bin/bash")).toBe(true);
    expect(shell("sh")).toBe(false);
    expect(shell("node")).toBe(false);
  });
});

describe("framable", () => {
  it("spots servers that refuse to be framed", () => {
    expect(framable(new Headers())).toBe(true);
    expect(framable(new Headers({ "x-frame-options": "SAMEORIGIN" }))).toBe(
      false,
    );
    expect(
      framable(
        new Headers({
          "content-security-policy":
            "default-src 'self';frame-ancestors 'self'",
        }),
      ),
    ).toBe(false);
    expect(
      framable(
        new Headers({
          "content-security-policy": "frame-ancestors http://localhost:*",
        }),
      ),
    ).toBe(true);
  });
});

describe("redirectsAway", () => {
  it("names the site a root redirect leaves for", () => {
    expect(redirectsAway(302, "https://sundial.app", 3001)).toBe("sundial.app");
    expect(redirectsAway(302, "/login", 3001)).toBeNull();
    expect(redirectsAway(301, "http://127.0.0.1:3001/app", 3001)).toBeNull();
    expect(redirectsAway(200, "https://sundial.app", 3001)).toBeNull();
  });
});

describe("descendsFrom", () => {
  const procs = parseProcesses(
    [
      "  900     1 /usr/local/bin/claude",
      "  910   900 /bin/zsh",
      "  920   910 node",
      "  930     1 node",
      "  940   940 node",
    ].join("\n"),
  );

  it("finds a server Claude started", () => {
    expect(descendsFrom(920, 900, procs)).toBe(true);
  });

  it("skips a server someone else started", () => {
    expect(descendsFrom(930, 900, procs)).toBe(false);
    expect(descendsFrom(940, 900, procs)).toBe(false);
    expect(descendsFrom(950, 900, procs)).toBe(false);
  });
});
