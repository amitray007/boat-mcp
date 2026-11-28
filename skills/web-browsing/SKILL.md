---
name: web-browsing
description: Read web pages and use websites in Chrome on a boat sandbox, including on its desktop - reading, searching, forms, logins, the address bar, and drawing in web apps. Read before opening any URL.
---

# Web browsing

Every sandbox has Chrome. There are two ways to use it. Pick the cheaper one that can do the task.

## 1. Read a page: `read_web_page`

`read_web_page({ sandboxId, url })` loads the page in headless Chrome, runs its JavaScript, and returns `{ title, text, links }`. Use it for anything that only needs to read: docs, articles, search results, prices, a page's heading. It costs one call and no screenshots.

- Follow links by calling it again with a URL from `links`.
- For search, read a results page directly, such as `https://duckduckgo.com/html/?q=<words>`.
- It cannot click, type, or log in. If the text is empty or says to enable JavaScript or verify you are human, switch to the desktop.

## 2. Use a site: the browser tools

Use the `browser_*` tools when the task needs clicks, typing, a form, or a login. They drive a visible Chrome window on the sandbox desktop through Chrome's own controls, so clicks and typing always land, and you work with elements, not pixels.

1. `browser_open({ sandboxId, url })` opens the page and returns its text and its elements, one per line: `[e5] button "Submit order"`.
2. Act on elements by ref, or by visible label when you have no ref:
   - `browser_click({ sandboxId, ref: "e5" })` or `browser_click({ sandboxId, label: "Submit order" })`
   - `browser_type({ sandboxId, ref: "e1", text: "Ada", submit?: true })` replaces the field's text; `submit` presses Enter.
   - `browser_select({ sandboxId, ref: "e2", value: "green" })` picks a dropdown option.
   - `browser_press({ sandboxId, key: "Enter" })` presses a key.
3. Read the result: actions return the URL and whether the page changed. Call `browser_snapshot({ sandboxId })` to see the new page; refs from an old snapshot may be gone. `find: "word"` lists only matching elements.
4. Wait for something to load with `browser_wait({ sandboxId, text: "Thank you" })`, not a fixed sleep.
5. Read data the snapshot does not show with `browser_eval({ sandboxId, expression: "document.title" })`.

Checkboxes and radio buttons: click them. Their snapshot line says `(checked)` or `(not checked)`.

Drawing and dragging: canvases show their box in the snapshot, such as `[e3] canvas "" box=24,90,800,450`. Drag inside it with points relative to its top-left corner: `browser_drag({ sandboxId, ref: "e3", from: { x: 100, y: 200 }, to: { x: 500, y: 200 } })`.

See the page only when layout matters: `browser_screenshot({ sandboxId })` returns the visible part, at most 1280 pixels wide. A snapshot is cheaper.

The browser tools use their own Chrome profile, so a login there stays for later calls. For apps that are not web pages, or Chrome's own menus, use the desktop tools (read the `desktop-control` skill).

## When a human is needed

Bot checks, CAPTCHAs, two-factor codes, and logins with the user's own password need the user. Do not guess them. Call `show_desktop({ sandboxId })`, which shows the live desktop in hosts that render MCP Apps and returns a URL otherwise. Ask the user to finish the step in the browser window there, stop and wait for their reply, then take a `browser_snapshot` and continue.

- Never type the user's passwords or card numbers yourself unless they gave them to you for that purpose.
- Sites may treat the sandbox's network location (a data center) as suspicious, or show a different country's store. Tell the user when that happens.

## Clipboard

While the user has the live desktop open, it syncs their computer's clipboard into the sandbox, so a value you wrote with `desktop_clipboard_write` can be replaced before you paste it. Prefer `browser_type` or `desktop_type_text`. If you must paste, write the clipboard right before `ctrl+v` and check the result with a screenshot.
