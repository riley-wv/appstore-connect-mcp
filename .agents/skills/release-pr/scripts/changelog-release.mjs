#!/usr/bin/env node
// Moves the Unreleased entries of CHANGELOG.md under a heading for the version being released,
// leaves Unreleased empty above it, and updates the compare links at the bottom.
//
//   node changelog-release.mjs <version> [path/to/CHANGELOG.md]
//
// Exit 0: moved, or there was nothing to do because the version has its heading and Unreleased is empty.
// Exit 1: bad arguments, or the file isn't laid out as expected. Nothing is written.
// Exit 3: Unreleased is empty and the version has no heading: the release has no changelog entries.
// Exit 4: the version already has a heading and Unreleased has entries too. Move those by hand, into
//         the matching Added/Changed/Fixed section.
import { readFileSync, writeFileSync } from "node:fs";

const version = process.argv[2]?.replace(/^v/, "");
const path = process.argv[3] ?? "CHANGELOG.md";

function stop(code, message) {
  console.error(message);
  process.exit(code);
}

if (!version || !/^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version)) {
  stop(1, "Usage: changelog-release.mjs <X.Y.Z> [path/to/CHANGELOG.md]");
}

const lines = readFileSync(path, "utf8").split("\n");
const start = lines.indexOf("## [Unreleased]");
if (start === -1) stop(1, `No "## [Unreleased]" heading in ${path}`);

const isEnd = (line) => line.startsWith("## ") || /^\[[^\]]+\]: /.test(line);
let end = lines.findIndex((line, i) => i > start && isEnd(line));
if (end === -1) end = lines.length;

const hasEntries = lines.slice(start + 1, end).some((line) => line.trim() !== "" && !line.startsWith("### "));
const hasHeading = lines.some((line) => line === `## [${version}]` || line.startsWith(`## [${version}] `));

if (hasHeading && hasEntries) stop(4, `${path} already has a ${version} heading, and Unreleased has entries: move them by hand.`);
if (hasHeading) {
  console.log(`${path} already has its ${version} heading, and Unreleased is empty.`);
  process.exit(0);
}
if (!hasEntries) stop(3, `Unreleased is empty in ${path}: nothing to put under ${version}.`);

// [Unreleased]: <repo>/compare/v<previous>...HEAD
const linkAt = lines.findIndex((line) => /^\[Unreleased\]: \S+\/compare\/\S+\.\.\.HEAD$/.test(line));
if (linkAt === -1) stop(1, `No "[Unreleased]: …/compare/…...HEAD" link in ${path}`);
const [, compare, previous] = lines[linkAt].match(/^\[Unreleased\]: (\S+\/compare\/)(\S+)\.\.\.HEAD$/);

// The links come after the headings, so they are changed first and `start` stays right.
lines.splice(
  linkAt,
  1,
  `[Unreleased]: ${compare}v${version}...HEAD`,
  `[${version}]: ${compare}${previous}...v${version}`,
);
lines.splice(start + 1, 0, "", `## [${version}]`);

writeFileSync(path, lines.join("\n"));
console.log(`Moved the Unreleased entries of ${path} under ${version}.`);
