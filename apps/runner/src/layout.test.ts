import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Option } from "effect";
import { afterAll, describe, expect, it } from "vite-plus/test";
import {
  clonePath,
  findCheckout,
  folderName,
  folderTask,
  loadTaskFolders,
  localLayout,
  localRoot,
  machineLayout,
  nameTaskFolder,
  repoParts,
  taskFolder,
  taskMarker,
  taskTree,
} from "./layout";

const api = [{ repo: "northwind/api" }];
const twoApis = [{ repo: "northwind/api" }, { repo: "contoso/api" }];

describe("machineLayout", () => {
  it("keeps the cloud machine paths under /work", () => {
    expect(clonePath(machineLayout, "northwind/api")).toEqual(
      Option.some("/work/northwind/api"),
    );
    expect(taskTree(machineLayout, "t1", api, "northwind/api")).toEqual(
      Option.some("/work/.pogon/tasks/t1/api"),
    );
  });

  it("names worktrees by owner when two repos share a name", () => {
    expect(taskTree(machineLayout, "t1", twoApis, "contoso/api")).toEqual(
      Option.some("/work/.pogon/tasks/t1/contoso-api"),
    );
  });
});

describe("localRoot", () => {
  it("defaults to ~/Pogon", () => {
    expect(localRoot(undefined, "/Users/dev")).toBe("/Users/dev/Pogon");
    expect(localRoot("  ", "/Users/dev")).toBe("/Users/dev/Pogon");
  });

  it("uses POGON_HOME and expands ~", () => {
    expect(localRoot("/Volumes/Work/pogon", "/Users/dev")).toBe(
      "/Volumes/Work/pogon",
    );
    expect(localRoot("~/code/pogon", "/Users/dev")).toBe(
      "/Users/dev/code/pogon",
    );
    expect(localRoot("~", "/Users/dev")).toBe("/Users/dev");
  });
});

describe("localLayout", () => {
  const layout = localLayout("/Users/dev/Pogon");

  it("clones into repos and adds worktrees under tasks", () => {
    expect(layout.mode).toBe("local");
    expect(clonePath(layout, "northwind/api")).toEqual(
      Option.some("/Users/dev/Pogon/repos/northwind/api"),
    );
    expect(taskTree(layout, "t1", api, "northwind/api")).toEqual(
      Option.some("/Users/dev/Pogon/tasks/t1/api"),
    );
    expect(taskTree(layout, "t1", twoApis, "northwind/api")).toEqual(
      Option.some("/Users/dev/Pogon/tasks/t1/northwind-api"),
    );
  });

  it.each(["../api", "northwind/..", "northwind/api/extra", "northwind", ""])(
    "refuses %j as a folder",
    (repo) => {
      expect(Option.isNone(repoParts(repo))).toBe(true);
      expect(Option.isNone(clonePath(layout, repo))).toBe(true);
      expect(Option.isNone(taskTree(layout, "t1", [{ repo }], repo))).toBe(
        true,
      );
    },
  );

  it("refuses task ids that leave the tasks folder", () => {
    expect(Option.isNone(taskTree(layout, "../t1", api, "northwind/api"))).toBe(
      true,
    );
    expect(Option.isNone(taskTree(layout, "a/b", api, "northwind/api"))).toBe(
      true,
    );
  });
});

describe("findCheckout", () => {
  const checkouts = [
    { repo: "northwind/api", path: "/Users/dev/projects/api" },
    { repo: "Northwind/Web", path: "/Users/dev/code/web" },
  ];

  it("matches owner and name without case", () => {
    expect(findCheckout(checkouts, "northwind/web")).toEqual(
      Option.some("/Users/dev/code/web"),
    );
    expect(findCheckout(checkouts, "NORTHWIND/API")).toEqual(
      Option.some("/Users/dev/projects/api"),
    );
  });

  it("returns none when there is no checkout", () => {
    expect(Option.isNone(findCheckout(checkouts, "northwind/docs"))).toBe(true);
  });
});

describe("task folders", () => {
  const root = mkdtempSync(join(tmpdir(), "pogon-layout-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("turns an issue key into a folder name", () => {
    expect(folderName("PGN-28")).toBe("PGN-28");
    expect(folderName("northwind/api#42")).toBe("northwind-api-42");
    expect(folderName("..")).toBeNull();
    expect(folderName("  ")).toBeNull();
  });

  it("names new task folders after the issue and finds them again", () => {
    const layout = localLayout(join(root, "one"));
    nameTaskFolder(layout, "a1b2c3d4-0000", "PGN-28");
    expect(taskFolder(layout, "a1b2c3d4-0000")).toBe(
      join(layout.tasks, "PGN-28"),
    );
    expect(taskTree(layout, "a1b2c3d4-0000", api, "northwind/api")).toEqual(
      Option.some(join(layout.tasks, "PGN-28", "api")),
    );
    expect(folderTask(layout, "PGN-28")).toBe("a1b2c3d4-0000");
    expect(
      readFileSync(join(layout.tasks, "PGN-28", taskMarker), "utf8").trim(),
    ).toBe("a1b2c3d4-0000");

    nameTaskFolder(layout, "e5f6a7b8-1111", "PGN-28");
    expect(taskFolder(layout, "e5f6a7b8-1111")).toBe(
      join(layout.tasks, "PGN-28-e5f6a7b8"),
    );

    const restarted = localLayout(join(root, "one"));
    loadTaskFolders(restarted);
    expect(taskFolder(restarted, "a1b2c3d4-0000")).toBe(
      join(layout.tasks, "PGN-28"),
    );
    expect(taskFolder(restarted, "e5f6a7b8-1111")).toBe(
      join(layout.tasks, "PGN-28-e5f6a7b8"),
    );
  });

  it("keeps tasks that already have an id folder where they are", () => {
    const layout = localLayout(join(root, "two"));
    mkdirSync(join(layout.tasks, "old-task"), { recursive: true });
    nameTaskFolder(layout, "old-task", "PGN-7");
    expect(taskFolder(layout, "old-task")).toBe(join(layout.tasks, "old-task"));
    expect(folderTask(layout, "old-task")).toBe("old-task");
  });

  it("leaves cloud machines on id folders", () => {
    nameTaskFolder(machineLayout, "t1", "PGN-1");
    expect(taskFolder(machineLayout, "t1")).toBe("/work/.pogon/tasks/t1");
  });
});
