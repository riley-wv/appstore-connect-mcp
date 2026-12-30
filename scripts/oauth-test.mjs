#!/usr/bin/env node
// Runs the built CLI with --http and OAuth on, against a fake identity provider on this
// computer, and checks which tokens it accepts, which clients /register creates, and that no
// credentials reach the logs.
// Nothing here contacts a real provider or Apple.
//
//   npm run build && npm test
import { spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import jwt from "jsonwebtoken";

const cli = resolve(process.env.APPSTORE_TEST_CLI || "dist/cli.js");
const failures = [];
let checks = 0;
const check = (ok, message) => {
  checks++;
  if (!ok) failures.push(message);
};

const newKey = () => generateKeyPairSync("rsa", { modulusLength: 2048 });
const key = newKey();
const otherKey = newKey();
const jwks = { keys: [{ ...key.publicKey.export({ format: "jwk" }), kid: "test", use: "sig", alg: "RS256" }] };

// The fake provider. Like a real one, its /userinfo vouches for any live token it issued,
// whichever API the token is for: here, everything but "unknown-token".
const requests = [];
// Must never appear in the server's output. Tokens are added as they are sent.
const secrets = new Set(["secret-from-env", "management-token", "secret-from-auth0", "user@private.example"]);
const addSecretToken = (token) => {
  secrets.add(token);
  if (token.length > 40) secrets.add(token.slice(0, 20)); // a preview is a leak too
};
const connections = [
  { id: "con_1", name: "Username-Password-Authentication", strategy: "auth0", enabled_clients: [] },
  { id: "con_2", name: "google-oauth2", strategy: "google-oauth2", enabled_clients: [] },
];
const issuerServer = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const route = `${req.method} ${req.url}`;
  requests.push({ route, authorization: req.headers.authorization, body: body && JSON.parse(body) });
  const reply = (status, value) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(value));
  };
  if (route === "GET /.well-known/jwks.json") return reply(200, jwks);
  if (route === "GET /userinfo") {
    if (req.headers.authorization === "Bearer unknown-token") return reply(401, { error: "invalid_token", token: "unknown-token" });
    return reply(200, { sub: "user-1", email: "user@private.example" });
  }
  if (route === "POST /oauth/token") return reply(200, { access_token: "management-token" });
  if (route === "POST /api/v2/clients") {
    const { callbacks, name, grant_types } = JSON.parse(body);
    return reply(201, { client_id: "new-client", app_type: "spa", name, callbacks, grant_types, client_secret: "secret-from-auth0" });
  }
  if (route === "GET /api/v2/connections") return reply(200, connections);
  if (route.startsWith("PATCH /api/v2/connections/")) return reply(200, {});
  reply(404, {});
});
await new Promise((done) => issuerServer.listen(0, "127.0.0.1", done));
const issuer = `http://127.0.0.1:${issuerServer.address().port}`;
const audience = "https://mcp.example";

const freePort = () =>
  new Promise((done, fail) => {
    const probe = createServer().once("error", fail);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });

// Starts the server, runs the test, and stops it. It runs outside the repository so that a
// developer's .env isn't loaded.
async function withServer(name, env, test) {
  const port = await freePort();
  const child = spawn(process.execPath, [cli, "--http"], {
    cwd: tmpdir(),
    env: {
      PATH: process.env.PATH,
      APPLE_KEY_ID: "TEST",
      APPLE_ISSUER_ID: "TEST",
      APPLE_PRIVATE_KEY: "TEST",
      APPLE_BUNDLE_ID: "TEST",
      HOST: "127.0.0.1",
      PORT: String(port),
      OAUTH_ENABLED: "true",
      STYTCH_PROJECT_DOMAIN: issuer,
      STYTCH_PROJECT_ID: audience,
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  const exited = new Promise((done) => child.once("exit", done));
  let timer;
  const started = await Promise.race([
    new Promise((done) => {
      const read = (data) => {
        output += data;
        if (/listening on/.test(output)) done(true);
      };
      child.stdout.on("data", read);
      child.stderr.on("data", read);
    }),
    exited.then(() => false),
    new Promise((done) => (timer = setTimeout(done, 15_000, false))),
  ]);
  clearTimeout(timer);
  try {
    if (started) {
      await test(`http://127.0.0.1:${port}`, () => output);
      await new Promise((done) => setTimeout(done, 100)); // let the last log lines arrive
      const leaked = [...secrets].filter((secret) => output.includes(secret));
      check(!leaked.length, `${name}: logged ${leaked.length} secret(s), such as ${JSON.stringify(leaked[0])}`);
    } else failures.push(`${name}: did not start:\n${output}`);
  } catch (error) {
    failures.push(`${name}: ${error.message}`);
  } finally {
    child.kill("SIGKILL");
    await exited;
  }
}

const post = (url, body, headers = {}) =>
  fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5_000),
  });

