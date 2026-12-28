/**
 * Where the panel ends up, under hostile conditions.
 *
 * The failure this guards against is specific and unrecoverable: a panel
 * positioned off the edge of the window cannot be dragged back, cannot be
 * dismissed, and covers whatever it lands on. It happens for ordinary
 * reasons — a position saved on a monitor that is now unplugged, a window
 * dragged to a smaller screen, a split-screen pane, a stored record written
 * by an older version.
 *
 * So the property test below is the real one. Everything else is a named
 * case; that is the guarantee.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  place, clampSize, cornerOf, fromDrag, stepCorner, resizeTo,
  CORNERS, MARGIN, MIN_W, MAX_W, MIN_SIZE, DOCK_ZONE,
} from '../src/placement.js';

/**
 * The rectangle a style actually paints, so containment can be asserted on
 * the thing the browser will do rather than on an intermediate number.
 * `auto` means "sized by content", and for the purpose of this check the
 * worst case is the largest it could be — which is the rest of the window.
 */
const px = (v) => (v === 'auto' ? null : Number.parseFloat(v));
function rectOf(style, view) {
  const w = px(style.width) ?? view.width - (px(style.left) ?? 0) - (px(style.right) ?? 0);
  const h = px(style.height) ?? view.height - (px(style.top) ?? 0) - (px(style.bottom) ?? 0);
  const left = px(style.left) ?? view.width - (px(style.right) ?? 0) - w;
  const top = px(style.top) ?? view.height - (px(style.bottom) ?? 0) - h;
  return { left, top, w, h, right: left + w, bottom: top + h };
}

const view = (width, height) => ({ width, height });
const DESKTOP = view(1680, 1050);

test('with nothing stored it floats bottom-right, out of the way', () => {
  const p = place(null, DESKTOP);
  assert.equal(p.mode, 'float');
  assert.equal(p.corner, 'br');
  assert.equal(p.style.right, `${MARGIN}px`);
  assert.equal(p.style.bottom, `${MARGIN}px`);
  // Anchored by the edges it sits on, not by a computed top-left: a panel
  // sized by its content has no height yet, and guessing one is what put it
  // 180px below the window.
  assert.equal(p.style.left, 'auto');
  assert.equal(p.style.top, 'auto');
  assert.ok(p.w >= MIN_W && p.w <= MAX_W);
});

test('a dock takes its edge and spans the window', () => {
  for (const edge of ['left', 'right']) {
    const p = place({ mode: 'dock', edge }, DESKTOP);
    assert.equal(p.style.top, '0px');
    assert.equal(p.style.bottom, '0px');
    assert.equal(p.style[edge], '0px', `${edge} dock is not flush`);
    assert.equal(p.style[edge === 'left' ? 'right' : 'left'], 'auto');
  }
  const top = place({ mode: 'dock', edge: 'top' }, DESKTOP);
  assert.equal(top.style.left, '0px');
  assert.equal(top.style.right, '0px');
  assert.equal(top.style.bottom, 'auto');
});

test('a dock can never take more than half the window', () => {
  // A sidebar that covers the conversation is not a sidebar.
  const wide = place({ mode: 'dock', edge: 'right', w: 9000 }, DESKTOP);
  assert.ok(wide.w <= DESKTOP.width / 2, `${wide.w} of ${DESKTOP.width}`);
  const tall = place({ mode: 'dock', edge: 'top', h: 9000 }, DESKTOP);
  assert.ok(tall.h <= DESKTOP.height / 2, `${tall.h} of ${DESKTOP.height}`);
});

test('minimised is a mark in a corner, and still reachable', () => {
  for (const corner of CORNERS) {
    const p = place({ mode: 'min', corner }, view(320, 240));
    assert.equal(p.w, MIN_SIZE);
    const r = rectOf(p.style, view(320, 240));
    assert.ok(r.left >= 0 && r.top >= 0 && r.right <= 320 && r.bottom <= 240,
      `the mark is off screen in ${corner}: ${JSON.stringify(r)}`);
  }
});

test('dragging against an edge docks to it', () => {
  // The gesture every desktop has had since 2009, so docking needs a sticky
  // edge rather than a control to be discoverable.
  const v = DESKTOP;
  const box = { left: 600, top: 400, width: 392, height: 400, right: 992 };
  // Aimed with the cursor, not the panel's edge: a panel grabbed by the
  // middle of its header has its left edge ~190px left of the pointer, so an
  // edge test on the panel could never see a throw at the left of the screen.
  assert.equal(fromDrag(box, v, {}, { x: 4, y: 300 }).edge, 'left');
  assert.equal(fromDrag(box, v, {}, { x: v.width - 4, y: 300 }).edge, 'right');
  assert.equal(fromDrag(box, v, {}, { x: 700, y: 6 }).mode, 'dock');
  const mid = fromDrag(box, v, {}, { x: 700, y: 400 });
  assert.equal(mid.mode, 'float');
  assert.ok(DOCK_ZONE > 0);
});

