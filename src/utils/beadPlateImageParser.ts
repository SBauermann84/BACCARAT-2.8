export type BeadOutcome = 'P' | 'B' | 'T';

export interface PixelImageLike {
  width: number;
  height: number;
  data: Uint8ClampedArray | Uint8Array;
}

export interface NormalizedCropRect {
  x: number; // 0..1
  y: number; // 0..1
  width: number; // 0..1
  height: number; // 0..1
}

export interface DetectedBeadCell {
  row: number;
  col: number;
  outcome: BeadOutcome | null;
  centerX: number;
  centerY: number;
  confidence: number;
}

export interface BeadPlateParseResult {
  outcomes: BeadOutcome[];
  grid: (BeadOutcome | null)[][]; // [row 0..rows-1][col 0..cols-1]
  cells: DetectedBeadCell[];
  rows: number;
  cols: number;
  gridBounds: {
    left: number;
    top: number;
    width: number;
    height: number;
  };
  counts: {
    P: number;
    B: number;
    T: number;
  };
  warnings: string[];
}

export interface BeadPlateParseOptions {
  crop?: NormalizedCropRect | null;
  rows?: number;
  colsOverride?: number | null;
}

/**
 * Classifies an RGB pixel as Player (Blue), Banker (Red), Tie (Green), or null.
 * Uses ratio + channel-margin rules so warm beige/tan/wood table backgrounds
 * (where R > G > B mildly) are NOT misclassified as Banker red.
 */
export function classifyBeadColor(r: number, g: number, b: number): BeadOutcome | null {
  // Banker Red: strong red dominance over both green and blue
  if (
    r >= 115 &&
    r - g >= 48 &&
    r - b >= 48 &&
    r > g * 1.42 &&
    r > b * 1.42
  ) {
    return 'B';
  }

  // Player Blue: strong blue dominance over red, clearly bluer than green
  if (
    b >= 115 &&
    b - r >= 50 &&
    b - g >= 22 &&
    b > r * 1.42 &&
    b > g * 1.12
  ) {
    return 'P';
  }

  // Tie Green: clear green peak over both red and blue
  if (
    g >= 90 &&
    g - r >= 32 &&
    g - b >= 20 &&
    g > r * 1.3 &&
    g > b * 1.2
  ) {
    return 'T';
  }

  return null;
}

interface PeakSegment {
  start: number;
  end: number;
  center: number;
  mass: number;
}

function extract1DPeaks(profile: Float64Array, minRatioOfMax = 0.22, minPeakLen = 4): PeakSegment[] {
  let maxVal = 0;
  for (let i = 0; i < profile.length; i++) {
    if (profile[i] > maxVal) maxVal = profile[i];
  }
  if (maxVal <= 0) return [];

  const threshold = Math.max(2, maxVal * minRatioOfMax);
  const rawSegments: PeakSegment[] = [];
  let inSeg = false;
  let segStart = 0;

  for (let i = 0; i < profile.length; i++) {
    if (profile[i] >= threshold) {
      if (!inSeg) {
        inSeg = true;
        segStart = i;
      }
    } else if (inSeg) {
      inSeg = false;
      rawSegments.push(buildSegment(profile, segStart, i - 1));
    }
  }
  if (inSeg) {
    rawSegments.push(buildSegment(profile, segStart, profile.length - 1));
  }

  // Filter out tiny specks (such as corner Pair dots or noise)
  const valid = rawSegments.filter(s => (s.end - s.start + 1) >= minPeakLen);
  if (valid.length === 0) return [];

  // Merge segments separated by a 1-2px anti-aliasing gap
  const merged: PeakSegment[] = [valid[0]];
  for (let i = 1; i < valid.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = valid[i];
    if (curr.start - prev.end <= 2) {
      merged[merged.length - 1] = buildSegment(profile, prev.start, curr.end);
    } else {
      merged.push(curr);
    }
  }

  return merged;
}