const initialize = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "oauth-test", version: "1" } },
};

// Calls the server with a token, and checks the status and whether /userinfo was asked.
async function expectToken(server, name, token, { status, userinfo }) {
  requests.length = 0;
  addSecretToken(token);
  let got;
  try {
    const response = await post(`${server}/mcp`, initialize, { Authorization: `Bearer ${token}` });
    got = response.status;
    await response.text();
  } catch (error) {
    got = error.name === "TimeoutError" ? "no answer" : error.message;
  }
  check(got === status, `${name}: got ${got}, expected ${status}`);
  const asked = requests.some(({ route }) => route === "GET /userinfo");
  check(asked === userinfo, `${name}: ${asked ? "asked" : "did not ask"} /userinfo`);
}

const sign = (claims = {}, { signingKey = key.privateKey, ...options } = {}) =>
  jwt.sign({ sub: "user-1", aud: audience, iss: issuer, ...claims }, signingKey, {
    algorithm: "RS256",
    keyid: "test",
    expiresIn: 300,
    ...options,
  });
const segment = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");

await withServer("tokens", {}, async (server) => {
  const accepted = { status: 200, userinfo: false };
  await expectToken(server, "JWT for this server", sign(), accepted);
  await expectToken(server, "JWT for this server among others", sign({ aud: ["https://other.example", audience] }), accepted);
  await expectToken(server, "issuer with a trailing slash, as Auth0 sends", sign({ iss: `${issuer}/` }), accepted);
  await expectToken(server, "JWT without typ", sign({}, { header: { typ: undefined } }), accepted);

  const refused = { status: 401, userinfo: false };
  const publicPem = key.publicKey.export({ type: "spki", format: "pem" });
  const signedByHmac = `${segment({ alg: "HS256", typ: "JWT", kid: "test" })}.${segment({ sub: "user-1", aud: audience, iss: issuer })}`;
  const { createHmac } = await import("node:crypto");
  for (const [name, token] of [
    ["another API's audience", sign({ aud: "https://other.example" })],
    ["an audience that only starts like ours", sign({ aud: `${audience}.evil.example` })],
    ["the audience that used to be built in", sign({ aud: "https://asconnect-mcp.vercel.app" })],
    ["no audience", sign({ aud: undefined })],
    ["another issuer", sign({ iss: "https://evil.example/" })],
    ["another API's audience, without typ", sign({ aud: "https://other.example" }, { header: { typ: undefined } })],
    ["expired", sign({}, { expiresIn: -60 })],
    ["another key", sign({}, { signingKey: otherKey.privateKey })],
    ["an unknown key ID", sign({}, { keyid: "missing" })],
    ["no subject", sign({ sub: undefined })],
    ["alg none", jwt.sign({ sub: "user-1", aud: audience, iss: issuer }, "", { algorithm: "none", keyid: "test" })],
    ["HMAC with the public key", `${signedByHmac}.${createHmac("sha256", publicPem).update(signedByHmac).digest("base64url")}`],
    ["three parts that don't decode", "not.a.jwt"],
  ]) {
    await expectToken(server, `JWT with ${name}`, token, refused);
  }

  await expectToken(server, "opaque token", "opaque-token", { status: 200, userinfo: true });
  // Auth0's opaque tokens can be encrypted JWTs, in five parts that only Auth0 can read.
  const encrypted = `${segment({ alg: "dir", enc: "A256GCM" })}..iv.ciphertext.tag`;
  await expectToken(server, "encrypted token", encrypted, { status: 200, userinfo: true });
  await expectToken(server, "opaque token the issuer refuses", "unknown-token", { status: 401, userinfo: true });

  // Accepted tokens are cached, but not past their own expiry.
  await expectToken(server, "opaque token again", "opaque-token", { status: 200, userinfo: false });
  const shortLived = sign({}, { expiresIn: 2 });
  await expectToken(server, "JWT about to expire", shortLived, accepted);
  await new Promise((done) => setTimeout(done, 2_100));
  await expectToken(server, "JWT that expired after it was accepted", shortLived, refused);
});

