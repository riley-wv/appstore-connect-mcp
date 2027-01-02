#!/usr/bin/env node
// Calls every endpoint in Apple's specification through the built server's endpoint tools, against
// a stand-in for Apple's API, and checks the tools whose answers come from several requests.
//
//   npm run build && npm test
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { call, check, connect, finish, operations, requests, same, sent, writes } from "./stand-in-apple.mjs";

const { enums, schemas } = JSON.parse(readFileSync("dist/api/catalogue.json", "utf8"));

/** A value that fits a schema, with every documented property. */
function sample(reference) {
  const schema = reference.$ref ? { ...schemas[reference.$ref], ...reference } : reference;
  const options = schema.oneOf ?? schema.anyOf;
  // Beside properties, the options only say which of those go together, and this has them all.
  if (options && !schema.properties) return sample(options[0]);
  if (schema.enum) return schema.enum[0];
  if (schema.type === "array") return schema.items ? [sample(schema.items)] : [];
  if (schema.type === "object") {
    return Object.fromEntries(Object.entries(schema.properties ?? {}).map(([name, property]) => [name, sample(property)]));
  }
  if (schema.type === "integer" || schema.type === "number") return schema.minimum ?? 1;
  if (schema.type === "boolean") return true;
  return { uri: "https://example.com", date: "2026-12-30", "date-time": "2026-12-30T00:00:00Z", email: "a@example.com" }[schema.format] ?? "text";
}
const sampleQuery = (operation) =>
  Object.fromEntries(
    Object.entries(operation.query ?? {}).map(([name, { type, enum: index }]) => [
      name,
      index !== undefined ? [enums[index][0]] : type === "integer" ? 1 : type === "boolean" ? true : ["a,b"],
    ])
  );

// Every endpoint
check(operations.length > 1300, `only ${operations.length} operations`);
const unreachable = [];
for (const operation of operations) {
  const { method, path } = operation;
  const key = `${method} ${path.replace("{id}", "id%2F1")}`;
  const query = sampleQuery(operation);
  const body = operation.body && sample(operation.body);
  const reads = method === "GET";
  const args = {
    endpoint: `${method} ${path}`,
    ...(path.includes("{id}") && { id: "id/1" }),
    ...(Object.keys(query).length > 0 && { query }),
    ...(body && { body }),
    ...(!reads && { confirm: true }),
  };
  const answer = operation.accept ? { bytes: gzipSync("a\tb") } : method === "DELETE" ? { status: 204 } : { json: { data: [] } };
  const { failed, text } = await call(reads ? "read_endpoint" : "write_endpoint", args, { [key]: answer });
  const [request] = requests;
  const arrived =
    !failed &&
    requests.length === 1 &&
    request.key === key &&
    request.query.size === Object.keys(query).length &&
    JSON.stringify(request.body) === JSON.stringify(body) &&
    (!operation.accept || (request.headers.Accept === operation.accept && text === "a\tb"));
  if (!arrived) unreachable.push(`${operation.id}: ${text.slice(0, 300)}`);

  const described = await call("describe_endpoint", { endpoint: operation.id });
  if (described.failed || !described.text.startsWith(`${method} ${path}`)) unreachable.push(`describe ${operation.id}`);
}
same(unreachable.slice(0, 5), [], `${unreachable.length} endpoints can't be reached`);

// Finding them
for (const [query, expected] of [
  ["list beta testers", "GET /v1/betaTesters"],
  ["create subscription offer codes", "POST /v1/subscriptionOfferCodes"],
  ["upload screenshot", "POST /v1/appScreenshots"],
  ["register a device", "POST /v1/devices"],
  ["finance reports", "GET /v1/financeReports"],
  ["delete certificate", "DELETE /v1/certificates/{id}"],
]) {
  const { text } = await call("find_endpoints", { query });
  check(text.split("\n").slice(0, 5).some((line) => line.startsWith(`${expected} `)), `"${query}" doesn't find ${expected}: ${text.slice(0, 400)}`);
}
check((await call("find_endpoints", {})).text.includes("Kinds of resource"), "find_endpoints without a query");

