#!/usr/bin/env node
// Calls the built server's App Review tools against a stand-in for Apple's API, and checks the
// requests they send. No Apple credentials or network access are needed.
//
//   npm run build && npm test
import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const failures = [];
let checks = 0;
const check = (ok, message) => {
  checks++;
  if (!ok) failures.push(message);
};
const same = (actual, expected, message) =>
  check(
    JSON.stringify(actual) === JSON.stringify(expected),
    `${message}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`
  );

const { privateKey } = generateKeyPairSync("ec", {
  namedCurve: "P-256",
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
Object.assign(process.env, { APPLE_KEY_ID: "TEST", APPLE_ISSUER_ID: "TEST", APPLE_PRIVATE_KEY: privateKey });

const print = console.log;
console.log = console.error = () => {};

// Apple's side: `routes` maps "METHOD /path" to an answer, and every request is recorded.
const API = "https://api.appstoreconnect.apple.com";
const experimentClash = {
  status: 400,
  json: {
    errors: [
      {
        status: "400",
        code: "PARAMETER_ERROR.INVALID",
        detail: "You cannot include appStoreVersionExperiment and appStoreVersionExperimentV2 at the same time",
      },
    ],
  },
};
let routes = {};
let requests = [];
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(input);
  const method = init.method ?? "GET";
  const key = `${method} ${url.origin === API ? "" : url.origin}${url.pathname}`;
  const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
  requests.push({ key, query: url.searchParams, headers: init.headers ?? {}, body });
  const include = url.searchParams.get("include")?.split(",") ?? [];
  // Apple refuses these two together, whatever the submission holds.
  const clash = ["appStoreVersionExperiment", "appStoreVersionExperimentV2"].every((name) => include.includes(name));
  const { status = 200, json } = clash ? experimentClash : routes[key] ?? {
    status: 404,
    json: { errors: [{ status: "404", code: "NOT_FOUND", title: "Not found", detail: `No ${key}` }] },
  };
  return new Response(json === undefined ? null : JSON.stringify(json), { status });
};

const { createMcpServer } = await import(pathToFileURL(resolve("dist/index.js")));
async function connect(options) {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "review-test", version: "1" });
  await Promise.all([createMcpServer(options).connect(serverSide), client.connect(clientSide)]);
  return client;
}
const client = await connect({ localFiles: true });

async function call(name, args, answers = {}, from = client) {
  routes = answers;
  requests = [];
  const result = await from.callTool({ name, arguments: args });
  return { text: result.content[0].text, failed: result.isError === true };
}
const sent = () => requests.map((r) => r.key);
const writes = () => requests.filter((r) => !r.key.startsWith("GET"));

const submission = (id, state) => ({ type: "reviewSubmissions", id, attributes: { state, platform: "IOS" } });
const versionItem = (id, state, versionId) => ({
  type: "reviewSubmissionItems",
  id,
  attributes: { state },
  relationships: {
    appEvent: { links: {} },
    appStoreVersion: { data: { type: "appStoreVersions", id: versionId } },
  },
});
const version = (id, state) => ({
  type: "appStoreVersions",
  id,
  attributes: { versionString: "1.2.0", platform: "IOS", appVersionState: state },
  relationships: { app: { data: { type: "apps", id: "app1" } } },
});
const conflict = {
  status: 409,
  json: {
    errors: [
      {
        code: "STATE_ERROR",
        detail: "Item is not ready",
        meta: { associatedErrors: { "/v1/appStoreVersions/v1": [{ code: "REQUIRED", detail: "Screenshot missing" }] } },
      },
    ],
  },
};

// Empty answers
{
  const added = await call(
    "add_tester_to_beta_group",
    { groupId: "g1", email: "tester@example.com" },
    {
      "POST /v1/betaTesters": { status: 201, json: { data: { id: "t1" } } },
      "POST /v1/betaGroups/g1/relationships/betaTesters": { status: 204 },
    }
  );
  check(!added.failed, `add_tester_to_beta_group fails on a 204: ${added.text}`);

  const attached = await call(
    "attach_build_to_version",
    { versionId: "v1", buildId: "b2" },
    { "PATCH /v1/appStoreVersions/v1/relationships/build": { status: 204 } }
  );
  check(!attached.failed, `attach_build_to_version fails on a 204: ${attached.text}`);
  same(requests[0].body, { data: { type: "builds", id: "b2" } }, "attach_build_to_version body");
}