await withServer("logs", {}, async (server, output) => {
  const token = sign();
  addSecretToken(token);
  for (const secret of ["tool-argument", "header-secret", "referer-secret", "malformed-secret", "decoded-secret", "state-secret"]) secrets.add(secret);
  const call = { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "no_such_tool", arguments: { key: "tool-argument" } } };
  const headers = { Authorization: `Bearer ${token}`, "X-Api-Key": "header-secret", Referer: "https://app.example/?token=referer-secret" };
  await (await post(`${server}/mcp`, call, headers)).text();
  check(output().includes("tools/call no_such_tool"), "logs: doesn't name the tool that was called");
  await (await post(`${server}/mcp`, call, { ...headers, Authorization: "Bearer not-a-valid.jwt.token" })).text();
  // JSON.parse quotes what it can't parse, here the token's header and then a request body.
  await (await post(`${server}/mcp`, call, { Authorization: `Bearer ${Buffer.from("decoded-secret").toString("base64url")}.e30.e30` })).text();
  const malformed = await fetch(`${server}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: 'malformed-secret"',
  });
  check(malformed.status >= 400, `logs: malformed body got ${malformed.status}`);
  await fetch(`${server}/authorize?client_id=abc&state=state-secret`, { redirect: "manual" });
});

// The cache's size, checked on the class itself: the server doesn't report it.
{
  const { OAuth2Authenticator } = await import(new URL("auth/OAuth2Authenticator.js", pathToFileURL(cli)));
  const authenticator = new OAuth2Authenticator({ enabled: true, issuer, audience });
  const { log } = console;
  console.log = () => {};
  try {
    for (let i = 0; i < 1010; i++) await authenticator.authenticate(`Bearer opaque-${i}`);
    check(authenticator.getCacheStats().size === 1000, `cache: holds ${authenticator.getCacheStats().size} tokens, expected 1000`);
    requests.length = 0;
    await authenticator.authenticate("Bearer opaque-1009");
    check(requests.length === 0, "cache: forgot the newest token");
    await authenticator.authenticate("Bearer opaque-0");
    check(requests.length === 1, "cache: kept the oldest token");
  } finally {
    console.log = log;
  }
}

const registration = { client_name: "Test", redirect_uris: ["https://claude.ai/api/mcp/auth_callback"] };
const credentials = { AUTH0_MANAGEMENT_CLIENT_ID: "id-from-env", AUTH0_MANAGEMENT_CLIENT_SECRET: "secret-from-env" };

for (const env of [{}, { AUTH0_MANAGEMENT_CLIENT_ID: "id-from-env" }, { AUTH0_MANAGEMENT_CLIENT_SECRET: "secret-from-env" }]) {
  const name = `/register with ${Object.keys(env)[0] ?? "no credentials"}`;
  await withServer(name, env, async (server) => {
    for (const path of ["/register", "/oidc/register"]) {
      requests.length = 0;
      const response = await post(`${server}${path}`, registration);
      const body = await response.json();
      check(response.status === 503, `${name}, ${path}: got ${response.status}, expected 503`);
      check(/AUTH0_MANAGEMENT_CLIENT_ID.*AUTH0_MANAGEMENT_CLIENT_SECRET/.test(body.error_description), `${name}, ${path}: the error doesn't say what to set`);
      check(requests.length === 0, `${name}, ${path}: contacted the issuer`);
    }
  });
}

await withServer(
  "/register",
  credentials,
  async (server) => {
    requests.length = 0;
    const response = await post(`${server}/register`, registration);
    const body = await response.json();
    check(response.status === 200 && body.client_id === "new-client", `/register: got ${response.status} ${JSON.stringify(body)}`);
    const login = requests.find(({ route }) => route === "POST /oauth/token");
    // Compared without printing them: against an old build these would be a real credential.
    check(login?.body.client_id === "id-from-env", "/register: didn't use AUTH0_MANAGEMENT_CLIENT_ID");
    check(login?.body.client_secret === "secret-from-env", "/register: didn't use AUTH0_MANAGEMENT_CLIENT_SECRET");
    check(!("client_secret" in body), "/register: returned a client secret");
    const created = requests.find(({ route }) => route === "POST /api/v2/clients");
    check(JSON.stringify(created?.body.callbacks) === JSON.stringify(registration.redirect_uris), "/register: changed the callbacks");
    check(JSON.stringify(created?.body.web_origins) === '["https://claude.ai"]', "/register: wrong web origins");
  },
);

// Registers a client, and checks the status and whether Auth0 was asked to create it.
async function expectRegistration(server, name, redirect_uris, status, { path = "/register", headers } = {}) {
  requests.length = 0;
  const response = await post(`${server}${path}`, { client_name: "Test", redirect_uris }, headers);
  const body = await response.json();
  check(response.status === status, `${name}: got ${response.status}, expected ${status}`);
  check(requests.length > 0 === (status === 200), `${name}: ${requests.length ? "contacted" : "didn't contact"} the issuer`);
  if (status === 400) check(body.error === "invalid_redirect_uri" && /OAUTH_REDIRECT_ORIGINS/.test(body.error_description), `${name}: unclear error`);
}

