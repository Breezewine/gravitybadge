const GLYPH_STROKES = {
  '0': [
    [
      [0.5, 0.08],
      [0.82, 0.16],
      [0.9, 0.5],
      [0.82, 0.84],
      [0.5, 0.92],
      [0.18, 0.84],
      [0.1, 0.5],
      [0.18, 0.16],
      [0.5, 0.08],
    ],
  ],
  '1': [
    [
      [0.26, 0.25],
      [0.54, 0.08],
      [0.54, 0.92],
    ],
    [
      [0.24, 0.92],
      [0.82, 0.92],
    ],
  ],
  '2': [
    [
      [0.16, 0.26],
      [0.28, 0.11],
      [0.52, 0.08],
      [0.78, 0.14],
      [0.86, 0.32],
      [0.76, 0.5],
      [0.16, 0.92],
      [0.88, 0.92],
    ],
  ],
  '3': [
    [
      [0.18, 0.2],
      [0.34, 0.09],
      [0.64, 0.08],
      [0.84, 0.2],
      [0.84, 0.36],
      [0.66, 0.48],
      [0.42, 0.49],
    ],
    [
      [0.66, 0.48],
      [0.86, 0.6],
      [0.86, 0.78],
      [0.66, 0.91],
      [0.34, 0.92],
      [0.16, 0.8],
    ],
  ],
  '4': [
    [
      [0.7, 0.92],
      [0.7, 0.08],
      [0.12, 0.66],
      [0.9, 0.66],
    ],
  ],
  '5': [
    [
      [0.84, 0.09],
      [0.22, 0.09],
      [0.18, 0.44],
      [0.54, 0.4],
      [0.82, 0.5],
      [0.86, 0.72],
      [0.72, 0.89],
      [0.42, 0.92],
      [0.16, 0.82],
    ],
  ],
  '6': [
    [
      [0.76, 0.12],
      [0.44, 0.08],
      [0.18, 0.26],
      [0.14, 0.64],
      [0.26, 0.88],
      [0.56, 0.92],
      [0.84, 0.82],
      [0.86, 0.58],
      [0.62, 0.46],
      [0.22, 0.52],
    ],
  ],
  '7': [
    [
      [0.14, 0.09],
      [0.88, 0.09],
      [0.42, 0.92],
    ],
  ],
  '8': [
    [
      [0.5, 0.48],
      [0.22, 0.39],
      [0.18, 0.2],
      [0.36, 0.08],
      [0.64, 0.08],
      [0.82, 0.2],
      [0.78, 0.39],
      [0.5, 0.48],
    ],
    [
      [0.5, 0.48],
      [0.18, 0.59],
      [0.14, 0.78],
      [0.34, 0.92],
      [0.66, 0.92],
      [0.86, 0.78],
      [0.82, 0.59],
      [0.5, 0.48],
    ],
  ],
  '9': [
    [
      [0.24, 0.88],
      [0.56, 0.92],
      [0.82, 0.74],
      [0.86, 0.36],
      [0.74, 0.12],
      [0.44, 0.08],
      [0.16, 0.18],
      [0.14, 0.42],
      [0.38, 0.54],
      [0.78, 0.48],
    ],
  ],
  '+': [
    [
      [0.5, 0.18],
      [0.5, 0.82],
    ],
    [
      [0.18, 0.5],
      [0.82, 0.5],
    ],
  ],
};

export function formatBadgeText(count) {
  const n = Number(count) || 0;
  if (n <= 0) return '';
  return n > 9 ? '9+' : String(Math.floor(n));
}

