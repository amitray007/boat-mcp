import { setTimeout as delay } from "node:timers/promises";

import { getQuickJS } from "quickjs-emscripten";
import type {
  QuickJSContext,
  QuickJSDeferredPromise,
  QuickJSHandle,
  QuickJSRuntime,
} from "quickjs-emscripten";

export interface ScriptLimits {
  /** Wall-clock time for the whole script, tool calls included. */
  timeoutMs: number;
  /**
   * CPU time the script's own code may use, summed over every time it runs between tool calls.
   * QuickJS runs on the server's event loop, so this bounds how long one script can stall it.
   */
  cpuMs: number;
  memoryBytes: number;
  maxCalls: number;
  maxLogs: number;
}

export interface ScriptOutcome {
  logs: string[];
  /** The script's return value, as JSON-compatible data. */
  value?: unknown;
  error?: string;
}

/** Answers one `await tools.<name>(args)` call from the script. Throw to reject it in the script. */
export type HostCall = (name: string, args: unknown) => Promise<unknown>;

const MAX_LOG_CHARS = 2000;

// The script sees `tools` and `console`. Each tool call crosses into the host as JSON text.
const PRELUDE = `
const console = { log: (...parts) => __log(parts.map((part) => typeof part === "string" ? part : JSON.stringify(part)).join(" ")) };
console.error = console.log;
const tools = new Proxy({}, { get: (_, name) => async (args = {}) => JSON.parse(await __call(String(name), JSON.stringify(args))) });
const sleep = (ms) => __sleep(Number(ms) || 0);
const setTimeout = (fn, ms) => { sleep(ms).then(fn); };
`;

/** Longest single sleep() a script may ask for. Waiting costs no CPU budget. */
const MAX_SLEEP_MS = 60_000;

interface Session {
  runtime: QuickJSRuntime;
  vm: QuickJSContext;
  limits: ScriptLimits;
  logs: string[];
  droppedLogs: number;
  /** Handles to dispose at the end, even when the script stops mid-call. */
  handles: { alive: boolean; dispose: () => void }[];
  calls: number;
  cpuUsed: number;
  /** When the current run of script code started, or undefined while the host has control. */
  sliceStart?: number;
  /** Rejects when the script must stop: out of time or out of CPU. */
  stopped: PromiseWithResolvers<never>;
  stopReason?: string;
}

/**
 * Runs untrusted JavaScript in a QuickJS WebAssembly sandbox. The script has no network, file
 * system, or host access: only `tools.<name>(args)`, answered by `call`, and `console.log`.
 * The code runs as the body of an async function, so it can `await` and `return`.
 */
export async function runScript(
  code: string,
  call: HostCall,
  limits: ScriptLimits
): Promise<ScriptOutcome> {
  const quickjs = await getQuickJS();
  const runtime = quickjs.newRuntime();
  runtime.setMemoryLimit(limits.memoryBytes);
  const session: Session = {
    runtime,
    vm: runtime.newContext(),
    limits,
    logs: [],
    droppedLogs: 0,
    handles: [],
    calls: 0,
    cpuUsed: 0,
    stopped: Promise.withResolvers<never>(),
  };
  // The race in evaluate may finish first; this keeps a later stop from being an unhandled rejection.
  session.stopped.promise.catch(handledElsewhere);
  const deadline = Date.now() + limits.timeoutMs;
  runtime.setInterruptHandler(() => shouldStop(session, deadline));
  const timer = setTimeout(
    () => stop(session, "The script ran out of time."),
    limits.timeoutMs
  );

  try {
    installHostFunctions(session, call);
    return await evaluate(session, code);
  } catch (error) {
    return {
      logs: logsOf(session),
      error: session.stopReason ?? located(error),
    };
  } finally {
    clearTimeout(timer);
    // Handles still alive after a stop would make the runtime abort on dispose.
    for (const handle of session.handles) {
      if (handle.alive) {
        handle.dispose();
      }
    }
    session.vm.dispose();
    runtime.dispose();
  }
}

/** Called by QuickJS while script code runs. Returning true throws an uncatchable interrupt. */
function shouldStop(session: Session, deadline: number): boolean {
  if (session.stopReason) {
    return true;
  }
  if (session.sliceStart === undefined) {
    return false;
  }
  const used = session.cpuUsed + (performance.now() - session.sliceStart);
  if (used > session.limits.cpuMs) {
    stop(
      session,
      `The script used more than ${session.limits.cpuMs} ms of CPU.`
    );
  } else if (Date.now() > deadline) {
    stop(session, "The script ran out of time.");
  }
  return session.stopReason !== undefined;
}

function stop(session: Session, reason: string): void {
  session.stopReason ??= reason;
  session.stopped.reject(new Error(session.stopReason));
}

/** Runs script code, counting the time against the CPU budget. */
function inVm<T>(session: Session, enter: () => T): T {
  session.sliceStart = performance.now();
  try {
    return enter();
  } finally {
    session.cpuUsed += performance.now() - session.sliceStart;
    session.sliceStart = undefined;
  }
}

/** Runs queued promise jobs: resolvePromise and settled tool calls continue only through these. */
function pumpJobs(session: Session): void {
  inVm(session, () => session.runtime.executePendingJobs()).dispose();
}

