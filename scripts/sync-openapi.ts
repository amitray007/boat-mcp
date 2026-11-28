// Reads the boat OpenAPI snapshot and writes src/generated/operations.ts: one entry per public
// operation, with a flat tool input schema and the map that splits that input back into the
// path, query, and body of the HTTP request.
// Usage: node scripts/sync-openapi.ts [--fetch]   (--fetch refreshes openapi/boat-v1.yaml first)
import { readFileSync, writeFileSync } from "node:fs";

import { dereference } from "@apidevtools/json-schema-ref-parser";
import { parse } from "yaml";

import { RESULT_TYPE, typeText } from "../src/modes/signature.ts";
import type {
  JsonObjectSchema,
  Operation,
  RequestShape,
} from "../src/operation.ts";

const SPEC_URL = "https://docs.boat.dev/openapi/boat-v1.yaml";
const SPEC_PATH = new URL("../openapi/boat-v1.yaml", import.meta.url);
const OUTPUT_PATH = new URL("../src/generated/operations.ts", import.meta.url);
const METHODS = ["get", "post", "put", "patch", "delete"] as const;
const CONFIRM_DELETE_HEADER = "X-Ascii-Confirm-Delete";

type Method = (typeof METHODS)[number];

interface Parameter {
  name: string;
  in: "path" | "query" | "header";
  required?: boolean;
  description?: string;
  schema?: JsonSchema;
}

interface JsonSchema {
  properties?: Record<string, Record<string, unknown>>;
  required?: string[];
  [key: string]: unknown;
}

interface OpenApiOperation {
  operationId: string;
  summary?: string;
  description?: string;
  parameters?: Parameter[];
  requestBody?: {
    required?: boolean;
    content?: Record<string, { schema?: JsonSchema }>;
  };
  responses: Record<
    string,
    { content?: Record<string, { schema?: JsonSchema } | undefined> }
  >;
  "x-hidden"?: boolean;
}

type PathItem = Partial<Record<Method, OpenApiOperation>> & {
  parameters?: Parameter[];
};

interface Inputs {
  pathParams: Parameter[];
  queryParams: Parameter[];
  body: JsonSchema | undefined;
  bodyRequired: boolean;
  confirmsDelete: boolean;
}

if (process.argv.includes("--fetch")) {
  await refreshSnapshot();
}
const spec = (await dereference(parse(readFileSync(SPEC_PATH, "utf-8")))) as {
  info: { version: string };
  paths: Record<string, PathItem>;
};
const described = Object.entries(spec.paths).flatMap(([path, item]) =>
  METHODS.flatMap((method) => {
    const operation = item[method];
    if (!operation || operation["x-hidden"]) {
      return [];
    }
    return [describeOperation(method, path, operation, item.parameters ?? [])];
  })
);
writeFileSync(OUTPUT_PATH, render(described, spec.info.version));
console.log(
  `wrote ${described.length} operations to src/generated/operations.ts`
);

async function refreshSnapshot(): Promise<void> {
  const response = await fetch(SPEC_URL);
  if (!response.ok) {
    throw new Error(`GET ${SPEC_URL} returned ${response.status}`);
  }
  writeFileSync(SPEC_PATH, await response.text());
}

function describeOperation(
  method: Method,
  path: string,
  operation: OpenApiOperation,
  sharedParameters: Parameter[]
): Operation {
  const inputs = collectInputs(operation, [
    ...sharedParameters,
    ...(operation.parameters ?? []),
  ]);
  return {
    id: operation.operationId,
    method: method.toUpperCase() as Operation["method"],
    path,
    summary: operation.summary ?? operation.operationId,
    description: operation.description ?? "",
    inputSchema: buildInputSchema(inputs),
    request: buildRequestShape(inputs),
    responseTypes: successContentTypes(operation),
    returns: successType(operation),
  };
}

function collectInputs(
  operation: OpenApiOperation,
  parameters: Parameter[]
): Inputs {
  const body = operation.requestBody?.content?.["application/json"]?.schema;
  const bodyFields = Object.keys(body?.properties ?? {});
  return {
    pathParams: parameters.filter((p) => p.in === "path"),
    // A query parameter that repeats a body field means the same thing; the body copy wins.
    queryParams: parameters.filter(
      (p) => p.in === "query" && !bodyFields.includes(p.name)
    ),
    body,
    bodyRequired: operation.requestBody?.required ?? false,
    // boat refuses these deletes unless a header repeats the target id.
    confirmsDelete: parameters.some(
      (p) => p.in === "header" && p.name === CONFIRM_DELETE_HEADER
    ),
  };
}

function buildInputSchema(inputs: Inputs): JsonObjectSchema {
  const properties: JsonObjectSchema["properties"] = {};
  const required: string[] = [];
  for (const parameter of [...inputs.pathParams, ...inputs.queryParams]) {
    properties[parameter.name] = parameterSchema(parameter);
    if (parameter.required || parameter.in === "path") {
      required.push(parameter.name);
    }
  }
  if (inputs.body?.properties) {
    Object.assign(properties, inputs.body.properties);
    required.push(...(inputs.body.required ?? []));
  } else if (inputs.body) {
    properties.body = inputs.body;
    if (inputs.bodyRequired) {
      required.push("body");
    }
  }
  return { type: "object", properties, required: [...new Set(required)] };
}

function parameterSchema(parameter: Parameter): Record<string, unknown> {
  return parameter.description
    ? { ...parameter.schema, description: parameter.description }
    : { ...parameter.schema };
}

function buildRequestShape(inputs: Inputs): RequestShape {
  return {
    path: inputs.pathParams.map((p) => p.name),
    query: inputs.queryParams.map((p) => p.name),
    body: bodyMode(inputs.body),
    // The header repeats the target id, which is the last path parameter.
    confirmDeleteWith: inputs.confirmsDelete
      ? (inputs.pathParams.at(-1)?.name ?? null)
      : null,
  };
}

function bodyMode(body: JsonSchema | undefined): RequestShape["body"] {
  if (!body) {
    return "none";
  }
  return body.properties ? "fields" : "body";
}

function successContentTypes(operation: OpenApiOperation): string[] {
  return Object.entries(operation.responses)
    .filter(([status]) => status.startsWith("2"))
    .flatMap(([, response]) => Object.keys(response.content ?? {}));
}

function successType(operation: OpenApiOperation): string {
  const schema = Object.entries(operation.responses)
    .filter(([status]) => status.startsWith("2"))
    .map(([, response]) => response.content?.["application/json"]?.schema)
    .find(Boolean);
  return schema ? typeText(schema, RESULT_TYPE) : "";
}

function render(entries: Operation[], version: string): string {
  return `// Generated by scripts/sync-openapi.ts from openapi/boat-v1.yaml (version ${version}). Do not edit.
import type { Operation } from "../operation.ts";

export const operations: readonly Operation[] = ${JSON.stringify(entries, null, 2)};
`;
}
