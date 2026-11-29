import type { Pty, PtyOptions } from "./terminal";

const killAfter = 2_000;
const drainAfter = 300;

export const supportsPty =
  process.platform !== "win32" && typeof Bun !== "undefined";

export function spawnPty(options: PtyOptions): Pty {
  let drained = () => {};
  const eof = new Promise<void>((resolve) => {
    drained = resolve;
  });
  const proc = Bun.spawn([options.bin, ...options.args], {
    cwd: options.cwd,
    env: { ...options.env },
    terminal: {
      cols: options.cols,
      rows: options.rows,
      name: "xterm-256color",
      data: (_terminal, data) => options.onData(data),
      exit: () => drained(),
    },
  });
  const terminal = proc.terminal;
  if (!terminal) {
    proc.kill("SIGKILL");
    throw new Error("The shell started without a terminal.");
  }
  let done = false;
  let force: ReturnType<typeof setTimeout> | null = null;
  const exited = proc.exited.then(async () => {
    done = true;
    if (force) clearTimeout(force);
    await Promise.race([
      eof,
      new Promise((resolve) => setTimeout(resolve, drainAfter)),
    ]);
    if (!terminal.closed) terminal.close();
    return proc.exitCode;
  });
  return {
    write: (data) => {
      if (!done && !terminal.closed) terminal.write(data);
    },
    resize: (cols, rows) => {
      if (!done && !terminal.closed) terminal.resize(cols, rows);
    },
    kill: () => {
      if (done || force) return;
      proc.kill("SIGHUP");
      if (!terminal.closed) terminal.close();
      force = setTimeout(() => {
        if (!done) proc.kill("SIGKILL");
      }, killAfter);
    },
    exited,
  };
}
