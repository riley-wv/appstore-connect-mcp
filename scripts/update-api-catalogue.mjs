#!/usr/bin/env node
// Writes src/api/catalogue.json, the list of every App Store Connect API operation that the
// endpoint tools work from, out of the OpenAPI specification Apple publishes.
//
//   npm run update-api                          download Apple's current specification
//   npm run update-api -- openapi.oas.json      use a copy that is already here
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SPEC_URL =
  "https://developer.apple.com/sample-code/app-store-connect/app-store-connect-openapi-specification.zip";

async function download() {
  const response = await fetch(SPEC_URL);
  if (!response.ok) throw new Error(`${SPEC_URL} answered ${response.status}`);
  const folder = mkdtempSync(join(tmpdir(), "asc-spec-"));
  try {
    const zip = join(folder, "spec.zip");
    writeFileSync(zip, Buffer.from(await response.arrayBuffer()));
    return execFileSync("unzip", ["-p", zip, "openapi.oas.json"], { encoding: "utf8", maxBuffer: 2 ** 28 });
  } finally {
    rmSync(folder, { recursive: true });
  }
}

const spec = JSON.parse(process.argv[2] ? readFileSync(process.argv[2], "utf8") : await download());

// Hundreds of parameters share the same allowed values, so those are stored once.
const enums = [];
const enumIndex = new Map();
function enumId(values) {
  const key = JSON.stringify(values);
  if (!enumIndex.has(key)) enumIndex.set(key, enums.push(values) - 1);
  return enumIndex.get(key);
}

const schemas = {};
/** Keeps what describes or restricts a request body, and collects the schemas it refers to. */
function trim(schema) {
  const out = {};
  if (schema.$ref) {
    const name = schema.$ref.split("/").at(-1);
    out.$ref = name;
    if (!(name in schemas)) {
      schemas[name] = null; // Reserves the name, as schemas may refer to each other.
      schemas[name] = trim(spec.components.schemas[name]);
    }
  }
  for (const key of ["type", "format", "enum", "nullable", "minimum", "maximum", "required", "deprecated"]) {
    if (schema[key] !== undefined) out[key] = schema[key];
  }
  for (const key of ["oneOf", "anyOf"]) if (schema[key]) out[key] = schema[key].map(trim);
  for (const key of ["items", "additionalProperties"]) if (schema[key]) out[key] = trim(schema[key]);
  if (schema.properties) {
    out.properties = Object.fromEntries(Object.entries(schema.properties).map(([name, value]) => [name, trim(value)]));
  }
  const unknown = Object.keys(schema).filter((key) => !(key in out) && !["title", "description", "$ref"].includes(key));
  if (unknown.length) throw new Error(`The specification uses ${unknown.join(", ")}, which this script doesn't handle`);
  return out;
}

function trimParameter({ name, in: place, required, schema }) {
  if (place !== "query") throw new Error(`${name} is a ${place} parameter, which this script doesn't handle`);
  const values = schema.enum ?? schema.items?.enum;
  return [
    name,
    {
      type: schema.type === "array" ? undefined : schema.type,
      // Apple lists no values at all for the fields of a few resources.
      enum: values?.length ? enumId(values) : undefined,
      maximum: schema.maximum,
      required: required || undefined,
    },
  ];
}

const operations = [];
for (const [path, { parameters: pathParameters = [], ...methods }] of Object.entries(spec.paths)) {
  if (pathParameters.some((parameter) => parameter.in !== "path" || parameter.name !== "id")) {
    throw new Error(`${path} has path parameters this script doesn't handle`);
  }
  for (const [method, operation] of Object.entries(methods)) {
    const [, success] = Object.entries(operation.responses).find(([status]) => status.startsWith("2"));
    const types = Object.keys(success.content ?? {});
    const query = operation.parameters?.length ? Object.fromEntries(operation.parameters.map(trimParameter)) : undefined;
    const body = operation.requestBody?.content["application/json"].schema;
    operations.push({
      id: operation.operationId,
      method: method.toUpperCase(),
      path,
      tag: operation.tags[0],
      deprecated: operation.deprecated || undefined,
      // Only where the answer isn't JSON, such as a gzipped report.
      accept: types.length && !types.includes("application/json") ? types[0] : undefined,
      query,
      body: body && trim(body),
    });
  }
}

const catalogue = { version: spec.info.version, enums, schemas, operations };
writeFileSync("src/api/catalogue.json", `${JSON.stringify(catalogue)}\n`);
console.log(`App Store Connect API ${spec.info.version}: ${operations.length} operations`);
