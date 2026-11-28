/**
 * Shell commands for desktop actions the driver gets wrong on boat's X11 desktop:
 * - Keyboard tools. The driver sends window-targeted keys as synthetic X events, which Chrome
 *   and most toolkits ignore, and reports success. xdotool sends real key presses to the focused
 *   window instead.
 * - Desktop screenshots. They come back at full screen size, which clients shrink before the
 *   model sees them, so the model's coordinates no longer match the screen. The server sends a
 *   1280-pixel-wide image and scales desktop coordinates back up.
 */

const DRIVER = "/opt/ascii/cua-driver/cua-driver";
const SOCKET = "/run/ascii-cua/driver.sock";

/** Width of the desktop screenshots the model sees; desktop coordinates use this frame. */
export const DESKTOP_IMAGE_WIDTH = 1280;

const COORDINATES = ["x", "y", "from_x", "from_y", "to_x", "to_y"];
const KEY_ARGUMENTS = new Set(["text", "keys", "key", "modifiers"]);
// oxlint-disable-next-line no-template-curly-in-string -- shell syntax, not a template
const DISPLAY_DEFAULT = "export DISPLAY=${DISPLAY:-:0}";

/** Driver call reading its arguments from `<base><suffix>`. */
export function driverCall(tool: string, base: string, suffix = ".json") {
  return `${DRIVER} call ${tool} "$(cat ${base}${suffix})" --socket ${SOCKET}`;
}

/** True when the action's x/y are desktop coordinates, from a desktop screenshot. */
export function inDesktopFrame(args: Record<string, unknown>): boolean {
  const target = args.target as { kind?: unknown } | null | undefined;
  return (
    (args.scope === "desktop" || target?.kind === "desktop") &&
    COORDINATES.some((key) => typeof args[key] === "number")
  );
}

// Rewrites the coordinates in the JSON file argv[1] from the screenshot frame to screen pixels.
const SCALE_SCRIPT = `
import json, subprocess, sys
path = sys.argv[1]
args = json.load(open(path))
size = json.loads(subprocess.run(["${DRIVER}", "call", "get_screen_size", "{}", "--socket", "${SOCKET}"], capture_output=True, text=True).stdout)
factor = max(size["width"] / ${DESKTOP_IMAGE_WIDTH}, 1)
for key in ${JSON.stringify(COORDINATES)}:
    if isinstance(args.get(key), (int, float)):
        args[key] = round(args[key] * factor)
json.dump(args, open(path, "w"))
`;

/** Scales the desktop coordinates in `<base><suffix>` to screen pixels, in the sandbox. */
export function scaleCommand(base: string, suffix = ".json"): string {
  const script = Buffer.from(SCALE_SCRIPT).toString("base64");
  return `python3 -c "$(echo ${script} | base64 -d)" ${base}${suffix}`;
}

/** Takes a desktop screenshot and shrinks it to DESKTOP_IMAGE_WIDTH as `<base>.jpg`. */
export function desktopScreenshotCommand(base: string): string {
  return [
    `${DRIVER} call get_desktop_state '{"screenshot_out_file":"${base}.png"}' --socket ${SOCKET} > ${base}.out 2>&1`,
    `convert ${base}.png -resize '${DESKTOP_IMAGE_WIDTH}x${DESKTOP_IMAGE_WIDTH}>' -quality 80 ${base}.jpg`,
  ].join(" && ");
}

const KEY_NAMES: Readonly<Record<string, string>> = {
  enter: "Return",
  return: "Return",
  esc: "Escape",
  escape: "Escape",
  tab: "Tab",
  backspace: "BackSpace",
  delete: "Delete",
  del: "Delete",
  insert: "Insert",
  up: "Up",
  down: "Down",
  left: "Left",
  right: "Right",
  pageup: "Page_Up",
  page_up: "Page_Up",
  pagedown: "Page_Down",
  page_down: "Page_Down",
  home: "Home",
  end: "End",
  space: "space",
  control: "ctrl",
  ctrl: "ctrl",
  shift: "shift",
  alt: "alt",
  option: "alt",
  super: "super",
  cmd: "super",
  command: "super",
  meta: "super",
  win: "super",
  ".": "period",
  ",": "comma",
  ";": "semicolon",
  ":": "colon",
  "/": "slash",
  "\\": "backslash",
  "=": "equal",
  "-": "minus",
  "+": "plus",
  "[": "bracketleft",
  "]": "bracketright",
  "'": "apostrophe",
  "`": "grave",
};