// Nothing is sent unless it is documented and allowed
for (const [name, args, reason] of [
  ["read_endpoint", { endpoint: "DELETE /v1/devices/{id}", id: "1" }, "no \"DELETE /v1/devices/{id}\""],
  ["read_endpoint", { endpoint: "POST /v1/devices" }, "use write_endpoint"],
  ["write_endpoint", { endpoint: "GET /v1/apps", confirm: true }, "use read_endpoint"],
  ["write_endpoint", { endpoint: "DELETE /v1/betaGroups/{id}", id: "1" }, "confirm: true"],
  ["write_endpoint", { endpoint: "DELETE /v1/betaGroups/{id}", id: "1", confirm: "true" }, "confirm: true"],
  ["write_endpoint", { endpoint: "POST /v1/devices", confirm: true }, "a body is required"],
  ["write_endpoint", { endpoint: "POST /v1/devices", confirm: true, body: { data: { type: "devices", attributes: { nam: "x" } } } }, "body.data.attributes.nam isn't documented"],
  [
    "write_endpoint",
    { endpoint: "POST /v1/appAssetLibraryPlacements", confirm: true, body: { data: { type: "appAssetLibraryPlacements", attributes: { placementType: "nope" }, relationships: {} } } },
    "body.data.relationships.image is required",
  ],
  ["read_endpoint", { endpoint: "GET /v1/apps/{id}" }, "id is required"],
  ["read_endpoint", { endpoint: "GET /v1/apps/{id}", id: ".." }, "is not an ID"],
  ["read_endpoint", { endpoint: "GET /v1/apps", id: "1" }, "doesn't take an id"],
  ["read_endpoint", { endpoint: "GET /v1/apps", query: { nope: 1 } }, "nope isn't documented"],
  ["read_endpoint", { endpoint: "GET /v1/apps", query: { limit: 201 } }, "limit must be at most 200"],
  ["read_endpoint", { endpoint: "GET /v1/apps", query: { include: ["nope"] } }, "include can't be nope"],
  ["read_endpoint", { endpoint: "GET /v1/salesReports" }, "filter[vendorNumber] is required"],
  [
    "read_endpoint",
    { endpoint: "GET /v1/reviewSubmissions/{id}/items", id: "s1", query: { include: ["appStoreVersionExperiment", "appStoreVersionExperimentV2"] } },
    "can't have both",
  ],
]) {
  const { failed, text } = await call(name, args);
  check(failed && requests.length === 0 && text.includes(reason), `${name} ${JSON.stringify(args)}: ${text}`);
}

// Answers
{
  const page = (id, next) => ({
    json: {
      data: [{ type: "apps", id, attributes: { name: id }, relationships: { builds: { links: {} } }, links: { self: "x" } }],
      links: next ? { next: `https://api.appstoreconnect.apple.com/v1/apps?cursor=${next}&limit=1` } : {},
    },
  });
  const pages = { "GET /v1/apps?limit=1": page("a", "two"), "GET /v1/apps?cursor=two&limit=1": page("b", "three"), "GET /v1/apps?cursor=three&limit=1": page("c") };
  const read = async (more) => JSON.parse((await call("read_endpoint", { endpoint: "GET /v1/apps", query: { limit: 1 }, ...more }, pages)).text);
  same(await read(), { data: [{ type: "apps", id: "a", attributes: { name: "a" } }], nextCursor: "two" }, "first page");
  same((await read({ pages: 2 })).nextCursor, "three", "two pages");
  const all = await read({ pages: 9 });
  same([all.data.map((app) => app.id), all.nextCursor], [["a", "b", "c"], undefined], "all pages");

  const second = await call("read_endpoint", { endpoint: "GET /v1/apps", query: { limit: 1 }, cursor: "two" }, { "GET /v1/apps?limit=1&cursor=two": page("b") });
  check(second.text.includes('"b"'), `cursor: ${second.text}`);

  const elsewhere = await call("read_endpoint", { endpoint: "GET /v1/apps", pages: 2 }, { "GET /v1/apps": { json: { data: [], links: { next: "https://evil.example/v1/apps" } } } });
  check(elsewhere.failed && requests.length === 1, "the token is sent to another host for the next page");

  const secret = await call("read_endpoint", { endpoint: "GET /v1/appStoreReviewDetails/{id}", id: "d1" }, {
    "GET /v1/appStoreReviewDetails/d1": { json: { data: { type: "appStoreReviewDetails", id: "d1", attributes: { demoAccountPassword: "hunter2" } } } },
  });
  check(!secret.failed && !secret.text.includes("hunter2"), `read_endpoint gives away the demo password: ${secret.text}`);

  const long = { "GET /v1/apps": { json: { data: [{ type: "apps", id: "x".repeat(100_000) }] } } };
  const part = await call("read_endpoint", { endpoint: "GET /v1/apps" }, long);
  check(part.text.length < 81_000 && part.text.includes("offset: 80000"), "a long answer isn't cut");
  const rest = await call("read_endpoint", { endpoint: "GET /v1/apps", offset: 80_000 }, long);
  check(!rest.failed && rest.text.length < 21_000 && !rest.text.includes("offset:"), "the rest of a long answer");
}

