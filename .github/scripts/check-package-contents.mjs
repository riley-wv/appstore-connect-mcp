#!/usr/bin/env node
// Fails if the tarball would ship anything but the build and its metadata, or would ship
// without the CLI the `bin` points at.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const problems = [];

// npm 11 and older print an array with one entry per package; npm 12 prints an object keyed
// by package name. The publish job runs npm@latest and CI runs Node's bundled npm, so take both.
const out = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json"], { encoding: "utf8" }));
const pack = Array.isArray(out) ? out[0] : (out[pkg.name] ?? Object.values(out)[0]);
if (!pack?.files) {
  console.error(`::error::unexpected \`npm pack --json\` output: ${JSON.stringify(out).slice(0, 200)}`);
  process.exit(1);
}
const files = pack.files.map((f) => f.path);
const allowed = /^(dist\/|README\.md$|LICENSE$|server\.json$|package\.json$)/;
for (const path of files) if (!allowed.test(path)) problems.push(`unexpected file in the package: ${path}`);

for (const [name, target] of Object.entries(pkg.bin ?? {})) {
  if (!files.includes(target.replace(/^\.\//, ""))) problems.push(`bin ${name} points at ${target}, which is not in the package`);
}
if (!files.includes("dist/api/catalogue.json")) problems.push("the API catalogue is not in the package; run npm run build");
if (!files.includes("server.json")) problems.push("server.json is not in the package");

if (problems.length) {
  for (const problem of problems) console.error(`::error::${problem}`);
  process.exit(1);
}
console.log(`ok: ${files.length} files, ${Object.keys(pkg.dependencies ?? {}).length} dependencies`);
