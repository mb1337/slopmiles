import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  evaluateMobileKeyboardViewport,
  isTextEntryElement,
  type TextEntryLike,
} from '../src/lib/mobileKeyboard.js';

function mockEl(opts: {
  tagName: string;
  type?: string;
  inputmode?: string;
  disabled?: boolean;
  readOnly?: boolean;
  isContentEditable?: boolean;
}): TextEntryLike {
  const attrs: Record<string, string> = {};
  if (opts.type !== undefined) attrs.type = opts.type;
  if (opts.inputmode !== undefined) attrs.inputmode = opts.inputmode;
  if (opts.disabled) attrs.disabled = '';
  if (opts.readOnly) attrs.readonly = '';
  return {
    tagName: opts.tagName,
    disabled: opts.disabled,
    readOnly: opts.readOnly,
    isContentEditable: opts.isContentEditable,
    getAttribute: (name: string) => attrs[name.toLowerCase()] ?? null,
    hasAttribute: (name: string) => name.toLowerCase() in attrs,
  };
}

describe('isTextEntryElement', () => {
  it('returns true for editable text inputs, textareas, and contenteditable nodes', () => {
    assert.equal(isTextEntryElement(mockEl({ tagName: 'INPUT' })), true);
    assert.equal(isTextEntryElement(mockEl({ tagName: 'INPUT', type: 'text' })), true);
    assert.equal(isTextEntryElement(mockEl({ tagName: 'INPUT', type: 'number' })), true);
    assert.equal(isTextEntryElement(mockEl({ tagName: 'INPUT', type: 'password' })), true);
    assert.equal(isTextEntryElement(mockEl({ tagName: 'INPUT', type: 'email' })), true);
    assert.equal(isTextEntryElement(mockEl({ tagName: 'INPUT', type: 'search' })), true);
    assert.equal(isTextEntryElement(mockEl({ tagName: 'TEXTAREA' })), true);
    assert.equal(isTextEntryElement(mockEl({ tagName: 'DIV', isContentEditable: true })), true);
  });

  it('returns false for non-keyboard inputs, pickers, disabled/readonly, and inputmode=none', () => {
    assert.equal(isTextEntryElement(null), false);
    assert.equal(isTextEntryElement(undefined), false);
    assert.equal(isTextEntryElement(mockEl({ tagName: 'BUTTON' })), false);
    assert.equal(isTextEntryElement(mockEl({ tagName: 'SELECT' })), false);
    assert.equal(isTextEntryElement(mockEl({ tagName: 'INPUT', type: 'date' })), false);
    assert.equal(isTextEntryElement(mockEl({ tagName: 'INPUT', type: 'checkbox' })), false);
    assert.equal(isTextEntryElement(mockEl({ tagName: 'INPUT', type: 'radio' })), false);
    assert.equal(isTextEntryElement(mockEl({ tagName: 'INPUT', type: 'range' })), false);
    assert.equal(isTextEntryElement(mockEl({ tagName: 'INPUT', type: 'text', disabled: true })), false);
    assert.equal(isTextEntryElement(mockEl({ tagName: 'INPUT', type: 'text', readOnly: true })), false);
    assert.equal(isTextEntryElement(mockEl({ tagName: 'TEXTAREA', readOnly: true })), false);
    assert.equal(isTextEntryElement(mockEl({ tagName: 'INPUT', type: 'text', inputmode: 'none' })), false);
  });
});

