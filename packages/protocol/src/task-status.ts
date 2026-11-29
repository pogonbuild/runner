export const taskStatuses = [
  "needs_repos",
  "queued",
  "preparing",
  "running",
  "waiting",
  "done",
  "failed",
  "stopped",
] as const;
export type TaskStatus = (typeof taskStatuses)[number];

export const activeTaskStatuses = [
  "needs_repos",
  "queued",
  "preparing",
  "running",
  "waiting",
] as const;

export const busyTaskStatuses = [
  "queued",
  "preparing",
  "running",
  "waiting",
] as const;

export const workingTaskStatuses = ["queued", "preparing", "running"] as const;

export const finishedTaskStatuses = ["done", "failed", "stopped"] as const;

const active = new Set<string>(activeTaskStatuses);
const busy = new Set<string>(busyTaskStatuses);
const working = new Set<string>(workingTaskStatuses);
const finished = new Set<string>(finishedTaskStatuses);

export function isActiveStatus(status: string) {
  return active.has(status);
}

export function isBusyStatus(status: string) {
  return busy.has(status);
}

export function isWorkingStatus(status: string) {
  return working.has(status);
}

export function isFinishedStatus(status: string) {
  return finished.has(status);
}
