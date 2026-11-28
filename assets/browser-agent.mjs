// Runs one browser action in the sandbox's Chrome through the DevTools protocol, and prints the
// result as JSON. boat-mcp uploads this file to the sandbox and runs it with the sandbox's Node.
// Usage: node browser-agent.mjs <arguments.json>
// A standalone script that talks to Chrome one step at a time, with no dependencies:
/* oxlint-disable no-await-in-loop, promise/avoid-new, no-promise-executor-return, no-bitwise, no-nested-ternary, promise/prefer-await-to-callbacks, no-use-before-define, unicorn/no-await-expression-member, max-statements, complexity */
// Exit codes: 0 done, 1 failed (message on stdout), 4 Chrome is not running with a debugging port.
import { readFileSync, writeFileSync } from "node:fs";

const PORT = 9222;
const BASE = `http://127.0.0.1:${PORT}`;
const TAB_FILE = "/tmp/boat-mcp-browser-tab";
const LOAD_TIMEOUT_MS = 15_000;
// Clients shrink larger images before the model sees them, which would break drag coordinates.
const SCREENSHOT_WIDTH = 1280;

const args = JSON.parse(readFileSync(process.argv[2], "utf-8"));

const KEYS = {
  enter: ["Enter", "Enter", 13],
  return: ["Enter", "Enter", 13],
  tab: ["Tab", "Tab", 9],
  escape: ["Escape", "Escape", 27],
  esc: ["Escape", "Escape", 27],
  backspace: ["Backspace", "Backspace", 8],
  delete: ["Delete", "Delete", 46],
  arrowup: ["ArrowUp", "ArrowUp", 38],
  up: ["ArrowUp", "ArrowUp", 38],
  arrowdown: ["ArrowDown", "ArrowDown", 40],
  down: ["ArrowDown", "ArrowDown", 40],
  arrowleft: ["ArrowLeft", "ArrowLeft", 37],
  left: ["ArrowLeft", "ArrowLeft", 37],
  arrowright: ["ArrowRight", "ArrowRight", 39],
  right: ["ArrowRight", "ArrowRight", 39],
  pageup: ["PageUp", "PageUp", 33],
  pagedown: ["PageDown", "PageDown", 34],
  home: ["Home", "Home", 36],
  end: ["End", "End", 35],
  space: [" ", "Space", 32],
};

// Lists the visible interactive elements with stable refs, plus the page's text.
const SNAPSHOT = String.raw`(options) => {
  const selector = 'a[href],button,input,select,textarea,summary,canvas,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=option],[role=switch],[role=textbox],[role=combobox],[contenteditable=""],[contenteditable=true],[onclick],[tabindex]:not([tabindex="-1"])';
  let next = window.__boatRef || 0;
  const lines = [];
  const clean = (text) => (text || "").trim().replace(/\s+/g, " ").slice(0, 80);
  for (const el of document.querySelectorAll(selector)) {
    const box = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    if (box.width === 0 || box.height === 0 || style.visibility === "hidden" || style.display === "none") continue;
    let ref = el.getAttribute("data-boat-ref");
    if (!ref) { next += 1; ref = "e" + next; el.setAttribute("data-boat-ref", ref); }
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute("type") || "").toLowerCase();
    const role = el.getAttribute("role") || (tag === "a" ? "link" : tag === "input" ? (type || "text") + " input" : tag);
    const name = clean(el.getAttribute("aria-label") || (el.labels && el.labels[0] && el.labels[0].innerText) || el.innerText || el.getAttribute("placeholder") || el.getAttribute("title") || el.getAttribute("alt") || el.getAttribute("name") || (type === "submit" ? el.value : ""));
    let extra = "";
    if (tag === "select") extra = " options: " + [...el.options].slice(0, 12).map((o) => o.text).join(" | ") + (el.value ? " (selected: " + el.options[el.selectedIndex].text + ")" : "");
    else if (type === "checkbox" || type === "radio") extra = el.checked ? " (checked)" : " (not checked)";
    else if (type === "password") extra = el.value ? " (filled)" : "";
    else if ((tag === "input" || tag === "textarea") && el.value && type !== "submit" && type !== "button") extra = ' value="' + clean(el.value).slice(0, 40) + '"';
    if (tag === "canvas") extra = " box=" + [box.x, box.y, box.width, box.height].map(Math.round).join(",");
    const off = box.bottom < 0 || box.top > innerHeight ? " (scroll to see)" : "";
    const line = "[" + ref + "] " + role + ' "' + name + '"' + extra + off;
    if (!options.find || line.toLowerCase().includes(options.find.toLowerCase())) lines.push(line);
    if (lines.length >= options.maxElements) { lines.push("..."); break; }
  }
  window.__boatRef = next;
  const text = (document.body ? document.body.innerText : "").replace(/\n{3,}/g, "\n\n").trim();
  return {
    url: location.href,
    title: document.title,
    elements: lines.join("\n"),
    text: text.slice(0, options.maxText),
    textTruncated: text.length > options.maxText,
  };
}`;

