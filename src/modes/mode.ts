export const MODES = ["tools", "search", "code"] as const;
export type Mode = (typeof MODES)[number];
