import type { ServerContext } from "@modelcontextprotocol/server";

import type { BoatApi } from "../boat-api.ts";
import type { RunContext } from "../capabilities/types.ts";

/** Builds a capability's run context from the SDK's request context. */
export function toRunContext(api: BoatApi, ctx: ServerContext): RunContext {
  const progressToken = ctx.mcpReq._meta?.progressToken;
  return {
    api,
    signal: ctx.mcpReq.signal,
    progress: async (message, done, total) => {
      if (progressToken === undefined) {
        return;
      }
      await ctx.mcpReq.notify({
        method: "notifications/progress",
        params: {
          progressToken,
          progress: done ?? 0,
          ...(total ? { total } : {}),
          message,
        },
      });
    },
  };
}