// Uploads
{
  const folder = mkdtempSync(join(tmpdir(), "endpoint-test-"));
  const filePath = join(folder, "shot.png");
  writeFileSync(filePath, "hello world");
  const store = "https://store.example/1";
  const reserve = { status: 201, json: { data: { id: "a1", attributes: { uploadOperations: [{ method: "PUT", url: store, offset: 0, length: 11, requestHeaders: [] }] } } } };
  const answers = {
    "POST /v1/appScreenshots": reserve,
    [`PUT ${store}`]: {},
    "PATCH /v1/appScreenshots/a1": { json: { data: { type: "appScreenshots", id: "a1" } } },
    "DELETE /v1/appScreenshots/a1": { status: 204 },
  };
  const args = {
    endpoint: "POST /v1/appScreenshots",
    filePath,
    body: { data: { type: "appScreenshots", relationships: { appScreenshotSet: { data: { type: "appScreenshotSets", id: "set1" } } } } },
  };
  const uploaded = await call("upload_asset", args, answers);
  check(!uploaded.failed && uploaded.text.includes("Uploaded shot.png"), `upload_asset: ${uploaded.text}`);
  same(sent(), ["POST /v1/appScreenshots", `PUT ${store}`, "PATCH /v1/appScreenshots/a1"], "upload_asset requests");
  same(requests[0]?.body.data.attributes, { fileName: "shot.png", fileSize: 11 }, "reserved file");
  check(!requests[1]?.headers.Authorization, "the App Store Connect token is sent to the upload host");
  same(
    requests[2]?.body.data.attributes,
    { uploaded: true, sourceFileChecksum: createHash("md5").update("hello world").digest("hex") },
    "upload_asset commit"
  );

  const broken = await call("upload_asset", args, { ...answers, [`PUT ${store}`]: { status: 500 } });
  check(broken.failed && sent().at(-1) === "DELETE /v1/appScreenshots/a1", `failed upload isn't cleaned up: ${sent()}`);
  for (const wrong of [{ body: { data: { type: "appScreenshots" } } }, { endpoint: "POST /v1/devices" }, { filePath: "shot.png" }]) {
    const refused = await call("upload_asset", { ...args, ...wrong }, answers);
    check(refused.failed && requests.length === 0, `upload_asset takes ${JSON.stringify(wrong)}`);
  }

  // Every kind of asset commits in the shape its own PATCH takes.
  const named = (operation) => Object.keys(sample(operation.body).data.attributes ?? {});
  const creators = operations.filter((o) => o.method === "POST" && o.body && sample(o.body).data?.attributes?.fileSize !== undefined);
  check(creators.length > 20, `only ${creators.length} kinds of asset`);
  for (const { path, body } of creators) {
    const commit = operations.find((o) => o.method === "PATCH" && o.path === `${path}/{id}`);
    const { failed, text } = await call("upload_asset", { endpoint: `POST ${path}`, filePath, body: sample(body) }, {
      [`POST ${path}`]: reserve,
      [`PUT ${store}`]: {},
      [`PATCH ${path}/a1`]: { json: { data: { id: "a1" } } },
    });
    check(!failed === named(commit).includes("uploaded"), `upload to ${path}: ${text}`);
  }
  rmSync(folder, { recursive: true });

  const remote = await connect();
  const { tools } = await remote.listTools();
  check(tools.some((t) => t.name === "write_endpoint"), "HTTP callers don't get the endpoint tools");
  check(!tools.some((t) => t.name === "upload_asset"), "HTTP callers are offered upload_asset");
  const refused = await call("upload_asset", args, answers, remote);
  check(refused.failed && requests.length === 0, "HTTP callers can run upload_asset");
}