test('a position saved on a monitor that is gone still lands on screen', () => {
  // 2,400px to the right on an ultrawide, reopened on a laptop.
  const v = view(1280, 800);
  const r = rectOf(place({ mode: 'float', corner: 'br', insetX: 2400, insetY: 1800, w: 560 }, v).style, v);
  assert.ok(r.left >= 0, `left ${r.left} is off the left edge`);
  assert.ok(r.top >= 0, `top ${r.top} is off the top edge`);
  assert.ok(r.right <= 1280, `right edge ${r.right} is past the window`);
});

test('a window narrower than the panel floor shrinks the panel, not the window', () => {
  // A split-screen pane, or a phone-width viewport in a desktop browser. The
  // panel is allowed below its own minimum here; hanging off the edge is not
  // a thing it may do instead.
  const v = view(360, 640);
  const p = place({ mode: 'float', corner: 'br', w: 520 }, v);
  assert.ok(p.w <= 360 - MARGIN * 2, `panel ${p.w} does not fit a 360px window`);
  const r = rectOf(p.style, v);
  assert.ok(r.left >= 0 && r.right <= 360);
});

test('a corrupt or ancient stored record is ignored, not obeyed', () => {
  for (const stored of [
    { corner: 'middle' }, { corner: null }, { insetX: NaN, insetY: Infinity },
    { w: -400, h: -9 }, { w: 'wide' }, {}, undefined,
  ]) {
    const p = place(stored, DESKTOP);
    assert.ok(CORNERS.includes(p.corner), `corner ${p.corner} from ${JSON.stringify(stored)}`);
    const r = rectOf(p.style, DESKTOP);
    assert.ok(Number.isFinite(r.left) && Number.isFinite(r.top),
      `non-finite position from ${JSON.stringify(stored)}`);
    assert.ok(p.w >= 44, `unusable width from ${JSON.stringify(stored)}`);
  }
});

test('whatever was stored, in any mode, it is on screen — 6,000 random cases', () => {
  // The guarantee, and the only one stated as a property. A panel positioned
  // off the edge cannot be dragged back, cannot be dismissed, and covers
  // whatever it lands on. Inputs include values no sane caller produces,
  // because a stored record is read back from a disk somebody else can edit —
  // and every mode is drawn, because a dock and a mark fail differently from
  // a floating panel.
  let seed = 20261228;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const pick = (a) => a[Math.floor(rnd() * a.length)];

  for (let i = 0; i < 6000; i++) {
    const vw = Math.floor(rnd() * 2400) + 180;
    const vh = Math.floor(rnd() * 1600) + 160;
    const v = view(vw, vh);
    const stored = {
      mode: pick(['float', 'dock', 'min', 'sideways', null, undefined, 7]),
      edge: pick(['left', 'right', 'top', 'bottom', '', null, undefined]),
      corner: pick([...CORNERS, 'xx', null, undefined, 42]),
      insetX: pick([0, 20, 400, -900, 99999, NaN, null, undefined]),
      insetY: pick([0, 20, 400, -900, 99999, NaN, null, undefined]),
      w: pick([null, undefined, 300, 392, 620, 5000, -10, NaN]),
      h: pick([null, undefined, 200, 480, 4000, -10, NaN]),
    };
    const p = place(stored, v);
    const where = JSON.stringify({ stored, v });

    assert.ok(['float', 'dock', 'min'].includes(p.mode), `bad mode ${p.mode} for ${where}`);
    const r = rectOf(p.style, v);
    assert.ok(Number.isFinite(r.left) && Number.isFinite(r.top)
      && Number.isFinite(r.w) && Number.isFinite(r.h), `non-finite result for ${where}`);
    assert.ok(r.left >= -0.001, `left ${r.left} < 0 for ${where}`);
    assert.ok(r.top >= -0.001, `top ${r.top} < 0 for ${where}`);
    assert.ok(r.right <= vw + 0.001, `right ${r.right} past ${vw} for ${where}`);
    assert.ok(r.bottom <= vh + 0.001, `bottom ${r.bottom} past ${vh} for ${where}`);
    // And always big enough to grab: a 3px panel is as unreachable as one
    // off the edge.
    assert.ok(r.w >= 20 && r.h >= 20, `unusably small ${r.w}x${r.h} for ${where}`);
  }
});

test('the nearest corner is measured from the centre, not the edge', () => {
  // A 500px panel whose left edge is at 700 on a 1680px screen has its centre
  // at 950 — just past the midpoint — so it belongs on the right. Measuring
  // from the nearest edge would have sent it left, which is not what the hand
  // that dragged it expects.
  const rect = { left: 700, top: 800, width: 500, height: 400 };
  assert.equal(cornerOf(rect, DESKTOP), 'br');
  assert.equal(cornerOf({ ...rect, left: 400 }, DESKTOP), 'bl');
  assert.equal(cornerOf({ ...rect, top: 100 }, DESKTOP), 'tr');
});

