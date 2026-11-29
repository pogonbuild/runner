import { execFile } from "node:child_process";
import { sep } from "node:path";
import { Effect } from "effect";
import { procCwds, procListeners } from "./proc-net";

export type Listener = { pid: number; command: string; port: number };
export type Proc = { ppid: number; command: string };
export type TaskServer = { port: number; pids: number[]; cwd?: string };

const loopback =
  /^(?:\*|localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]|\[::\]):(\d{2,5})$/;
const ignored = /chrome|chromium|claude|pogon/i;
const shells = new Set([
  "bash",
  "zsh",
  "fish",
  "login",
  "tmux",
  "screen",
  "launchd",
]);

export function parseListeners(text: string) {
  const found: Listener[] = [];
  const seen = new Set<string>();
  let pid = 0;
  let command = "";
  for (const line of text.split("\n")) {
    const value = line.slice(1);
    if (line.startsWith("p")) {
      pid = Number(value);
      command = "";
    } else if (line.startsWith("c")) {
      command = value;
    } else if (line.startsWith("n")) {
      const port = Number(loopback.exec(value)?.[1]);
      const key = `${pid}:${port}`;
      if (!pid || !port || port > 65_535 || seen.has(key)) continue;
      seen.add(key);
      found.push({ pid, command, port });
    }
  }
  return found;
}

export function parseCwds(text: string) {
  const cwds = new Map<number, string>();
  let pid = 0;
  for (const line of text.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && pid) cwds.set(pid, line.slice(1));
  }
  return cwds;
}

export function parseProcesses(text: string) {
  const procs = new Map<number, Proc>();
  for (const line of text.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!match) continue;
    procs.set(Number(match[1]), {
      ppid: Number(match[2]),
      command: (match[3] ?? "").trim(),
    });
  }
  return procs;
}

export function taskOf(cwd: string, tasks: string) {
  const prefix = tasks.endsWith(sep) ? tasks : `${tasks}${sep}`;
  if (!cwd.startsWith(prefix)) return null;
  return cwd.slice(prefix.length).split(sep)[0] || null;
}

export function serversByTask(
  listeners: ReadonlyArray<Listener>,
  cwds: ReadonlyMap<number, string>,
  tasks: string,
  skip: ReadonlySet<number>,
  idOf: (folder: string) => string = (folder) => folder,
) {
  const byTask = new Map<string, TaskServer[]>();
  for (const listener of listeners) {
    if (skip.has(listener.pid) || ignored.test(listener.command)) continue;
    const cwd = cwds.get(listener.pid);
    const folder = cwd ? taskOf(cwd, tasks) : null;
    if (!folder) continue;
    const taskId = idOf(folder);
    const servers = byTask.get(taskId) ?? [];
    const same = servers.find((server) => server.port === listener.port);
    if (same) {
      if (!same.pids.includes(listener.pid)) same.pids.push(listener.pid);
    } else {
      servers.push({ port: listener.port, pids: [listener.pid], cwd });
    }
    byTask.set(taskId, servers);
  }
  for (const servers of byTask.values()) {
    servers.sort((a, b) => a.port - b.port);
  }
  return byTask;
}

export function serverTree(
  pids: ReadonlyArray<number>,
  procs: ReadonlyMap<number, Proc>,
  skip: ReadonlySet<number>,
) {
  const tree: number[] = [];
  for (const pid of pids) {
    let current = pid;
    while (current > 1 && !skip.has(current) && !tree.includes(current)) {
      const proc = procs.get(current);
      if (!proc || ignored.test(proc.command) || shell(proc.command)) break;
      tree.push(current);
      current = proc.ppid;
    }
  }
  return tree;
}

export function shell(command: string) {
  const name = command.split("/").pop() ?? command;
  return name.startsWith("-") || shells.has(name);
}

const run = (file: string, args: ReadonlyArray<string>) =>
  Effect.promise(
    () =>
      new Promise<string>((resolve) => {
        execFile(
          file,
          [...args],
          { timeout: 4_000, maxBuffer: 8 * 1024 * 1024 },
          (_error, stdout) => resolve(typeof stdout === "string" ? stdout : ""),
        );
      }),
  );

const linux = process.platform === "linux";

const listenersNow = (port?: number) =>
  Effect.gen(function* () {
    const found = parseListeners(
      yield* run(
        "lsof",
        port === undefined
          ? ["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpcn"]
          : ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fpcn"],
      ),
    );
    if (found.length > 0 || !linux) return found;
    return yield* Effect.promise(() =>
      procListeners("/proc", port).catch(() => []),
    );
  });

const cwdsNow = (pids: ReadonlyArray<number>) =>
  Effect.gen(function* () {
    const cwds = parseCwds(
      yield* run("lsof", ["-a", "-d", "cwd", "-p", pids.join(","), "-Fpn"]),
    );
    if (cwds.size > 0 || !linux) return cwds;
    return yield* Effect.promise(() =>
      procCwds(pids).catch(() => new Map<number, string>()),
    );
  });

