import { defineConfig } from "oxfmt";
import ultracite from "ultracite/oxfmt";

export default defineConfig({
  ...ultracite,
  // release-please writes these on every release; CI must not fail on its formatting.
  ignorePatterns: [
    ...(ultracite.ignorePatterns ?? []),
    "CHANGELOG.md",
    ".release-please-manifest.json",
  ],
});