function installHostFunctions(session: Session, call: HostCall): void {
  const { vm, limits } = session;
  defineFunction(vm, "__log", (text) => {
    addLog(session, vm.getString(text));
    return vm.undefined;
  });
  defineFunction(vm, "__call", (nameHandle, argsHandle) => {
    session.calls += 1;
    const deferred = vm.newPromise();
    session.handles.push(deferred);
    const answer =
      session.calls > limits.maxCalls
        ? Promise.reject(
            new Error(`More than ${limits.maxCalls} tool calls in one script.`)
          )
        : call(
            vm.getString(nameHandle),
            JSON.parse(vm.getString(argsHandle)) as unknown
          );
    settleFromHost(session, deferred, answer).catch(neverRejects);
    return deferred.handle;
  });
  defineFunction(vm, "__sleep", (msHandle) => {
    const deferred = vm.newPromise();
    session.handles.push(deferred);
    const ms = Math.min(Math.max(vm.getNumber(msHandle), 0), MAX_SLEEP_MS);
    // Unreferenced, so a pending sleep never keeps the process alive.
    const waited = delay(ms, null, { ref: false });
    settleFromHost(session, deferred, waited).catch(neverRejects);
    return deferred.handle;
  });
  inVm(session, () => vm.unwrapResult(vm.evalCode(PRELUDE))).dispose();
}

function addLog(session: Session, text: string): void {
  if (session.logs.length >= session.limits.maxLogs) {
    session.droppedLogs += 1;
    return;
  }
  session.logs.push(
    text.length > MAX_LOG_CHARS
      ? `${text.slice(0, MAX_LOG_CHARS)}... (cut)`
      : text
  );
}

function logsOf(session: Session): string[] {
  return session.droppedLogs > 0
    ? [...session.logs, `(${session.droppedLogs} more log lines dropped)`]
    : session.logs;
}

/** Settles a script-side promise with the host's answer. Never rejects. */
async function settleFromHost(
  session: Session,
  deferred: QuickJSDeferredPromise,
  answer: Promise<unknown>
): Promise<void> {
  let text: string;
  let failed = false;
  try {
    text = JSON.stringify((await answer) ?? null);
  } catch (error) {
    text = messageOf(error);
    failed = true;
  }
  const { vm } = session;
  if (!vm.alive || !deferred.alive || session.stopReason) {
    return;
  }
  const handle = failed ? vm.newError(text) : vm.newString(text);
  (failed ? deferred.reject : deferred.resolve)(handle);
  handle.dispose();
  pumpJobs(session);
}

async function evaluate(
  session: Session,
  code: string
): Promise<ScriptOutcome> {
  const { vm } = session;
  // The script reports its own end through __finish. Waiting with vm.resolvePromise instead
  // would leave host callbacks attached to a stopped script, which the runtime cannot free.
  const finished = Promise.withResolvers<ScriptOutcome>();
  defineFunction(vm, "__finish", (ok, value) => {
    finished.resolve(
      vm.getNumber(ok) === 1
        ? { logs: logsOf(session), value: vm.dump(value) as unknown }
        : {
            logs: logsOf(session),
            error: session.stopReason ?? located(vm.dump(value)),
          }
    );
    return vm.undefined;
  });
  inVm(session, () =>
    vm.unwrapResult(
      vm.evalCode(
        `(async () => {\n${code}\n})().then((value) => __finish(1, value), (error) => __finish(0, error));`
      )
    )
  ).dispose();
  pumpJobs(session);
  return await Promise.race([finished.promise, session.stopped.promise]);
}

/**
 * The error's message with the line of the script it came from. The script starts on the second
 * line of the code QuickJS runs, after the async function wrapper.
 */
function located(error: unknown): string {
  // A syntax error surfaces as the host's unwrap error, with QuickJS's error as its cause.
  const source =
    error instanceof Error && typeof error.cause === "object"
      ? error.cause
      : error;
  const text = errorText(source);
  const { lineNumber, stack } = (source ?? {}) as {
    lineNumber?: unknown;
    stack?: unknown;
  };
  const line =
    typeof lineNumber === "number"
      ? lineNumber
      : Number(/eval\.js:(?<line>\d+)/u.exec(String(stack))?.groups?.line);
  return Number.isInteger(line) && line >= 2
    ? `${text} (line ${line - 1})`
    : text;
}

function errorText(error: unknown): string {
  if (typeof error === "object" && error !== null && "message" in error) {
    return String(error.message);
  }
  return typeof error === "string" ? error : JSON.stringify(error);
}

function defineFunction(
  vm: QuickJSContext,
  name: string,
  fn: (...args: QuickJSHandle[]) => QuickJSHandle
): void {
  const handle = vm.newFunction(name, fn);
  vm.setProp(vm.global, name, handle);
  handle.dispose();
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Swallows a rejection that is handled elsewhere. */
function handledElsewhere(): void {
  // Nothing to do: evaluate has already returned or is racing this promise.
}

/** settleFromHost catches the host's errors itself, so anything here is a bug worth logging. */
function neverRejects(error: unknown): void {
  console.error("boat-mcp: script bridge failed:", error);
}
