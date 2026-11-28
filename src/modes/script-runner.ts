import { getQuickJS, shouldInterruptAfterDeadline } from "quickjs-emscripten";
import type {
  QuickJSContext,
  QuickJSDeferredPromise,
  QuickJSHandle,
  QuickJSRuntime,
} from "quickjs-emscripten";

export interface ScriptLimits {
  timeoutMs: number;
  memoryBytes: number;
  maxCalls: number;
}

export interface ScriptOutcome {
  logs: string[];
  /** The script's return value, as JSON-compatible data. */
  value?: unknown;
  error?: string;
}

/** Answers one `await tools.<name>(args)` call from the script. Throw to reject it in the script. */
export type HostCall = (name: string, args: unknown) => Promise<unknown>;

// The script sees `tools` and `console`. Each tool call crosses into the host as JSON text.
const PRELUDE = `
const console = { log: (...parts) => __log(parts.map((part) => typeof part === "string" ? part : JSON.stringify(part)).join(" ")) };
console.error = console.log;
const tools = new Proxy({}, { get: (_, name) => async (args = {}) => JSON.parse(await __call(String(name), JSON.stringify(args))) });
`;

interface Session {
  runtime: QuickJSRuntime;
  vm: QuickJSContext;
  logs: string[];
  /** Handles to dispose at the end, even when the script times out mid-call. */
  handles: { alive: boolean; dispose: () => void }[];
  calls: number;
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
  const deadline = Date.now() + limits.timeoutMs;
  runtime.setMemoryLimit(limits.memoryBytes);
  runtime.setInterruptHandler(shouldInterruptAfterDeadline(deadline));
  const session: Session = {
    runtime,
    vm: runtime.newContext(),
    logs: [],
    handles: [],
    calls: 0,
  };

  try {
    installHostFunctions(session, call, limits.maxCalls);
    return await evaluate(session, code, deadline);
  } catch (error) {
    return { logs: session.logs, error: messageOf(error) };
  } finally {
    // Handles still alive after a timeout would make the runtime abort on dispose.
    for (const handle of session.handles) {
      if (handle.alive) {
        handle.dispose();
      }
    }
    session.vm.dispose();
    runtime.dispose();
  }
}

function installHostFunctions(
  session: Session,
  call: HostCall,
  maxCalls: number
): void {
  const { vm } = session;
  defineFunction(vm, "__log", (text) => {
    session.logs.push(vm.getString(text));
    return vm.undefined;
  });
  defineFunction(vm, "__call", (nameHandle, argsHandle) => {
    session.calls += 1;
    const deferred = vm.newPromise();
    session.handles.push(deferred);
    const answer =
      session.calls > maxCalls
        ? Promise.reject(
            new Error(`More than ${maxCalls} tool calls in one script.`)
          )
        : call(
            vm.getString(nameHandle),
            JSON.parse(vm.getString(argsHandle)) as unknown
          );
    settleFromHost(session, deferred, answer).catch(neverRejects);
    return deferred.handle;
  });
  vm.unwrapResult(vm.evalCode(PRELUDE)).dispose();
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
  const { vm, runtime } = session;
  if (!vm.alive || !deferred.alive) {
    return;
  }
  const handle = failed ? vm.newError(text) : vm.newString(text);
  (failed ? deferred.reject : deferred.resolve)(handle);
  handle.dispose();
  runtime.executePendingJobs();
}

async function evaluate(
  session: Session,
  code: string,
  deadline: number
): Promise<ScriptOutcome> {
  const { vm, runtime, logs } = session;
  const promiseHandle = vm.unwrapResult(
    vm.evalCode(`(async () => {\n${code}\n})()`)
  );
  session.handles.push(promiseHandle);
  const resolved = vm.resolvePromise(promiseHandle);
  // resolvePromise settles through a queued job, which runs only when the jobs are pumped.
  runtime.executePendingJobs();
  const settled = await withTimeout(resolved, deadline);
  if (settled.error) {
    const error = vm.dump(settled.error) as { message?: string } | string;
    settled.error.dispose();
    return {
      logs,
      error:
        typeof error === "string"
          ? error
          : (error.message ?? JSON.stringify(error)),
    };
  }
  const value = vm.dump(settled.value) as unknown;
  settled.value.dispose();
  return { logs, value };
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

async function withTimeout<T>(
  promise: Promise<T>,
  deadline: number
): Promise<T> {
  const { promise: timeout, reject } = Promise.withResolvers<never>();
  const timer = setTimeout(
    () => reject(new Error("The script ran out of time.")),
    Math.max(0, deadline - Date.now())
  );
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** settleFromHost catches the host's errors itself, so anything here is a bug worth logging. */
function neverRejects(error: unknown): void {
  console.error("boat-mcp: script bridge failed:", error);
}