function buildSegment(profile: Float64Array, start: number, end: number): PeakSegment {
  let weightedSum = 0;
  let mass = 0;
  for (let i = start; i <= end; i++) {
    weightedSum += i * profile[i];
    mass += profile[i];
  }
  return {
    start,
    end,
    center: mass > 0 ? weightedSum / mass : (start + end) / 2,
    mass
  };
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

function estimatePitchFromPeaks(peaks: PeakSegment[], fallbackPitch: number): number {
  if (peaks.length < 2) return fallbackPitch;
  const diffs: number[] = [];
  for (let i = 1; i < peaks.length; i++) {
    const d = peaks[i].center - peaks[i - 1].center;
    if (d >= 8) diffs.push(d);
  }
  if (diffs.length === 0) return fallbackPitch;

  // Normalize any multi-column gaps to base unit using smallest reasonable cluster
  const minDiff = Math.min(...diffs);
  const baseDiffs = diffs.filter(d => d <= minDiff * 1.45);
  return baseDiffs.length > 0 ? median(baseDiffs) : median(diffs);
}

/**
 * Finds the best regular grid origin offset `origin` such that `origin + k * pitch`
 * maximizes alignment with the observed peak centers.
 */
function fitGridOrigin(peaks: PeakSegment[], pitch: number, minBound: number, maxIndexHint: number): number {
  if (peaks.length === 0 || pitch <= 0) return minBound + pitch / 2;

  // Use first peak as base anchor, then refine phase mod pitch across all peaks
  const firstPeak = peaks[0].center;
  let sinSum = 0;
  let cosSum = 0;
  for (const p of peaks) {
    const phase = ((p.center - firstPeak) / pitch) * 2 * Math.PI;
    sinSum += Math.sin(phase) * p.mass;
    cosSum += Math.cos(phase) * p.mass;
  }
  const phaseOffset = Math.atan2(sinSum, cosSum) / (2 * Math.PI) * pitch;
  let alignedFirst = firstPeak + phaseOffset;

  // Step backward if there is room inside the bounding region for earlier empty/skipped rows/cols
  // For Bead Plate rows, row 0 is the topmost row containing circles (since col 0 always fills from row 0)
  while (alignedFirst - pitch >= minBound + pitch * 0.25 && peaks[0].center - (alignedFirst - pitch) < pitch * 0.45) {
    alignedFirst -= pitch;
  }

  // Ensure origin sits cleanly inside [minBound, minBound + maxIndexHint * pitch]
  if (maxIndexHint > 0) {
    // No-op hint check kept simple
  }
  return alignedFirst;
}

/**
 * Samples the middle annulus of a candidate Bead Plate cell (avoiding both the center
 * letter B/J/P/E/T and the outer corner Pair dots) to determine its color outcome.
 */
function sampleCellOutcome(
  img: PixelImageLike,
  cx: number,
  cy: number,
  cellW: number,
  cellH: number
): { outcome: BeadOutcome | null; confidence: number } {
  const radiusMin = Math.min(cellW, cellH) * 0.16;
  const radiusMax = Math.min(cellW, cellH) * 0.36;
  const rMinSq = radiusMin * radiusMin;
  const rMaxSq = radiusMax * radiusMax;

  const x0 = Math.max(0, Math.floor(cx - radiusMax));
  const x1 = Math.min(img.width - 1, Math.ceil(cx + radiusMax));
  const y0 = Math.max(0, Math.floor(cy - radiusMax));
  const y1 = Math.min(img.height - 1, Math.ceil(cy + radiusMax));

  let totalSamples = 0;
  let countP = 0;
  let countB = 0;
  let countT = 0;

  for (let y = y0; y <= y1; y++) {
    const dy = y - cy;
    const dySq = dy * dy;
    const rowOffset = y * img.width;
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      const distSq = dx * dx + dySq;
      if (distSq < rMinSq || distSq > rMaxSq) continue;

      totalSamples++;
      const idx = (rowOffset + x) * 4;
      const cls = classifyBeadColor(img.data[idx], img.data[idx + 1], img.data[idx + 2]);
      if (cls === 'P') countP++;
      else if (cls === 'B') countB++;
      else if (cls === 'T') countT++;
    }
  }

  if (totalSamples === 0) return { outcome: null, confidence: 0 };

  const bestCount = Math.max(countP, countB, countT);
  const ratio = bestCount / totalSamples;

  // Require at least 20% of the ring pixels to match a solid Bead color
  if (ratio < 0.2) {
    return { outcome: null, confidence: 0 };
  }

  const outcome: BeadOutcome = countB === bestCount ? 'B' : countP === bestCount ? 'P' : 'T';
  return {
    outcome,
    confidence: Number(Math.min(1, ratio / 0.65).toFixed(2))
  };
}

