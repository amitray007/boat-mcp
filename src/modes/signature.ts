import type { Capability } from "../capabilities/types.ts";

/**
 * Renders JSON Schemas as short TypeScript-style types. Models read these far more cheaply than
 * the schemas, and they are what a script in code mode is written against.
 */

interface TypeOptions {
  /** Object nesting to show before collapsing to `{...}`. */
  depth: number;
  /** Properties to show per object before `...`. */
  maxProperties: number;
  /** Add each top-level property's description as a comment. */
  describe: boolean;
  /** Enum values to list before falling back to the base type, such as `string`. */
  maxEnum: number;
}

type Schema = Record<string, unknown>;

const MAX_DESCRIPTION = 90;

export const INPUT_TYPE: TypeOptions = {
  depth: 4,
  maxProperties: 60,
  describe: true,
  maxEnum: 12,
};
export const RESULT_TYPE: TypeOptions = {
  depth: 3,
  maxProperties: 10,
  describe: false,
  maxEnum: 4,
};

const REFERENCE_TYPE: TypeOptions = {
  depth: 2,
  maxProperties: 14,
  describe: false,
  maxEnum: 6,
};
const MAX_RETURNS = 240;

/** One line for a tool reference: `name(input) => result`, short enough to list many. */
export function signatureLine(capability: Capability): string {
  const input = typeText(capability.inputSchema, REFERENCE_TYPE);
  // Desktop tools share one result shape, which their skill describes.
  const returns =
    capability.toolset === "computer" ? "" : shorten(capability.returns ?? "");
  return returns
    ? `${capability.name}(${input}) => ${returns}`
    : `${capability.name}(${input})`;
}

/** Cuts a long type at a property boundary. */
function shorten(type: string): string {
  if (type.length <= MAX_RETURNS) {
    return type;
  }
  const cut = type.lastIndexOf("; ", MAX_RETURNS);
  return `${type.slice(0, cut > 0 ? cut : MAX_RETURNS)}; ... }`;
}

export function typeText(schema: unknown, options: TypeOptions): string {
  return render(asSchema(schema), options, 0);
}

function render(schema: Schema, options: TypeOptions, level: number): string {
  if ("const" in schema) {
    return JSON.stringify(schema.const);
  }
  if (Array.isArray(schema.enum)) {
    return enumText(schema.enum, options.maxEnum);
  }
  const variants = (schema.anyOf ?? schema.oneOf) as unknown;
  // With properties, anyOf/oneOf usually only says which fields are required together.
  if (Array.isArray(variants) && !schema.properties) {
    return union(
      variants.map((variant) => render(asSchema(variant), options, level))
    );
  }
  if (Array.isArray(schema.allOf)) {
    return render(
      Object.assign({}, ...schema.allOf.map(asSchema)) as Schema,
      options,
      level
    );
  }
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  return union(types.map((type) => renderType(schema, type, options, level)));
}

function renderType(
  schema: Schema,
  type: unknown,
  options: TypeOptions,
  level: number
): string {
  switch (type) {
    case "string":
    case "boolean":
    case "null": {
      return type;
    }
    case "integer":
    case "number": {
      return "number";
    }
    case "array": {
      const item = render(asSchema(schema.items), options, level);
      return item.includes(" | ") ? `(${item})[]` : `${item}[]`;
    }
    case "object":
    case undefined: {
      return objectText(schema, options, level);
    }
    default: {
      return "unknown";
    }
  }
}

function objectText(
  schema: Schema,
  options: TypeOptions,
  level: number
): string {
  const properties = Object.entries(asSchema(schema.properties));
  if (properties.length === 0) {
    const values = schema.additionalProperties;
    return typeof values === "object" && values !== null
      ? `Record<string, ${render(asSchema(values), options, level + 1)}>`
      : "object";
  }
  if (level >= options.depth) {
    return "{...}";
  }
  const required = new Set(
    Array.isArray(schema.required) ? schema.required : []
  );
  // Required properties first, so a shortened list never hides one.
  properties.sort(
    ([left], [right]) =>
      Number(required.has(right)) - Number(required.has(left))
  );
  const shown = properties
    .slice(0, options.maxProperties)
    .map(([name, value]) => {
      const property = asSchema(value);
      const key = `${safeKey(name)}${required.has(name) ? "" : "?"}`;
      const note =
        options.describe && level === 0 ? comment(property.description) : "";
      return `${key}: ${render(property, options, level + 1)}${note}`;
    });
  if (properties.length > options.maxProperties) {
    shown.push("...");
  }
  return `{ ${shown.join("; ")} }`;
}

function enumText(values: unknown[], max: number): string {
  if (values.length > max) {
    return union(
      values.map((value) => (value === null ? "null" : typeof value))
    );
  }
  return values.map((value) => JSON.stringify(value)).join(" | ");
}

function union(parts: string[]): string {
  return [...new Set(parts)].join(" | ");
}

function comment(description: unknown): string {
  if (typeof description !== "string" || description === "") {
    return "";
  }
  const sentence = description.split(/(?<=\.)\s/u)[0] ?? description;
  const text =
    sentence.length > MAX_DESCRIPTION
      ? `${sentence.slice(0, MAX_DESCRIPTION)}...`
      : sentence;
  return ` /* ${text.replaceAll("*/", "* /")} */`;
}

function safeKey(name: string): string {
  return /^[A-Za-z_$][\w$]*$/u.test(name) ? name : JSON.stringify(name);
}

function asSchema(value: unknown): Schema {
  return typeof value === "object" && value !== null ? (value as Schema) : {};
}