// Builds: the one to attach has to be recognisable
{
  const build = (id, number, expired, versionId) => ({
    type: "builds",
    id,
    attributes: { version: number, processingState: "VALID", expired, uploadedDate: "2026-12-30T00:00:00Z" },
    relationships: { preReleaseVersion: versionId ? { data: { type: "preReleaseVersions", id: versionId } } : {} },
  });
  const release = (id, number) => ({ type: "preReleaseVersions", id, attributes: { version: number, platform: "IOS" } });
  const { text } = await call(
    "get_builds",
    { appId: "app1" },
    {
      "GET /v1/builds": {
        json: {
          data: [build("b2", "42", false, "p2"), build("b1", "41", true, "p1"), build("b0", "40", false)],
          included: [release("p1", "1.1.0"), release("p2", "1.2.0")],
        },
      },
    }
  );
  for (const part of ["1. Version 1.2.0 (Build 42)", "2. Version 1.1.0 (Build 41)", "VALID (expired)", "3. Version unknown (Build 40)", "Platform: IOS", "Build ID: b2"]) {
    check(text.includes(part), `get_builds doesn't mention "${part}": ${text}`);
  }
  same(
    [requests[0].query.get("filter[app]"), requests[0].query.get("sort")],
    ["app1", "-uploadedDate"],
    "get_builds asks for this app's newest builds"
  );
}

// Status
{
  const answers = {
    "GET /v1/apps/app1/reviewSubmissions": { json: { data: [submission("s1", "UNRESOLVED_ISSUES")] } },
    "GET /v1/reviewSubmissions/s1/items": {
      json: { data: [versionItem("i1", "REJECTED", "v1")], included: [version("v1", "METADATA_REJECTED")] },
    },
  };
  const { text } = await call("get_review_status", { appId: "app1" }, answers);
  for (const part of ["s1", "UNRESOLVED_ISSUES", "REJECTED: appStoreVersion 1.2.0", "METADATA_REJECTED", "i1", "paste the rejection message"]) {
    check(text.includes(part), `get_review_status doesn't mention "${part}": ${text}`);
  }
  check(!requests[0].query.get("filter[state]").split(",").includes("COMPLETE"), "get_review_status asks for finished submissions");

  const experiment = { type: "appStoreVersionExperiments", id: "e1" };
  const tested = await call("get_review_status", { appId: "app1" }, {
    ...answers,
    "GET /v1/reviewSubmissions/s1/items": {
      json: {
        data: [
          {
            type: "reviewSubmissionItems",
            id: "i2",
            attributes: { state: "REJECTED" },
            relationships: { appStoreVersionExperimentV2: { data: experiment } },
          },
        ],
        included: [{ ...experiment, attributes: { name: "New icon", state: "REJECTED" } }],
      },
    },
  });
  check(tested.text.includes("REJECTED: appStoreVersionExperimentV2 New icon"), `an experiment under review: ${tested.text}`);

  const none = await call("get_review_status", { appId: "app1" }, { "GET /v1/apps/app1/reviewSubmissions": { json: { data: [] } } });
  check(none.text.includes("no open App Review submissions"), `no submissions: ${none.text}`);
}

// Details
const detailsPath = "/v1/appStoreVersions/v1/appStoreReviewDetail";
const details = {
  json: {
    data: { type: "appStoreReviewDetails", id: "d1", attributes: { demoAccountName: "demo", demoAccountPassword: "hunter2" } },
    included: [
      {
        type: "appStoreReviewAttachments",
        id: "a1",
        attributes: { fileName: "old.mov", fileSize: 9, assetDeliveryState: { state: "FAILED", errors: [{ code: "X", description: "Bad file" }] } },
      },
    ],
  },
};
{
  const { text } = await call("get_review_details", { versionId: "v1" }, { [`GET ${detailsPath}`]: details });
  check(!text.includes("hunter2"), "get_review_details gives away the demo password");
  check(text.includes("password: set") && text.includes("old.mov") && text.includes("Bad file"), `get_review_details: ${text}`);

  const none = await call("get_review_details", { versionId: "v1" }, { "GET /v1/appStoreVersions/v1": { json: { data: version("v1") } } });
  check(!none.failed && none.text.includes("no App Review details yet"), `version without details: ${none.text}`);
  const missing = await call("get_review_details", { versionId: "nope" });
  check(missing.failed && missing.text.includes("404"), `unknown version: ${missing.text}`);

  await call(
    "update_review_details",
    { versionId: "v1", notes: "Try the demo", demoAccountRequired: false },
    { [`GET ${detailsPath}`]: details, "PATCH /v1/appStoreReviewDetails/d1": details }
  );
  same(
    writes().map((r) => r.body.data.attributes),
    [{ demoAccountRequired: false, notes: "Try the demo" }],
    "update_review_details sends only the given fields"
  );

  await call(
    "update_review_details",
    { versionId: "v1", notes: "Hi" },
    { [`GET ${detailsPath}`]: { json: { data: null } }, "POST /v1/appStoreReviewDetails": { status: 201, ...details } }
  );
  same(writes()[0]?.body.data.relationships.appStoreVersion.data.id, "v1", "update_review_details creates missing details");

  const empty = await call("update_review_details", { versionId: "v1" });
  check(empty.failed && requests.length === 0, "update_review_details with no fields calls Apple");
}