/** An xdotool key name for a driver key name, or undefined when it is not a key name. */
function xdotoolKey(name: string): string | undefined {
  const lower = name.toLowerCase();
  if (KEY_NAMES[lower]) {
    return KEY_NAMES[lower];
  }
  if (/^f\d{1,2}$/u.test(lower)) {
    return lower.toUpperCase();
  }
  // Keysym names only (a, Return, Page_Up): the name goes into a shell command.
  return /^\w+$/u.test(name) ? name : undefined;
}

export const KEYBOARD_TOOLS = new Set(["hotkey", "press_key", "type_text"]);

/**
 * The shell command for a keyboard tool, or a problem with its arguments. Text to type goes in
 * `<base>.txt`, so it never appears in the command line that boat keeps in command history.
 */
export function keyboardCommand(
  tool: string,
  args: Record<string, unknown>
): { command: (base: string) => string } | { problem: string } {
  const keys = keysFor(tool, args);
  if (keys && "problem" in keys) {
    return keys;
  }
  const windowId = Number(args.window_id);
  const clicks = COORDINATES.some((key) => typeof args[key] === "number");
  const raise =
    Number.isInteger(windowId) && windowId > 0 ? focusWindow(windowId) : "";
  return {
    command: (base) =>
      [
        DISPLAY_DEFAULT,
        clicks ? focusClick(args, base) : raise,
        keys
          ? `xdotool key --clearmodifiers ${keys.combo}`
          : `xdotool type --clearmodifiers --delay 8 --file ${base}.txt`,
        `echo "Sent. Focused window: $(xdotool getactivewindow getwindowname 2>/dev/null)"`,
      ]
        .filter(Boolean)
        .join(" && "),
  };
}

/** Caps the driver's window screenshots, so clients do not shrink them again. */
export const CAP_WINDOW_IMAGES = `${DRIVER} call set_config '{"key":"max_image_dimension","value":${DESKTOP_IMAGE_WIDTH}}' --socket ${SOCKET} > /dev/null 2>&1`;

/**
 * Raising a window does not give Chrome keyboard focus; a click does. The click lands in the
 * middle of the window's top edge, which is empty title bar or tab strip in most apps.
 */
function focusWindow(windowId: number): string {
  return [
    `eval "$(xdotool getwindowgeometry --shell ${windowId})"`,
    `{ xdotool windowactivate --sync ${windowId} 2>/dev/null || true; }`,
    "xdotool mousemove $((X + WIDTH / 2)) $((Y + 8)) click 1",
    "sleep 0.2",
  ].join(" && ");
}

/** Clicks where the key press should land; scales desktop coordinates first. */
function focusClick(args: Record<string, unknown>, base: string): string {
  const click = `${driverCall("click", base, ".click.json")} > /dev/null`;
  return inDesktopFrame(args)
    ? `${scaleCommand(base, ".click.json")} && ${click}`
    : click;
}

function keysFor(
  tool: string,
  args: Record<string, unknown>
): { combo: string } | { problem: string } | undefined {
  if (tool === "type_text") {
    return undefined;
  }
  const names =
    tool === "hotkey"
      ? (args.keys as unknown[] | undefined)
      : [...((args.modifiers as unknown[] | undefined) ?? []), args.key];
  const mapped = (names ?? []).map((name) => xdotoolKey(String(name)));
  if (mapped.length === 0 || mapped.includes(undefined)) {
    return {
      problem: `Unknown key in ${JSON.stringify(names)}. Use names such as ctrl, shift, alt, super, Return, Tab, Escape, BackSpace, Up, F5, or a single character.`,
    };
  }
  return { combo: mapped.join("+") };
}

/** The click that focuses the target before typing: the same target and point, no keys. */
export function clickArgs(
  args: Record<string, unknown>
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(args).filter(([name]) => !KEY_ARGUMENTS.has(name))
  );
}