async function main() {
  const version = await fetch(`${BASE}/json/version`).catch(() => null);
  if (!version || !version.ok) {
    console.log(JSON.stringify({ error: "chrome_not_running" }));
    process.exit(4);
  }
  const target = await pickTab(
    args.action === "open" && args.newTab ? args.url : undefined
  );
  const page = await connect(target.webSocketDebuggerUrl);
  try {
    await page.send("Page.enable");
    await page.send("Runtime.enable");
    const result = await ACTIONS[args.action](page);
    console.log(JSON.stringify(result));
  } finally {
    page.close();
  }
}

async function pickTab(newTabUrl) {
  if (newTabUrl) {
    const created = await (
      await fetch(`${BASE}/json/new?${encodeURIComponent(newTabUrl)}`, {
        method: "PUT",
      })
    ).json();
    writeFileSync(TAB_FILE, created.id);
    await fetch(`${BASE}/json/activate/${created.id}`);
    return created;
  }
  const tabs = (await (await fetch(`${BASE}/json`)).json()).filter(
    (tab) =>
      tab.type === "page" &&
      !tab.url.startsWith("devtools://") &&
      !tab.url.startsWith("chrome-extension://")
  );
  let saved = "";
  try {
    saved = readFileSync(TAB_FILE, "utf-8").trim();
  } catch {
    saved = "";
  }
  const tab = tabs.find((candidate) => candidate.id === saved) ?? tabs[0];
  if (!tab) {
    const created = await (
      await fetch(`${BASE}/json/new?about:blank`, { method: "PUT" })
    ).json();
    writeFileSync(TAB_FILE, created.id);
    return created;
  }
  writeFileSync(TAB_FILE, tab.id);
  return tab;
}

function connect(url) {
  const socket = new WebSocket(url);
  const pending = new Map();
  const listeners = new Set();
  let id = 0;
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    if (message.id === undefined) {
      for (const listener of listeners) {
        listener(message);
      }
    } else {
      const waiter = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) {
        waiter?.reject(new Error(message.error.message));
      } else {
        waiter?.resolve(message.result);
      }
    }
  });
  const opened = new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener(
      "error",
      () => reject(new Error("cannot reach Chrome")),
      { once: true }
    );
  });
  const send = async (method, params = {}) => {
    await opened;
    id += 1;
    const current = id;
    return new Promise((resolve, reject) => {
      pending.set(current, { resolve, reject });
      socket.send(JSON.stringify({ id: current, method, params }));
    });
  };
  return {
    send,
    on: (listener) => listeners.add(listener),
    close: () => socket.close(),
  };
}

async function evaluate(page, expression) {
  const { result, exceptionDetails } = await page.send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (exceptionDetails) {
    throw new Error(
      exceptionDetails.exception?.description ?? exceptionDetails.text
    );
  }
  return result.value;
}