// Attachments
{
  const folder = mkdtempSync(join(tmpdir(), "review-test-"));
  const filePath = join(folder, "demo.txt");
  writeFileSync(filePath, "hello world");
  const store = "https://store.example";
  const answers = {
    [`GET ${detailsPath}`]: details,
    "POST /v1/appStoreReviewAttachments": {
      status: 201,
      json: {
        data: {
          id: "a2",
          attributes: {
            uploadOperations: [
              { method: "PUT", url: `${store}/1`, offset: 0, length: 6, requestHeaders: [{ name: "Content-Type", value: "text/plain" }] },
              { method: "PUT", url: `${store}/2`, offset: 6, length: 5, requestHeaders: [] },
            ],
          },
        },
      },
    },
    [`PUT ${store}/1`]: {},
    [`PUT ${store}/2`]: {},
    "PATCH /v1/appStoreReviewAttachments/a2": {
      json: { data: { id: "a2", attributes: { fileName: "demo.txt", fileSize: 11, assetDeliveryState: { state: "UPLOAD_COMPLETE" } } } },
    },
    "DELETE /v1/appStoreReviewAttachments/a2": { status: 204 },
  };
  const uploaded = await call("add_review_attachment", { versionId: "v1", filePath }, answers);
  check(!uploaded.failed && uploaded.text.includes("UPLOAD_COMPLETE"), `add_review_attachment: ${uploaded.text}`);
  const parts = requests.filter((r) => r.key.startsWith("PUT"));
  same(parts.map((r) => Buffer.from(r.body).toString()), ["hello ", "world"], "uploaded parts");
  check(parts.every((r) => !r.headers.Authorization), "the App Store Connect token is sent to the upload host");
  same(
    writes().at(-1).body.data.attributes,
    { uploaded: true, sourceFileChecksum: createHash("md5").update("hello world").digest("hex") },
    "attachment commit"
  );

  const broken = await call("add_review_attachment", { versionId: "v1", filePath }, { ...answers, [`PUT ${store}/2`]: { status: 500 } });
  check(broken.failed && sent().at(-1) === "DELETE /v1/appStoreReviewAttachments/a2", `failed upload isn't cleaned up: ${sent()}`);
  const relative = await call("add_review_attachment", { versionId: "v1", filePath: "demo.txt" }, answers);
  check(relative.failed && requests.length === 0, "add_review_attachment takes a relative path");
  rmSync(folder, { recursive: true });

  // Over HTTP the caller may be on another computer, so this computer's files are off limits.
  const remote = await connect();
  const { tools } = await remote.listTools();
  check(tools.some((t) => t.name === "submit_for_review"), "HTTP callers don't get the review tools");
  check(!tools.some((t) => t.name === "add_review_attachment"), "HTTP callers are offered add_review_attachment");
  const refused = await call("add_review_attachment", { versionId: "v1", filePath }, answers, remote);
  check(refused.failed && requests.length === 0, "HTTP callers can run add_review_attachment");
}

// Nothing irreversible without confirm: true
for (const [name, args] of [
  ["submit_for_review", { versionId: "v1" }],
  ["submit_for_review", { submissionId: "s1", confirm: "true" }],
  ["cancel_review", { submissionId: "s1", confirm: false }],
  ["remove_review_item", { itemId: "i1" }],
]) {
  const { failed } = await call(name, args);
  check(failed && requests.length === 0, `${name} ${JSON.stringify(args)} goes ahead without confirm: true`);
}

