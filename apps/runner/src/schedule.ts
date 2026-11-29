import { readScheduleTool, scheduleToolName } from "@pogon/protocol";

export { readScheduleTool, scheduleToolName };

export const scheduleTool = {
  name: "schedule",
  description: [
    "Sets up, lists, pauses, resumes or removes the person's schedules in Pogon. Pogon runs each schedule itself, after this session ends, on the task's machine. Use it whenever the person asks for something to happen regularly or at a later time, like every morning, on weekdays or each Monday. Don't use your own cron or loop tools, or a crontab: they stop when this session ends.",
    "To create one, pass name (short, like Daily Radar review), prompt (what to do on each run, written so it works on its own), every (hour, day, weekday, week or custom), at (a time like 09:00, or the minute like :15 for hour), day (for week, like monday) or cron (for custom: five fields with one minute, like 0 9 * * 1-5; runs are at least an hour apart). Times are in the person's time zone unless you pass time_zone. By default each run is a follow-up message in this task, which keeps its context; pass target new_task to start a new task each time in the same repos. On a Mac that is offline at run time, Pogon waits for it; pass when_offline skip to skip that run instead.",
    "action list shows the person's schedules with their ids; remove, pause and resume take id.",
  ].join("\n\n"),
  inputSchema: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["create", "list", "remove", "pause", "resume"],
        description: "Defaults to create.",
      },
      id: { type: "string", description: "For remove, pause and resume." },
      name: { type: "string" },
      prompt: { type: "string" },
      every: {
        type: "string",
        enum: ["hour", "day", "weekday", "week", "custom"],
      },
      at: {
        type: "string",
        description: "A time like 09:00, or :15 for hour.",
      },
      day: { type: "string", description: "For week, like monday." },
      cron: { type: "string", description: "For custom, like 0 9 * * 1-5." },
      time_zone: {
        type: "string",
        description: "An IANA time zone like Europe/Ljubljana.",
      },
      target: { type: "string", enum: ["this_task", "new_task"] },
      when_offline: { type: "string", enum: ["wait", "skip"] },
    },
  },
};

export const scheduleLine = `Pogon owns schedules. When the person asks for something to happen regularly or later, like every morning or each Monday, call ${scheduleToolName} to set it up, and tell them when it first runs. Never use your own cron or loop tools or a crontab for it: they stop when this session ends.`;

export const scheduleDisallowed = ["CronCreate", "CronDelete", "CronList"];

export const scheduleErrors = {
  notRunning: "This task isn't running in Pogon.",
  failed: "Pogon couldn't reach the schedules just now. Try again in a moment.",
} as const;

export function runnerZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}
