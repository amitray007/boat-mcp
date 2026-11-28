---
name: scripts
description: Write run_boat_code scripts that call several boat tools in one go - loops, waits, polling, errors, and what to return. Read before the first run_boat_code call.
metadata:
  modes: code
---

# Scripts with run_boat_code

`run_boat_code({ code })` runs JavaScript as the body of an async function. Each tool is `await tools.<name>(args)`; it returns the tool's parsed JSON and throws when the tool fails. One script can do what would take many tool calls, so put whole workflows in one script.

## Rules

- `return` a small value: the answer, a few fields, or a short summary. Do not return whole API responses or long logs; they fill your context.
- `console.log` adds notes to the result.
- `await sleep(ms)` waits, up to 60 seconds per call. Total limit: 280 seconds, 100 tool calls, 5 seconds of script CPU.
- No `fetch`, files, or imports. Reach the network and disk only through tools, such as `run_command` and `read_web_page`.
- Variables do not survive between calls, but `state` does: an object whose JSON contents carry over to the next `run_boat_code` call in this connection. Keep ids and refs there, such as `state.sandboxId = sandbox.id`.
- Screenshots from `desktop_*` tools come back as `{ image: n }` and are attached to the result, up to 10 images.

## Patterns

Run, then clean up even on failure:

```js
const { sandbox } = await tools.create_sandbox({
  type: "small",
  name: "build-check",
});
try {
  const r = await tools.run_command({
    sandboxId: sandbox.id,
    command: "python3 -V && nproc",
  });
  return r.stdout.trim();
} finally {
  await tools.delete_sandbox({ sandboxId: sandbox.id });
}
```

Wait for a condition instead of a fixed sleep:

```js
for (let i = 0; i < 30; i++) {
  const r = await tools.run_command({
    sandboxId,
    command: "test -f /tmp/done && cat /tmp/done || true",
  });
  if (r.stdout.trim()) return r.stdout.trim();
  await sleep(5000);
}
return "still running";
```

Long job: start it detached, then wait in the same script.

```js
const { processId } = await tools.run_command({
  sandboxId,
  command: "./build.sh > build.log 2>&1",
  detached: true,
});
const s = await tools.wait_for_command({
  sandboxId,
  processId,
  timeoutSeconds: 240,
});
return s.finished
  ? { exitCode: s.exitCode }
  : { processId, note: "call wait_for_command again" };
```

Work on many items in parallel:

```js
const paths = ["a.txt", "b.txt", "c.txt"];
const files = await Promise.all(
  paths.map((path) => tools.read_file({ sandboxId, path }))
);
return files.map((file, i) => `${paths[i]}: ${file.content.length} chars`);
```

Fill a web form in one script:

```js
const page = await tools.browser_open({
  sandboxId,
  url: "https://example.com/signup",
});
const ref = (label) =>
  page.elements
    .split("\n")
    .find((line) => line.includes(label))
    ?.match(/\[(e\d+)\]/)?.[1];
await tools.browser_type({
  sandboxId,
  ref: ref("Email"),
  text: "ada@example.com",
});
await tools.browser_click({ sandboxId, label: "Sign up" });
await tools.browser_wait({ sandboxId, text: "Thank you" });
return (await tools.browser_snapshot({ sandboxId, maxText: 500 })).text;
```

## Finding tools

The instructions list common tools. For others, call `search_boat_tools({ query })` with a few words; the top results show the input types. Search for an exact tool name to see all its details.
