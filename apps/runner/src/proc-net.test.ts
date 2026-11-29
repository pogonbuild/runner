import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { parseProcNet, procCwds, procListeners, socketInode } from "./proc-net";

const header =
  "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode";

const tcp = [
  header,
  "   0: 00000000:0BB8 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 41001 1 0000000000000000 100 0 0 10 0",
  "   1: 0100007F:1435 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 41002 1 0000000000000000 100 0 0 10 0",
  "   2: 1400A8C0:1538 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 41003 1 0000000000000000 100 0 0 10 0",
  "   3: 0100007F:1F90 0100007F:D2F0 01 00000000:00000000 00:00000000 00000000  1000        0 41004 1 0000000000000000 20 4 30 10 -1",
].join("\n");

const tcp6 = [
  header,
  "   0: 00000000000000000000000001000000:1771 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 41005 1 0000000000000000 100 0 0 10 0",
].join("\n");

describe("parseProcNet", () => {
  it("keeps listening sockets on loopback and every address", () => {
    expect(parseProcNet(tcp)).toEqual(
      new Map([
        ["41001", 3000],
        ["41002", 5173],
      ]),
    );
    expect(parseProcNet(tcp6)).toEqual(new Map([["41005", 6001]]));
  });

  it("reads socket links", () => {
    expect(socketInode("socket:[41001]")).toBe("41001");
    expect(socketInode("/dev/null")).toBeNull();
    expect(socketInode("pipe:[12]")).toBeNull();
  });
});

describe("procListeners", () => {
  let root = "";

  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });

  async function fakeProc() {
    root = await mkdtemp(join(tmpdir(), "pogon-proc-"));
    await mkdir(join(root, "net"));
    await writeFile(join(root, "net", "tcp"), tcp);
    await writeFile(join(root, "net", "tcp6"), tcp6);
    const processes: Array<{
      pid: number;
      comm: string;
      cwd: string;
      fds: string[];
    }> = [
      {
        pid: 120,
        comm: "node",
        cwd: "/work/.pogon/tasks/task-1/web",
        fds: ["/dev/null", "socket:[41001]", "socket:[41001]", "pipe:[9]"],
      },
      {
        pid: 121,
        comm: "vite",
        cwd: "/work/.pogon/tasks/task-2",
        fds: ["socket:[41002]", "socket:[41005]"],
      },
      { pid: 122, comm: "bash", cwd: "/work", fds: ["socket:[41003]"] },
    ];
    for (const entry of processes) {
      const dir = join(root, String(entry.pid));
      await mkdir(join(dir, "fd"), { recursive: true });
      await writeFile(join(dir, "comm"), `${entry.comm}\n`);
      await symlink(entry.cwd, join(dir, "cwd"));
      for (const [index, target] of entry.fds.entries()) {
        await symlink(target, join(dir, "fd", String(index)));
      }
    }
    await mkdir(join(root, "self"));
  }

  it("finds which process listens on each port", async () => {
    await fakeProc();
    const found = await procListeners(root);
    expect(found.toSorted((a, b) => a.port - b.port)).toEqual([
      { pid: 120, command: "node", port: 3000 },
      { pid: 121, command: "vite", port: 5173 },
      { pid: 121, command: "vite", port: 6001 },
    ]);
    expect(await procListeners(root, 5173)).toEqual([
      { pid: 121, command: "vite", port: 5173 },
    ]);
    expect(await procListeners(root, 9999)).toEqual([]);
  });

  it("reads working folders", async () => {
    await fakeProc();
    expect(await procCwds([120, 121, 404], root)).toEqual(
      new Map([
        [120, "/work/.pogon/tasks/task-1/web"],
        [121, "/work/.pogon/tasks/task-2"],
      ]),
    );
  });

  it("finds nothing without a proc folder", async () => {
    expect(await procListeners(join(tmpdir(), "pogon-no-proc"))).toEqual([]);
  });
});
