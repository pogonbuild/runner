import { homedir } from "node:os";
import { join } from "node:path";
import { Effect, FileSystem, Path } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { CliFailure } from "./errors";
import { runsCompiled } from "./machine";

export const serviceLabel = "build.pogon.runner";

function escapeXml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export function launchAgentPlist(input: {
  program: ReadonlyArray<string>;
  environment: Readonly<Record<string, string>>;
  logFile: string;
}) {
  const strings = (values: ReadonlyArray<string>) =>
    values
      .map((value) => `    <string>${escapeXml(value)}</string>`)
      .join("\n");
  const environment = Object.entries(input.environment)
    .map(
      ([key, value]) =>
        `    <key>${escapeXml(key)}</key>\n    <string>${escapeXml(value)}</string>`,
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${serviceLabel}</string>
  <key>ProgramArguments</key>
  <array>
${strings(input.program)}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${environment}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>30</integer>
  <key>StandardOutPath</key>
  <string>${escapeXml(input.logFile)}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(input.logFile)}</string>
</dict>
</plist>
`;
}

export function serviceProgram() {
  const script = process.argv[1];
  return script && !runsCompiled(script)
    ? [process.execPath, script, "start", "--service"]
    : [process.execPath, "start", "--service"];
}

function serviceEnvironment() {
  const environment: Record<string, string> = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: homedir(),
  };
  for (const key of [
    "XDG_CONFIG_HOME",
    "POGON_CONFIG_HOME",
    "POGON_SERVER",
    "POGON_HOME",
  ]) {
    const value = process.env[key];
    if (value) environment[key] = value;
  }
  return environment;
}

export const systemdUnit = "pogon.service";

function systemdQuote(value: string) {
  return `"${value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("%", "%%")
    .replaceAll("$", "$$$$")}"`;
}

export function systemdService(input: {
  program: ReadonlyArray<string>;
  environment: Readonly<Record<string, string>>;
  logFile: string;
}) {
  const environment = Object.entries(input.environment)
    .map(([key, value]) => `Environment=${systemdQuote(`${key}=${value}`)}`)
    .join("\n");
  const log = input.logFile.replaceAll("%", "%%");
  return `[Unit]
Description=Pogon runner

[Service]
ExecStart=${input.program.map(systemdQuote).join(" ")}
${environment}
Restart=on-failure
RestartSec=30
StandardOutput=append:${log}
StandardError=append:${log}

[Install]
WantedBy=default.target
`;
}

type ServiceKind = "launchd" | "systemd";

export function serviceKind(
  platform: NodeJS.Platform = process.platform,
): ServiceKind | null {
  if (platform === "darwin") return "launchd";
  if (platform === "linux") return "systemd";
  return null;
}

export function servicePaths(
  kind: ServiceKind,
  home: string,
  env: Readonly<Record<string, string | undefined>>,
) {
  if (kind === "launchd") {
    return {
      file: join(home, "Library", "LaunchAgents", `${serviceLabel}.plist`),
      logFile: join(home, "Library", "Logs", "pogon.log"),
    };
  }
  const config = env.XDG_CONFIG_HOME?.trim() || join(home, ".config");
  const state = env.XDG_STATE_HOME?.trim() || join(home, ".local", "state");
  return {
    file: join(config, "systemd", "user", systemdUnit),
    logFile: join(state, "pogon", "pogon.log"),
  };
}

const command = Effect.fnUntraced(function* (
  name: string,
  args: ReadonlyArray<string>,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* spawner
    .exitCode(ChildProcess.make(name, [...args]))
    .pipe(Effect.orElseSucceed(() => -1));
});

const launchctl = (args: ReadonlyArray<string>) => command("launchctl", args);
const systemctl = (args: ReadonlyArray<string>) =>
  command("systemctl", ["--user", ...args]);

const domain = () => `gui/${process.getuid?.() ?? 501}`;

const kind = serviceKind();

export const supportsService = kind !== null;

const paths = Effect.sync(() =>
  servicePaths(kind ?? "launchd", homedir(), process.env),
);

const lingers = Effect.gen(function* () {
  const user = process.env.USER ?? process.env.LOGNAME;
  if (!user) return null;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const output = yield* spawner
    .string(
      ChildProcess.make("loginctl", ["show-user", user, "--property=Linger"]),
    )
    .pipe(Effect.orElseSucceed(() => ""));
  if (/Linger=yes/.test(output)) return true;
  if (/Linger=no/.test(output)) return false;
  return null;
});

export const installService = Effect.gen(function* () {
  if (!kind) {
    return yield* new CliFailure({
      message:
        "Background mode works on macOS and Linux. Run pogon start in a terminal.",
    });
  }
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { file, logFile } = yield* paths;
  yield* fs.makeDirectory(path.dirname(file), { recursive: true });
  yield* fs.makeDirectory(path.dirname(logFile), { recursive: true });
  const input = {
    program: serviceProgram(),
    environment: serviceEnvironment(),
    logFile,
  };
  if (kind === "launchd") {
    yield* fs.writeFileString(file, launchAgentPlist(input));
    yield* launchctl(["bootout", `${domain()}/${serviceLabel}`]);
    const code = yield* launchctl(["bootstrap", domain(), file]);
    if (code !== 0) {
      return yield* new CliFailure({
        message: `launchctl could not start the runner (exit ${code}). Check ${logFile}.`,
      });
    }
    return { file, logFile, linger: null };
  }
  yield* fs.writeFileString(file, systemdService(input));
  const reloaded = yield* systemctl(["daemon-reload"]);
  const enabled =
    reloaded === 0 ? yield* systemctl(["enable", systemdUnit]) : reloaded;
  const started =
    enabled === 0 ? yield* systemctl(["restart", systemdUnit]) : enabled;
  if (started === -1) yield* fs.remove(file);
  if (started !== 0) {
    return yield* new CliFailure({
      message:
        started === -1
          ? "Background mode on Linux needs systemd, and systemctl isn't here. Run pogon start in a terminal, or under your own process manager."
          : `systemctl --user could not start the runner (exit ${started}). Check systemctl --user status ${systemdUnit} and ${logFile}, or run pogon start in a terminal.`,
    });
  }
  return { file, logFile, linger: yield* lingers };
});

export const uninstallService = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const { file } = yield* paths;
  if (kind === "systemd") {
    yield* systemctl(["disable", "--now", systemdUnit]);
  } else {
    yield* launchctl(["bootout", `${domain()}/${serviceLabel}`]);
  }
  if (yield* fs.exists(file)) yield* fs.remove(file);
  if (kind === "systemd") yield* systemctl(["daemon-reload"]);
  return file;
});

export const serviceStatus = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const { file, logFile } = yield* paths;
  const installed = yield* fs.exists(file);
  const running =
    installed &&
    (kind === "systemd"
      ? (yield* systemctl(["is-active", "--quiet", systemdUnit])) === 0
      : (yield* launchctl(["print", `${domain()}/${serviceLabel}`])) === 0);
  return { installed, running, file, logFile };
});

export const lingerHint =
  "It stops when you log out. To keep it running and start it at boot, run loginctl enable-linger once.";
