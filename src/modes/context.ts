import type { ServerContext } from "@modelcontextprotocol/server";

import type { BoatApi } from "../boat-api.ts";
import type { RunContext } from "../capabilities/types.ts";

/** Builds a capability's run context from the SDK's request context. */
export function toRunContext(api: BoatApi, ctx: ServerContext): RunContext {
  const progressToken = ctx.mcpReq._meta?.progressToken;
  // MCP requires each progress value for a request to be larger than the one before.
  let lastProgress = 0;
  return {
    api,
    signal: ctx.mcpReq.signal,
    progress: async (message, done, total) => {
      if (progressToken === undefined) {
        return;
      }
      lastProgress = Math.max(done ?? 0, lastProgress + 1);
      await ctx.mcpReq.notify({
        method: "notifications/progress",
        params: {
          progressToken,
          progress: lastProgress,
          ...(total ? { total } : {}),
          message,
        },
      });
    },
  };
}
