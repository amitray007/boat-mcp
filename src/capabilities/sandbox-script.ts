import { randomUUID } from "node:crypto";

import type { CallToolResult } from "@modelcontextprotocol/server";

import type { BoatApi } from "../boat-api.ts";
import { operation } from "./api.ts";
import { toToolResult } from "./result.ts";

export type ScriptRun =
  | { ok: true; exitCode: number; files: string[] }
  | { ok: false; result: CallToolResult };

/**
 * Runs a shell command in the sandbox with input files at `<base><suffix>`, then reads the output
 * files it wrote (images as base64) and deletes them. Typed text, clipboard contents, and
 * screenshots go through these files, so they never appear in the command line or the output that
 * boat keeps in the sandbox's command history.
 */
export async function runScript(
  api: BoatApi,
  sandboxId: string,
  inputs: Record<string, string>,
  command: (base: string) => string,
  outputs: string[]
): Promise<ScriptRun> {
  const base = `/tmp/boat-mcp-${randomUUID()}`;
  const writes = await Promise.all(
    Object.entries(inputs).map(([suffix, content]) =>
      api.call(operation("writeFile"), {
        sandboxId,
        path: `${base}${suffix}`,
        content,
      })
    )
  );
  const failedWrite = writes.find((written) => !written.ok);
  if (failedWrite) {
    return { ok: false, result: toToolResult(failedWrite) };
  }
  const ran = await api.call(operation("command"), {
    sandboxId,
    command: scriptCommand(command(base), base, Object.keys(inputs)),
    timeoutSeconds: 120,
  });
  if (!ran.ok || ran.body.kind !== "json") {
    return { ok: false, result: toToolResult(ran) };
  }
  const reads = await Promise.all(
    outputs.map((suffix) =>
      api.call(operation("readFile"), {
        sandboxId,
        path: `${base}${suffix}`,
        ...(suffix.endsWith(".jpg") ? { encoding: "base64" } : {}),
      })
    )
  );
  // The temporary files are removed in the background; the result does not wait for it.
  for (const suffix of outputs) {
    api
      .call(operation("deleteFile"), { sandboxId, path: `${base}${suffix}` })
      .catch(ignoreCleanupFailure);
  }
  const failedRead = reads.find(
    (read) => !read.ok || read.body.kind !== "json"
  );
  if (failedRead && outputs.length === 1) {
    return { ok: false, result: toToolResult(failedRead) };
  }
  const { exitCode } = ran.body.value as { exitCode?: number };
  return {
    ok: true,
    exitCode: exitCode ?? -1,
    files: reads.map((read) =>
      read.ok && read.body.kind === "json"
        ? String((read.body.value as { content?: string }).content ?? "")
        : ""
    ),
  };
}

/** Runs `command`, removes the input files, and keeps its exit status. */
function scriptCommand(
  command: string,
  base: string,
  inputs: string[]
): string {
  const cleanup = inputs.map((suffix) => `${base}${suffix}`).join(" ");
  return `${command}; status=$?; rm -f ${cleanup} ${base}.png; exit $status`;
}

/** A few small files left in /tmp do no harm. */
function ignoreCleanupFailure(): void {
  // Nothing to do.
}
