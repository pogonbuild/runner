import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { cpus, freemem, platform, totalmem } from "node:os";

export type Load = { cpu: number; memoryUsed: number; memoryTotal: number };

type CpuTimes = { idle: number; total: number };

export function cpuTimes(list = cpus()): CpuTimes {
  let idle = 0;
  let total = 0;
  for (const cpu of list) {
    const times = cpu.times;
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.idle + times.irq;
  }
  return { idle, total };
}

export function cpuPercent(before: CpuTimes, after: CpuTimes) {
  const total = after.total - before.total;
  if (total <= 0) return 0;
  const busy = 1 - (after.idle - before.idle) / total;
  return Math.min(100, Math.max(0, Math.round(busy * 100)));
}

function count(text: string, label: string) {
  const match = new RegExp(`^${label}:\\s+(\\d+)`, "m").exec(text);
  return match ? Number(match[1]) : null;
}

export function vmStatUsed(text: string) {
  const size = Number(/page size of (\d+) bytes/.exec(text)?.[1] ?? 4096);
  const wired = count(text, "Pages wired down");
  const compressed = count(text, "Pages occupied by compressor");
  const anonymous = count(text, "Anonymous pages");
  const purgeable = count(text, "Pages purgeable") ?? 0;
  const active = count(text, "Pages active");
  const app = anonymous === null ? active : anonymous - purgeable;
  if (wired === null || compressed === null || app === null) return null;
  return (app + wired + compressed) * size;
}

export function meminfoUse(text: string) {
  const total = count(text, "MemTotal");
  const available = count(text, "MemAvailable");
  if (total === null || available === null) return null;
  return { used: (total - available) * 1024, total: total * 1024 };
}

export function cgroupUse(current: string, max: string) {
  const used = Number(current.trim());
  const total = Number(max.trim());
  if (!Number.isFinite(used) || !Number.isFinite(total) || total <= 0) {
    return null;
  }
  return { used: Math.min(used, total), total };
}

const vmStat = () =>
  new Promise<string>((resolve) => {
    execFile("vm_stat", { timeout: 2_000 }, (_error, stdout) =>
      resolve(typeof stdout === "string" ? stdout : ""),
    );
  });

async function memoryUse() {
  const total = totalmem();
  if (platform() === "darwin") {
    const used = vmStatUsed(await vmStat());
    if (used !== null) return { used: Math.min(used, total), total };
  }
  if (platform() === "linux") {
    const limited = await Promise.all([
      readFile("/sys/fs/cgroup/memory.current", "utf8"),
      readFile("/sys/fs/cgroup/memory.max", "utf8"),
    ])
      .then(([current, max]) => cgroupUse(current, max))
      .catch(() => null);
    if (limited) return limited;
    const info = await readFile("/proc/meminfo", "utf8")
      .then(meminfoUse)
      .catch(() => null);
    if (info) return info;
  }
  return { used: total - freemem(), total };
}

export function loadSampler() {
  let previous = cpuTimes();
  return async (): Promise<Load> => {
    const current = cpuTimes();
    const cpu = cpuPercent(previous, current);
    previous = current;
    const memory = await memoryUse();
    return { cpu, memoryUsed: memory.used, memoryTotal: memory.total };
  };
}
