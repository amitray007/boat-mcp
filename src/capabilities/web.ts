import type { BoatApi } from "../boat-api.ts";
import { operation } from "./api.ts";
import { callDriver } from "./computer.ts";
import { errorResult, toToolResult } from "./result.ts";
import type { Capability } from "./types.ts";

const MAX_TEXT = 20_000;
const MAX_LINKS = 60;

// Runs on the sandbox: reads Chrome's rendered DOM from stdin and prints the title, the visible
// text, and the links as JSON. Python's standard library only, so any sandbox image can run it.
const EXTRACT = String.raw`
import html.parser, json, sys, urllib.parse
SKIP = {"script", "style", "noscript", "svg", "template", "head"}
BLOCK = {"p", "div", "li", "tr", "br", "h1", "h2", "h3", "h4", "h5", "h6", "section", "article", "header", "footer", "pre", "blockquote", "td", "th"}
class Page(html.parser.HTMLParser):
    def __init__(self):
        super().__init__()
        self.title, self.parts, self.links, self.skip, self.in_title, self.href, self.link_text = "", [], [], 0, False, None, []
    def handle_starttag(self, tag, attrs):
        if tag in SKIP: self.skip += 1
        if tag == "title": self.in_title = True
        if tag in BLOCK: self.parts.append("\n")
        if tag == "a": self.href, self.link_text = dict(attrs).get("href"), []
    def handle_endtag(self, tag):
        if tag in SKIP and self.skip: self.skip -= 1
        if tag == "title": self.in_title = False
        if tag in BLOCK: self.parts.append("\n")
        if tag == "a" and self.href:
            self.links.append({"text": " ".join("".join(self.link_text).split()), "href": urllib.parse.urljoin(sys.argv[1], self.href)})
            self.href = None
    def handle_data(self, data):
        if self.in_title: self.title += data
        if self.skip: return
        self.parts.append(data)
        if self.href: self.link_text.append(data)
page = Page()
page.feed(sys.stdin.read())
lines = [" ".join(line.split()) for line in "".join(page.parts).split("\n")]
text = "\n".join(line for line in lines if line)
print(json.dumps({"url": sys.argv[1], "title": " ".join(page.title.split()), "text": text[:${MAX_TEXT}], "truncated": len(text) > ${MAX_TEXT}, "links": page.links[:${MAX_LINKS}]}))
`;

/**
 * Reads a web page with Chrome on the sandbox. The desktop driver's browser tools need an
 * accessibility bus and a consent grant that boat sandboxes do not have, so this uses headless
 * Chrome for reading and the desktop only to show the page.
 */
export function readWebPage(): Capability {
  return {
    name: "read_web_page",
    title: "Read a web page",
    description: `Open a URL in Chrome on the sandbox and return the page's title, visible text (up to ${MAX_TEXT} characters), and links, after JavaScript runs. Pass openOnDesktop: true to also show the page on the sandbox desktop. To click or type on a page, open it on the desktop and use the desktop_* tools.`,
    toolset: "workflows",
    inputSchema: {
      type: "object",
      properties: {
        sandboxId: { type: "string", description: "Sandbox id." },
        url: { type: "string", description: "An http or https URL." },
        openOnDesktop: {
          type: "boolean",
          description: "Also open the page in Chrome on the desktop.",
        },
      },
      required: ["sandboxId", "url"],
    },
    returns: `{ url: string; title: string; text: string; truncated: boolean; links: { text: string; href: string }[] }`,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: true,
    },
    run: async ({ api }, input) => {
      const url = webUrl(String(input.url));
      if (!url) {
        return errorResult("Pass an http or https URL.");
      }
      const sandboxId = String(input.sandboxId);
      const [page] = await Promise.all([
        api.call(operation("command"), {
          sandboxId,
          command: readCommand(url),
          timeoutSeconds: 90,
        }),
        input.openOnDesktop === true
          ? openOnDesktop(api, sandboxId, url)
          : undefined,
      ]);
      if (!page.ok || page.body.kind !== "json") {
        return toToolResult(page);
      }
      const { exitCode, stdout, stderr } = page.body.value as Record<
        string,
        string | number
      >;
      if (exitCode !== 0) {
        return errorResult(
          `Chrome could not read the page (exit ${exitCode}): ${String(stderr).trim().slice(-500)}`
        );
      }
      return { content: [{ type: "text", text: String(stdout).trim() }] };
    },
  };
}

function webUrl(raw: string): string | undefined {
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}

export function readCommand(url: string): string {
  const quoted = `'${url.replaceAll("'", "'\\''")}'`;
  const script = Buffer.from(EXTRACT).toString("base64");
  // A profile per call: Chrome refuses a profile another read is using (exit 21).
  return `set -o pipefail; profile=$(mktemp -d /tmp/boat-mcp-headless-XXXXXX); trap 'rm -rf "$profile"' EXIT; timeout 60 google-chrome --headless=new --disable-gpu --no-first-run --user-data-dir="$profile" --dump-dom ${quoted} 2>/dev/null | python3 -c "$(echo ${script} | base64 -d)" ${quoted}`;
}

function openOnDesktop(api: BoatApi, sandboxId: string, url: string) {
  return callDriver(api, sandboxId, "launch_app", { urls: [url] });
}
