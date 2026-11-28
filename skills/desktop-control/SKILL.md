---
name: desktop-control
description: Control desktop apps on a boat sandbox with screenshots, clicks, keys, and windows - also how coordinates, focus, and recordings work. Read before the first desktop_* call that is not plain web browsing.
---

# Desktop control

Each sandbox has a 1920x1080 Linux desktop (X11) with Chrome, a terminal, and a file manager. The `desktop_*` tools drive it with screenshots and pixels. For web pages, use the `browser_*` tools instead (read the `web-browsing` skill): they find elements without screenshots.

## Coordinates

There are two frames. Use the one that matches the screenshot you took.

| Screenshot from | Its size | Act with |
| --- | --- | --- |
| `desktop_get_desktop_state` | 1280 pixels wide, the whole screen | `scope: "desktop"`, `x`, `y` in that image's pixels. The server scales them to the screen. |
| `desktop_get_window_state({ pid, window_id })` | one window | `pid`, `window_id`, `x`, `y` in that window image's pixels, or `element_index` with its `snapshot_id` |
| `desktop_zoom({ pid, window_id, x1, y1, x2, y2 })` | a close-up of part of a window | the same window target plus `from_zoom: true` |

Get `pid` and `window_id` from `desktop_list_windows`.

## Keyboard

`desktop_type_text`, `desktop_press_key`, and `desktop_hotkey` send real key presses to the focused window. Pass `pid` and `window_id` to bring a window to the front first. Click a text field before typing into it.

Key names: `Return`, `Tab`, `Escape`, `BackSpace`, `Delete`, `Up`, `Down`, `Left`, `Right`, `Home`, `End`, `Page_Up`, `Page_Down`, `F1`-`F12`. Modifiers: `ctrl`, `shift`, `alt`, `super`.

## Windows and apps

- `desktop_launch_app({ name: "google-chrome" })` or `{ urls: [...] }`. Apps open as small windows; resize one with `desktop_set_window_frame`.
- `desktop_list_apps` lists installed apps; `desktop_kill_app` closes one.
- `desktop_get_window_state` returns a screenshot and the window's accessibility elements. Native apps list their buttons and fields; Chrome pages do not.

## Errors are real

A desktop tool that fails returns an error that says why, with a suggested fix. Read it and retry once with the fix. If a key press seems to do nothing, take a screenshot: focus may be in a different field or window.

## Showing the user

- `show_desktop({ sandboxId })` shows the desktop live: inline in hosts that render MCP Apps, otherwise as a URL that works for 10 minutes. Use it when the user wants to watch, or must do a step only a human can do.
- `desktop_start_recording` and `desktop_stop_recording` record a video of your actions.

## Cost

Each screenshot costs about 1,200 tokens. Take one after a step that changes the screen in a way you cannot predict, not after every key press. Prefer reading text with `run_command` (for files or terminal output) or `read_web_page` (for pages) over reading it from a screenshot.
