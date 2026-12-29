#!/usr/bin/env node
// Writes one version into every file that declares it:
//   package.json (version), package-lock.json (its root package's version),
//   server.json (version and packages[].version), src/version.ts (VERSION)
//
//   node set-release-version.mjs v1.2.3
import { readFileSync, writeFileSync } from "node:fs";

const input = process.argv[2];
const version = input?.replace(/^v/, "");

if (!version || !/^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version)) {
  console.error("Usage: set-release-version.mjs vX.Y.Z");
  process.exit(1);
}

// Only top-level and package versions: a regex over the text would also rewrite the
// versions of package-lock-style nested objects, and keeps the files' formatting as is.
function updateJsonVersions(path, keys) {
  const source = readFileSync(path, "utf8");
  JSON.parse(source);

  const versionField = /^(\s*"version"\s*:\s*")[^"]+(")/gm;
  const matches = [...source.matchAll(versionField)];
  if (matches.length !== keys) {
    console.error(`Expected ${keys} version field(s) in ${path}, found ${matches.length}`);
    process.exit(1);
  }

  const updated = source.replace(versionField, (_match, prefix, suffix) => `${prefix}${version}${suffix}`);
  JSON.parse(updated);
  if (updated !== source) writeFileSync(path, updated);
}

updateJsonVersions("package.json", 1);
updateJsonVersions("server.json", 2);

// The lockfile repeats the root package's version, and every dependency has a "version" too,
// so it is rewritten as JSON rather than by pattern. npm writes it with two-space indents.
const lockPath = "package-lock.json";
const lock = JSON.parse(readFileSync(lockPath, "utf8"));
lock.version = version;
if (lock.packages?.[""]) lock.packages[""].version = version;
const lockText = `${JSON.stringify(lock, null, 2)}\n`;
if (lockText !== readFileSync(lockPath, "utf8")) writeFileSync(lockPath, lockText);

const versionPath = "src/version.ts";
const source = readFileSync(versionPath, "utf8");
const declaration = /export const VERSION = "[^"]+"/;
if (!declaration.test(source)) {
  console.error(`Could not find export const VERSION in ${versionPath}`);
  process.exit(1);
}
const updated = source.replace(declaration, `export const VERSION = "${version}"`);
if (updated !== source) writeFileSync(versionPath, updated);

console.log(`Release metadata set to ${version}`);