/**
 * Pure offline Bead Plate image parser.
 * Accepts raw RGBA pixel data and optional normalized crop rectangle.
 * Automatically detects the 6-row Bead Plate grid, samples each circle's solid ring
 * (avoiding center letters & Pair corner dots), and extracts outcomes in chronological
 * column-by-column, top-to-bottom order.
 */
export function parseBeadPlateFromImageData(
  img: PixelImageLike,
  options: BeadPlateParseOptions = {}
): BeadPlateParseResult {
  const rows = Math.max(1, options.rows ?? 6);
  const warnings: string[] = [];

  const crop = options.crop;
  const rx0 = crop ? Math.max(0, Math.floor(crop.x * img.width)) : 0;
  const ry0 = crop ? Math.max(0, Math.floor(crop.y * img.height)) : 0;
  const rx1 = crop ? Math.min(img.width, Math.ceil((crop.x + crop.width) * img.width)) : img.width;
  const ry1 = crop ? Math.min(img.height, Math.ceil((crop.y + crop.height) * img.height)) : img.height;

  const regionW = Math.max(1, rx1 - rx0);
  const regionH = Math.max(1, ry1 - ry0);

  // Build 1D projections of colored bead pixels inside the target region
  const rowProfile = new Float64Array(regionH);
  const colProfile = new Float64Array(regionW);

  for (let y = ry0; y < ry1; y++) {
    const rowIdx = y * img.width;
    let rowColored = 0;
    for (let x = rx0; x < rx1; x++) {
      const idx = (rowIdx + x) * 4;
      const cls = classifyBeadColor(img.data[idx], img.data[idx + 1], img.data[idx + 2]);
      if (cls !== null) {
        rowColored++;
        colProfile[x - rx0]++;
      }
    }
    rowProfile[y - ry0] = rowColored;
  }

  const minPeakPx = Math.max(4, Math.floor(Math.min(regionW, regionH) * 0.025));
  const rowPeaks = extract1DPeaks(rowProfile, 0.18, minPeakPx);
  const colPeaks = extract1DPeaks(colProfile, 0.18, minPeakPx);

  if (rowPeaks.length === 0 || colPeaks.length === 0) {
    return {
      outcomes: [],
      grid: Array.from({ length: rows }, () => []),
      cells: [],
      rows,
      cols: 0,
      gridBounds: { left: rx0, top: ry0, width: regionW, height: regionH },
      counts: { P: 0, B: 0, T: 0 },
      warnings: ['Nenhum círculo azul (Player), vermelho (Banker) ou verde (Tie) detectado na área selecionada.']
    };
  }

  // Estimate cell width and height
  const rawColSpan = colPeaks[colPeaks.length - 1].end - colPeaks[0].start;
  const rawRowSpan = rowPeaks[rowPeaks.length - 1].end - rowPeaks[0].start;

  const avgColBlobW = median(colPeaks.map(p => p.end - p.start + 1));
  const avgRowBlobH = median(rowPeaks.map(p => p.end - p.start + 1));

  let cellH = crop && rowPeaks.length >= rows
    ? regionH / rows
    : estimatePitchFromPeaks(rowPeaks, Math.max(avgRowBlobH * 1.18, rawRowSpan / Math.max(1, rowPeaks.length)));

  let cellW = options.colsOverride && options.colsOverride > 0
    ? regionW / options.colsOverride
    : estimatePitchFromPeaks(colPeaks, cellH || Math.max(avgColBlobW * 1.18, rawColSpan / Math.max(1, colPeaks.length)));

  // If user cropped tightly around a grid with < 6 rows filled yet, cross-link square cell pitch
  if (rowPeaks.length < 2 && colPeaks.length >= 2) {
    cellH = cellW;
  } else if (colPeaks.length < 2 && rowPeaks.length >= 2) {
    cellW = cellH;
  } else if (Math.abs(cellW - cellH) / Math.max(cellW, cellH) <= 0.18) {
    // Average slight rounding differences while keeping true aspect ratio
    const avg = (cellW + cellH) / 2;
    cellW = avg;
    cellH = avg;
  }

  // Safety clamps
  cellW = Math.max(8, cellW);
  cellH = Math.max(8, cellH);

  // Align grid origin
  const cy0 = crop && Math.abs(regionH - rows * cellH) <= cellH * 0.65
    ? ry0 + (regionH / rows) * 0.5
    : fitGridOrigin(
        rowPeaks.map(p => ({ ...p, center: p.center + ry0 })),
        cellH,
        ry0,
        rows
      );

  const cx0 = options.colsOverride && options.colsOverride > 0
    ? rx0 + (regionW / options.colsOverride) * 0.5
    : fitGridOrigin(
        colPeaks.map(p => ({ ...p, center: p.center + rx0 })),
        cellW,
        rx0,
        Math.ceil(regionW / cellW)
      );

  // Number of columns from cx0 to the end of colored columns (or colsOverride)
  const maxColoredX = rx0 + colPeaks[colPeaks.length - 1].center;
  const detectedCols = options.colsOverride && options.colsOverride > 0
    ? options.colsOverride
    : Math.max(1, Math.round((maxColoredX - cx0) / cellW) + 1);

  const grid: (BeadOutcome | null)[][] = Array.from({ length: rows }, () => Array(detectedCols).fill(null));
  const cells: DetectedBeadCell[] = [];

  for (let c = 0; c < detectedCols; c++) {
    const cx = cx0 + c * cellW;
    if (cx < 0 || cx >= img.width) continue;
    for (let r = 0; r < rows; r++) {
      const cy = cy0 + r * cellH;
      if (cy < 0 || cy >= img.height) continue;

      const sampled = sampleCellOutcome(img, cx, cy, cellW, cellH);
      grid[r][c] = sampled.outcome;
      cells.push({
        row: r,
        col: c,
        outcome: sampled.outcome,
        centerX: cx,
        centerY: cy,
        confidence: sampled.confidence
      });
    }
  }

  // Extract chronological outcomes column-by-column, stopping once trailing empty cells begin
  const outcomes: BeadOutcome[] = [];
  const counts = { P: 0, B: 0, T: 0 };
  let foundEmptyTail = false;

  for (let c = 0; c < detectedCols && !foundEmptyTail; c++) {
    for (let r = 0; r < rows; r++) {
      const val = grid[r][c];
      if (!val) {
        // Check if any subsequent cells are filled (in case of a single missed cell vs true end of shoe)
        const hasMoreLater =
          r + 1 < rows && grid[r + 1][c] !== null ||
          (c + 1 < detectedCols && grid[0][c + 1] !== null);
        if (!hasMoreLater) {
          foundEmptyTail = true;
          break;
        } else {
          warnings.push(`Célula na coluna ${c + 1}, linha ${r + 1} não identificada automaticamente.`);
          continue;
        }
      }
      outcomes.push(val);
      counts[val]++;
    }
  }

  return {
    outcomes,
    grid,
    cells,
    rows,
    cols: detectedCols,
    gridBounds: {
      left: Math.max(0, cx0 - cellW * 0.5),
      top: Math.max(0, cy0 - cellH * 0.5),
      width: detectedCols * cellW,
      height: rows * cellH
    },
    counts,
    warnings
  };
}

