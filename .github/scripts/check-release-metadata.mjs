#!/usr/bin/env node
// Keeps package.json, server.json and src/version.ts from drifting apart.
//
// The MCP registry verifies ownership by matching server.json's `name` against
// `mcpName` in the npm package, and rejects a package version it cannot find on
// npm. Both failures happen at publish time, after the npm release has already
// gone out and the tag is immutable. Checking on every PR instead.
//
// With an argument, also asserts every version equals that tag (e.g. "v1.2.3").
import { readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const server = JSON.parse(readFileSync("server.json", "utf8"));
const errors = [];

if (!pkg.mcpName) errors.push("package.json is missing `mcpName`.");
else if (pkg.mcpName !== server.name) {
  errors.push(`package.json mcpName (${pkg.mcpName}) != server.json name (${server.name}).`);
}

const repositoryUrl = typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url;
const githubOwner = repositoryUrl?.match(/github\.com[/:]([^/]+)\//)?.[1];
if (githubOwner && pkg.mcpName && !pkg.mcpName.startsWith(`io.github.${githubOwner}/`)) {
  errors.push(
    `package.json mcpName (${pkg.mcpName}) must preserve the GitHub owner casing: io.github.${githubOwner}/*.`,
  );
}

if (pkg.version !== server.version) {
  errors.push(`package.json version (${pkg.version}) != server.json version (${server.version}).`);
}

const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
for (const [where, value] of [["version", lock.version], ['packages[""].version', lock.packages?.[""]?.version]]) {
  if (value !== pkg.version) errors.push(`package-lock.json ${where} (${value}) != package.json version (${pkg.version}).`);
}

// The registry limits the description to 100 characters and rejects the publish otherwise.
if ((server.description ?? "").length > 100) {
  errors.push(`server.json description is ${server.description.length} characters; the registry allows 100.`);
}

const npmPackages = (server.packages ?? []).filter((p) => p.registryType === "npm");
if (npmPackages.length === 0) errors.push("server.json declares no npm package.");
for (const p of npmPackages) {
  if (p.identifier !== pkg.name) {
    errors.push(`server.json npm identifier (${p.identifier}) != package.json name (${pkg.name}).`);
  }
  if (p.version !== pkg.version) {
    errors.push(`server.json package version (${p.version}) != package.json version (${pkg.version}).`);
  }
}

// `appstore-connect-mcp --version` and the server's reported version come from a literal in
// src/version.ts; nothing makes it follow package.json, so a release could otherwise ship
// reporting the previous version.
const declared = readFileSync("src/version.ts", "utf8").match(/export const VERSION = "([^"]+)"/)?.[1];
if (!declared) errors.push("could not find `export const VERSION` in src/version.ts.");
else if (declared !== pkg.version) {
  errors.push(`src/version.ts VERSION (${declared}) != package.json version (${pkg.version}).`);
}

const tag = process.argv[2];
if (tag) {
  const expected = tag.replace(/^v/, "");
  if (pkg.version !== expected) {
    errors.push(`tag ${tag} does not match package.json version ${pkg.version}.`);
  }
}

if (errors.length > 0) {
  console.error("Release metadata is inconsistent:");
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}

console.log(`Release metadata OK: ${pkg.name}@${pkg.version} as ${server.name}`);
