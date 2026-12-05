export type ShortcutAction = "playpause" | "back" | "forward" | "resync" | "focus-chat" | "fullscreen" | "theater" | "chat";

/**
 * Single-key shortcuts (spec 5.8). Space would also press a focused button or tab, so it only counts when focus is on
 * nothing interactive. `/` and the letters are ignored by the caller while typing or when shortcuts are turned off.
 */
export function shortcutFor(key: string, focusOnInteractive: boolean): ShortcutAction | null {
  switch (key) {
    case " ":
      return focusOnInteractive ? null : "playpause";
    case "k":
    case "K":
      return "playpause";
    case "j":
    case "J":
      return "back";
    case "l":
    case "L":
      return "forward";
    case "r":
    case "R":
      return "resync";
    case "/":
      return "focus-chat";
    case "f":
    case "F":
      return "fullscreen";
    case "t":
    case "T":
      return "theater";
    case "c":
    case "C":
      return "chat";
    default:
      return null;
  }
}

/** True for elements that act on Space/Enter themselves. */
export function isInteractiveTarget(t: EventTarget | null): boolean {
  return t instanceof HTMLElement && t.closest("button, a, select, summary, [role='tab'], [role='button'], dialog") !== null;
}