export const MAX_BATCH_BEAD_IMAGES = 20;

export function flattenBeadGridOutcomes(grid: (BeadOutcome | null)[][]): {
  outcomes: BeadOutcome[];
  counts: { P: number; B: number; T: number };
} {
  if (!grid || grid.length === 0) {
    return { outcomes: [], counts: { P: 0, B: 0, T: 0 } };
  }
  const rows = grid.length;
  const cols = grid[0]?.length || 0;
  const outcomes: BeadOutcome[] = [];
  const counts = { P: 0, B: 0, T: 0 };

  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < rows; r++) {
      const val = grid[r]?.[c];
      if (val) {
        outcomes.push(val);
        counts[val]++;
      }
    }
  }
  return { outcomes, counts };
}

/**
 * Generates strictly increasing timestamps (oldest -> newest) guaranteed to sit
 * strictly after `latestExistingTimestamp`, preventing consecutive batch imports
 * or live table clicks from ever interleaving out of chronological order.
 */
export function buildSequentialBulkTimestamps(
  count: number,
  latestExistingTimestamp: number = 0,
  now: number = Date.now()
): number[] {
  if (count <= 0) return [];
  const baseStart =
    latestExistingTimestamp > 0
      ? Math.max(latestExistingTimestamp + 1, now - (count - 1))
      : now - (count - 1);

  const timestamps = new Array<number>(count);
  for (let i = 0; i < count; i++) {
    timestamps[i] = baseStart + i;
  }
  return timestamps;
}

