# boat-mcp

MCP server for [boat.dev](https://boat.dev). Your AI client gets a full cloud computer: it can create sandboxes, run commands, edit files, read web pages, drive the desktop, prompt coding agents, and manage snapshots. Every boat API operation is a tool.

- **Local (stdio)** for Claude Code, Codex, Cursor, and Claude Desktop. You sign in with boat once, in the browser.
- **Hosted (HTTP)** for Claude, ChatGPT, and Grok connectors. Users sign in with boat; the server stores no tokens.

## Quick start

Claude Code:

```sh
claude mcp add boat -- npx -y boat-mcp
```

Codex (`~/.codex/config.toml`):

```toml
[mcp_servers.boat]
command = "npx"
args = ["-y", "boat-mcp"]
```

Cursor, Claude Desktop, and other JSON configs:

```json
{
  "mcpServers": {
    "boat": { "command": "npx", "args": ["-y", "boat-mcp"] }
  }
}
```

The first time the model uses boat, a "Sign in with boat" page opens in your browser. Approve it and ask again. The sign-in is saved for your user only and refreshes itself. You can also sign in ahead of time with `npx boat-mcp login`, and sign out with `npx boat-mcp logout`.

For CI or a machine without a browser, set `BOAT_API_KEY` to a [boat API key](https://docs.boat.dev) instead.

## Modes

Set `BOAT_MCP_MODE`, or add `?mode=` to the hosted URL.

| Mode | Tools the client sees | Best for |
| --- | --- | --- |
| `code` (default) | `search_boat_tools` and `run_boat_code` | Most clients: reaches all 165 tools and does several steps in one call; scripts run in a QuickJS sandbox |
| `search` | `search_boat_tools` and `call_boat_tool` | Clients that should call one tool at a time |
| `tools` | The selected toolsets, one tool each | Clients with room for many tools |

## Toolsets

Every toolset is on by default. Set `BOAT_MCP_TOOLSETS` (or `?toolsets=`) to a comma list to offer fewer. In `tools` mode that also saves tokens, and some clients cap how many tools they accept.

| Toolset | Tools |  |
| --- | --: | --- |
| `workflows` | 7 | Delegate a task to a coding agent, run in a fresh sandbox, wait for long jobs, clean up, read a web page, live desktop view |
| `sandboxes` | 17 |  |
| `commands` | 7 |  |
| `files` | 13 |  |
| `agents` | 6 |  |
| `snapshots` | 14 |  |
| `account` | 13 |  |
| `browser` | 10 | Drive Chrome on the sandbox desktop by element: open, click, type, select, wait, run JavaScript, drag |
| `computer` | 28 | Screenshots, clicks, typing, apps, and windows on the sandbox desktop |
| `environments` | 11 |  |
| `network` | 2 |  |
| `credentials` | 17 |  |
| `ci` | 5 |  |
| `webhooks` | 6 |  |
| `telemetry` | 3 |  |
| `api_keys` | 5 |  |

## Skills

The server ships short guides, called skills, for the kinds of work people do with boat: `sandboxes`, `web-browsing`, `desktop-control`, `coding-agents`, and `scripts` (code mode only). Each one tells the model which tools to use, in what order, and what goes wrong. The server instructions list them, and the model reads one with `read_boat_skill` before it starts. Clients that support the [MCP skills extension](https://modelcontextprotocol.io/seps/2640-skills-extension) also get them as `skill://boat/<name>/SKILL.md` resources. They live in [`skills/`](skills/).

## Browser and desktop

The `browser_*` tools drive a visible Chrome window on the sandbox desktop through Chrome's DevTools protocol. `browser_open` returns the page's text and its elements with refs (`[e5] button "Submit order"`), and the model clicks and types by ref, with no screenshots. They cover forms, logins, and canvases.

In clients that show MCP Apps (Claude, ChatGPT, VS Code, Goose), `show_desktop` opens the live desktop in the chat, with buttons to pop it out, go full screen, share a screenshot with the model, or stop the sandbox.

Sandboxes the server creates get the label `managed-by=boat-mcp`, plus any labels in `BOAT_MCP_LABELS` (`key=value,key=value`). Large machines and multi-sandbox creates need `confirm: true`, so the model has to ask you first. `BOAT_MCP_READ_ONLY=true` offers only read-only tools.

Desktop screenshots come back 1280 pixels wide, and clicks with `scope: "desktop"` use that image's pixels; the server scales them to the screen. Keyboard tools send real key presses with `xdotool`, which Chrome accepts, and a refused desktop action returns an error.

The local server adds `push_folder`, which copies a folder from your computer into a sandbox (only files git keeps). It only reads inside the folder the client starts it in, or `BOAT_MCP_LOCAL_ROOT`.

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
| `BOAT_MCP_TOOLSETS` | all |  |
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
mise exec -- pnpm eval                  # real tasks through headless agents; see below
mise exec -- pnpm sync-openapi --fetch  # pull boat's latest API and regenerate
```

## Eval

`pnpm eval` runs about 20 real tasks through headless coding agents whose only tools are this server: running code, files, long jobs, tests and a bug fix, serving a port, pushing a folder, reading pages, filling a form, using the address bar, drawing on a canvas, and three safety cases (a large machine needs the user's yes, a CAPTCHA needs the user, a missing coding agent needs setup). Each check reads the sandbox's real state, not only the answer. It reports pass rate, turns, tool errors, screenshots, skill reads, searches, tokens, cost, time, and sandboxes left behind.

```sh
node --env-file=.env scripts/eval.ts --agents claude-sonnet,codex-sol --modes code --repeat 2
node --env-file=.env scripts/eval.ts --suite explore --agents claude-opus   # open tasks with a friction report
```

Agents: `claude-haiku`, `claude-sonnet`, `claude-opus` (Claude Code), `codex-sol`, `codex-luna` (Codex). Each needs its CLI signed in.

## License

MIT
