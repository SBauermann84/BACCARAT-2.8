import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  parseBeadPlateFromImageData,
  classifyBeadColor,
  flattenBeadGridOutcomes,
  buildSequentialBulkTimestamps,
  MAX_BATCH_BEAD_IMAGES,
  BeadOutcome,
  PixelImageLike
} from './beadPlateImageParser';

/**
 * Minimal pure-Node PNG RGBA decoder (supports 8-bit color types 2 RGB and 6 RGBA,
 * non-interlaced) for testing the offline Bead Plate parser on real PNG screenshots.
 */
function decodePngRgba(filePath: string): PixelImageLike {
  const buf = fs.readFileSync(filePath);
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  assert.ok(buf.subarray(0, 8).equals(sig), 'Valid PNG signature');

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks: Buffer[] = [];

  let offset = 8;
  while (offset < buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const data = buf.subarray(offset + 8, offset + 8 + length);

    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + length;
  }

  assert.equal(bitDepth, 8, 'Expected 8-bit PNG');
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  assert.ok(bpp === 3 || bpp === 4, `Unsupported PNG colorType ${colorType}`);

  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const stride = width * bpp;
  const recon = new Uint8Array(height * stride);

  const paeth = (a: number, b: number, c: number): number => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    if (pa <= pb && pa <= pc) return a;
    if (pb <= pc) return b;
    return c;
  };

  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const rowIn = y * (stride + 1) + 1;
    const rowOut = y * stride;
    for (let x = 0; x < stride; x++) {
      const val = raw[rowIn + x];
      const a = x >= bpp ? recon[rowOut + x - bpp] : 0;
      const b = y > 0 ? recon[rowOut - stride + x] : 0;
      const c = y > 0 && x >= bpp ? recon[rowOut - stride + x - bpp] : 0;

      let out = val;
      if (filter === 1) out = (val + a) & 0xff;
      else if (filter === 2) out = (val + b) & 0xff;
      else if (filter === 3) out = (val + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) out = (val + paeth(a, b, c)) & 0xff;

      recon[rowOut + x] = out;
    }
  }

  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const srcIdx = y * stride + x * bpp;
      const dstIdx = (y * width + x) * 4;
      rgba[dstIdx] = recon[srcIdx];
      rgba[dstIdx + 1] = recon[srcIdx + 1];
      rgba[dstIdx + 2] = recon[srcIdx + 2];
      rgba[dstIdx + 3] = bpp === 4 ? recon[srcIdx + 3] : 255;
    }
  }

  return { width, height, data: rgba };
}

function makeSyntheticBeadPlate(
  outcomes: BeadOutcome[],
  opts?: {
    totalCols?: number;
    cellSize?: number;
    marginX?: number;
    marginY?: number;
    bgColor?: [number, number, number];
    darkTheme?: boolean;
  }
): PixelImageLike {
  const rows = 6;
  const totalCols = opts?.totalCols ?? Math.max(12, Math.ceil(outcomes.length / rows));
  const cellSize = opts?.cellSize ?? 28;
  const marginX = opts?.marginX ?? 24;
  const marginY = opts?.marginY ?? 18;
  const width = marginX * 2 + totalCols * cellSize;
  const height = marginY * 2 + rows * cellSize;
  const data = new Uint8ClampedArray(width * height * 4);

  const bg = opts?.bgColor ?? [202, 166, 138]; // warm casino table tan margin
  const cardBg: [number, number, number] = opts?.darkTheme ? [18, 22, 30] : [255, 255, 255];

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const inCard =
        x >= marginX - 4 &&
        x < width - marginX + 4 &&
        y >= marginY - 4 &&
        y < height - marginY + 4;
      const [r, g, b] = inCard ? cardBg : bg;
      const idx = (y * width + x) * 4;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = 255;
    }
  }

  const colorFor = (o: BeadOutcome): [number, number, number] =>
    o === 'B' ? [225, 42, 52] : o === 'P' ? [48, 118, 240] : [36, 160, 74];

  outcomes.forEach((o, i) => {
    const col = Math.floor(i / rows);
    const row = i % rows;
    if (col >= totalCols) return;

    const cx = marginX + (col + 0.5) * cellSize;
    const cy = marginY + (row + 0.5) * cellSize;
    const radius = cellSize * 0.4;
    const [cr, cg, cb] = colorFor(o);

    for (let y = Math.max(0, Math.floor(cy - radius)); y <= Math.min(height - 1, Math.ceil(cy + radius)); y++) {
      for (let x = Math.max(0, Math.floor(cx - radius)); x <= Math.min(width - 1, Math.ceil(cx + radius)); x++) {
        const dx = x - cx;
        const dy = y - cy;
        const dist = Math.hypot(dx, dy);
        if (dist <= radius) {
          const idx = (y * width + x) * 4;
          // Draw white center glyph cutout to mimic B / J / E letters
          if (dist < radius * 0.34 && Math.abs(dx) < radius * 0.14) {
            data[idx] = 255;
            data[idx + 1] = 255;
            data[idx + 2] = 255;
          } else {
            data[idx] = cr;
            data[idx + 1] = cg;
            data[idx + 2] = cb;
          }
        }
      }
    }
  });

  return { width, height, data };
}

