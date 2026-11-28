import { spawn } from "node:child_process";

/**
 * Opens a URL in the default browser. Best effort: on a machine with no browser the URL still
 * reaches the user through the error message and stderr.
 */
export function openBrowser(url: string): void {
  console.error(`boat-mcp: sign in with boat at ${url}`);
  const [command, args] = opener(url);
  try {
    const child = spawn(command, args, { detached: true, stdio: "ignore" });
    child.on("error", noOpener);
    child.unref();
  } catch {
    // No opener on this machine; the URL is in the message.
  }
}

function opener(url: string): [string, string[]] {
  if (process.platform === "darwin") {
    return ["open", [url]];
  }
  if (process.platform === "win32") {
    return ["cmd", ["/c", "start", "", url]];
  }
  return ["xdg-open", [url]];
}

function noOpener(): void {
  // No browser opener on this machine; the URL is in the message and on stderr.
}
