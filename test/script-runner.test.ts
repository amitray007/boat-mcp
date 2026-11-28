import { describe, expect, it } from "vitest";

import { runScript } from "../src/modes/script-runner.ts";

const LIMITS = {
  timeoutMs: 5000,
  cpuMs: 1000,
  memoryBytes: 32 * 1024 * 1024,
  maxCalls: 3,
  maxLogs: 5,
};

const noCall = () => Promise.resolve(null);

describe(runScript, () => {
  it("returns the script's value and its logs", async () => {
    const outcome = await runScript(
      'console.log("hi", { a: 1 }); return 6 * 7;',
      () => Promise.resolve(null),
      LIMITS
    );
    expect(outcome).toStrictEqual({ logs: ['hi {"a":1}'], value: 42 });
  });

  it("names the script line of a syntax or runtime error", async () => {
    const [syntax, runtime] = await Promise.all([
      runScript("const a = 1;\nconst b = {;", noCall, LIMITS),
      runScript("const a = 1;\nnull.b;", noCall, LIMITS),
    ]);
    expect([syntax.error, runtime.error]).toStrictEqual([
      expect.stringMatching(/\(line 2\)$/u),
      "cannot read property 'b' of null (line 2)",
    ]);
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
      { ...LIMITS, timeoutMs: 200, cpuMs: 10_000 }
    );
    expect(outcome.error).toBe("The script ran out of time.");
  });

  it("stops a busy script after its CPU budget, counted across tool calls", async () => {
    const started = Date.now();
    const outcome = await runScript(
      "for (;;) { const end = Date.now() + 100; while (Date.now() < end) {} await tools.ping(); }",
      () => Promise.resolve(true),
      { ...LIMITS, cpuMs: 300, maxCalls: 100 }
    );
    expect(outcome.error).toBe("The script used more than 300 ms of CPU.");
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("stops cleanly when time runs out while a tool call is pending", async () => {
    const outcome = await runScript(
      "await tools.slow(); return 1;",
      () => Promise.withResolvers<never>().promise,
      { ...LIMITS, timeoutMs: 100 }
    );
    expect(outcome.error).toBe("The script ran out of time.");
  });

  it("waits with sleep without using the CPU budget", async () => {
    const outcome = await runScript(
      "const start = Date.now(); await sleep(300); return Date.now() - start >= 250;",
      () => Promise.resolve(null),
      { ...LIMITS, cpuMs: 100 }
    );
    expect(outcome.value).toBeTruthy();
  });

  it("caps the logs it keeps", async () => {
    const outcome = await runScript(
      'for (let i = 0; i < 8; i++) console.log("x".repeat(3000));',
      () => Promise.resolve(null),
      LIMITS
    );
    expect(outcome.logs).toHaveLength(6);
    expect(outcome.logs[0]).toHaveLength(2000 + "... (cut)".length);
    expect(outcome.logs.at(-1)).toBe("(3 more log lines dropped)");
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