test('a drag always lands at the standard inset', () => {
  // Snapping is the point: it is what stops somebody parking the panel half
  // off the screen and makes the result the same wherever they let go.
  // Clear of every edge, so it is a corner rather than a dock.
  const out = fromDrag({ left: 300, top: 300, width: 392, height: 400, right: 692 },
    DESKTOP, {}, { x: 496, y: 500 });
  assert.equal(out.mode, 'float');
  assert.equal(out.corner, 'tl');
  assert.equal(out.insetX, MARGIN);
  assert.equal(out.insetY, MARGIN);
});

test('arrow keys move between corners the way somebody would guess', () => {
  assert.equal(stepCorner('br', 'ArrowLeft'), 'bl');
  assert.equal(stepCorner('br', 'ArrowUp'), 'tr');
  assert.equal(stepCorner('tl', 'ArrowDown'), 'bl');
  assert.equal(stepCorner('tl', 'ArrowRight'), 'tr');
  assert.equal(stepCorner('br', 'Enter'), 'br', 'an unrelated key moved the panel');
  assert.equal(stepCorner('nonsense', 'ArrowUp'), 'tr', 'a bad corner was not recovered');
});

test('resizing grows the way the corner actually grows', () => {
  // The classic resize bug: a panel anchored bottom-right grows up and to the
  // left, so dragging its inner corner leftwards must make it wider. Each
  // corner is checked, because this is invisible until somebody tries the one
  // nobody tested.
  const start = { w: 400, h: 400 };
  assert.ok(resizeTo(start, { x: -60, y: -60 }, 'br', DESKTOP).w > 400, 'br did not widen');
  assert.ok(resizeTo(start, { x: 60, y: 60 }, 'tl', DESKTOP).w > 400, 'tl did not widen');
  assert.ok(resizeTo(start, { x: 60, y: -60 }, 'bl', DESKTOP).w > 400, 'bl did not widen');
  assert.ok(resizeTo(start, { x: -60, y: 60 }, 'tr', DESKTOP).w > 400, 'tr did not widen');

  assert.ok(resizeTo(start, { x: -60, y: -60 }, 'br', DESKTOP).h > 400, 'br did not grow taller');
  assert.ok(resizeTo(start, { x: 60, y: 60 }, 'tl', DESKTOP).h > 400, 'tl did not grow taller');
});

test('resizing cannot exceed the window or collapse the panel', () => {
  const huge = resizeTo({ w: 400, h: 400 }, { x: -9000, y: -9000 }, 'br', view(800, 600));
  assert.ok(huge.w <= 800 - MARGIN * 2);
  assert.ok(huge.h <= 600 - MARGIN * 2);
  const tiny = resizeTo({ w: 400, h: 400 }, { x: 9000, y: 9000 }, 'br', DESKTOP);
  assert.ok(tiny.w >= MIN_W, `collapsed to ${tiny.w}`);
});

test('a height is optional, and stays optional', () => {
  // The panel is content-sized until somebody resizes it. `null` has to
  // survive the round trip or every panel would open at a fixed height.
  assert.equal(clampSize({ w: 392, h: null }, DESKTOP).h, null);
  assert.equal(place({ mode: 'float', corner: 'br', w: 392 }, DESKTOP).h, null);
  assert.equal(resizeTo({ w: 392, h: null }, { x: -10, y: -10 }, 'br', DESKTOP).h, null);
});

// ─────────────────────────────────────────── the worker and the store agree
//
// `background.js` owns every write to the history and `store.js` owns every
// read, and they cannot import from each other: a service worker and a
// content script do not share a module instance. So the constants are
// duplicated, and the first time they were, they disagreed — the worker wrote
// `log` while every reader asked for `history`. Nothing threw. The write
// succeeded, the read succeeded, and the popup would have shown an empty
// history for ever.
test('the service worker writes the key the store reads', async () => {
  const { readFileSync } = await import('node:fs');
  const grab = (file, name) => {
    const m = readFileSync(file, 'utf8').match(
      new RegExp(`const ${name} = ([^;]+);`));
    assert.ok(m, `${name} is not declared in ${file}`);
    return m[1].trim();
  };
  for (const name of ['KEY', 'MAX_LOG']) {
    assert.equal(grab('extension/background.js', name), grab('extension/store.js', name),
      `${name} differs between the worker and the store`);
  }
  // And the shape it writes has to be the shape the store returns.
  const worker = readFileSync('extension/background.js', 'utf8');
  for (const field of ['events', 'caught', 'redacted', 'sent']) {
    assert.ok(worker.includes(field), `the worker never touches ${field}`);
  }
});
