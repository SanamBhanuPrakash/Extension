/**
 * Where the panel sits, and how it gets out of the way.
 *
 * The panel was fixed at the bottom-right corner, which on ChatGPT, Claude
 * and Gemini is exactly where the composer and the send button are. An
 * interruption that covers the thing it is interrupting you about is a
 * design failure, and it is the one complaint that would arrive first.
 *
 * Everything here is pure arithmetic on rectangles: no DOM, no storage, no
 * events. That split is deliberate. The parts that are easy to get wrong —
 * a saved position on a monitor that no longer exists, a window narrower
 * than the panel, a size the content cannot fit in — are the parts that are
 * hard to test through a browser, so they live here and are tested directly.
 * `content.js` keeps the pointer handling, which is tedious but shallow.
 *
 * Position is stored per origin. ChatGPT puts its composer in the middle,
 * Claude puts it lower, a self-hosted tool may put it anywhere; a single
 * remembered corner would be wrong on two sites out of three. It is stored
 * on the device and never synchronised — a corner that suits a 34-inch
 * monitor is the wrong corner on a laptop, so syncing it would be a feature
 * that makes things worse.
 */

/** The four corners, as the panel can be anchored to them. */
export const CORNERS = ['tl', 'tr', 'bl', 'br'];

/** Breathing room between the panel and the edge of the window. */
export const MARGIN = 20;

/**
 * Size limits.
 *
 * The floor is set by the content, not by taste: below about 300px the
 * two-button row wraps and a masked value has nowhere to go. The ceiling
 * stops the panel from becoming a page of its own.
 */
export const MIN_W = 300;
export const MAX_W = 620;
export const MIN_H = 200;

/** `null` when the value is not a usable number. */
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

/**
 * The corner a rectangle is closest to, measured from its centre.
 *
 * Centre rather than nearest edge: dragging a wide panel to the left half of
 * the screen should send it left even when its right edge is still past the
 * midpoint, which is what the hand expects.
 *
 * @param {{left:number, top:number, width:number, height:number}} rect
 * @param {{width:number, height:number}} view
 */
export function cornerOf(rect, view) {
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  return `${cy < view.height / 2 ? 't' : 'b'}${cx < view.width / 2 ? 'l' : 'r'}`;
}

/**
 * The size a panel may actually be in this window.
 *
 * A window can be narrower than MIN_W — a phone in a desktop browser, a
 * split-screen pane, a devtools-squeezed viewport — and in that case the
 * panel must be allowed to be smaller than its own floor rather than hang
 * off the edge. The window always wins.
 */
export function clampSize(size, view) {
  const roomW = Math.max(120, view.width - MARGIN * 2);
  const roomH = Math.max(120, view.height - MARGIN * 2);
  const w = num(size?.w);
  const h = num(size?.h);
  return {
    w: clamp(w ?? Math.min(392, roomW), Math.min(MIN_W, roomW), Math.min(MAX_W, roomW)),
    h: h === null ? null : clamp(h, Math.min(MIN_H, roomH), roomH),
  };
}

/**
 * Turn a stored placement into the position to paint.
 *
 * This is the function that has to survive a hostile world: a position saved
 * on a second monitor that has been unplugged, a window resized to a quarter
 * of its width, a stored record from an older version with fields missing,
 * or nothing stored at all. It answers with a rectangle that is on screen in
 * every one of those cases, because the alternative is a panel somebody
 * cannot reach to dismiss.
 *
 * @param {object|null} stored  {corner, insetX, insetY, w, h}
 * @param {{width:number, height:number}} view
 * @returns {{left:number, top:number, w:number, h:number|null, corner:string}}
 */
export function place(stored, view) {
  const corner = CORNERS.includes(stored?.corner) ? stored.corner : 'br';
  const { w, h } = clampSize(stored, view);

  // An inset is measured from the anchored corner, so the panel keeps its
  // relationship to that corner when the window changes size rather than
  // drifting into the middle.
  const insetX = clamp(num(stored?.insetX) ?? MARGIN, 0, Math.max(0, view.width - w));
  const insetY = clamp(num(stored?.insetY) ?? MARGIN, 0, Math.max(0, view.height - (h ?? MIN_H)));

  const left = corner.endsWith('l') ? insetX : view.width - w - insetX;
  const top = corner.startsWith('t') ? insetY : view.height - (h ?? MIN_H) - insetY;

  // The last clamp is the one that matters: whatever the stored record said,
  // the panel ends up inside the window.
  //
  // `insetX`/`insetY` are what the DOM actually uses, and they are the reason
  // this returns both forms. Anchoring a content-sized panel by `top` means
  // guessing its height — and the guess was MIN_H, so a bottom-anchored panel
  // whose content came to 380px was positioned as if it were 200 and hung
  // 180px off the bottom of the window. Anchoring it by `bottom` instead lets
  // the browser size it and grow it upwards, which is the one thing CSS is
  // better at than arithmetic. `left`/`top` stay for the cases that do know
  // their size, and for tests.
  return {
    corner,
    w,
    h,
    insetX,
    insetY,
    left: clamp(left, 0, Math.max(0, view.width - w)),
    top: clamp(top, 0, Math.max(0, view.height - (h ?? MIN_H))),
  };
}

/**
 * What to store after a drag: the nearest corner, at the standard inset.
 *
 * The panel always snaps. Free placement sounds more capable and is worse —
 * it lets somebody park it half off the screen, it makes the position
 * meaningless when the window resizes, and it turns a tidy surface into one
 * that drifts. Four corners is every position that matters next to a
 * composer, and snapping makes the result predictable enough that nobody has
 * to aim.
 */
export function fromDrag(rect, view) {
  return { corner: cornerOf(rect, view), insetX: MARGIN, insetY: MARGIN };
}

/**
 * Arrow-key movement between corners.
 *
 * A control that only answers to a pointer is a control some people do not
 * have. Left and right swap the horizontal half, up and down the vertical
 * one, which is the mapping somebody would guess.
 */
export function stepCorner(corner, key) {
  const c = CORNERS.includes(corner) ? corner : 'br';
  const v = c[0];
  const h = c[1];
  switch (key) {
    case 'ArrowLeft': return `${v}l`;
    case 'ArrowRight': return `${v}r`;
    case 'ArrowUp': return `t${h}`;
    case 'ArrowDown': return `b${h}`;
    default: return c;
  }
}

/**
 * A size from a resize drag, in the direction that corner actually grows.
 *
 * A panel anchored bottom-right grows up and to the left, so dragging its
 * inner corner left must make it wider, not narrower. Getting this backwards
 * is the classic resize bug and it is invisible until somebody tries it in
 * the one corner nobody tested.
 */
export function resizeTo(start, delta, corner, view) {
  const signX = corner.endsWith('r') ? -1 : 1;
  const signY = corner.startsWith('b') ? -1 : 1;
  return clampSize({
    w: start.w + delta.x * signX,
    h: start.h === null ? null : start.h + delta.y * signY,
  }, view);
}
