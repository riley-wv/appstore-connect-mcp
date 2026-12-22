#!/usr/bin/env node
// Runs the built CLI the way an MCP client does: over stdio, with initialize and tools/list.
// Checks that stdout carries nothing but JSON-RPC (any log line there breaks clients), that
// the server reports the package's version, and that it lists its tools. No Apple
// credentials are needed: listing tools makes no API call.
//
//   npm run build && npm test
//   APPSTORE_TEST_CLI=path/to/cli.js npm test
import { spawn, execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const cli = process.env.APPSTORE_TEST_CLI || "dist/cli.js";
const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const failures = [];
const check = (ok, message) => {
  if (!ok) failures.push(message);
};

// --version
const reported = execFileSync(process.execPath, [cli, "--version"], { encoding: "utf8" }).trim();
check(reported === `appstore-connect-mcp ${version}`, `--version printed "${reported}", expected "appstore-connect-mcp ${version}"`);

// Missing credentials: exit 1 with a message, not a crash or a hang.
try {
  execFileSync(process.execPath, [cli], { env: { PATH: process.env.PATH }, stdio: "pipe", timeout: 10_000 });
  failures.push("started without APPLE_* credentials; expected exit 1");
} catch (error) {
  check(error.status === 1, `without credentials it exited ${error.status ?? error.signal}, expected 1`);
}

// stdio handshake
const child = spawn(process.execPath, [cli], {
  env: { PATH: process.env.PATH, APPLE_KEY_ID: "TEST", APPLE_ISSUER_ID: "TEST", APPLE_PRIVATE_KEY: "TEST" },
  stdio: ["pipe", "pipe", "pipe"],
});
let stdout = "";
let stderr = "";
child.stdout.on("data", (d) => (stdout += d));
child.stderr.on("data", (d) => (stderr += d));

const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
send({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke-test", version: "1" } },
});
send({ jsonrpc: "2.0", method: "notifications/initialized" });
send({ jsonrpc: "2.0", id: 2, method: "tools/list" });

const responses = await new Promise((resolve) => {
  const timer = setTimeout(() => finish(), 15_000);
  const parsed = () =>
    stdout
      .split("\n")
      .filter((line) => line.trim())
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return { notJson: line };
        }
      });
  function finish() {
    clearTimeout(timer);
    child.kill();
    resolve(parsed());
  }
  child.stdout.on("data", () => {
    if (parsed().some((m) => m.id === 2)) finish();
  });
  child.on("exit", finish);
});

for (const line of responses.filter((m) => m.notJson)) failures.push(`non-JSON line on stdout: ${line.notJson}`);
const init = responses.find((m) => m.id === 1);
const tools = responses.find((m) => m.id === 2);
check(init?.result?.serverInfo?.version === version, `initialize reported version ${init?.result?.serverInfo?.version}, expected ${version}`);
check((tools?.result?.tools?.length ?? 0) > 0, "tools/list returned no tools");

if (failures.length) {
  for (const failure of failures) console.error(`::error::${failure}`);
  if (stderr) console.error(`--- server stderr ---\n${stderr}`);
  process.exit(1);
}
console.log(`ok: ${reported}, ${tools.result.tools.length} tools over stdio`);
