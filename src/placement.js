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

/** How close to an edge a drag has to end to dock rather than float. */
export const DOCK_ZONE = 56;

/** The thickness of a docked rail, as a share of the window. */
const DOCK_MIN = 260;
const DOCK_MAX_SHARE = 0.5;

/** Collapsed, the panel is a mark this many pixels across. */
export const MIN_SIZE = 44;

/**
 * Turn a stored placement into the exact CSS to paint.
 *
 * This returns the style rather than a position, and that is the point. A
 * panel sized by its content has no height yet, so computing `top` from one
 * means guessing it — and the guess was the minimum, which put a
 * bottom-anchored panel 180px below the window. Anchoring by the edge it is
 * attached to lets the browser do the sizing, which cannot overflow.
 *
 * It also has to survive a hostile world: a position saved on a monitor that
 * has been unplugged, a window a quarter of its old width, a record written
 * by an older version, or nothing at all. It answers with something on
 * screen in every case, because the alternative is a panel nobody can reach
 * to dismiss.
 *
 * @param {object|null} stored {mode, corner, edge, w, h}
 * @param {{width:number, height:number}} view
 */
export function place(stored, view) {
  const mode = ['float', 'dock', 'min'].includes(stored?.mode) ? stored.mode : 'float';
  const corner = CORNERS.includes(stored?.corner) ? stored.corner : 'br';
  const edge = ['left', 'right', 'top'].includes(stored?.edge) ? stored.edge : 'right';
  const AUTO = 'auto';

  if (mode === 'min') {
    // Collapsed to a mark, still in a corner, still inside the window.
    const inset = Math.min(MARGIN, Math.max(0, Math.floor(Math.min(view.width, view.height) / 2) - MIN_SIZE));
    return {
      mode, corner, edge, w: MIN_SIZE, h: MIN_SIZE,
      style: {
        left: corner.endsWith('l') ? `${inset}px` : AUTO,
        right: corner.endsWith('l') ? AUTO : `${inset}px`,
        top: corner.startsWith('t') ? `${inset}px` : AUTO,
        bottom: corner.startsWith('t') ? AUTO : `${inset}px`,
        width: `${MIN_SIZE}px`, height: `${MIN_SIZE}px`,
      },
    };
  }

  if (mode === 'dock') {
    // A rail, flush to its edge, spanning the window. Its thickness is the
    // only thing stored, and it can never take more than half the screen —
    // a sidebar that covers the conversation is not a sidebar.
    /*
     * The ceiling is half the window, but never more than the window.
     *
     * `Math.max(DOCK_MIN, half)` alone forced a 260px rail into a 233px
     * window and parked it at left: -27 — found by the property test, in a
     * viewport narrow enough that nobody would have tried it by hand but
     * ordinary for a split-screen pane or a narrow devtools layout. Below
     * the comfortable minimum a dock simply takes the whole width, which is
     * the honest answer at that size.
     */
    const railCap = (span, floorSize) =>
      Math.min(span, Math.max(floorSize, Math.floor(span * DOCK_MAX_SHARE)));

    if (edge === 'top') {
      const cap = railCap(view.height, MIN_H);
      const h = clamp(num(stored?.h) ?? 320, Math.min(MIN_H, cap), cap);
      return { mode, corner, edge, w: view.width, h,
        style: { left: '0px', right: '0px', top: '0px', bottom: AUTO,
          width: AUTO, height: `${h}px` } };
    }
    const cap = railCap(view.width, DOCK_MIN);
    const w = clamp(num(stored?.w) ?? 380, Math.min(DOCK_MIN, cap), cap);
    return { mode, corner, edge, w, h: null,
      style: { left: edge === 'left' ? '0px' : AUTO, right: edge === 'left' ? AUTO : '0px',
        top: '0px', bottom: '0px', width: `${w}px`, height: AUTO } };
  }

  const { w, h } = clampSize(stored, view);
  const insetX = clamp(num(stored?.insetX) ?? MARGIN, 0, Math.max(0, view.width - w));
  const insetY = clamp(num(stored?.insetY) ?? MARGIN, 0,
    Math.max(0, view.height - (h ?? MIN_H)));
  return {
    mode, corner, edge, w, h, insetX, insetY,
    style: {
      left: corner.endsWith('l') ? `${insetX}px` : AUTO,
      right: corner.endsWith('l') ? AUTO : `${insetX}px`,
      top: corner.startsWith('t') ? `${insetY}px` : AUTO,
      bottom: corner.startsWith('t') ? AUTO : `${insetY}px`,
      width: `${w}px`, height: h === null ? AUTO : `${h}px`,
    },
  };
}

/**
 * What a drag landed on: a dock, or a corner.
 *
 * Dragging a window against an edge and having it take that edge is a
 * gesture people already know from every desktop since 2009, so docking does
 * not need a control to be discoverable — it needs the edge to be sticky.
 * Everything else snaps to the nearest corner, because free placement lets
 * somebody park the panel half off the screen and makes the position
 * meaningless the next time the window changes size.
 */
export function fromDrag(rect, view, prev = {}, pointer = null) {
  // Measured from the pointer, not from the panel's edge.
  //
  // A panel grabbed by the middle of its header has its left edge about
  // 190px to the left of the cursor, so throwing the cursor at the left edge
  // left the panel's own edge at -190 and no edge test could see it. It is
  // also simply what the hand is doing: snapping is aimed with the cursor,
  // the way it is in every window manager.
  const x = pointer ? pointer.x : rect.left + rect.width / 2;
  const y = pointer ? pointer.y : rect.top + rect.height / 2;
  if (x <= DOCK_ZONE) return { ...prev, mode: 'dock', edge: 'left' };
  if (x >= view.width - DOCK_ZONE) return { ...prev, mode: 'dock', edge: 'right' };
  if (y <= DOCK_ZONE) return { ...prev, mode: 'dock', edge: 'top' };
  return { ...prev, mode: 'float', corner: cornerOf(rect, view),
    insetX: MARGIN, insetY: MARGIN };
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
