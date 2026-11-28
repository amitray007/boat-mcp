// One boat API operation, as scripts/sync-openapi.ts derives it from the OpenAPI document.
export interface Operation {
  id: string;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  summary: string;
  description: string;
  /** JSON Schema of the flat tool input: path and query parameters plus body fields. */
  inputSchema: JsonObjectSchema;
  request: RequestShape;
  /** Content types of the success responses. */
  responseTypes: string[];
  /** Short TypeScript-style type of the JSON success response, or "" when it has none. */
  returns: string;
}

export interface JsonObjectSchema {
  type: "object";
  properties: Record<string, Record<string, unknown>>;
  required?: string[];
  [keyword: string]: unknown;
}

/** Where each input field goes in the HTTP request. */
export interface RequestShape {
  path: string[];
  query: string[];
  /** "fields": the remaining input fields form the JSON body. "body": the `body` field is the JSON body. */
  body: "fields" | "body" | "none";
  /** Path parameter that boat requires again in the X-Ascii-Confirm-Delete header. */
  confirmDeleteWith: string | null;
}
