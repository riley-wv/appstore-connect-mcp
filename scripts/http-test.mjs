#!/usr/bin/env node
// Runs the built CLI with --http and checks who it answers: with neither OAuth nor a token,
// only this computer; with a token, only callers that send it; with OAuth, only callers that
// authenticate. No Apple credentials or network access are needed: no tool is called.
//
//   npm run build && npm test
import { spawn } from "node:child_process";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

const cli = resolve(process.env.APPSTORE_TEST_CLI || "dist/cli.js");
const failures = [];
let checks = 0;
const check = (ok, message) => {
  checks++;
  if (!ok) failures.push(message);
};

const freePort = () =>
  new Promise((done, fail) => {
    const probe = createServer().once("error", fail);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });

// Resolves once the server is listening or has exited. It runs outside the repository so that
// a developer's .env isn't loaded.
async function start(env) {
  const port = await freePort();
  const child = spawn(process.execPath, [cli, "--http"], {
    cwd: tmpdir(),
    env: {
      PATH: process.env.PATH,
      APPLE_KEY_ID: "TEST",
      APPLE_ISSUER_ID: "TEST",
      APPLE_PRIVATE_KEY: "TEST",
      APPLE_BUNDLE_ID: "TEST",
      PORT: String(port),
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  const exited = new Promise((done) => child.once("exit", done));
  const listening = new Promise((done) => {
    const read = (data) => {
      output += data;
      if (/listening on/.test(output)) done();
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
  });
  let timer;
  const timeout = new Promise((done) => (timer = setTimeout(done, 15_000)));
  await Promise.race([listening, exited, timeout]);
  clearTimeout(timer);
  return {
    port,
    address: /listening on (\S+):\d+/.exec(output)?.[1],
    exitCode: child.exitCode,
    output: () => output,
    stop: async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await exited;
    },
  };
}

const initialize = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "http-test", version: "1" } },
});

// node:http rather than fetch, which doesn't allow setting Host.
const call = (port, headers = {}, { method = "POST", path = "/mcp" } = {}) =>
  new Promise((done, fail) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        path,
        method,
        timeout: 10_000,
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          Host: `localhost:${port}`,
          ...headers,
        },
      },
      (res) => {
        let body = "";
        res.on("data", (d) => (body += d));
        res.on("end", () => done({ status: res.statusCode, headers: res.headers, body }));
      },
    );
    req.on("timeout", () => req.destroy(new Error("timed out")));
    req.on("error", fail);
    req.end(method === "POST" ? initialize : undefined);
  });

async function withServer(name, env, test) {
  const server = await start(env);
  try {
    if (!server.address) failures.push(`${name}: did not start:\n${server.output()}`);
    else await test(server);
  } catch (error) {
    failures.push(`${name}: ${error.message}`);
  } finally {
    await server.stop();
  }
}

async function expectStatus(name, expected, port, headers, options) {
  const response = await call(port, headers, options);
  check(response.status === expected, `${name}: got ${response.status}, expected ${expected}`);
  return response;
}

await withServer("no caller check", { CORS_ORIGIN: "*" }, async ({ port, address }) => {
  check(address === "127.0.0.1", `no caller check: listens on ${address}, expected 127.0.0.1`);
  const local = await expectStatus("local client", 200, port);
  check(local.body.includes("serverInfo"), "local client: no initialize result");
  await expectStatus("Host 127.0.0.1", 200, port, { Host: `127.0.0.1:${port}` });
  await expectStatus("Host [::1]", 200, port, { Host: `[::1]:${port}` });

  const page = await expectStatus("page on this computer", 200, port, { Origin: "http://localhost:6274" });
  check(page.headers["access-control-allow-origin"] === "http://localhost:6274", "page on this computer: origin not allowed by CORS");

  for (const path of ["/", "/mcp"]) {
    await expectStatus(`foreign Host on ${path}`, 403, port, { Host: `evil.example:${port}` }, { path });
    for (const origin of ["https://evil.example", "http://localhost.evil.example", "http://127.0.0.1.evil.example", "null"]) {
      const refused = await expectStatus(`Origin ${origin} on ${path}`, 403, port, { Origin: origin }, { path });
      check(!refused.headers["access-control-allow-origin"], `Origin ${origin} on ${path}: allowed by CORS`);
    }
  }
  const preflight = await expectStatus(
    "foreign preflight",
    403,
    port,
    { Origin: "https://evil.example", "Access-Control-Request-Method": "POST" },
    { method: "OPTIONS" },
  );
  check(!preflight.headers["access-control-allow-origin"], "foreign preflight: allowed by CORS");
});

await withServer("configured origin", { CORS_ORIGIN: "https://app.example" }, async ({ port }) => {
  await expectStatus("configured origin", 200, port, { Origin: "https://app.example" });
  await expectStatus("another origin", 403, port, { Origin: "https://evil.example" });
});

for (const env of [{ HOST: "0.0.0.0" }, { HOST: "::" }, { HOST: "0.0.0.0", MCP_AUTH_TOKEN: " " }]) {
  const name = `no caller check with ${JSON.stringify(env)}`;
  const server = await start(env);
  check(!server.address && server.exitCode === 1, `${name}: expected exit 1, got ${server.exitCode ?? "a running server"}`);
  check(server.output().includes("MCP_AUTH_TOKEN"), `${name}: the error doesn't say how to fix it`);
  await server.stop();
}

await withServer("token", { MCP_AUTH_TOKEN: "s3cret" }, async ({ port, address }) => {
  check(address === "127.0.0.1", `token: listens on ${address}, expected 127.0.0.1`);
  for (const path of ["/", "/mcp"]) {
    for (const method of ["POST", "GET", "DELETE"]) {
      await expectStatus(`no token, ${method} ${path}`, 401, port, {}, { path, method });
    }
  }
  await expectStatus("wrong token", 401, port, { Authorization: "Bearer wrong" });
  await expectStatus("right token", 200, port, { Authorization: "Bearer s3cret" });
  await expectStatus("right token through a proxy", 200, port, { Authorization: "Bearer s3cret", Host: "mcp.example" });
});

await withServer("token on every interface", { HOST: "0.0.0.0", MCP_AUTH_TOKEN: "s3cret" }, async ({ port, address }) => {
  check(address === "0.0.0.0", `token on every interface: listens on ${address}`);
  await expectStatus("no token on every interface", 401, port);
});

// OAuth keeps its defaults, and the shared token is no way around it.
await withServer("OAuth", { OAUTH_ENABLED: "true", MCP_AUTH_TOKEN: "s3cret" }, async ({ port, address }) => {
  check(address === "0.0.0.0", `OAuth: listens on ${address}, expected 0.0.0.0`);
  const refused = await expectStatus("OAuth, no token", 401, port, { Host: "mcp.example" });
  check(refused.headers["www-authenticate"]?.includes("as_uri="), "OAuth, no token: no discovery header");
  await expectStatus("OAuth metadata", 200, port, { Host: "mcp.example" }, { method: "GET", path: "/.well-known/oauth-protected-resource" });
});

if (failures.length) {
  for (const failure of failures) console.error(`::error::${failure}`);
  process.exit(1);
}
console.log(`ok: ${checks} checks over HTTP`);
