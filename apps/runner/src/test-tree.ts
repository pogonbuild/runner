import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export function makeTree(files: Readonly<Record<string, string>> = {}) {
  const root = mkdtempSync(join(tmpdir(), "pogon-tree-"));
  const write = (more: Readonly<Record<string, string>>) => {
    for (const [path, content] of Object.entries(more)) {
      const target = join(root, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
    }
  };
  write(files);
  return {
    root,
    path: (...parts: string[]) => join(root, ...parts),
    write,
    remove: () => rmSync(root, { recursive: true, force: true }),
  };
}
