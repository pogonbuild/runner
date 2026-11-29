import { readdir, readFile, readlink } from "node:fs/promises";
import { join } from "node:path";

export type ProcListener = { pid: number; command: string; port: number };

const listening = "0A";
const reachable = new Set([
  "00000000",
  "0100007F",
  "00000000000000000000000000000000",
  "00000000000000000000000001000000",
  "0000000000000000FFFF00000100007F",
  "0000000000000000FFFF000000000000",
]);

export function parseProcNet(text: string) {
  const sockets = new Map<string, number>();
  for (const line of text.split("\n").slice(1)) {
    const fields = line.trim().split(/\s+/);
    const local = fields[1];
    const state = fields[3];
    const inode = fields[9];
    if (!local || state !== listening || !inode || inode === "0") continue;
    const [address = "", hexPort = ""] = local.split(":");
    if (!reachable.has(address.toUpperCase())) continue;
    const port = Number.parseInt(hexPort, 16);
    if (!Number.isInteger(port) || port <= 0 || port > 65_535) continue;
    sockets.set(inode, port);
  }
  return sockets;
}

export function socketInode(target: string) {
  return /^socket:\[(\d+)\]$/.exec(target)?.[1] ?? null;
}

async function text(path: string) {
  try {
    return await readFile(path, "utf8");
  } catch {
    return "";
  }
}

async function pids(root: string) {
  try {
    return (await readdir(root))
      .filter((name) => /^\d+$/.test(name))
      .map(Number);
  } catch {
    return [];
  }
}

export async function procListeners(root = "/proc", port?: number) {
  const sockets = new Map([
    ...parseProcNet(await text(join(root, "net", "tcp"))),
    ...parseProcNet(await text(join(root, "net", "tcp6"))),
  ]);
  if (port !== undefined) {
    for (const [inode, found] of sockets) {
      if (found !== port) sockets.delete(inode);
    }
  }
  if (sockets.size === 0) return [];
  const found: ProcListener[] = [];
  const seen = new Set<string>();
  for (const pid of await pids(root)) {
    let fds: string[];
    try {
      fds = await readdir(join(root, String(pid), "fd"));
    } catch {
      continue;
    }
    let command: string | null = null;
    for (const fd of fds) {
      let target: string;
      try {
        target = await readlink(join(root, String(pid), "fd", fd));
      } catch {
        continue;
      }
      const inode = socketInode(target);
      const listenerPort = inode ? sockets.get(inode) : undefined;
      if (listenerPort === undefined) continue;
      const key = `${pid}:${listenerPort}`;
      if (seen.has(key)) continue;
      seen.add(key);
      command ??= (await text(join(root, String(pid), "comm"))).trim();
      found.push({ pid, command, port: listenerPort });
    }
  }
  return found;
}

export async function procCwds(pidList: ReadonlyArray<number>, root = "/proc") {
  const cwds = new Map<number, string>();
  for (const pid of pidList) {
    try {
      cwds.set(pid, await readlink(join(root, String(pid), "cwd")));
    } catch {}
  }
  return cwds;
}
