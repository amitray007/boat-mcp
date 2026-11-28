import { describe, expect, it } from "vitest";

import { runScript } from "../src/modes/script-runner.ts";

const LIMITS = { timeoutMs: 5000, memoryBytes: 32 * 1024 * 1024, maxCalls: 3 };

describe(runScript, () => {
  it("returns the script's value and its logs", async () => {
    const outcome = await runScript(
      'console.log("hi", { a: 1 }); return 6 * 7;',
      () => Promise.resolve(null),
      LIMITS
    );
    expect(outcome).toStrictEqual({ logs: ['hi {"a":1}'], value: 42 });
  });

  it("answers tool calls through the host function", async () => {
    const seen: unknown[] = [];
    const outcome = await runScript(
      "const a = await tools.add({ x: 2 }); const b = await tools.add({ x: a.sum }); return b.sum;",
      (name, args) => {
        seen.push([name, args]);
        return Promise.resolve({ sum: (args as { x: number }).x + 1 });
      },
      LIMITS
    );
    expect(outcome.value).toBe(4);
    expect(seen).toStrictEqual([
      ["add", { x: 2 }],
      ["add", { x: 3 }],
    ]);
  });

  it("lets the script catch a failed tool call", async () => {
    const outcome = await runScript(
      'try { await tools.fail(); } catch (error) { return "caught: " + error.message; }',
      () => Promise.reject(new Error("boom")),
      LIMITS
    );
    expect(outcome.value).toBe("caught: boom");
  });

  it("stops a script that makes too many tool calls", async () => {
    const outcome = await runScript(
      "for (let i = 0; i < 5; i++) { await tools.ping(); }",
      () => Promise.resolve(true),
      LIMITS
    );
    expect(outcome.error).toContain("More than 3 tool calls");
  });

  it("stops a script that runs past its time limit", async () => {
    const outcome = await runScript(
      "while (true) {}",
      () => Promise.resolve(null),
      { ...LIMITS, timeoutMs: 200 }
    );
    expect(outcome.error).toBeDefined();
  });

  it("gives the script no access to the host", async () => {
    const outcome = await runScript(
      "return typeof process + ' ' + typeof require + ' ' + typeof fetch;",
      () => Promise.resolve(null),
      LIMITS
    );
    expect(outcome.value).toBe("undefined undefined undefined");
  });
});
