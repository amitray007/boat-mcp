import { fromJsonSchema } from "@modelcontextprotocol/server";
import type {
  JsonSchemaType,
  StandardSchemaWithJSON,
} from "@modelcontextprotocol/server";

type InputSchema = StandardSchemaWithJSON<
  Record<string, unknown>,
  Record<string, unknown>
>;

// The SDK compiles each schema object once and caches it by identity. Reusing one wrapper per
// schema object keeps a hosted server, which builds a server per request, from growing that cache.
const cache = new WeakMap<object, InputSchema>();

/** The SDK input schema for a JSON Schema object, built once per object. */
export function inputSchemaFor(schema: object): InputSchema {
  let wrapped = cache.get(schema);
  if (!wrapped) {
    wrapped = fromJsonSchema<Record<string, unknown>>(schema as JsonSchemaType);
    cache.set(schema, wrapped);
  }
  return wrapped;
}
