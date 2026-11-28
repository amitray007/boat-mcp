# boat-mcp

An MCP server for [boat.dev](https://boat.dev). Each public boat API operation is a tool, so an MCP client can create sandboxes, run commands, read and write files, open desktops, prompt agents, and manage snapshots.

It runs in two modes:

- **stdio**, on your own computer, for Claude Code, Codex, Cursor, Claude Desktop, and other local clients. You give it a boat API key.
- **HTTP**, on a server, for clients that connect to a URL, such as Claude, ChatGPT, and Grok connectors. Users sign in with boat. The server keeps no tokens.

## Use it locally

1. Create a boat API key. Grant only the actions you want the client to have. For everyday sandbox work:

   ```sh
   boat api-key create boat-mcp --ttl 90d \
     --actions account.read,sandbox.read,sandbox.create,sandbox.update,sandbox.stop,sandbox.resume,sandbox.fork,sandbox.delete-own,exec,file.read,file.write,agent.prompt,desktop,host,snapshot.read,snapshot.write
   ```

2. Add the server to your client.

   Claude Code:

   ```sh
   claude mcp add boat --env BOAT_API_KEY=boat_... -- npx -y boat-mcp
   ```

   Codex (`~/.codex/config.toml`):

   ```toml
   [mcp_servers.boat]
   command = "npx"
   args = ["-y", "boat-mcp"]
   env = { BOAT_API_KEY = "boat_..." }
   ```

   Cursor, Claude Desktop, and other clients with a JSON config:

   ```json
   {
     "mcpServers": {
       "boat": {
         "command": "npx",
         "args": ["-y", "boat-mcp"],
         "env": { "BOAT_API_KEY": "boat_..." }
       }
     }
   }
   ```

A call outside the key's actions returns boat's `403` as a tool error.

## Toolsets

119 of boat's 121 public operations are tools, grouped in toolsets. The default toolsets load 70 tools. Set `BOAT_MCP_TOOLSETS` to a comma list of toolsets, or to `all`.

| Toolset | Tools | Default | Covers |
| --- | --: | :-: | --- |
| `sandboxes` | 17 | yes | Create, list, stop, resume, fork, delete, desktop, public ports, usage |
| `commands` | 7 | yes | Run commands, check status, history, logs, processes |
| `files` | 13 | yes | Read, write, list, search, move, replace, upload and download URLs |
| `agents` | 6 | yes | Prompt the coding agents in a sandbox, steer, interrupt, events |
| `snapshots` | 14 | yes | Saved snapshots, share codes, snapshot files |
| `account` | 13 | yes | Profile, limits, organizations, repositories, secrets, data retention |
| `environments` | 11 |  | Environments, their variables, secret files, and repositories |
| `network` | 2 |  | Sandbox network policy |
| `credentials` | 17 |  | AI credential profiles, keys, accounts, the AI proxy, AI usage |
| `ci` | 5 |  | boat CI overview, jobs, logs |
| `webhooks` | 6 |  | Webhooks and signing secrets |
| `telemetry` | 3 |  | OpenTelemetry export |
| `api_keys` | 5 |  | API keys. Works with an API key only, because an OAuth token cannot manage keys |

Two operations have no tool. `attachCommand` streams output, which a tool call cannot return; use `get_command_status`. `getSnapshotDownload` returns a whole snapshot as a tar archive; use `list_snapshot_files` and `read_snapshot_file`.

Tools that delete carry `destructiveHint`, so clients ask before they run them. boat requires the target ID again in a header for some deletes; the server sends it, because the confirmed tool call is the user's confirmation.

## Host it over HTTP

HTTP mode serves the [Streamable HTTP transport](https://modelcontextprotocol.io/specification/latest/basic/transports) at one URL and acts as an OAuth resource server for boat's own authorization server:

1. A client calls the MCP URL without a token and gets `401` with a `WWW-Authenticate` header.
2. The header points to the server's [RFC 9728](https://datatracker.ietf.org/doc/html/rfc9728) metadata, which names `https://boat.dev` as the authorization server.
3. The client signs the user in at boat.dev with OAuth 2.1 and PKCE. The user picks the scopes, the organization, and the sandboxes on boat's consent screen.
4. The client calls the MCP URL with the boat access token. The server checks the token with boat, then serves the request from a fresh MCP server bound to that token.

The server keeps no tokens, sessions, or user data. It holds a SHA-256 hash of each recently checked token in memory, for `BOAT_MCP_TOKEN_CACHE_SECONDS`. A token revoked inside that window still passes the check, but boat rejects every API call it makes.

Run it with Docker:

```sh
docker build -t boat-mcp .
docker run -p 3000:3000 -e BOAT_MCP_PUBLIC_URL=https://mcp.example.com/mcp boat-mcp
```

Or with Node 24: `BOAT_MCP_PUBLIC_URL=https://mcp.example.com/mcp npx -y boat-mcp serve`.

| Variable | Default | Meaning |
| --- | --- | --- |
| `BOAT_MCP_PUBLIC_URL` | required | Public URL of the MCP endpoint. It is the OAuth resource identifier, and its host is the only `Host` header accepted. |
| `PORT` | `3000` | Listen port |
| `HOST` | `0.0.0.0` | Listen address |
| `BOAT_OAUTH_ISSUER` | `https://boat.dev` | Authorization server. Its RFC 8414 metadata is read at startup. |
| `BOAT_API_URL` | `https://boat.dev/api/v1` | boat API base URL |
| `BOAT_MCP_TOOLSETS` | default toolsets | Toolsets to load |
| `BOAT_MCP_TOKEN_CACHE_SECONDS` | `60` | How long a checked token stays trusted |

The handler in `src/http/handler.ts` is a web-standard `fetch(request)` function, so it also runs on Bun, Deno, and Workers-style runtimes.

### Client registration

boat's authorization server supports PKCE and public clients, but it does not yet offer [Client ID Metadata Documents](https://modelcontextprotocol.io/specification/latest/basic/authorization) or dynamic client registration. Until it does, a client must use a boat OAuth app made for it:

1. Create an OAuth app with the client's redirect URI. For Claude: `boat app create "Claude" --redirect-uri https://claude.ai/api/mcp/auth_callback`.
2. Add the MCP URL as a custom connector, and enter the app's client ID and secret in the connector's advanced OAuth settings.

When boat's authorization server supports Client ID Metadata Documents, clients register themselves and these steps go away. The server needs no change.

### Token audience

The server forwards the user's boat token to the boat API. That fits a deployment that boat runs as part of its own API. A third party that hosts this server receives tokens it can use against the boat API, so its users must trust that host. For your own use, prefer stdio mode with an API key.

## Development

Node 24 and pnpm are pinned in `mise.toml`.

```sh
mise exec -- pnpm install
mise exec -- pnpm check        # lint, types, unused code, unit tests
mise exec -- pnpm build && mise exec -- pnpm smoke
mise exec -- pnpm e2e          # one real sandbox lifecycle; needs BOAT_API_KEY in .env
mise exec -- pnpm sync-openapi --fetch   # refresh the OpenAPI snapshot and regenerate operations
```

After a sync, `pnpm test` names any new boat operation that needs a tool in `src/tools/catalog.ts`.

## License

MIT
