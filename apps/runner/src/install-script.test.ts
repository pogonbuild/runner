import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { cliChecksumLine } from "@pogon/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { spawnTimeout } from "./test-git";

const script = fileURLToPath(
  new URL("../../web/public/install.sh", import.meta.url),
);
const root = mkdtempSync(join(tmpdir(), "pogon-install-"));
const fakes = join(root, "fakes");
const binary = (version: string) => `#!/bin/sh\necho 'pogon v${version}'\n`;
const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

const files = new Map<string, string>([["/download/cli/latest", "0.1.9\n"]]);
for (const version of ["0.1.7", "0.1.9"]) {
  for (const platform of ["darwin-arm64", "linux-arm64"] as const) {
    const path = `/download/cli/${version}/${platform}`;
    files.set(path, binary(version));
    files.set(
      `${path}.sha256`,
      cliChecksumLine(sha256(binary(version)), platform),
    );
  }
}
files.set("/download/cli/0.1.9/linux-x64", binary("0.1.9"));
files.set(
  "/download/cli/0.1.9/linux-x64.sha256",
  cliChecksumLine(sha256("tampered"), "linux-x64"),
);

const requested: Array<string> = [];
let server: Server;
let base = "";

beforeAll(async () => {
  mkdirSync(fakes);
  writeFileSync(
    join(fakes, "uname"),
    '#!/bin/sh\nif [ "$1" = -s ]; then echo "$FAKE_OS"; else echo "$FAKE_ARCH"; fi\n',
    { mode: 0o755 },
  );
  writeFileSync(
    join(fakes, "sysctl"),
    '#!/bin/sh\necho "${FAKE_TRANSLATED:-0}"\n',
    { mode: 0o755 },
  );
  server = createServer((request, response) => {
    const path = request.url ?? "";
    requested.push(path);
    const body = files.get(path);
    response.writeHead(body === undefined ? 404 : 200, {
      "content-type": "text/plain",
    });
    response.end(body ?? "Not found.");
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/download/cli`;
});

afterAll(() => {
  server.close();
  rmSync(root, { recursive: true, force: true });
}, spawnTimeout);

let homes = 0;

function newHome(setup: (home: string) => void = () => {}) {
  const home = join(root, `home-${(homes += 1)}`);
  mkdirSync(home);
  setup(home);
  return home;
}

const shells = ["/bin/sh", "/bin/dash"].filter((shell) => existsSync(shell));

function installScript(shell: string) {
  function install(
    home: string,
    env: Record<string, string> = {},
    path = `${fakes}:/usr/bin:/bin`,
  ) {
    requested.length = 0;
    return new Promise<{ code: number; stdout: string; stderr: string }>(
      (resolve) => {
        execFile(
          shell,
          [script],
          {
            env: {
              HOME: home,
              PATH: path,
              SHELL: "/bin/zsh",
              FAKE_OS: "Linux",
              FAKE_ARCH: "aarch64",
              POGON_DOWNLOAD_URL: base,
              ...env,
            },
          },
          (error, stdout, stderr) =>
            resolve({
              code: error ? Number(error.code ?? 1) : 0,
              stdout,
              stderr,
            }),
        );
      },
    );
  }

  it("installs the latest pogon for this machine", async () => {
    const home = newHome();
    const result = await install(home);
    expect(result.code).toBe(0);
    expect(requested).toEqual([
      "/download/cli/latest",
      "/download/cli/0.1.9/linux-arm64",
      "/download/cli/0.1.9/linux-arm64.sha256",
    ]);
    expect(readFileSync(join(home, ".pogon/bin/pogon"), "utf8")).toBe(
      binary("0.1.9"),
    );
    expect(readdirSync(join(home, ".pogon/bin"))).toEqual(["pogon"]);
    expect(result.stdout).toContain(
      "Installed pogon v0.1.9 at ~/.pogon/bin/pogon",
    );
    expect(result.stdout).toContain("pogon login");
    expect(result.stdout).toContain("pogon repo add <path>");
    expect(result.stdout).toContain("pogon doctor");
  });

  it("honours POGON_INSTALL_DIR and POGON_VERSION", async () => {
    const home = newHome();
    const dir = join(home, "tools");
    const result = await install(home, {
      POGON_INSTALL_DIR: dir,
      POGON_VERSION: "v0.1.7",
    });
    expect(result.code).toBe(0);
    expect(requested).not.toContain("/download/cli/latest");
    expect(readFileSync(join(dir, "pogon"), "utf8")).toBe(binary("0.1.7"));
    expect(existsSync(join(home, ".pogon"))).toBe(false);
  });

  it("gets the arm64 build under Rosetta", async () => {
    const result = await install(newHome(), {
      FAKE_OS: "Darwin",
      FAKE_ARCH: "x86_64",
      FAKE_TRANSLATED: "1",
    });
    expect(result.code).toBe(0);
    expect(requested).toContain("/download/cli/0.1.9/darwin-arm64");
  });

  it("refuses a download that doesn't match its checksum", async () => {
    const home = newHome();
    const result = await install(home, { FAKE_ARCH: "x86_64" });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("doesn't match its checksum");
    expect(readdirSync(join(home, ".pogon/bin"))).toEqual([]);
  });

  it("explains an unsupported platform and a failed download", async () => {
    const other = await install(newHome(), { FAKE_OS: "FreeBSD" });
    expect(other.code).toBe(1);
    expect(other.stderr).toContain("pogon runs on macOS and Linux");

    const missing = await install(newHome(), { POGON_VERSION: "0.0.1" });
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain(
      "Couldn't download pogon 0.0.1 for linux-arm64",
    );
  });

  it("says when curl is missing", async () => {
    const bin = join(root, `no-curl-${shell.replaceAll("/", "-")}`);
    mkdirSync(bin, { recursive: true });
    if (!existsSync(join(bin, "uname"))) {
      symlinkSync(join(fakes, "uname"), join(bin, "uname"));
    }
    const result = await install(newHome(), {}, bin);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("needs curl");
  });

  it("adds pogon to PATH for zsh, bash and fish once", async () => {
    const home = newHome((folder) => {
      writeFileSync(join(folder, ".zshrc"), "export EDITOR=vim\n");
      writeFileSync(join(folder, ".bashrc"), "");
      mkdirSync(join(folder, ".config/fish"), { recursive: true });
    });
    const dir = join(home, ".pogon/bin");
    const line = `export PATH="${dir}:$PATH"`;
    const first = await install(home, { SHELL: "/opt/homebrew/bin/fish" });
    const second = await install(home, { SHELL: "/opt/homebrew/bin/fish" });
    expect(first.code).toBe(0);
    expect(second.code).toBe(0);
    for (const rc of [".zshrc", ".bashrc"]) {
      const lines = readFileSync(join(home, rc), "utf8").split("\n");
      expect(lines.filter((entry) => entry === line)).toHaveLength(1);
    }
    expect(readFileSync(join(home, ".zshrc"), "utf8")).toContain(
      "export EDITOR=vim",
    );
    expect(
      readFileSync(join(home, ".config/fish/conf.d/pogon.fish"), "utf8"),
    ).toBe(`fish_add_path -g "${dir}"\n`);
    expect(existsSync(join(home, ".bash_profile"))).toBe(false);
    expect(second.stdout).toContain(
      "Added ~/.pogon/bin to your PATH in ~/.zshrc, ~/.bashrc, ~/.config/fish/conf.d/pogon.fish.",
    );
    expect(second.stdout).toContain(`fish_add_path -g ${dir}`);
  });

  it("creates the login shell's config when there is none", async () => {
    const home = newHome();
    const result = await install(home, { SHELL: "/bin/bash" });
    expect(result.code).toBe(0);
    expect(readFileSync(join(home, ".bashrc"), "utf8")).toContain(
      `export PATH="${join(home, ".pogon/bin")}:$PATH"`,
    );
    expect(existsSync(join(home, ".zshrc"))).toBe(false);
  });

  it("leaves shell configs alone when pogon is already on PATH", async () => {
    const home = newHome((folder) => writeFileSync(join(folder, ".zshrc"), ""));
    const result = await install(
      home,
      {},
      `${join(home, ".pogon/bin")}:${fakes}:/usr/bin:/bin`,
    );
    expect(result.code).toBe(0);
    expect(readFileSync(join(home, ".zshrc"), "utf8")).toBe("");
    expect(result.stdout).not.toContain("to your PATH");
  });
}

describe.each(shells)(
  "install.sh with %s",
  { timeout: spawnTimeout },
  installScript,
);
