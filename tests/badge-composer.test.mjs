import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatBadgeText,
  renderBadgeBitmap,
  composeTopLeftIcon,
} from '../daemon/badge-composer.mjs';

test('formatBadgeText formats 0, 1..9, and 9+', () => {
  assert.equal(formatBadgeText(0), '');
  assert.equal(formatBadgeText(1), '1');
  assert.equal(formatBadgeText(9), '9');
  assert.equal(formatBadgeText(10), '9+');
  assert.equal(formatBadgeText(42), '9+');
});

test('renderBadgeBitmap generates valid BGRA buffers for 1..9 and 9+ across DPI sizes', () => {
  for (const size of [16, 24, 28, 32]) {
    for (const label of ['1', '2', '3', '4', '5', '6', '7', '8', '9', '9+']) {
      const buf = renderBadgeBitmap(label, size);
      assert.equal(buf.length, size * size * 4);

      let opaquePixels = 0;
      let brightPixels = 0;
      for (let i = 0; i < buf.length; i += 4) {
        const b = buf[i];
        const g = buf[i + 1];
        const r = buf[i + 2];
        const a = buf[i + 3];
        if (a >= 200) opaquePixels++;
        if (a >= 200 && r >= 200 && g >= 200 && b >= 200) brightPixels++;
      }
      assert.ok(opaquePixels > size * size * 0.4, `Expected opaque circle for ${label} @ ${size}`);
      assert.ok(brightPixels >= 6, `Expected bright glyph pixels for ${label} @ ${size}`);
    }
  }
});

test('composeTopLeftIcon blends only top-left quadrant and preserves bottom-right', () => {
  const side = 48;
  const base = Buffer.alloc(side * side * 4, 0);
  for (let i = 0; i < side * side; i++) {
    base[i * 4] = 200; // B
    base[i * 4 + 1] = 100; // G
    base[i * 4 + 2] = 50; // R
    base[i * 4 + 3] = 255; // A
  }

  const composed = composeTopLeftIcon(base, side, '3');
  assert.equal(composed.length, base.length);

  // Center of top-left badge (~x=14, y=14) should be modified
  const topLeftIdx = (14 * side + 14) * 4;
  assert.notEqual(composed[topLeftIdx], base[topLeftIdx]);

  // Bottom-right corner (x=45, y=45) must remain untouched
  const bottomRightIdx = (45 * side + 45) * 4;
  assert.equal(composed[bottomRightIdx], 200);
  assert.equal(composed[bottomRightIdx + 1], 100);
  assert.equal(composed[bottomRightIdx + 2], 50);
  assert.equal(composed[bottomRightIdx + 3], 255);
});
