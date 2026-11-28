# boat-mcp

A generic, open-source MCP server for the boat.dev API. Every public boat API operation is a tool. Node 24 and pnpm, pinned in `mise.toml`.

Check command: `mise exec -- pnpm check` (Ultracite lint, tsc, Knip, Vitest). CI also runs `pnpm build` and `pnpm smoke`. `pnpm e2e` runs one real sandbox lifecycle against boat; it needs `BOAT_API_KEY` in `.env` and costs a few seconds of a small sandbox. `pnpm eval` (`scripts/eval.ts`, tasks in `scripts/eval/tasks.ts`) runs real tasks through headless Claude Code and Codex (`--agents`) and checks the sandbox's real state; run it before and after changing tool descriptions, skills, instructions, or search results. It copies the build to `.eval/builds/` first, so rebuilding during a run is safe. Results and traces go to `.eval/`. When a check fails, read the trace before changing the server: the check itself can be wrong.

Commits and PR titles are Conventional Commits. Never publish to npm by hand.

## Invariants

- `src/generated/operations.ts` comes from `openapi/boat-v1.yaml` through `pnpm sync-openapi` (`--fetch` refreshes the snapshot first). Never edit it by hand.
- Every public operation has a tool in `src/capabilities/catalog.ts` or an entry with a reason in `EXCLUDED`. `test/catalog.test.ts` fails when the API gains an operation with neither.
- API tools are data: a catalog entry plus the generated operation. Add a workflow capability only when one API operation cannot do the job. Every capability must work in all three modes.
- Code mode runs model-written JavaScript. Keep it in QuickJS with only the `tools` bridge and `console`; never give scripts host, network, or file access.
- Never log or return tokens or request headers. The stdio sign-in keeps tokens only in the credentials file (`src/auth/store.ts`, mode 0600) and in memory. The HTTP mode keeps only token hashes, in memory, for the verifier's cache window.
- The HTTP mode is a resource server for boat's own authorization server. Do not add an authorization server, token storage, or token exchange to this repository.
- Tools that read this computer's files (`src/capabilities/local.ts`) are stdio only and stay inside the local root. Skip symlinks; never follow a path outside it.
- Keep the code generic: no account, sandbox, or company names in code, docs, or tests.

## Layout

- `src/boat-api.ts`: the one HTTP client. Splits flat tool input into path, query, and body; reads JSON, NDJSON, text, and binary responses; normalizes boat's error envelope.
- `src/capabilities/`: everything the server can do, as `Capability` objects (`types.ts`). `api.ts` makes one per catalogued operation (`catalog.ts`), `browser.ts` drives a Chrome window on the desktop through the DevTools protocol with `assets/browser-agent.mjs`, which runs in the sandbox (`sandbox-script.ts` moves arguments and results through temporary files), `computer.ts` bridges the sandbox's Cua Driver through `cua-driver call`, `desktop-input.ts` fixes what the driver gets wrong on boat's X11 desktop (keys through `xdotool`, 1280-wide desktop screenshots with coordinate scaling), `workflows.ts` holds multi-call tools, `web.ts` reads pages with headless Chrome (the driver's browser tools refuse on boat sandboxes), `local.ts` holds stdio-only tools such as `push_folder`, `delegate.ts` hands a task to a coding agent and collects its reply and changed files, `polling.ts` holds the shared wait loop, `guards.ts` adds the managed label and cost confirmation, and `hints.ts` adds warnings to results where models go wrong, such as a backgrounded process in `run_command`. `result.ts` shapes results.
- `src/modes/`: how capabilities reach a client. `tools.ts` registers each as a tool, `search.ts` offers `search_boat_tools` and `call_boat_tool`, `code.ts` offers `run_boat_code`, which runs scripts in QuickJS (`script-runner.ts`). `signature.ts` renders schemas as short TypeScript-style types for search results. `src/instructions.ts` stays under 2,000 characters, because some clients cut longer instructions; it lists the skills and the common tools.
- `src/auth/`: "Sign in with boat" for the stdio server. `sign-in.ts` runs PKCE through a loopback redirect (RFC 8252), `session.ts` is the token source the API client uses (saved sign-in, refresh, browser sign-in on first use), `store.ts` holds the credentials file. The client ID in `src/config.ts` is boat-mcp's public OAuth app (no secret).
- `skills/` and `src/skills.ts`: the skills, one folder each with a `SKILL.md`. They are served over the MCP skills extension (SEP-2640) and through `read_boat_skill`. A skill with `metadata.modes` in its frontmatter is served only in those modes. `test/skills.test.ts` checks that every tool a skill names exists. Change a skill when an eval shows models misusing a tool.
- `src/server.ts`: builds an `McpServer` for one token and mode. `src/cli.ts` runs it over stdio, or over HTTP with `serve`. `src/ui/desktop-app.ts` is the MCP Apps view for `show_desktop` and its app-only `desktop_view_action` tool, which stdio offers only to clients that declare the `io.modelcontextprotocol/ui` extension; `src/resources.ts` exposes sandbox files.
- `src/http/handler.ts`: the Streamable HTTP fetch handler. An OAuth resource server only: it publishes RFC 9728 metadata naming boat's authorization server, checks bearer tokens with `src/http/token-verifier.ts`, and builds a fresh server per request. `?mode=` and `?toolsets=` on the URL choose the presentation per connection.
- `src/generated/`: `operations.ts` from boat's OpenAPI document, and `cua-driver-tools.json`, a snapshot of the driver's tool list (driver 0.23.2).
- `scripts/`: OpenAPI sync, smoke test, live e2e test, model eval.
