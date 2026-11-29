const iconNames = ["favicon", "icon", "apple-icon", "apple-touch-icon"];
const extensions = ["svg", "png", "ico"];
const homes = new Set(["public", "app", "static", "assets", "src"]);
const skipped = new Set([
  "node_modules",
  "test",
  "tests",
  "__tests__",
  "fixtures",
  "__fixtures__",
  "example",
  "examples",
  "docs",
  "vendor",
  "dist",
  "build",
  "coverage",
  "e2e",
  ".storybook",
]);

export const iconLimit = 128 * 1024;

export function pickIconPath(paths: ReadonlyArray<string>) {
  let best: { path: string; score: number } | null = null;
  for (const path of paths) {
    const parts = path.split("/");
    const file = parts.at(-1)?.toLowerCase() ?? "";
    const dot = file.lastIndexOf(".");
    const name = file.slice(0, dot);
    const extension = file.slice(dot + 1);
    const nameRank = iconNames.indexOf(name);
    const extensionRank = extensions.indexOf(extension);
    if (dot < 1 || nameRank < 0 || extensionRank < 0) continue;
    const folders = parts.slice(0, -1).map((part) => part.toLowerCase());
    if (folders.some((folder) => skipped.has(folder))) continue;
    const home = folders.length === 0 || homes.has(folders.at(-1) ?? "");
    const score =
      folders.length * 10 + (home ? 0 : 6) + nameRank * 2 + extensionRank;
    if (!best || score < best.score) best = { path, score };
  }
  return best?.path ?? null;
}

function base64(bytes: Uint8Array) {
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(binary);
}

function startsWith(bytes: Uint8Array, signature: ReadonlyArray<number>) {
  return signature.every((byte, index) => bytes[index] === byte);
}

export function iconDataUrl(path: string, bytes: Uint8Array) {
  if (bytes.length === 0 || bytes.length > iconLimit) return null;
  const extension = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  if (extension === "png" && startsWith(bytes, [0x89, 0x50, 0x4e, 0x47])) {
    return `data:image/png;base64,${base64(bytes)}`;
  }
  if (extension === "ico" && startsWith(bytes, [0x00, 0x00, 0x01, 0x00])) {
    return `data:image/x-icon;base64,${base64(bytes)}`;
  }
  if (extension === "svg") {
    const head = new TextDecoder().decode(bytes.subarray(0, 2048));
    if (/<svg[\s>]/i.test(head)) {
      return `data:image/svg+xml;base64,${base64(bytes)}`;
    }
  }
  return null;
}
