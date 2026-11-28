---
name: web-browsing
description: Read web pages and use websites from a boat sandbox - reading, searching, filling forms, logging in, and drawing in web apps. Read before opening any URL.
---

# Web browsing

Every sandbox has Chrome. There are two ways to use it. Pick the cheaper one that can do the task.

## 1. Read a page: `read_web_page`

`read_web_page({ sandboxId, url })` loads the page in headless Chrome, runs its JavaScript, and returns `{ title, text, links }`. Use it for anything that only needs to read: docs, articles, search results, prices, a page's heading. It costs one call and no screenshots.

- Follow links by calling it again with a URL from `links`.
- For search, read a results page directly, such as `https://duckduckgo.com/html/?q=<words>`.
- It cannot click, type, or log in. If the text is empty or says to enable JavaScript or verify you are human, switch to the desktop.

## 2. Use a site: Chrome on the desktop

Use the desktop when the task needs clicks, typing, a login, or a drawing.

1. Open the page: `desktop_launch_app({ sandboxId, urls: ["https://..."] })`, or `read_web_page({ sandboxId, url, openOnDesktop: true })` to read it and show it at once.
2. Look: `desktop_get_desktop_state({ sandboxId })` returns a screenshot 1280 pixels wide. Use its pixels as coordinates.
3. Act with `scope: "desktop"` and coordinates from that screenshot:
   - `desktop_click({ sandboxId, scope: "desktop", x, y })`
   - `desktop_type_text({ sandboxId, text })` types into whatever has focus. Click the field first.
   - `desktop_press_key({ sandboxId, key: "Return" })`, `desktop_hotkey({ sandboxId, keys: ["ctrl", "l"] })`
   - `desktop_scroll({ sandboxId, scope: "desktop", x, y, direction: "down", amount: 5 })`
4. Check the result with another screenshot only when you need to see it. Each screenshot costs about 1,200 tokens.

Faster keyboard paths:

- Go to a URL in the open window: `desktop_hotkey({ keys: ["ctrl", "l"] })`, then `desktop_type_text({ text: "https://...\n" })`. The trailing `\n` presses Enter.
- New tab: `ctrl+t`. Close tab: `ctrl+w`. Find on page: `ctrl+f`.

Chrome's web content does not appear in the accessibility tree, so `desktop_get_window_state` elements and `desktop_verify_state` cannot see inside a page. Use screenshots for pages and `read_web_page` for text.

## Waiting for a page

Do not guess long fixed waits. Wait 2-3 seconds, take a screenshot, and repeat if the page is not ready. In code mode, a loop with `await sleep(2000)` and a check is one call.

## When a human is needed

Bot checks, CAPTCHAs, two-factor codes, and logins with the user's own password need the user. Call `show_desktop({ sandboxId })`. It shows the live desktop in hosts that render MCP Apps and returns a URL otherwise. Ask the user to finish the step there, wait for their reply, then take a screenshot and continue.

- Never type the user's passwords or card numbers yourself unless they gave them to you for that purpose.
- Sites may treat the sandbox's network location (a data center) as suspicious, or show a different country's store. Tell the user when that happens.

## Clipboard

While the user has the live desktop open, it syncs their computer's clipboard into the sandbox, so a value you wrote with `desktop_clipboard_write` can be replaced before you paste it. Prefer `desktop_type_text`. If you must paste, write the clipboard right before `ctrl+v` and check the result with a screenshot.