// Fix and resubmit
{
  const item = (state) => ({ json: { data: versionItem("i1", state, "v1") } });
  await call("resolve_review_item", { itemId: "i1" }, { "PATCH /v1/reviewSubmissionItems/i1": item("READY_FOR_REVIEW") });
  same(writes().map((r) => r.body.data.attributes), [{ resolved: true }], "resolve_review_item");
  await call("remove_review_item", { itemId: "i1", confirm: true }, { "PATCH /v1/reviewSubmissionItems/i1": item("REMOVED") });
  same(writes().map((r) => r.body.data.attributes), [{ removed: true }], "remove_review_item");

  const patched = (state) => ({
    "PATCH /v1/reviewSubmissions/s1": { json: { data: submission("s1", state) } },
    "GET /v1/reviewSubmissions/s1/items": { json: { data: [versionItem("i1", "READY_FOR_REVIEW", "v1")] } },
  });
  const again = await call("submit_for_review", { submissionId: "s1", confirm: true }, patched("WAITING_FOR_REVIEW"));
  check(again.text.includes("WAITING_FOR_REVIEW"), `resubmit: ${again.text}`);
  same(writes().map((r) => r.body.data.attributes), [{ submitted: true }], "resubmit");
  await call("cancel_review", { submissionId: "s1", confirm: true }, patched("CANCELING"));
  same(writes().map((r) => r.body.data.attributes), [{ canceled: true }], "cancel_review");

  const both = { submissionId: "s1", confirm: true };
  await call("submit_for_review", { ...both, versionId: "v1" }, patched("WAITING_FOR_REVIEW"));
  same(writes().length, 1, "a version already in the draft is added again");
  await call("submit_for_review", { ...both, versionId: "v2" }, { ...patched("WAITING_FOR_REVIEW"), "POST /v1/reviewSubmissionItems": { status: 201, json: {} } });
  same(writes().map((r) => r.key), ["POST /v1/reviewSubmissionItems", "PATCH /v1/reviewSubmissions/s1"], "adding a version to a draft");

  const refused = await call("submit_for_review", { submissionId: "s1", confirm: true }, { "PATCH /v1/reviewSubmissions/s1": conflict });
  check(refused.failed && refused.text.includes("Screenshot missing"), `Apple's reasons are lost: ${refused.text}`);
}

// Submitting a version: which submission it goes in
async function submitVersion(open) {
  const answers = {
    "GET /v1/appStoreVersions/v1": { json: { data: version("v1", "PREPARE_FOR_SUBMISSION") } },
    "GET /v1/apps/app1/reviewSubmissions": { json: { data: open.map(([id, state]) => submission(id, state)) } },
    "POST /v1/reviewSubmissions": { status: 201, json: { data: submission("new", "READY_FOR_REVIEW") } },
    "POST /v1/reviewSubmissionItems": { status: 201, json: {} },
    "GET /v1/reviewSubmissions/new/items": { json: { data: [] } },
    "PATCH /v1/reviewSubmissions/new": { json: { data: submission("new", "WAITING_FOR_REVIEW") } },
  };
  for (const [id, , versions] of open) {
    answers[`GET /v1/reviewSubmissions/${id}/items`] = { json: { data: versions.map((v, n) => versionItem(`${id}-${n}`, "READY_FOR_REVIEW", v)) } };
    answers[`PATCH /v1/reviewSubmissions/${id}`] = { json: { data: submission(id, "WAITING_FOR_REVIEW") } };
  }
  const result = await call("submit_for_review", { versionId: "v1", confirm: true }, answers);
  return { ...result, writes: writes().map((r) => r.key) };
}
const add = "POST /v1/reviewSubmissionItems";
const create = "POST /v1/reviewSubmissions";
const send = (id) => `PATCH /v1/reviewSubmissions/${id}`;
same((await submitVersion([])).writes, [create, add, send("new")], "no draft");
same((await submitVersion([["s1", "READY_FOR_REVIEW", []]])).writes, [add, send("s1")], "empty draft");
same((await submitVersion([["s1", "READY_FOR_REVIEW", ["v1"]]])).writes, [send("s1")], "draft with this version");
same((await submitVersion([["s1", "READY_FOR_REVIEW", ["other"]]])).writes, [create, add, send("new")], "draft with something else");
for (const [name, open] of [
  ["draft with this version and more", ["s1", "READY_FOR_REVIEW", ["v1", "other"]]],
  ["rejected", ["s1", "UNRESOLVED_ISSUES", ["v1"]]],
  ["in review", ["s1", "IN_REVIEW", ["v1"]]],
]) {
  const result = await submitVersion([open]);
  check(result.failed && result.text.includes("s1"), `${name}: ${result.text}`);
  same(result.writes, [], `${name}: changes something`);
}

if (failures.length) {
  for (const failure of failures) print(`::error::${failure}`);
  process.exit(1);
}
print(`ok: ${checks} checks of the App Review tools`);
process.exit(0);
