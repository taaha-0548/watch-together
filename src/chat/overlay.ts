/**
 * Fullscreen chat overlay box. It is a bounded box in a corner (or the lower part in portrait), so a tap anywhere outside
 * it reaches the video underneath.
 * @state UI-07 — overlay never intercepts taps outside its own box: no full-bleed sizing, no wrapper that covers the player.
 */
export const OVERLAY_CLASS =
  "absolute bottom-3 right-3 z-30 flex h-[min(24rem,calc(100%-5rem))] w-[clamp(14rem,24vw,19rem)] flex-col land:h-[calc(100%-4.5rem)] land:w-[clamp(12.5rem,32vw,16rem)] portrait:inset-x-0 portrait:bottom-0 portrait:left-0 portrait:right-0 portrait:h-[calc(100%-4.5rem-56.25vw)] portrait:w-auto portrait:rounded-none portrait:bg-bg/95 overflow-hidden rounded-lg border border-white/10 bg-bg/30 text-fg backdrop-blur-[3px] transition-colors duration-200 [color-scheme:dark] hover:bg-bg/90 focus-within:bg-bg/90";
