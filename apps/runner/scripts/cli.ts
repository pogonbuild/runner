import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  type CliPlatform,
  cliChecksumLine,
  cliPlatforms,
} from "@pogon/protocol";
import { $ } from "bun";
import pkg from "../package.json";

const root = join(import.meta.dir, "..");
const release = join(root, "../desktop/release");
const out = join(root, "dist/cli");
const folder = join(out, pkg.version);
const signed = process.argv.includes("--signed");

const appFolders: Partial<Record<CliPlatform, string>> = {
  "darwin-arm64": "mac-arm64",
  "darwin-x64": "mac",
};

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function bundled(platform: CliPlatform) {
  const name = appFolders[platform];
  if (!name) return undefined;
  const contents = join(release, name, "Pogon.app", "Contents");
  const plist = join(contents, "Info.plist");
  if (!existsSync(plist)) return undefined;
  const version =
    /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(
      readFileSync(plist, "utf8"),
    )?.[1];
  const binary = join(contents, "Resources", "bin", "pogon");
  return version === pkg.version && existsSync(binary) ? binary : undefined;
}

async function signature(file: string) {
  const details = await $`codesign -dvv ${file}`.nothrow().quiet();
  const text = details.stderr.toString();
  const notarized =
    await $`codesign --verify --strict --test-requirement==notarized ${file}`
      .nothrow()
      .quiet();
  return {
    developerId: /^Authority=Developer ID Application: /m.test(text),
    hardened: /flags=0x[0-9a-f]+\([^)]*runtime/.test(text),
    notarized: notarized.exitCode === 0,
  };
}

if (signed && process.platform !== "darwin") {
  fail(
    "Checking the macOS signatures needs codesign, so run --signed on a Mac.",
  );
}

rmSync(folder, { recursive: true, force: true });
mkdirSync(folder, { recursive: true });

for (const platform of cliPlatforms) {
  const file = join(folder, `pogon-${platform}`);
  const mac = platform.startsWith("darwin");
  const app = bundled(platform);
  if (app) {
    copyFileSync(app, file);
  } else if (signed && mac) {
    fail(
      `No signed Pogon ${pkg.version} app for ${platform} in apps/desktop/release. Run pnpm --filter @pogon/desktop dist:mac first.`,
    );
  } else {
    const banner = readFileSync(join(root, "notice.js"), "utf8");
    await $`bun build src/main.ts --compile --minify --banner=${banner} --target=bun-${platform} --outfile ${file}`
      .cwd(root)
      .quiet();
  }
  chmodSync(file, 0o755);
  let note = app ? "from Pogon.app" : "compiled";
  if (mac && process.platform === "darwin") {
    const status = await signature(file);
    if (
      signed &&
      !(status.developerId && status.hardened && status.notarized)
    ) {
      fail(
        `pogon-${platform} isn't signed with a Developer ID, hardened and notarized.`,
      );
    }
    note +=
      status.developerId && status.notarized
        ? ", signed and notarized"
        : ", not signed with a Developer ID";
  }
  const sha256 = createHash("sha256").update(readFileSync(file)).digest("hex");
  writeFileSync(`${file}.sha256`, cliChecksumLine(sha256, platform));
  console.log(`pogon-${platform}  ${note}`);
}

writeFileSync(join(out, "latest"), `${pkg.version}\n`);
console.log(`pogon ${pkg.version} is in ${folder}`);