test('classifyBeadColor rejects warm casino table tan/beige margins and detects P/B/T accurately', () => {
  assert.equal(classifyBeadColor(204, 168, 140), null, 'Warm tan table background must not classify as Banker red');
  assert.equal(classifyBeadColor(255, 255, 255), null, 'White card background must return null');
  assert.equal(classifyBeadColor(22, 24, 28), null, 'Dark card background must return null');
  assert.equal(classifyBeadColor(226, 40, 52), 'B');
  assert.equal(classifyBeadColor(46, 118, 242), 'P');
  assert.equal(classifyBeadColor(35, 162, 74), 'T');
});

test('parseBeadPlateFromImageData extracts synthetic light & dark Bead Plates with partial columns', () => {
  const expected: BeadOutcome[] = [
    'B', 'P', 'B', 'P', 'T', 'B',
    'P', 'P', 'B', 'B', 'P', 'T',
    'B', 'B', 'P', 'P' // partial 3rd column (4 beads)
  ];

  const lightImg = makeSyntheticBeadPlate(expected, { totalCols: 16 });
  const lightParsed = parseBeadPlateFromImageData(lightImg);
  assert.deepEqual(lightParsed.outcomes, expected);
  assert.deepEqual(lightParsed.counts, { P: 7, B: 7, T: 2 });

  const darkImg = makeSyntheticBeadPlate(expected, { totalCols: 16, darkTheme: true });
  const darkParsed = parseBeadPlateFromImageData(darkImg);
  assert.deepEqual(darkParsed.outcomes, expected);
});

test('parseBeadPlateFromImageData extracts all 72 exact rounds from user real screenshot', () => {
  const screenshotPath = path.resolve(
    process.cwd(),
    'public/assets/aistudio/Captura_de_tela_2026-05-18_135441_646eca6a.png'
  );
  assert.ok(fs.existsSync(screenshotPath), `Screenshot missing at ${screenshotPath}`);

  const img = decodePngRgba(screenshotPath);
  const parsed = parseBeadPlateFromImageData(img);

  const expected72: BeadOutcome[] = [
    // Col 1
    'B', 'B', 'P', 'P', 'B', 'B',
    // Col 2
    'B', 'P', 'B', 'P', 'B', 'B',
    // Col 3
    'B', 'P', 'B', 'B', 'P', 'B',
    // Col 4
    'P', 'P', 'P', 'B', 'B', 'B',
    // Col 5
    'B', 'P', 'B', 'B', 'P', 'B',
    // Col 6
    'P', 'B', 'P', 'P', 'B', 'P',
    // Col 7
    'B', 'P', 'B', 'B', 'B', 'P',
    // Col 8
    'P', 'P', 'B', 'B', 'B', 'B',
    // Col 9
    'P', 'B', 'B', 'B', 'B', 'B',
    // Col 10
    'B', 'B', 'T', 'B', 'P', 'P',
    // Col 11
    'B', 'B', 'B', 'P', 'P', 'P',
    // Col 12
    'B', 'P', 'T', 'P', 'T', 'B'
  ];

  assert.equal(parsed.outcomes.length, 72, `Expected 72 beads, got ${parsed.outcomes.length}. Warnings: ${parsed.warnings.join('; ')}`);
  assert.deepEqual(parsed.outcomes, expected72);
  assert.deepEqual(parsed.counts, { P: 27, B: 42, T: 3 });

  // Also test with a user-drawn manual crop box covering the grid area
  const cropped = parseBeadPlateFromImageData(img, {
    crop: { x: 0.015, y: 0.1, width: 0.65, height: 0.85 }
  });
  assert.deepEqual(cropped.outcomes, expected72);
});

test('parseBeadPlateFromImageData handles blank/no-bead image gracefully with warning', () => {
  const blank: PixelImageLike = {
    width: 120,
    height: 80,
    data: new Uint8ClampedArray(120 * 80 * 4).fill(240)
  };
  const res = parseBeadPlateFromImageData(blank);
  assert.equal(res.outcomes.length, 0);
  assert.ok(res.warnings.length > 0);
});

test('batch helpers flatten grids in column-major order and keep consecutive imports strictly sequential', () => {
  assert.equal(MAX_BATCH_BEAD_IMAGES, 20);

  const flat = flattenBeadGridOutcomes([
    ['P', 'B', null],
    ['B', 'T', null],
    ['T', null, null]
  ]);
  assert.deepEqual(flat.outcomes, ['P', 'B', 'T', 'B', 'T']);
  assert.deepEqual(flat.counts, { P: 1, B: 2, T: 2 });

  const batch1 = buildSequentialBulkTimestamps(72, 0, 1_000_000);
  assert.equal(batch1.length, 72);
  assert.equal(batch1[0], 1_000_000 - 71);
  assert.equal(batch1[71], 1_000_000);

  // Even when a larger batch (200 rounds) is imported only 5ms later, timestamps stay strictly > batch1[71]
  const batch2 = buildSequentialBulkTimestamps(200, batch1[batch1.length - 1], 1_000_005);
  assert.equal(batch2.length, 200);
  assert.ok(batch2[0] > batch1[batch1.length - 1], 'Batch 2 must never interleave before Batch 1');
  for (let i = 1; i < batch2.length; i++) {
    assert.ok(batch2[i] > batch2[i - 1], 'Batch timestamps must be strictly increasing');
  }
});

