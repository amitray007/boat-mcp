import { fromJsonSchema } from "@modelcontextprotocol/server";
import type { JsonSchemaType, McpServer } from "@modelcontextprotocol/server";

import type { BoatApi } from "../boat-api.ts";
import { TOOLSETS } from "../capabilities/catalog.ts";
import { errorResult, jsonResult } from "../capabilities/result.ts";
import type { Capability } from "../capabilities/types.ts";
import { toRunContext } from "./context.ts";
import { INPUT_TYPE, typeText } from "./signature.ts";
import { resolveCall } from "./validate.ts";

const DEFAULT_RESULTS = 8;
const MAX_DESCRIPTION = 600;
const MAX_SUMMARY = 160;
/** Results that carry full details; the rest carry a one-line summary, to keep searches small. */
const DETAILED_RESULTS = 3;

const SEARCH_SCHEMA = {
  type: "object",
  properties: {
    query: {
      type: "string",
      description:
        "What you want to do, in a few words, such as 'run a shell command' or 'click a button'.",
    },
    toolset: {
      type: "string",
      enum: [...TOOLSETS],
      description: "Search one toolset only.",
    },
    limit: {
      type: "integer",
      minimum: 1,
      maximum: 25,
      description: `Results to return. Default: ${DEFAULT_RESULTS}.`,
    },
  },
  required: ["query"],
} as const;

// Built once: the SDK caches compiled schemas by object, and a hosted server registers these per request.
const SEARCH_INPUT = fromJsonSchema<{
  query: string;
  toolset?: string;
  limit?: number;
}>(SEARCH_SCHEMA as JsonSchemaType);
const CALL_INPUT = fromJsonSchema<{
  name: string;
  arguments?: Record<string, unknown>;
}>({
  type: "object",
  properties: {
    name: { type: "string", description: "Tool name from search_boat_tools." },
    arguments: { type: "object", description: "Arguments for the tool." },
  },
  required: ["name"],
} as JsonSchemaType);

/** Registers search_boat_tools, which finds capabilities and returns their full input schemas. */
export function registerSearchTool(
  server: McpServer,
  capabilities: readonly Capability[],
  usage: string
): void {
  server.registerTool(
    "search_boat_tools",
    {
      title: "Search boat tools",
      description: `Find the boat tools that fit a task. The top ${DETAILED_RESULTS} results show the description, input type, and result type; the rest show a summary. Search for an exact tool name to see its details. ${usage}`,
      inputSchema: SEARCH_INPUT,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ query, toolset, limit }) =>
      jsonResult(
        searchCapabilities(
          capabilities,
          query,
          toolset,
          limit ?? DEFAULT_RESULTS
        ).map((capability, rank) =>
          rank < DETAILED_RESULTS
            ? searchResult(capability)
            : searchSummary(capability)
        )
      )
  );
}

function searchSummary(capability: Capability): Record<string, unknown> {
  const sentence =
    capability.description.split(/(?<=\.)\s/u)[0] ?? capability.description;
  return {
    name: capability.name,
    summary:
      sentence.length > MAX_SUMMARY
        ? `${sentence.slice(0, MAX_SUMMARY)}...`
        : sentence,
  };
}

/** What search_boat_tools says about one tool: its input and result as short types, not schemas. */
function searchResult(capability: Capability): Record<string, unknown> {
  const { description } = capability;
  return {
    name: capability.name,
    toolset: capability.toolset,
    description:
      description.length > MAX_DESCRIPTION
        ? `${description.slice(0, MAX_DESCRIPTION)}...`
        : description,
    input: typeText(capability.inputSchema, INPUT_TYPE),
    returns: capability.returns,
    readOnly: capability.annotations.readOnlyHint === true || undefined,
    destructive: capability.annotations.destructiveHint === true || undefined,
  };
}

/** Search mode: search_boat_tools to find a tool, call_boat_tool to run it. */
export function registerSearchMode(
  server: McpServer,
  api: BoatApi,
  capabilities: readonly Capability[]
): void {
  const byName = new Map(
    capabilities.map((capability) => [capability.name, capability])
  );
  registerSearchTool(server, capabilities, "Then run one with call_boat_tool.");
  server.registerTool(
    "call_boat_tool",
    {
      title: "Call a boat tool",
      description:
        "Run a tool found with search_boat_tools. Pass its exact name and arguments that match its input schema. Ask the user before running a destructive tool.",
      inputSchema: CALL_INPUT,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: true,
      },
    },
    async ({ name, arguments: args = {} }, ctx) => {
      const found = await resolveCall(byName, name, args);
      if ("problem" in found) {
        return errorResult(found.problem);
      }
      return found.capability.run(toRunContext(api, ctx), args);
    }
  );
}

/**
 * Ranks capabilities against a query. A word in the tool's name counts three times, in its title
 * twice, and in its description once; rare words count more than words most tools share.
 */
export function searchCapabilities(
  capabilities: readonly Capability[],
  query: string,
  toolset: string | undefined,
  limit: number
): Capability[] {
  const pool = capabilities.filter(
    (capability) => !toolset || capability.toolset === toolset
  );
  const documents = pool.map((capability) => ({
    capability,
    ...searchText(capability),
  }));
  // Exact tool names come first, so a model can ask for the details of tools it already knows.
  const exact = query
    .split(/[\s,]+/u)
    .flatMap((name) => pool.filter((capability) => capability.name === name));
  const words = queryWords(query);
  const weights = new Map(
    words.map((word) => {
      const holders = documents.filter(
        (doc) => doc.name.includes(word) || doc.text.includes(word)
      ).length;
      return [word, Math.log(1 + documents.length / (1 + holders))];
    })
  );
  const ranked = documents
    .filter((doc) => !exact.includes(doc.capability))
    .map((doc) => ({
      capability: doc.capability,
      score: words.reduce(
        (total, word) => total + hits(doc, word) * (weights.get(word) ?? 0),
        0
      ),
    }))
    .filter(({ score }) => score > 0)
    .toSorted((a, b) => b.score - a.score)
    .map(({ capability }) => capability);
  return [...exact, ...ranked].slice(0, limit);
}

const STOPWORDS = new Set([
  "a",
  "an",
  "and",
  "the",
  "of",
  "to",
  "in",
  "on",
  "for",
  "my",
  "me",
  "it",
  "is",
  "with",
  "take",
  "get",
  "do",
]);

function queryWords(query: string): string[] {
  return query
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((word) => word.length > 1 && !STOPWORDS.has(word));
}

interface SearchText {
  name: string;
  title: string;
  text: string;
}

function searchText(capability: Capability): SearchText {
  // The desktop_ prefix is on every computer tool, so it says nothing about which one fits.
  const name = capability.name.replace(/^desktop_/u, "").replaceAll("_", " ");
  const title = capability.title.toLowerCase();
  return {
    name,
    title,
    text: `${name} ${title} ${capability.description.toLowerCase()}`,
  };
}

function hits(doc: SearchText, word: string): number {
  return (
    (doc.name.includes(word) ? 3 : 0) +
    (doc.title.includes(word) ? 2 : 0) +
    (doc.text.includes(word) ? 1 : 0)
  );
}
