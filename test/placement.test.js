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
  CORNERS, MARGIN, MIN_W, MAX_W,
} from '../src/placement.js';

const view = (width, height) => ({ width, height });
const DESKTOP = view(1680, 1050);

test('with nothing stored it sits bottom-right, out of the way', () => {
  const p = place(null, DESKTOP);
  assert.equal(p.corner, 'br');
  assert.equal(p.left + p.w, DESKTOP.width - MARGIN);
  assert.ok(p.w >= MIN_W && p.w <= MAX_W);
});

test('a position saved on a monitor that is gone still lands on screen', () => {
  // 2,400px to the right on an ultrawide, reopened on a laptop.
  const stored = { corner: 'br', insetX: 2400, insetY: 1800, w: 560 };
  const p = place(stored, view(1280, 800));
  assert.ok(p.left >= 0, `left ${p.left} is off the left edge`);
  assert.ok(p.top >= 0, `top ${p.top} is off the top edge`);
  assert.ok(p.left + p.w <= 1280, `right edge ${p.left + p.w} is past the window`);
});

test('a window narrower than the panel floor shrinks the panel, not the window', () => {
  // A split-screen pane, or a phone-width viewport in a desktop browser. The
  // panel is allowed below its own minimum here; hanging off the edge is not
  // a thing it may do instead.
  const p = place({ corner: 'br', w: 520 }, view(360, 640));
  assert.ok(p.w <= 360 - MARGIN * 2, `panel ${p.w} does not fit a 360px window`);
  assert.ok(p.left >= 0 && p.left + p.w <= 360);
});

test('a corrupt or ancient stored record is ignored, not obeyed', () => {
  for (const stored of [
    { corner: 'middle' }, { corner: null }, { insetX: NaN, insetY: Infinity },
    { w: -400, h: -9 }, { w: 'wide' }, {}, undefined,
  ]) {
    const p = place(stored, DESKTOP);
    assert.ok(CORNERS.includes(p.corner), `corner ${p.corner} from ${JSON.stringify(stored)}`);
    assert.ok(Number.isFinite(p.left) && Number.isFinite(p.top),
      `non-finite position from ${JSON.stringify(stored)}`);
    assert.ok(p.w >= 120, `unusable width from ${JSON.stringify(stored)}`);
  }
});

test('whatever was stored, the panel is on screen — 4,000 random cases', () => {
  // The guarantee, stated as the only thing that must never fail. Inputs
  // include values no sane caller would produce, because a stored record is
  // read back from a disk somebody else can edit.
  let seed = 20261228;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const pick = (a) => a[Math.floor(rnd() * a.length)];

  for (let i = 0; i < 4000; i++) {
    const vw = Math.floor(rnd() * 2400) + 180;
    const vh = Math.floor(rnd() * 1600) + 160;
    const v = view(vw, vh);
    const stored = {
      corner: pick([...CORNERS, 'xx', null, undefined, 42]),
      insetX: pick([0, 20, 400, -900, 99999, NaN, null, undefined]),
      insetY: pick([0, 20, 400, -900, 99999, NaN, null, undefined]),
      w: pick([null, undefined, 300, 392, 620, 5000, -10, NaN]),
      h: pick([null, undefined, 200, 480, 4000, -10, NaN]),
    };
    const p = place(stored, v);

    assert.ok(Number.isFinite(p.left) && Number.isFinite(p.top) && Number.isFinite(p.w),
      `non-finite result for ${JSON.stringify({ stored, v })}`);
    assert.ok(p.left >= 0, `left ${p.left} < 0 for ${JSON.stringify({ stored, v })}`);
    assert.ok(p.top >= 0, `top ${p.top} < 0 for ${JSON.stringify({ stored, v })}`);
    assert.ok(p.left + p.w <= vw + 0.001,
      `right ${p.left + p.w} past ${vw} for ${JSON.stringify({ stored, v })}`);
    if (p.h !== null) {
      assert.ok(p.top + p.h <= vh + 0.001,
        `bottom ${p.top + p.h} past ${vh} for ${JSON.stringify({ stored, v })}`);
    }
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
  const out = fromDrag({ left: 30, top: 40, width: 392, height: 400 }, DESKTOP);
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
  assert.equal(place({ corner: 'br', w: 392 }, DESKTOP).h, null);
  assert.equal(resizeTo({ w: 392, h: null }, { x: -10, y: -10 }, 'br', DESKTOP).h, null);
});
