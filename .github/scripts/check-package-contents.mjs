#!/usr/bin/env node
// Fails if the tarball would ship anything but the build and its metadata, or would ship
// without the CLI the `bin` points at.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const problems = [];

const [pack] = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json"], { encoding: "utf8" }));
const files = pack.files.map((f) => f.path);
const allowed = /^(dist\/|README\.md$|LICENSE$|server\.json$|package\.json$)/;
for (const path of files) if (!allowed.test(path)) problems.push(`unexpected file in the package: ${path}`);

for (const [name, target] of Object.entries(pkg.bin ?? {})) {
  if (!files.includes(target.replace(/^\.\//, ""))) problems.push(`bin ${name} points at ${target}, which is not in the package`);
}
if (!files.includes("server.json")) problems.push("server.json is not in the package");

if (problems.length) {
  for (const problem of problems) console.error(`::error::${problem}`);
  process.exit(1);
}
console.log(`ok: ${files.length} files, ${Object.keys(pkg.dependencies ?? {}).length} dependencies`);
