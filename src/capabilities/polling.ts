import { setTimeout as delay } from "node:timers/promises";

import type { CallToolResult } from "@modelcontextprotocol/server";

import type { RunContext } from "./types.ts";

export const POLL_INTERVAL_MS = 3000;
export const MAX_WAIT_SECONDS = 300;

/**
 * Calls `step` every few seconds. A step returns a tool result to stop, or a progress message
 * to report before the next try.
 */
export async function poll(
  context: RunContext,
  step: (attempt: number) => Promise<CallToolResult | string>,
  attempt = 1
): Promise<CallToolResult> {
  const outcome = await step(attempt);
  if (typeof outcome !== "string") {
    return outcome;
  }
  await context.progress(outcome, attempt);
  await sleep(POLL_INTERVAL_MS, context.signal);
  return poll(context, step, attempt + 1);
}

/** Waits, or returns early when the request is cancelled. */
async function sleep(ms: number, signal: AbortSignal): Promise<void> {
  try {
    await delay(ms, undefined, { signal });
  } catch {
    // Cancelled: the caller checks the signal.
  }
}