export function renderBadgeBitmap(text, size = 24) {
  const label = String(text || '').trim();
  const buf = Buffer.alloc(size * size * 4, 0);
  if (!label) return buf;

  const chars = Array.from(label).filter((ch) => GLYPH_STROKES[ch]);
  if (chars.length === 0) return buf;

  function distToSegment(px, py, ax, ay, bx, by) {
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    if (lenSq <= 1e-8) return Math.hypot(px - ax, py - ay);
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
  }

  const cx = size / 2;
  const cy = size / 2;
  const outerR = size * 0.48;
  const innerR = size * 0.435;
  const isMulti = chars.length > 1;

  // Precompute absolute segment coordinates for each character box
  const segments = [];
  const boxH = size * (isMulti ? 0.48 : 0.62);
  const strokeR = Math.max(isMulti ? 0.85 : 0.95, size * (isMulti ? 0.048 : 0.062));
  const charWidths = chars.map((ch) =>
    isMulti ? (ch === '+' ? size * 0.27 : size * 0.31) : size * 0.44,
  );
  const gap = isMulti ? size * 0.05 : 0;
  const totalW = charWidths.reduce((a, b) => a + b, 0) + (chars.length - 1) * gap;
  let curX = (size - totalW) / 2;
  const topY = (size - boxH) / 2;

  for (let ci = 0; ci < chars.length; ci++) {
    const bw = charWidths[ci];
    const strokes = GLYPH_STROKES[chars[ci]];
    for (const poly of strokes) {
      for (let pi = 0; pi < poly.length - 1; pi++) {
        segments.push([
          curX + poly[pi][0] * bw,
          topY + poly[pi][1] * boxH,
          curX + poly[pi + 1][0] * bw,
          topY + poly[pi + 1][1] * boxH,
        ]);
      }
    }
    curX += bw + gap;
  }

  const subOffsets = [0.125, 0.375, 0.625, 0.875];
  const samples = 16;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let accR = 0;
      let accG = 0;
      let accB = 0;
      let accA = 0;

      for (let sy = 0; sy < 4; sy++) {
        const py = y + subOffsets[sy];
        for (let sx = 0; sx < 4; sx++) {
          const px = x + subOffsets[sx];
          const distCenter = Math.hypot(px - cx, py - cy);
          if (distCenter > outerR) continue;

          let minD = 1e9;
          for (let si = 0; si < segments.length; si++) {
            const s = segments[si];
            const d = distToSegment(px, py, s[0], s[1], s[2], s[3]);
            if (d < minD) minD = d;
          }

          let sr = 11;
          let sg = 11;
          let sb = 11;
          if (minD <= strokeR) {
            sr = 255;
            sg = 255;
            sb = 255;
          } else if (distCenter > innerR) {
            sr = 102;
            sg = 102;
            sb = 102;
          }

          accR += sr;
          accG += sg;
          accB += sb;
          accA += 255;
        }
      }

      if (accA === 0) continue;
      const idx = (y * size + x) * 4;
      const a = Math.round(accA / samples);
      // Subpixel RGB sums are already premultiplied by 1 per covered sample
      buf[idx] = Math.min(255, Math.round(accB / samples));
      buf[idx + 1] = Math.min(255, Math.round(accG / samples));
      buf[idx + 2] = Math.min(255, Math.round(accR / samples));
      buf[idx + 3] = a;
    }
  }

  return buf;
}

export function composeTopLeftIcon(baseBgraBuf, bufSide, text) {
  const out = Buffer.from(baseBgraBuf);
  const label = String(text || '').trim();
  if (!label) return out;

  const badgeSize = Math.max(12, Math.round(bufSide * 0.58));
  const badgeBuf = renderBadgeBitmap(label, badgeSize);

  for (let y = 0; y < badgeSize; y++) {
    for (let x = 0; x < badgeSize; x++) {
      const sIdx = (y * badgeSize + x) * 4;
      const sa = badgeBuf[sIdx + 3] / 255;
      if (sa <= 0) continue;
      const dIdx = (y * bufSide + x) * 4;
      const inv = 1 - sa;
      out[dIdx] = Math.min(255, Math.round(badgeBuf[sIdx] + out[dIdx] * inv));
      out[dIdx + 1] = Math.min(255, Math.round(badgeBuf[sIdx + 1] + out[dIdx + 1] * inv));
      out[dIdx + 2] = Math.min(255, Math.round(badgeBuf[sIdx + 2] + out[dIdx + 2] * inv));
      out[dIdx + 3] = Math.min(255, Math.round(badgeBuf[sIdx + 3] + out[dIdx + 3] * inv));
    }
  }

  return out;
}

export function getInlinedComposerSource() {
  return [
    `const GLYPH_STROKES = ${JSON.stringify(GLYPH_STROKES)};`,
    formatBadgeText.toString(),
    renderBadgeBitmap.toString(),
    composeTopLeftIcon.toString(),
  ].join('\n');
}
