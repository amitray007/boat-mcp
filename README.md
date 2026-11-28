# boat-mcp

MCP server for [boat.dev](https://boat.dev). Your AI client gets a full cloud computer: it can create sandboxes, run commands, edit files, drive the desktop and Chrome, prompt coding agents, and manage snapshots. Every boat API operation is a tool.

- **Local (stdio)** for Claude Code, Codex, Cursor, and Claude Desktop, with a boat API key.
- **Hosted (HTTP)** for Claude, ChatGPT, and Grok connectors. Users sign in with boat; the server stores no tokens.

## Quick start

Create an API key with the actions you want to allow:

```sh
boat api-key create boat-mcp --ttl 90d \
  --actions account.read,sandbox.read,sandbox.create,sandbox.update,sandbox.stop,sandbox.resume,sandbox.fork,sandbox.delete-own,exec,file.read,file.write,agent.prompt,desktop,host,snapshot.read,snapshot.write
```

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

Cursor, Claude Desktop, and other JSON configs:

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

## Modes

Set `BOAT_MCP_MODE`, or add `?mode=` to the hosted URL.

| Mode | Tools the client sees | Best for |
| --- | --- | --- |
| `code` (default) | `search_tools` and `execute_code` | Most clients: reaches all 162 tools and does several steps in one call; scripts run in a QuickJS sandbox |
| `search` | `search_tools` and `call_tool` | Clients that should call one tool at a time |
| `tools` | The selected toolsets, one tool each | Clients with room for many tools |

## Toolsets

In `tools` mode, the defaults load 75 tools. Set `BOAT_MCP_TOOLSETS` (or `?toolsets=`) to a comma list, or `all`.

| Toolset | Tools | Default |  |
| --- | --: | :-: | --- |
| `workflows` | 5 | yes | Run in a fresh sandbox, wait for long jobs, clean up, live desktop view |
| `sandboxes` | 17 | yes |  |
| `commands` | 7 | yes |  |
| `files` | 13 | yes |  |
| `agents` | 6 | yes |  |
| `snapshots` | 14 | yes |  |
| `account` | 13 | yes |  |
| `computer` | 38 |  | Screenshots, clicks, typing, apps, and Chrome on the sandbox desktop |
| `environments` | 11 |  |  |
| `network` | 2 |  |  |
| `credentials` | 17 |  |  |
| `ci` | 5 |  |  |
| `webhooks` | 6 |  |  |
| `telemetry` | 3 |  |  |
| `api_keys` | 5 |  |  |

Sandboxes the server creates get the label `managed-by=boat-mcp`. Large machines and multi-sandbox creates need `confirm: true`, so the model has to ask you first. `BOAT_MCP_READ_ONLY=true` offers only read-only tools.

## Hosting

```sh
docker build -t boat-mcp .
docker run -p 3000:3000 -e BOAT_MCP_PUBLIC_URL=https://mcp.example.com/mcp boat-mcp
```

The server is an OAuth resource server. Clients discover boat.dev as the authorization server, sign the user in there, and send the boat token with each request.

| Variable | Default |  |
| --- | --- | --- |
| `BOAT_MCP_PUBLIC_URL` | required | Public URL of the MCP endpoint |
| `PORT` | `3000` |  |
| `BOAT_MCP_TOOLSETS` | defaults |  |
| `BOAT_MCP_SCOPES` | everyday sandbox set | Scopes clients request at sign-in |
| `BOAT_OAUTH_ISSUER` | `https://boat.dev` |  |
| `BOAT_API_URL` | `https://boat.dev/api/v1` |  |
| `BOAT_MCP_TOKEN_CACHE_SECONDS` | `60` | How long a checked token is trusted |

boat doesn't support client self-registration yet, so each client needs its own boat OAuth app. For Claude:

```sh
boat app create "Claude" --redirect-uri https://claude.ai/api/mcp/auth_callback
```

Then enter the client ID and secret in Claude's custom connector settings.

Hosting it means users trust you with their boat tokens. For personal use, run it locally.

## Development

```sh
mise exec -- pnpm install
mise exec -- pnpm check                 # lint, types, tests
mise exec -- pnpm e2e                   # real sandbox lifecycle; needs BOAT_API_KEY in .env
mise exec -- pnpm sync-openapi --fetch  # pull boat's latest API and regenerate
```

## License

MIT