describe('evaluateMobileKeyboardViewport', () => {
  it('detects iOS Safari keyboard (resizes-visual) and computes visual viewport insets', () => {
    const res = evaluateMobileKeyboardViewport({
      layoutWidth: 393,
      layoutHeight: 852,
      visualHeight: 468,
      visualOffsetTop: 280,
      visualScale: 1,
      baselineWidth: 393,
      baselineHeight: 852,
      isTextEntryFocused: true,
      wasViewportKeyboardOpen: false,
    });

    assert.equal(res.viewportKeyboardOpen, true);
    assert.equal(res.visualTop, 280);
    assert.equal(res.visualBottomInset, 104);
  });

  it('detects Android Chrome keyboard (resizes-visual, offsetTop=0) and reports bottom keyboard inset', () => {
    const res = evaluateMobileKeyboardViewport({
      layoutWidth: 412,
      layoutHeight: 820,
      visualHeight: 480,
      visualOffsetTop: 0,
      visualScale: 1,
      baselineWidth: 412,
      baselineHeight: 820,
      isTextEntryFocused: true,
      wasViewportKeyboardOpen: false,
    });

    assert.equal(res.viewportKeyboardOpen, true);
    assert.equal(res.visualTop, 0);
    assert.equal(res.visualBottomInset, 340);
  });

  it('detects Firefox Android keyboard (resizes-content) relative to orientation baseline and clears on dismiss', () => {
    const opened = evaluateMobileKeyboardViewport({
      layoutWidth: 412,
      layoutHeight: 480,
      visualHeight: 480,
      visualOffsetTop: 0,
      visualScale: 1,
      baselineWidth: 412,
      baselineHeight: 820,
      isTextEntryFocused: true,
      wasViewportKeyboardOpen: false,
    });

    assert.equal(opened.viewportKeyboardOpen, true);
    assert.equal(opened.nextBaselineHeight, 820);

    const dismissed = evaluateMobileKeyboardViewport({
      layoutWidth: 412,
      layoutHeight: 820,
      visualHeight: 820,
      visualOffsetTop: 0,
      visualScale: 1,
      baselineWidth: opened.nextBaselineWidth,
      baselineHeight: opened.nextBaselineHeight,
      isTextEntryFocused: true, // e.g., Android Back dismissed keyboard while input stayed focused
      wasViewportKeyboardOpen: true,
    });

    assert.equal(dismissed.viewportKeyboardOpen, false);
  });

  it('does not false-trigger when Safari address bar expands or collapses during scrolling', () => {
    const expandedBar = evaluateMobileKeyboardViewport({
      layoutWidth: 393,
      layoutHeight: 752,
      visualHeight: 752,
      visualOffsetTop: 0,
      visualScale: 1,
      baselineWidth: 393,
      baselineHeight: 852,
      isTextEntryFocused: false,
      wasViewportKeyboardOpen: false,
    });

    assert.equal(expandedBar.viewportKeyboardOpen, false);
    assert.equal(expandedBar.nextBaselineHeight, 752);
  });

  it('does not false-trigger when the user pinch-zooms without opening the keyboard', () => {
    const zoomed = evaluateMobileKeyboardViewport({
      layoutWidth: 393,
      layoutHeight: 852,
      visualHeight: 426,
      visualOffsetTop: 120,
      visualScale: 2,
      baselineWidth: 393,
      baselineHeight: 852,
      isTextEntryFocused: false,
      wasViewportKeyboardOpen: false,
    });

    assert.equal(zoomed.viewportKeyboardOpen, false);
    assert.equal(zoomed.visualTop, 0);
    assert.equal(zoomed.visualBottomInset, 0);
  });

  it('resets baseline cleanly when rotating from portrait to landscape', () => {
    const rotated = evaluateMobileKeyboardViewport({
      layoutWidth: 852,
      layoutHeight: 393,
      visualHeight: 393,
      visualOffsetTop: 0,
      visualScale: 1,
      baselineWidth: 393,
      baselineHeight: 852,
      isTextEntryFocused: false,
      wasViewportKeyboardOpen: false,
    });

    assert.equal(rotated.viewportKeyboardOpen, false);
    assert.equal(rotated.nextBaselineWidth, 852);
    assert.equal(rotated.nextBaselineHeight, 393);
  });

  it('detects landscape iPhone keyboard even with smaller screen height', () => {
    const landscapeKb = evaluateMobileKeyboardViewport({
      layoutWidth: 852,
      layoutHeight: 393,
      visualHeight: 205,
      visualOffsetTop: 110,
      visualScale: 1,
      baselineWidth: 852,
      baselineHeight: 393,
      isTextEntryFocused: true,
      wasViewportKeyboardOpen: false,
    });

    assert.equal(landscapeKb.viewportKeyboardOpen, true);
    assert.equal(landscapeKb.visualTop, 110);
    assert.equal(landscapeKb.visualBottomInset, 78);
  });
});
