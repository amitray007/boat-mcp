import { apiCapabilities } from "./api.ts";
import { browserCapabilities } from "./browser.ts";
import type { Toolset } from "./catalog.ts";
import { computerCapabilities } from "./computer.ts";
import { withGuards } from "./guards.ts";
import { withHints } from "./hints.ts";
import { withSandboxNames } from "./names.ts";
import type { Capability } from "./types.ts";
import { workflowCapabilities } from "./workflows.ts";

export interface Selection {
  /** Toolsets offered as tools in tools mode. Always within `allowed`. */
  toolsets: readonly Toolset[];
  /** Toolsets the operator allows in any mode. Search and code modes offer all of them. */
  allowed: readonly Toolset[];
  /** Offer only capabilities marked read-only. */
  readOnly: boolean;
}

/** Every capability the server knows: workflows first, then the boat API, the browser, and the desktop. */
export function allCapabilities(): Capability[] {
  return withHints(
    withSandboxNames(
      withGuards([
        ...workflowCapabilities(),
        ...apiCapabilities(),
        ...browserCapabilities(),
        ...computerCapabilities(),
      ])
    )
  );
}

export function selectCapabilities(
  capabilities: readonly Capability[],
  selection: Selection
): Capability[] {
  return capabilities.filter(
    (capability) =>
      selection.toolsets.includes(capability.toolset) &&
      (!selection.readOnly || capability.annotations.readOnlyHint === true)
  );
}
