#!/usr/bin/env node
// Runs the built CLI with --http and OAuth on, against a fake identity provider on this
// computer, and checks which tokens it accepts and how /register gets its credentials.
// Nothing here contacts a real provider or Apple.
//
//   npm run build && npm test
import { spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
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
    if (req.headers.authorization === "Bearer unknown-token") return reply(401, { error: "invalid_token" });
    return reply(200, { sub: "user-1" });
  }
  if (route === "POST /oauth/token") return reply(200, { access_token: "management-token" });
  if (route === "POST /api/v2/clients") {
    const { callbacks, name, grant_types } = JSON.parse(body);
    return reply(201, { client_id: "new-client", app_type: "spa", name, callbacks, grant_types });
  }
  if (route === "GET /api/v2/clients/new-client") return reply(200, { client_id: "new-client" });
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
    if (started) await test(`http://127.0.0.1:${port}`, () => output);
    else failures.push(`${name}: did not start:\n${output}`);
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
});

const registration = { client_name: "Test", redirect_uris: ["https://client.example/callback"] };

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
  { AUTH0_MANAGEMENT_CLIENT_ID: "id-from-env", AUTH0_MANAGEMENT_CLIENT_SECRET: "secret-from-env" },
  async (server, output) => {
    requests.length = 0;
    const response = await post(`${server}/register`, registration);
    const body = await response.json();
    check(response.status === 200 && body.client_id === "new-client", `/register: got ${response.status} ${JSON.stringify(body)}`);
    const login = requests.find(({ route }) => route === "POST /oauth/token");
    // Compared without printing them: against an old build these would be a real credential.
    check(login?.body.client_id === "id-from-env", "/register: didn't use AUTH0_MANAGEMENT_CLIENT_ID");
    check(login?.body.client_secret === "secret-from-env", "/register: didn't use AUTH0_MANAGEMENT_CLIENT_SECRET");
    check(!output().includes("secret-from-env"), "/register: logged the secret");
  },
);

issuerServer.close();
issuerServer.closeAllConnections();

if (failures.length) {
  for (const failure of failures) console.error(`::error::${failure}`);
  process.exit(1);
}
console.log(`ok: ${checks} OAuth checks`);
