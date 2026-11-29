import { readFileSync, writeFileSync } from "node:fs";

const root = new URL("../packages/protocol/", import.meta.url);
const dropped = ["affiliate", "billing", "visitor"];

const index = new URL("src/index.ts", root);
const lines = readFileSync(index, "utf8").split("\n");
writeFileSync(
  index,
  lines
    .filter(
      (line) => !dropped.some((name) => line === `export * from "./${name}";`),
    )
    .join("\n"),
);

const manifest = new URL("package.json", root);
const pkg = JSON.parse(readFileSync(manifest, "utf8"));
for (const name of dropped) delete pkg.exports[`./${name}`];
writeFileSync(manifest, `${JSON.stringify(pkg, null, "\t")}\n`);
