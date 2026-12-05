/**
 * Fullscreen floating chat. It is a small bounded box anchored low-right (the lines are pointer-events-none; only the
 * message box and the lines themselves take clicks), so a tap anywhere else reaches the video underneath.
 * @state UI-07 — the chat never intercepts taps outside its own small box: no full-bleed sizing, no wrapper that covers the player.
 */
export const FLOAT_CLASS =
  "pointer-events-none absolute bottom-28 right-[max(1rem,env(safe-area-inset-right))] z-30 flex max-w-[min(26rem,70%)] flex-col items-end gap-1 text-[#f2efe8] [color-scheme:dark]";