export const portCwd = (port: number) =>
  Effect.gen(function* () {
    const pid = (yield* listenersNow(port)).find(
      (listener) => listener.port === port,
    )?.pid;
    if (!pid) return null;
    return (yield* cwdsNow([pid])).get(pid) ?? null;
  });

export function descendsFrom(
  pid: number,
  ancestor: number,
  procs: ReadonlyMap<number, Proc>,
) {
  const seen = new Set<number>();
  let current = pid;
  while (current > 1 && !seen.has(current)) {
    if (current === ancestor) return true;
    seen.add(current);
    const proc = procs.get(current);
    if (!proc) return false;
    current = proc.ppid;
  }
  return false;
}

export const spawnedServer = (port: number, ancestor: number) =>
  Effect.gen(function* () {
    const pid = (yield* listenersNow(port)).find(
      (listener) => listener.port === port,
    )?.pid;
    if (!pid) return null;
    const procs = parseProcesses(
      yield* run("ps", ["-axo", "pid=,ppid=,comm="]),
    );
    if (!descendsFrom(pid, ancestor, procs)) return null;
    return (yield* cwdsNow([pid])).get(pid) ?? null;
  });

export const spawnedListeners = (ancestor: number) =>
  Effect.gen(function* () {
    const listeners = (yield* listenersNow()).filter(
      (listener) => !ignored.test(listener.command),
    );
    if (listeners.length === 0)
      return [] as Array<{ port: number; cwd: string }>;
    const procs = parseProcesses(
      yield* run("ps", ["-axo", "pid=,ppid=,comm="]),
    );
    const owned = listeners.filter((listener) =>
      descendsFrom(listener.pid, ancestor, procs),
    );
    if (owned.length === 0) return [];
    const cwds = yield* cwdsNow([...new Set(owned.map((entry) => entry.pid))]);
    return owned.flatMap((listener) => {
      const cwd = cwds.get(listener.pid);
      return cwd ? [{ port: listener.port, cwd }] : [];
    });
  });

export const scanServers = (
  tasks: string,
  skip: ReadonlySet<number>,
  idOf: (folder: string) => string = (folder) => folder,
) =>
  Effect.gen(function* () {
    const listeners = (yield* listenersNow()).filter(
      (listener) => !skip.has(listener.pid) && !ignored.test(listener.command),
    );
    if (listeners.length === 0) return new Map<string, TaskServer[]>();
    const pids = [...new Set(listeners.map((listener) => listener.pid))];
    const cwds = yield* cwdsNow(pids);
    return serversByTask(listeners, cwds, tasks, skip, idOf);
  });

export function framable(headers: Headers) {
  const options = headers.get("x-frame-options")?.trim().toLowerCase();
  if (options === "deny" || options === "sameorigin") return false;
  const ancestors = (headers.get("content-security-policy") ?? "")
    .split(";")
    .map((directive) => directive.trim().toLowerCase())
    .find((directive) => directive.startsWith("frame-ancestors"));
  if (!ancestors) return true;
  return ancestors
    .split(/\s+/)
    .slice(1)
    .some((source) => source === "*" || source.startsWith("http://localhost"));
}

export function redirectsAway(
  status: number,
  location: string | null,
  port: number,
) {
  if (status < 300 || status >= 400 || !location) return null;
  try {
    const target = new URL(location, `http://localhost:${port}/`);
    return /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])$/.test(target.hostname)
      ? null
      : target.host;
  } catch {
    return null;
  }
}

export const httpCheck = (port: number) =>
  Effect.promise(async () => {
    for (const host of ["127.0.0.1", "[::1]"]) {
      try {
        const response = await fetch(`http://${host}:${port}/`, {
          redirect: "manual",
          signal: AbortSignal.timeout(1_500),
        });
        await response.body?.cancel();
        const away = redirectsAway(
          response.status,
          response.headers.get("location"),
          port,
        );
        return {
          framable: framable(response.headers) && !away,
          ...(away ? { redirect: away } : {}),
        };
      } catch {}
    }
    return null;
  });

export const stopServers = (
  tasks: string,
  taskId: string,
  pids: ReadonlyArray<number>,
  skip: ReadonlySet<number>,
  idOf: (folder: string) => string = (folder) => folder,
) =>
  Effect.gen(function* () {
    const procs = parseProcesses(
      yield* run("ps", ["-axo", "pid=,ppid=,comm="]),
    );
    const tree = serverTree(pids, procs, skip);
    if (tree.length === 0) return;
    const cwds = yield* cwdsNow(tree);
    const owned = new Set(
      tree.filter((pid) => {
        const cwd = cwds.get(pid);
        const folder = cwd === undefined ? null : taskOf(cwd, tasks);
        return folder !== null && idOf(folder) === taskId;
      }),
    );
    for (const pid of [...tree].reverse()) {
      if (!owned.has(pid) && !pids.includes(pid)) continue;
      try {
        process.kill(pid, "SIGTERM");
      } catch {}
    }
  });