/** The visible area, and the scale that keeps screenshots at most SCREENSHOT_WIDTH wide. */
async function viewport(page) {
  const size = await evaluate(
    page,
    "({ width: innerWidth, height: innerHeight })"
  );
  return { ...size, scale: Math.min(1, SCREENSHOT_WIDTH / size.width) };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForLoad(page) {
  const started = Date.now();
  while (Date.now() - started < LOAD_TIMEOUT_MS) {
    const state = await evaluate(page, "document.readyState").catch(
      () => "loading"
    );
    if (state === "complete") {
      break;
    }
    await sleep(200);
  }
  await sleep(300);
}

function snapshot(page, options = {}) {
  return evaluate(
    page,
    `(${SNAPSHOT})(${JSON.stringify({
      find: options.find ?? "",
      maxElements: options.maxElements ?? 120,
      maxText: options.maxText ?? 3000,
    })})`
  );
}

/** The element's center in viewport pixels, scrolled into view first. */
async function centerOf(page) {
  const point = await evaluate(
    page,
    `(() => {
      const ref = ${JSON.stringify(args.ref ?? "")};
      const text = ${JSON.stringify(args.label ?? "")}.toLowerCase();
      let el = ref ? document.querySelector('[data-boat-ref="' + ref + '"]') : null;
      if (!el && text) {
        el = [...document.querySelectorAll('a,button,input,select,textarea,summary,label,[role],[onclick]')]
          .find((node) => (node.innerText || node.value || node.getAttribute('aria-label') || '').toLowerCase().includes(text));
      }
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const box = el.getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2, left: box.x, top: box.y };
    })()`
  );
  if (!point) {
    throw new Error(
      args.ref
        ? `No element ${args.ref} on the page. Take a new browser_snapshot; refs change when the page changes.`
        : `No element with the label "${args.label}".`
    );
  }
  return point;
}

async function mouse(page, type, x, y, buttons) {
  await page.send("Input.dispatchMouseEvent", {
    type,
    x,
    y,
    button: type === "mouseMoved" && !buttons ? "none" : "left",
    buttons: buttons ? 1 : 0,
    clickCount: type === "mouseMoved" ? 0 : 1,
  });
}

async function click(page) {
  const { x, y } = await centerOf(page);
  await mouse(page, "mouseMoved", x, y, false);
  await mouse(page, "mousePressed", x, y, true);
  await mouse(page, "mouseReleased", x, y, false);
}

async function pressKey(page, name) {
  const [key, code, keyCode] = KEYS[String(name).toLowerCase()] ?? [
    name,
    name,
    0,
  ];
  const base = {
    key,
    code,
    windowsVirtualKeyCode: keyCode,
    nativeVirtualKeyCode: keyCode,
  };
  const modifiers = (args.modifiers ?? []).reduce(
    (bits, modifier) =>
      bits |
      ({ alt: 1, ctrl: 2, control: 2, meta: 4, cmd: 4, shift: 8 }[modifier] ??
        0),
    0
  );
  await page.send("Input.dispatchKeyEvent", {
    type: "keyDown",
    ...base,
    modifiers,
    text:
      key === "Enter" ? "\r" : key.length === 1 && !modifiers ? key : undefined,
  });
  await page.send("Input.dispatchKeyEvent", {
    type: "keyUp",
    ...base,
    modifiers,
  });
}

/** After an action, waits for a navigation it started, then reports where the page is. */
async function settle(page, before) {
  await sleep(400);
  const now = await evaluate(page, "location.href").catch(() => before);
  if (now !== before) {
    await waitForLoad(page);
  }
  const where = await evaluate(
    page,
    "({ url: location.href, title: document.title })"
  ).catch(() => ({}));
  return { ...where, navigated: where.url !== before };
}

const ACTIONS = {
  async open(page) {
    if (!args.newTab) {
      await page.send("Page.navigate", { url: args.url });
    }
    await waitForLoad(page);
    await page.send("Page.bringToFront");
    return snapshot(page, args);
  },
  snapshot: (page) => snapshot(page, args),
  async click(page) {
    const before = await evaluate(page, "location.href");
    await click(page);
    return settle(page, before);
  },
  async type(page) {
    const before = await evaluate(page, "location.href");
    await click(page);
    if (args.clear !== false) {
      await evaluate(
        page,
        `(() => { const el = document.activeElement; if (el && 'value' in el) { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); } else if (el && el.isContentEditable) { el.textContent = ''; } })()`
      );
    }
    await page.send("Input.insertText", { text: String(args.text ?? "") });
    if (args.submit) {
      await pressKey(page, "Enter");
    }
    return settle(page, before);
  },
  async select(page) {
    await centerOf(page);
    const chosen = await evaluate(
      page,
      `(() => {
        const el = document.querySelector('[data-boat-ref="${String(args.ref).replaceAll('"', "")}"]');
        if (!el || el.tagName !== 'SELECT') return null;
        const wanted = ${JSON.stringify(String(args.value ?? ""))}.toLowerCase();
        const option = [...el.options].find((o) => o.value.toLowerCase() === wanted || o.text.trim().toLowerCase() === wanted);
        if (!option) return { options: [...el.options].map((o) => o.text) };
        el.value = option.value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return { selected: option.text };
      })()`
    );
    if (!chosen) {
      throw new Error(`${args.ref} is not a select element.`);
    }
    if (!chosen.selected) {
      throw new Error(
        `No option "${args.value}". Options: ${chosen.options.join(" | ")}`
      );
    }
    return chosen;
  },
  async press(page) {
    const before = await evaluate(page, "location.href");
    if (args.ref || args.label) {
      await click(page);
    }
    await pressKey(page, args.key);
    return settle(page, before);
  },
  async wait(page) {
    const timeout = Math.min(Number(args.timeoutMs ?? 10_000), 60_000);
    const started = Date.now();
    while (Date.now() - started < timeout) {
      const found = await evaluate(
        page,
        `(() => {
          const text = ${JSON.stringify(args.text ?? "")};
          const selector = ${JSON.stringify(args.selector ?? "")};
          if (selector && !document.querySelector(selector)) return false;
          if (text && !(document.body && document.body.innerText.includes(text))) return false;
          return document.readyState === 'complete';
        })()`
      ).catch(() => false);
      if (found) {
        return {
          found: true,
          waitedMs: Date.now() - started,
          url: await evaluate(page, "location.href"),
        };
      }
      await sleep(250);
    }
    return { found: false, waitedMs: timeout };
  },
  async eval(page) {
    const value = await evaluate(page, args.expression);
    const text = JSON.stringify(value) ?? "undefined";
    return {
      value: text.length > 20_000 ? `${text.slice(0, 20_000)}...` : value,
    };
  },
  async screenshot(page) {
    const view = await viewport(page);
    const { data } = await page.send("Page.captureScreenshot", {
      format: "jpeg",
      quality: 70,
      clip: {
        x: 0,
        y: 0,
        width: view.width,
        height: view.height,
        scale: view.scale,
      },
    });
    return {
      width: Math.round(view.width * view.scale),
      height: Math.round(view.height * view.scale),
      screenshot_jpeg_b64: data,
    };
  },
  async drag(page) {
    // With ref, points are page pixels inside the element; without, pixels of browser_screenshot.
    const view = await viewport(page);
    const origin = args.ref
      ? await centerOf(page).then((p) => ({ x: p.left, y: p.top, scale: 1 }))
      : { x: 0, y: 0, scale: view.scale };
    const from = {
      x: origin.x + args.from.x / origin.scale,
      y: origin.y + args.from.y / origin.scale,
    };
    const to = {
      x: origin.x + args.to.x / origin.scale,
      y: origin.y + args.to.y / origin.scale,
    };
    const steps = Math.max(2, Math.min(Number(args.steps ?? 20), 200));
    await mouse(page, "mouseMoved", from.x, from.y, false);
    await mouse(page, "mousePressed", from.x, from.y, true);
    for (let step = 1; step <= steps; step += 1) {
      const x = from.x + ((to.x - from.x) * step) / steps;
      const y = from.y + ((to.y - from.y) * step) / steps;
      await mouse(page, "mouseMoved", x, y, true);
    }
    await mouse(page, "mouseReleased", to.x, to.y, false);
    return { dragged: { from, to } };
  },
};

main().catch((error) => {
  console.log(JSON.stringify({ error: error.message }));
  process.exit(1);
});
