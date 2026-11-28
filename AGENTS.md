# boat-mcp

A generic, open-source MCP server for the boat.dev API. Every public boat API operation is a tool. Node 24 and pnpm, pinned in `mise.toml`.

Check command: `mise exec -- pnpm check` (Ultracite lint, tsc, Knip, Vitest). CI also runs `pnpm build` and `pnpm smoke`. `pnpm e2e` runs one real sandbox lifecycle against boat; it needs `BOAT_API_KEY` in `.env` and costs a few seconds of a small sandbox.

Commits and PR titles are Conventional Commits. Never publish to npm by hand.

## Invariants

- `src/generated/operations.ts` comes from `openapi/boat-v1.yaml` through `pnpm sync-openapi` (`--fetch` refreshes the snapshot first). Never edit it by hand.
- Every public operation has a tool in `src/tools/catalog.ts` or an entry with a reason in `EXCLUDED`. `test/tools.test.ts` fails when the API gains an operation with neither.
- Tools are data: a catalog entry plus the generated operation. Add custom tool logic only when one API operation cannot do the job.
- Never log or return tokens or request headers. The HTTP mode keeps only token hashes, in memory, for the verifier's cache window.
- The HTTP mode is a resource server for boat's own authorization server. Do not add an authorization server, token storage, or token exchange to this repository.
- Keep the code generic: no account, sandbox, or company names in code, docs, or tests.

## Layout

- `src/boat-api.ts`: the one HTTP client. Splits flat tool input into path, query, and body; reads JSON, NDJSON, text, and binary responses; normalizes boat's error envelope.
- `src/tools/catalog.ts`: tool name and toolset per operation. `src/tools/api-tools.ts` turns catalog entries into MCP tools; `src/tools/result.ts` turns API results into tool results.
- `src/server.ts`: builds an `McpServer` for one token. `src/cli.ts` runs it over stdio, or over HTTP with `serve`.
- `src/http/handler.ts`: the Streamable HTTP fetch handler. An OAuth resource server only: it publishes RFC 9728 metadata naming boat's authorization server, checks bearer tokens with `src/http/token-verifier.ts`, and builds a fresh server per request. It never issues or stores tokens.
- `scripts/`: OpenAPI sync, smoke test, live e2e test.