await withServer("default redirect origins", credentials, async (server) => {
  await expectRegistration(server, "no redirect_uris", undefined, 200);
  for (const [name, uris] of [
    ["another site", ["https://evil.example/callback"]],
    ["Claude's and another site", [...registration.redirect_uris, "https://evil.example/callback"]],
    ["a name that starts like Claude's", ["https://claude.ai.evil.example/"]],
    ["a subdomain", ["https://evil.claude.ai/"]],
    ["a wildcard", ["https://*.claude.ai/"]],
    ["plain HTTP", ["http://claude.ai/"]],
    ["another port", ["https://claude.ai:8443/"]],
    ["Claude's name as a username", ["https://claude.ai@evil.example/"]],
    ["a username", ["https://evil.example@claude.ai/"]],
    ["a backslash", ["https://claude.ai\\@evil.example/"]],
    ["a blob URL", ["blob:https://claude.ai/x"]],
    ["a script URL", ["javascript:alert(1)"]],
    ["localhost", ["http://localhost:3118/callback"]],
    ["an empty list", []],
    ["a string", "https://claude.ai/"],
    ["a list of objects", [{}]],
    ["too many", Array(11).fill("https://claude.ai/")],
  ]) {
    await expectRegistration(server, name, uris, 400);
  }
  await expectRegistration(server, "another site through /oidc/register", ["https://evil.example/"], 400, { path: "/oidc/register" });
});

await withServer("configured redirect origins", { ...credentials, OAUTH_REDIRECT_ORIGINS: "https://client.example/, http://localhost" }, async (server) => {
  await expectRegistration(server, "a configured site", ["https://client.example/callback"], 200);
  await expectRegistration(server, "localhost on any port", ["http://localhost:3118/callback"], 200);
  await expectRegistration(server, "HTTPS on localhost", ["https://localhost:3118/callback"], 400);
  await expectRegistration(server, "Claude when it isn't listed", registration.redirect_uris, 400);
  await expectRegistration(server, "the default callback when it isn't listed", undefined, 400);
});

await withServer("registration limits", credentials, async (server) => {
  const from = (address) => ({ headers: { "X-Forwarded-For": address } });
  // Refused registrations don't count.
  for (let i = 0; i < 12; i++) await expectRegistration(server, "refused", ["https://evil.example/"], 400, from("192.0.2.1"));
  for (let i = 0; i < 10; i++) {
    const path = i % 2 ? "/register" : "/oidc/register";
    await expectRegistration(server, `registration ${i + 1}`, registration.redirect_uris, 200, { path, ...from("192.0.2.1") });
  }
  await expectRegistration(server, "11th from one address", registration.redirect_uris, 429, from("192.0.2.1"));
  for (let i = 0; i < 20; i++) await expectRegistration(server, `address ${i}`, registration.redirect_uris, 200, from(`198.51.100.${i}`));
  await expectRegistration(server, "31st from a new address", registration.redirect_uris, 429, from("203.0.113.1"));
});

for (const origin of ["*", "claude.ai", "https://claude.ai/callback", "http://client.example", "https://*.claude.ai"]) {
  const child = spawn(process.execPath, [cli, "--http"], {
    cwd: tmpdir(),
    env: {
      PATH: process.env.PATH,
      APPLE_KEY_ID: "TEST",
      APPLE_ISSUER_ID: "TEST",
      APPLE_PRIVATE_KEY: "TEST",
      APPLE_BUNDLE_ID: "TEST",
      HOST: "127.0.0.1",
      PORT: "0",
      OAUTH_ENABLED: "true",
      STYTCH_PROJECT_DOMAIN: issuer,
      OAUTH_REDIRECT_ORIGINS: origin,
    },
    timeout: 5_000,
  });
  let output = "";
  child.stdout.on("data", (data) => (output += data));
  child.stderr.on("data", (data) => (output += data));
  const code = await new Promise((done) => child.once("close", done));
  check(code === 1 && output.includes("OAUTH_REDIRECT_ORIGINS"), `OAUTH_REDIRECT_ORIGINS=${origin}: exited with ${code}`);
}

issuerServer.close();
issuerServer.closeAllConnections();

if (failures.length) {
  for (const failure of failures) console.error(`::error::${failure}`);
  process.exit(1);
}
console.log(`ok: ${checks} OAuth checks`);
