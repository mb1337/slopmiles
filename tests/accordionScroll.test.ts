import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { computeAccordionRevealScroll } from '../src/lib/browser.js';

describe('computeAccordionRevealScroll', () => {
  it('compensates upward layout shift when an earlier day collapses and keeps the tapped day in view', () => {
    // Monday (600px) was open; user scrolled to scrollY=700 so Friday sat at y=220.
    // Monday collapses (-600px), Friday expands (height=360px) so nextTop=-380, nextBottom=-20.
    const result = computeAccordionRevealScroll({
      scrollY: 700,
      prevTop: 220,
      nextTop: -380,
      nextBottom: -20,
      safeTop: 66,
      safeBottom: 774,
    });

    assert.equal(result.anchorScrollTop, 100);
    // After anchoring to scrollY=100, Friday sits at [220, 580], already within [66, 774].
    assert.equal(result.revealScrollTop, null);
  });

  it('compensates even after browser scroll clamping and scrolls smoothly if expanded body overflows bottom', () => {
    // User tapped Sunday near the bottom of the screen (prevTop=650) while Tuesday (200px) collapsed.
    // Sunday expands to 450px tall -> after anchor compensation Sunday sits at [650, 1100].
    const result = computeAccordionRevealScroll({
      scrollY: 250,
      prevTop: 650,
      nextTop: 450,
      nextBottom: 900,
      safeTop: 66,
      safeBottom: 774,
    });

    assert.equal(result.anchorScrollTop, 50);
    // Needs 1100 - 774 = 326px scroll down to fit [324, 774] cleanly above the mobile bottom nav.
    assert.equal(result.revealScrollTop, 376);
  });

  it('caps downward reveal scroll so a tall day header aligns at safeTop instead of scrolling off the top', () => {
    // Tapped a very tall day (900px) at y=300 with no collapse above it.
    const result = computeAccordionRevealScroll({
      scrollY: 200,
      prevTop: 300,
      nextTop: 300,
      nextBottom: 1200,
      safeTop: 66,
      safeBottom: 774,
    });

    assert.equal(result.anchorScrollTop, null);
    // Max scroll down is 300 - 66 = 234px so header lands right at safeTop (66).
    assert.equal(result.revealScrollTop, 434);
  });

  it('scrolls up when tapped day header starts tucked behind the sticky mobile header', () => {
    const result = computeAccordionRevealScroll({
      scrollY: 400,
      prevTop: 24,
      nextTop: 24,
      nextBottom: 380,
      safeTop: 66,
      safeBottom: 774,
    });

    assert.equal(result.anchorScrollTop, null);
    // Scrolls up 42px so header lands at safeTop (66).
    assert.equal(result.revealScrollTop, 358);
  });

  it('clamps anchor scroll to 0 when collapsing an earlier day reduces document offset below prevTop', () => {
    // Monday (700px) collapsed; Friday moved to docY=220 while prevTop was 680 and scrollY was 240.
    const result = computeAccordionRevealScroll({
      scrollY: 240,
      prevTop: 680,
      nextTop: -20,
      nextBottom: 480,
      safeTop: 66,
      safeBottom: 774,
    });

    assert.equal(result.anchorScrollTop, 0);
    // At scrollY=0, Friday sits at [220, 720], completely inside [66, 774].
    assert.equal(result.revealScrollTop, null);
  });

  it('returns no scroll adjustments when the opened day stays put and already fits in view', () => {
    const result = computeAccordionRevealScroll({
      scrollY: 0,
      prevTop: 200,
      nextTop: 200,
      nextBottom: 520,
      safeTop: 66,
      safeBottom: 774,
    });

    assert.equal(result.anchorScrollTop, null);
    assert.equal(result.revealScrollTop, null);
  });
});
