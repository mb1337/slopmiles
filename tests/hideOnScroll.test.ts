import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { nextHideOnScrollState, type HideOnScrollState } from '../src/lib/hideOnScroll.js';

const MAX_Y = 2000;
const REVEAL = 54;

function scrollThrough(positions: number[], start: HideOnScrollState = { hidden: false, anchorY: 0, lastY: 0 }) {
  return positions.reduce((state, y) => nextHideOnScrollState(state, y, MAX_Y, REVEAL), start);
}

describe('nextHideOnScrollState', () => {
  it('stays visible inside the reveal zone', () => {
    assert.equal(scrollThrough([20, 40, 54]).hidden, false);
  });

  it('hides after scrolling down past the threshold', () => {
    assert.equal(scrollThrough([100, 105]).hidden, true);
    assert.equal(scrollThrough([100, 300, 600]).hidden, true);
  });

  it('ignores small jitters in either direction', () => {
    const hidden = scrollThrough([100, 300]);
    assert.equal(hidden.hidden, true);
    assert.equal(scrollThrough([295, 299, 294], hidden).hidden, true);
  });

  it('reveals after scrolling up past the threshold', () => {
    assert.equal(scrollThrough([100, 300, 600, 580]).hidden, false);
  });

  it('hides again when scrolling back down after a reveal', () => {
    assert.equal(scrollThrough([100, 600, 500, 520]).hidden, true);
  });

  it('always reveals at the top, including iOS overscroll above it', () => {
    assert.equal(scrollThrough([100, 600, -30]).hidden, false);
  });

  it('ignores rubber-band bounce past the bottom', () => {
    const hidden = scrollThrough([100, 1990, 2000]);
    assert.equal(scrollThrough([2060, 2030, 2000], hidden).hidden, true);
  });
});
