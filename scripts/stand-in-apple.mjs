// A stand-in for Apple's API, for tests that call the built server's tools. Every request it gets
// is checked against Apple's specification. No Apple credentials or network access are needed.
import { generateKeyPairSync } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const failures = [];
let checks = 0;
export const check = (ok, message) => {
  checks++;
  if (!ok) failures.push(message);
};
export const same = (actual, expected, message) =>
  check(
    JSON.stringify(actual) === JSON.stringify(expected),
    `${message}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`
  );

const { privateKey } = generateKeyPairSync("ec", {
  namedCurve: "P-256",
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
Object.assign(process.env, {
  APPLE_KEY_ID: "TEST",
  APPLE_ISSUER_ID: "TEST",
  APPLE_PRIVATE_KEY: privateKey,
  APPLE_VENDOR_NUMBER: "",
});

const print = console.log;
console.log = console.error = () => {};

const load = (file) => import(pathToFileURL(resolve("dist", file)));
const { createMcpServer } = await load("index.js");
export const { API_VERSION, operations, requestProblems } = await load("api/catalogue.js");

const API = "https://api.appstoreconnect.apple.com";
const patterns = operations.map((operation) => ({
  operation,
  pattern: new RegExp(`^${operation.path.replaceAll("{id}", "[^/]+")}$`),
}));

function checkDocumented(method, url, body) {
  const matches = patterns.filter(({ operation, pattern }) => operation.method === method && pattern.test(url.pathname));
  check(matches.length > 0, `Apple doesn't document ${method} ${url.pathname}`);
  if (matches.length === 0) return;
  const problems = requestProblems(matches[0].operation, url.searchParams, body);
  check(problems.length === 0, `${method} ${url.pathname} doesn't match Apple's specification: ${problems.join("; ")}`);
}

// `routes` maps "METHOD /path" (or "METHOD /path?query") to an answer, and every request is recorded.
let routes = {};
export let requests = [];
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(input);
  const method = init.method ?? "GET";
  const key = `${method} ${url.origin === API ? "" : url.origin}${url.pathname}`;
  const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
  requests.push({ key, query: url.searchParams, headers: init.headers ?? {}, body });
  if (url.origin === API) checkDocumented(method, url, body);
  const { status = 200, json, bytes } = routes[`${key}${decodeURIComponent(url.search)}`] ?? routes[key] ?? {
    status: 404,
    json: { errors: [{ status: "404", code: "NOT_FOUND", title: "Not found", detail: `No ${key}` }] },
  };
  return new Response(bytes ?? (json === undefined ? null : JSON.stringify(json)), { status });
};

export async function connect(options) {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1" });
  await Promise.all([createMcpServer(options).connect(serverSide), client.connect(clientSide)]);
  return client;
}
const local = await connect({ localFiles: true });

export async function call(name, args, answers = {}, from = local) {
  routes = answers;
  requests = [];
  const result = await from.callTool({ name, arguments: args });
  return { text: result.content[0].text, failed: result.isError === true };
}
export const sent = () => requests.map((r) => r.key);
export const writes = () => requests.filter((r) => !r.key.startsWith("GET"));

export function finish(subject) {
  for (const failure of failures) print(`::error::${failure}`);
  if (failures.length === 0) print(`ok: ${checks} checks of ${subject}`);
  process.exit(failures.length ? 1 : 0);
}