// Sales: a gzipped, tab-separated report with proceeds per unit
{
  const report = [
    ["SKU", "Title", "Units", "Developer Proceeds", "Begin Date", "End Date", "Currency of Proceeds", "Product Type Identifier"],
    ["app", "My App", "3", "0", "12/30/2026", "12/30/2026", "USD", "1F"],
    ["pro", "Pro", "2", "7.00", "12/30/2026", "12/30/2026", "USD", "IAY"],
    ["pro", "Pro", "-1", "5.50", "12/30/2026", "12/30/2026", "EUR", "IAY"],
  ];
  const answers = { "GET /v1/salesReports": { bytes: gzipSync(report.map((row) => row.join("\t")).join("\n")) } };
  const { text } = await call("get_sales_data", { date: "2026-12-30", vendorNumber: "85000000" }, answers);
  for (const part of ["Units: 4", "USD 14.00, EUR -5.50", "1. My App (SKU app", "2. Pro (SKU pro"]) {
    check(text.includes(part), `get_sales_data doesn't mention "${part}": ${text}`);
  }
  same(
    Object.fromEntries(requests[0].query),
    {
      "filter[vendorNumber]": "85000000",
      "filter[reportType]": "SALES",
      "filter[reportSubType]": "SUMMARY",
      "filter[frequency]": "DAILY",
      "filter[reportDate]": "2026-12-30",
    },
    "get_sales_data query"
  );
  const unknown = await call("get_sales_data", {});
  check(unknown.failed && unknown.text.includes("APPLE_VENDOR_NUMBER") && requests.length === 0, `no vendor number: ${unknown.text}`);
}

// Analytics
{
  const list = await call("get_analytics", { appId: "app1" }, {
    "GET /v1/apps/app1/analyticsReportRequests": { json: { data: [{ id: "r1", attributes: { accessType: "ONGOING" } }] } },
    "GET /v1/analyticsReportRequests/r1/reports": { json: { data: [{ id: "rep1", attributes: { name: "App Downloads", category: "COMMERCE" } }] } },
  });
  check(list.text.includes("COMMERCE: App Downloads (report ID rep1)"), `get_analytics list: ${list.text}`);
  const none = await call("get_analytics", { appId: "app1" }, { "GET /v1/apps/app1/analyticsReportRequests": { json: { data: [] } } });
  check(!none.failed && none.text.includes("POST /v1/analyticsReportRequests"), `no analytics requests: ${none.text}`);

  const instance = (id, processingDate) => ({ id, attributes: { granularity: "DAILY", processingDate } });
  const report = await call("get_analytics", { reportId: "rep1", granularity: "DAILY" }, {
    "GET /v1/analyticsReports/rep1/instances": { json: { data: [instance("old", "2026-12-29"), instance("new", "2026-12-30")] } },
    "GET /v1/analyticsReportInstances/new/segments": {
      json: { data: [1, 2].map((n) => ({ id: `${n}`, attributes: { url: `https://reports.example/${n}` } })) },
    },
    "GET https://reports.example/1": { bytes: gzipSync("Date\tCount\n2026-12-30\t1\n") },
    "GET https://reports.example/2": { bytes: gzipSync("Date\tCount\n2026-12-30\t2\n") },
  });
  check(report.text.endsWith("2026-12-30:\n\nDate\tCount\n2026-12-30\t1\n2026-12-30\t2"), `get_analytics report: ${report.text}`);
  check(requests.slice(2).every((r) => !r.headers.Authorization), "the App Store Connect token is sent to the report host");
  check((await call("get_analytics", {})).failed, "get_analytics with no arguments");
}

