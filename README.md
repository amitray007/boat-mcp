# boat-mcp

An MCP server for [boat.dev](https://boat.dev). It lets an AI client work with boat sandboxes the way you would from the boat CLI: create a VM, run commands in it, read and write its files, open its desktop, prompt the coding agents inside it, and snapshot it when you're done.

Every public boat API operation is a tool (119 of 121; the two exceptions are listed under [Toolsets](#toolsets)). The tools come from boat's OpenAPI document, so the descriptions your model reads are boat's own.

You can run it two ways:

- On your computer, over stdio, for Claude Code, Codex, Cursor, Claude Desktop, and other local clients. It uses a boat API key.
- On a server, over HTTP, for clients that connect to a URL, like Claude, ChatGPT, and Grok connectors. Each user signs in with their own boat account, and the server keeps no tokens.

## Quick start

> boat-mcp isn't on npm yet. Until the first release, build it from source (see [Development](#development)) and use `node /path/to/boat-mcp/dist/cli.js` wherever the examples below say `npx -y boat-mcp`.

First, create a boat API key. Give it only what you want the model to be able to do. This set covers everyday sandbox work and lets the model delete only the sandboxes it created:

```sh
boat api-key create boat-mcp --ttl 90d \
  --actions account.read,sandbox.read,sandbox.create,sandbox.update,sandbox.stop,sandbox.resume,sandbox.fork,sandbox.delete-own,exec,file.read,file.write,agent.prompt,desktop,host,snapshot.read,snapshot.write
```

Then add the server to your client.

### Claude Code

```sh
claude mcp add boat --env BOAT_API_KEY=boat_... -- npx -y boat-mcp
```

### Codex

In `~/.codex/config.toml`:

```toml
[mcp_servers.boat]
command = "npx"
args = ["-y", "boat-mcp"]
env = { BOAT_API_KEY = "boat_..." }
```

### Cursor, Claude Desktop, and other JSON configs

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

Now ask for something like "start a small sandbox, clone github.com/you/app, run the tests, and delete it when they pass." If the model tries something the key doesn't allow, boat answers `403` and the model sees that as a tool error.

## Toolsets

Loading all 119 tools would crowd a model's context, so tools come in toolsets. Six load by default, 70 tools in all. To change that, set `BOAT_MCP_TOOLSETS` to a comma-separated list, or to `all`.

| Toolset | Tools | Default | What's in it |
| --- | --: | :-: | --- |
| `sandboxes` | 17 | yes | Create, list, stop, resume, fork, delete; desktop, public ports, usage |
| `commands` | 7 | yes | Run commands, check on them, history, logs, processes |
| `files` | 13 | yes | Read, write, list, search, move, replace; upload and download links |
| `agents` | 6 | yes | Prompt the coding agents in a sandbox, steer or interrupt them |
| `snapshots` | 14 | yes | Saved snapshots, share codes, files inside snapshots |
| `account` | 13 | yes | Profile, limits, organizations, repositories, secrets, data retention |
| `environments` | 11 |  | Environments and their variables, secret files, and repositories |
| `network` | 2 |  | Sandbox network policy |
| `credentials` | 17 |  | AI credential profiles, keys and accounts, the AI proxy, AI usage |
| `ci` | 5 |  | boat CI jobs and logs |
| `webhooks` | 6 |  | Webhooks and their signing secrets |
| `telemetry` | 3 |  | OpenTelemetry export |
| `api_keys` | 5 |  | API keys (needs an API key; an OAuth token can't manage keys) |

Two operations have no tool. `attachCommand` streams a command's output as it runs, and a tool call can only answer once, so use `get_command_status` instead. `getSnapshotDownload` returns a whole snapshot as a tar archive, which is too big for a tool result; use `list_snapshot_files` and `read_snapshot_file`.

Tools that delete things are marked destructive, so clients ask you before running them. Some boat deletes also want the target ID repeated in a header as a safety check. boat-mcp fills that in for you, since you already confirmed the call.

## Hosting it

The HTTP mode is for running boat-mcp as a connector that anyone can add by URL. It was built so boat could run it as part of its own API, and it follows the [MCP authorization spec](https://modelcontextprotocol.io/specification/latest/basic/authorization): the server is an OAuth resource server, and boat.dev is the authorization server.

### How sign-in works

1. The client calls the MCP URL without a token. The server answers `401`, and its `WWW-Authenticate` header points to the server's [RFC 9728](https://datatracker.ietf.org/doc/html/rfc9728) metadata.
2. That metadata names `https://boat.dev` as the authorization server.
3. The client sends the user to boat.dev to sign in, using OAuth 2.1 with PKCE. On boat's consent screen, the user picks the permissions, the organization, and even specific sandboxes.
4. The client calls the MCP URL again with the boat access token. The server checks the token with boat and serves the request from a fresh MCP server bound to that token.

The server never sees a password, never issues a token, and never writes one down. It remembers a SHA-256 hash of each recently checked token in memory for `BOAT_MCP_TOKEN_CACHE_SECONDS`, so a burst of tool calls costs one check. A token revoked inside that window still gets past the check, but boat rejects every API call it makes.

### Running it

With Docker:

```sh
docker build -t boat-mcp .
docker run -p 3000:3000 -e BOAT_MCP_PUBLIC_URL=https://mcp.example.com/mcp boat-mcp
```

With Node 24:

```sh
BOAT_MCP_PUBLIC_URL=https://mcp.example.com/mcp npx -y boat-mcp serve
```

| Variable | Default | What it does |
| --- | --- | --- |
| `BOAT_MCP_PUBLIC_URL` | required | The public URL of the MCP endpoint. Clients use it as the OAuth resource, and requests for any other host are refused. |
| `PORT` | `3000` | Port to listen on |
| `HOST` | `0.0.0.0` | Address to listen on |
| `BOAT_OAUTH_ISSUER` | `https://boat.dev` | The authorization server. Its metadata is read once at startup. |
| `BOAT_API_URL` | `https://boat.dev/api/v1` | The boat API |
| `BOAT_MCP_TOOLSETS` | the six defaults | Toolsets to load |
| `BOAT_MCP_TOKEN_CACHE_SECONDS` | `60` | How long a checked token is trusted before it's checked again |

The request handler in `src/http/handler.ts` is a plain `fetch(request)` function, so you can also mount it on Bun, Deno, or a Workers-style runtime.

### Registering clients

boat's authorization server already handles PKCE and public clients. What it doesn't do yet is let clients register themselves, through either [Client ID Metadata Documents](https://modelcontextprotocol.io/specification/latest/basic/authorization) or dynamic client registration. Until it does, each client needs a boat OAuth app made for it. For Claude:

1. Create the app with Claude's redirect URI:

   ```sh
   boat app create "Claude" --redirect-uri https://claude.ai/api/mcp/auth_callback
   ```

2. In Claude, add the MCP URL as a custom connector and enter the app's client ID and secret under the advanced OAuth settings.

Once boat supports Client ID Metadata Documents, clients register on their own, these steps go away, and the server doesn't change.

### Who should host it

The server passes each user's boat token on to the boat API. When boat runs the server, that's boat handling its own tokens. When anyone else runs it, users are handing that host a token that works against their boat account, so they need to trust the host. If you just want boat in your own client, use the stdio mode with an API key.

## Development

Node 24 and pnpm are pinned in `mise.toml`.

```sh
mise exec -- pnpm install
mise exec -- pnpm check                 # lint, types, unused code, unit tests
mise exec -- pnpm build
mise exec -- pnpm smoke                 # starts the built server and lists its tools
mise exec -- pnpm e2e                   # one real sandbox lifecycle; needs BOAT_API_KEY in .env
mise exec -- pnpm sync-openapi --fetch  # pull boat's latest OpenAPI document and regenerate
```

When boat adds an API operation, run the sync, and `pnpm test` will name the operation until it has a tool in `src/tools/catalog.ts`.

## License

MIT
