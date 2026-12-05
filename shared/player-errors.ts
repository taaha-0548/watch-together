/**
 * @state PLY-09 — YouTube `onError` codes (spec 4.8) mapped to a plain reason for the error card.
 * Every code leaves the room on the same card, so unknown codes still get a usable message.
 */
export function describePlayerError(code: number): string {
  switch (code) {
    case 2:
      return "That link isn’t a valid YouTube video.";
    case 5:
      return "YouTube couldn’t play this video in a browser player.";
    case 100:
      return "This video was removed or is private.";
    case 101:
    case 150:
      return "The owner of this video doesn’t allow it to play outside YouTube.";
    case 153:
      return "YouTube refused to play this video here (missing referrer).";
    default:
      return `YouTube couldn’t play this video (error ${code}).`;
  }
}

/** How long the card waits before moving to the next queued video (QUEUE-09). */
export const AUTO_SKIP_MS = 5000;