// The other tools: what they show has to be what Apple sends
const link = (type, id) => ({ data: { type, id } });
const app = { type: "apps", id: "app1", attributes: { name: "My App", bundleId: "com.example", sku: "SKU1", primaryLocale: "en-AU" } };
const storeVersion = { type: "appStoreVersions", id: "v1", attributes: { versionString: "1.2.0", platform: "IOS", appVersionState: "READY_FOR_DISTRIBUTION" } };
const localization = (id) => ({ type: "appStoreVersionLocalizations", id, attributes: { locale: "en-AU", description: "New" } });
const localizations = "GET /v1/appStoreVersions/v1/appStoreVersionLocalizations";
for (const [name, args, answers, parts] of [
  ["list_apps", {}, { "GET /v1/apps": { json: { data: [app] } } }, ["App ID: app1", "SKU: SKU1", "Primary Locale: en-AU"]],
  ["get_app_info", { appId: "app1" }, { "GET /v1/apps/app1": { json: { data: app } } }, ["App ID: app1", "SKU: SKU1", "Content Rights: Not declared"]],
  ["list_app_store_versions", { appId: "app1" }, { "GET /v1/apps/app1/appStoreVersions": { json: { data: [storeVersion] } } }, ["State: READY_FOR_DISTRIBUTION"]],
  [
    "create_app_store_version",
    { appId: "app1", platform: "IOS", versionString: "1.2.0", buildId: "b1" },
    { "POST /v1/appStoreVersions": { status: 201, json: { data: storeVersion } } },
    ["State: READY_FOR_DISTRIBUTION"],
  ],
  ["list_beta_groups", { appId: "app1" }, { "GET /v1/apps/app1/betaGroups": { json: { data: [{ id: "g1", attributes: { name: "Friends" } }] } } }, ["Friends"]],
  [
    "update_app_store_version_localization",
    { versionId: "v1", locale: "en-AU", description: "New" },
    { [localizations]: { json: { data: [localization("l1")] } }, "PATCH /v1/appStoreVersionLocalizations/l1": { json: { data: localization("l1") } } },
    ["en-AU"],
  ],
  [
    "update_app_store_version_localization",
    { versionId: "v1", locale: "en-AU", description: "New" },
    { [localizations]: { json: { data: [] } }, "POST /v1/appStoreVersionLocalizations": { status: 201, json: { data: localization("l2") } } },
    ["en-AU"],
  ],
  [
    "get_customer_reviews",
    { appId: "app1", limit: 200 },
    { "GET /v1/apps/app1/customerReviews": { json: { data: [{ id: "r1", attributes: { rating: 5, title: "Great", reviewerNickname: "Sam", territory: "AUS", createdDate: "2026-12-30T00:00:00Z" } }] } } },
    ["Great"],
  ],
  [
    "get_app_pricing",
    { appId: "app1" },
    {
      "GET /v1/apps/app1/appPriceSchedule": {
        json: { data: { id: "ps1", relationships: { baseTerritory: link("territories", "USA") } }, included: [{ type: "territories", id: "USA", attributes: { currency: "USD" } }] },
      },
      "GET /v1/appPriceSchedules/ps1/manualPrices": {
        json: {
          data: [{ id: "p1", attributes: { manual: true }, relationships: { territory: link("territories", "USA"), appPricePoint: link("appPricePoints", "pp1") } }],
          included: [
            { type: "territories", id: "USA", attributes: { currency: "USD" } },
            { type: "appPricePoints", id: "pp1", attributes: { customerPrice: "4.99", proceeds: "4.24" } },
          ],
        },
      },
      "GET /v1/appPriceSchedules/ps1/automaticPrices": { json: { data: [] } },
    },
    ["USA: USD 4.99 (proceeds 4.24, set by you)"],
  ],
  [
    "get_in_app_purchases",
    { appId: "app1" },
    { "GET /v1/apps/app1/inAppPurchasesV2": { json: { data: [{ id: "iap1", attributes: { name: "Pro", productId: "pro", state: "APPROVED", inAppPurchaseType: "CONSUMABLE" } }] } } },
    ["ID: iap1", "Product ID: pro", "State: APPROVED"],
  ],
  [
    "get_app_availability",
    { appId: "app1" },
    {
      "GET /v1/apps/app1/appAvailabilityV2": { json: { data: { id: "av1", attributes: { availableInNewTerritories: true } } } },
      "GET /v2/appAvailabilities/av1/territoryAvailabilities": {
        json: {
          data: [["AUS", true], ["FRA", false]].map(([id, available]) => ({ id, attributes: { available }, relationships: { territory: link("territories", id) } })),
        },
      },
    },
    ["Available in 1 territories: AUS", "Not available in 1 territories: FRA"],
  ],
  [
    "get_app_info_details",
    { appId: "app1" },
    {
      "GET /v1/apps/app1/appInfos": {
        json: {
          data: [{ id: "info1", attributes: { state: "READY_FOR_DISTRIBUTION" }, relationships: { primaryCategory: link("appCategories", "GAMES"), ageRatingDeclaration: link("ageRatingDeclarations", "ar1") } }],
          included: [{ type: "ageRatingDeclarations", id: "ar1", attributes: { kidsAgeBand: "FIVE_AND_UNDER" } }],
        },
      },
    },
    ["State: READY_FOR_DISTRIBUTION", "Primary Category: GAMES", "Kids Age Band: FIVE_AND_UNDER"],
  ],
]) {
  const { failed, text } = await call(name, args, answers);
  for (const part of parts) check(!failed && text.includes(part), `${name} doesn't mention "${part}": ${text}`);
  check(!/undefined|\[object/.test(text), `${name} shows a missing value: ${text}`);
}

await call("add_tester_to_beta_group", { groupId: "g1", email: "a+b@example.com" }, { "POST /v1/betaTesters": { status: 201, json: { data: { id: "t1" } } } });
same(writes().map((r) => [r.key, r.body.data.relationships.betaGroups.data[0].id]), [["POST /v1/betaTesters", "g1"]], "a new tester starts in the group");

finish("the endpoint tools");
