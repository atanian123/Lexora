import type { Page } from "tesseract.js";

import { normalizePaper } from "./scanImage";

interface Column {
  left: number;
  right: number;
}

type ColumnPair = [Column, Column];
type ColumnProjection = "printed" | "notebook" | "whole";

interface PrintedLine {
  x: number;
  y: number;
  text: string;
  clipped?: boolean;
}

interface ReadColumnPair {
  left: PrintedLine[];
  right: PrintedLine[];
  separation: number;
}

interface VocabularyPage {
  columns: ColumnPair;
  pairs?: ColumnPair[];
  top?: number;
  bottom: number;
}

type TextVocabularyPage = VocabularyPage & { pairs: ColumnPair[]; top: number };

interface TextStrip {
  top: number;
  bottom: number;
  columns: Uint8Array;
  counts: Uint32Array;
}

export interface RecognizedPair {
  first: string;
  second: string;
  firstClipped?: boolean;
  secondClipped?: boolean;
}

const doubleQuote = /["“”„«»]/u;
const sentenceEnd = /[.!?…]["”’»)\]]*$/u;
const numberedTitle = /^\d{1,3}[.):\s-]+\p{Lu}[\p{L}\p{M}-]*(?:\s+[\p{L}\p{M}-]+)+$/u;

export async function recognizeVocabularyColumns(
  image: ImageData,
  recognizeColumn: (canvas: HTMLCanvasElement, role: 0 | 1, pass: number, total: number) => Promise<Page>,
  recognizeLine: (canvas: HTMLCanvasElement, role: 0 | 1, mixed: boolean) => Promise<Page>,
  mixedColumn?: 0 | 1,
  translationFirst = false
) {
  let ink = normalizePaper(image);
  const headerRows = removeHorizontalRules(ink, image.width, image.height);
  const strips = findTextStrips(ink, image.width, image.height);
  const stripPage = pageFromTextStrips(ink, image.width, image.height, strips, headerRows);
  const wholePage = !stripPage || stripPage.pairs.length === 1
    ? findWholeVocabularyPage(ink, image.width, image.height, "printed")
    : undefined;
  const wholeSingle = wholePage && !wholePage.pairs;
  // Keep the established crop for a conventional single table. A deskewed page can still recover a second table.
  let page: VocabularyPage | undefined = wholePage ?? stripPage;
  const angle = estimateVocabularySkew(ink, image.width, image.height, strips);
  if (Math.abs(angle) >= 0.75) {
    const rotated = straightenPage(image, angle);
    if (rotated) {
      const rotatedInk = normalizePaper(rotated);
      const rotatedHeaderRows = removeHorizontalRules(rotatedInk, rotated.width, rotated.height);
      const rotatedStrips = findTextStrips(rotatedInk, rotated.width, rotated.height);
      const straightened = pageFromTextStrips(rotatedInk, rotated.width, rotated.height, rotatedStrips, rotatedHeaderRows);
      if (straightened && straightened.pairs.length >= (page?.pairs?.length ?? 1) && (!wholeSingle || straightened.pairs.length > 1)) {
        page = straightened;
        image = rotated;
        ink = rotatedInk;
      }
    }
  }
  if (!page) return;
  const { top = 0, bottom } = page;
  const pairs = page.pairs ?? [page.columns];
  const readPairs: ReadColumnPair[] = [];
  for (const [index, pair] of pairs.entries()) {
    const read = (role: 0 | 1) => readColumn(image, ink, pair[role], top, bottom,
      (canvas) => recognizeColumn(canvas, role, index * 2 + role, pairs.length * 2),
      (canvas, mixed) => recognizeLine(canvas, role, mixed), mixedColumn === role);
    const left = await read(0);
    const right = await read(1);
    readPairs.push({ left, right, separation: pair[1].left - pair[0].left });
  }
  return alignColumnPairs(readPairs, translationFirst);
}

export function alignColumnPairs(pairs: readonly ReadColumnPair[], translationFirst = false) {
  const aligned = pairs.map(({ left, right, separation }) => alignColumns(left, right, separation));
  if (!aligned.some(Boolean)) return;

  return pairs.flatMap(({ left, right }, index) => {
    if (aligned[index]) return aligned[index];
    // Preserve the source lines as incomplete rows. If the source crop was empty, show the translation lines instead.
    if (!left.length && !right.length) return [{ first: "", second: "" }];
    const useLeft = translationFirst ? right.length === 0 : left.length > 0;
    return useLeft
      ? left.map(({ text, clipped }) => ({ first: text, second: "", ...(clipped ? { firstClipped: true } : {}) }))
      : right.map(({ text, clipped }) => ({ first: "", second: text, ...(clipped ? { secondClipped: true } : {}) }));
  });
}

export function alignRecognizedVocabularyColumns(image: ImageData, blocks: Page["blocks"]) {
  if (!blocks?.length) return;
  const page = findVocabularyPage(normalizePaper(image), image.width, image.height, true);
  if (!page) return;
  const [first, second] = page.columns;
  const gutter = (first.right + second.left) / 2;
  const columns: [PrintedLine[], PrintedLine[]] = [[], []];
  for (const block of blocks) {
    for (const { lines } of block.paragraphs) {
      for (const line of lines) {
        if (line.bbox.y0 < (page.top ?? 0) || line.bbox.y0 >= page.bottom) continue;
        const words = line.words.filter(({ bbox }) => bbox.x0 >= first.left && bbox.x1 <= second.right);
        for (const [index, column] of columns.entries()) {
          const group = words.filter(({ bbox }) => ((bbox.x0 + bbox.x1) / 2 < gutter) === (index === 0));
          const text = group.map((word) => word.text).join(" ").trim();
          if (!/\p{L}/u.test(text)) continue;
          const top = Math.min(...group.map(({ bbox }) => bbox.y0));
          const bottom = Math.max(...group.map(({ bbox }) => bbox.y1));
          column.push({ text, x: group[0].bbox.x0 - page.columns[index].left, y: (top + bottom) / 2 });
        }
      }
    }
  }
  columns.forEach((column) => column.sort((left, right) => left.y - right.y));
  return alignColumns(columns[0], columns[1], second.left - first.left, 2, false);
}

function textEdgeStep(height: number) {
  return Math.max(1, Math.round(height * 0.005));
}

function removeHorizontalRules(ink: Uint8Array, width: number, height: number) {
  const bars = new Uint8Array(height);
  const minBarHeight = Math.max(2, textEdgeStep(height));
  let barStart = 0;
  for (let y = 0; y < height; y += 1) {
    let run = 0;
    for (let x = 0; x < width; x += 1) {
      run = ink[y * width + x] >= 80 ? run + 1 : 0;
      if (run > width * 0.42) {
        // Rules can bridge gutters. Keep rows whose ink is broken into individual letters.
        ink.fill(0, y * width, (y + 1) * width);
        break;
      }
    }
    if (run <= width * 0.42) {
      barStart = y + 1;
    } else if (y - barStart + 1 === minBarHeight) {
      bars.fill(1, barStart, y + 1);
    } else if (y - barStart + 1 > minBarHeight) {
      bars[y] = 1;
    }
  }
  return bars;
}

function findTextStrips(ink: Uint8Array, width: number, height: number) {
  const stripHeight = Math.max(1, Math.round(height * 0.05));
  const strips: TextStrip[] = [];
  for (let top = 0; top < height; top += stripHeight) {
    const bottom = Math.min(top + stripHeight, height);
    const counts = new Uint32Array(width);
    let inked = 0;
    for (let y = top; y < bottom; y += 1) {
      const offset = y * width;
      for (let x = 0; x < width; x += 1) {
        if (ink[offset + x] < 80) continue;
        counts[x] += 1;
        inked += 1;
      }
    }
    const density = inked / ((bottom - top) * width);
    if (density < 0.01 || density > 0.35) continue;
    const minimum = Math.max(1, Math.ceil((bottom - top) * 0.02));
    const columns = Uint8Array.from(counts, (count) => Number(count >= minimum));
    if (columns.reduce((sum, column) => sum + column, 0) > width * 0.92) continue;
    strips.push({ top, bottom, columns, counts });
  }
  return strips;
}

function projectTextStrips(strips: TextStrip[], width: number, extendRight = false) {
  const votes = new Uint32Array(width);
  const projection = new Uint32Array(width);
  for (const { columns, counts } of strips) {
    for (let x = 0; x < width; x += 1) {
      votes[x] += columns[x];
      projection[x] += counts[x];
    }
  }
  // A column needs ink in roughly 30% of the text strips to survive the projection.
  return pairProjectedColumns(votes, width, Math.max(1, Math.ceil(strips.length * 0.3)), "printed", projection, extendRight);
}

function hasClearGutters(columns: Uint8Array, pairs: ColumnPair[]) {
  return pairs.every(([first, second]) => {
    // Long terms can extend from the left into a ragged gutter. Check the part next to the next column.
    const gapWidth = second.left - first.right;
    const coreWidth = Math.ceil(Math.max(gapWidth * 0.4, columns.length * 0.01));
    const gutter = columns.subarray(Math.max(first.right, second.left - coreWidth), second.left);
    return gutter.reduce((total, inked) => total + inked, 0) <= gutter.length * 0.1;
  });
}

function hasPairedInk(columns: Uint8Array, pairs: ColumnPair[], minColumnShare: number) {
  if (!hasClearGutters(columns, pairs)) return false;
  return pairs.every(([first, second]) => {
    return [first, second].every(({ left, right }) =>
      columns.subarray(left, right).reduce((total, inked) => total + inked, 0) >= Math.max(1, (right - left) * minColumnShare));
  });
}

function refineTextEdge(ink: Uint8Array, width: number, height: number, pairs: ColumnPair[], edge: number, direction: -1 | 1,
  headerRows?: Uint8Array) {
  const step = textEdgeStep(height);
  const columns = new Uint8Array(width);
  const textColumns = pairs.flat();
  let blanks = 0;
  let lastText = edge;
  let isolatedTextStart: number | undefined;
  for (let position = edge; position > 0 && position < height;) {
    const next = Math.max(0, Math.min(height, position + direction * step));
    const top = Math.min(position, next);
    const bottom = Math.max(position, next);
    if (headerRows?.subarray(top, bottom).includes(1)) {
      // A one-column run touching a removed header bar can be part of its title.
      return isolatedTextStart ?? lastText;
    }
    columns.fill(0);
    for (let y = top; y < bottom; y += 1) {
      for (let x = 0; x < width; x += 1) {
        if (ink[y * width + x] >= 80) columns[x] = 1;
      }
    }
    if (!hasClearGutters(columns, pairs)) break;
    const occupiedColumns = textColumns.filter(({ left, right }) => columns.subarray(left, right).includes(1)).length;
    isolatedTextStart = occupiedColumns === 1 ? (isolatedTextStart ?? lastText) : undefined;
    if (occupiedColumns) {
      lastText = next;
      blanks = 0;
    } else if (++blanks > 3) {
      break;
    }
    // Only move the crop when there is text beyond a short blank gap between lines.
    position = next;
  }
  return lastText;
}

function pageFromTextStrips(ink: Uint8Array, width: number, height: number, strips: TextStrip[],
  headerRows: Uint8Array): TextVocabularyPage | undefined {
  if (strips.length < 3) return;
  const candidates = projectTextStrips(strips, width);
  if (!candidates) return;
  const body = strips.filter(({ top, bottom, columns }) =>
    !headerRows.subarray(top, bottom).includes(1) && hasPairedInk(columns, candidates, 0.08));
  if (!body.length) return;
  const votedPairs = projectTextStrips(body, width);
  if (!votedPairs) return;
  const pairs = projectTextStrips(body, width, true) ?? votedPairs;
  const top = refineTextEdge(ink, width, height, votedPairs, body[0].top, -1, headerRows);
  const bottom = refineTextEdge(ink, width, height, votedPairs, body[body.length - 1].bottom, 1);
  return { columns: pairs[0], pairs, top, bottom };
}

export function findPrintedVocabularyPage(ink: Uint8Array, width: number, height: number) {
  const withoutRules = ink.slice(0, width * height);
  const headerRows = removeHorizontalRules(withoutRules, width, height);
  return pageFromTextStrips(withoutRules, width, height, findTextStrips(withoutRules, width, height), headerRows);
}

export function estimateVocabularySkew(ink: Uint8Array, width: number, height: number, strips = findTextStrips(ink, width, height)) {
  if (strips.length < 3) return 0;
  const sampleWidth = Math.min(600, width);
  const scale = sampleWidth / width;
  const maxShift = Math.ceil(height * scale * Math.tan(5 * Math.PI / 180) / 2);
  const projection = new Uint32Array(sampleWidth + 2 * maxShift);
  const rows: { y: number; inked: number[] }[] = [];
  for (const strip of strips) {
    for (let row = Math.ceil(strip.top * scale); row < strip.bottom * scale; row += 1) {
      const y = Math.floor(row / scale);
      const inked: number[] = [];
      for (let x = 0; x < sampleWidth; x += 1) {
        if (ink[y * width + Math.floor(x / scale)] >= 80) inked.push(x);
      }
      if (inked.length) rows.push({ y: row - height * scale / 2, inked });
    }
  }

  let angle = 0;
  let strongest = -1;
  for (let candidate = -5; candidate <= 5; candidate += 0.25) {
    const slope = Math.tan(candidate * Math.PI / 180);
    projection.fill(0);
    for (const { y, inked } of rows) {
      const offset = maxShift - Math.round(y * slope);
      for (const x of inked) projection[x + offset] += 1;
    }
    // Straight columns concentrate the votes on fewer x positions.
    const score = projection.reduce((total, count) => total + count * count, 0);
    if (score > strongest || (score === strongest && Math.abs(candidate) < Math.abs(angle))) {
      strongest = score;
      angle = candidate;
    }
  }
  return angle;
}

function straightenPage(image: ImageData, angle: number) {
  const source = document.createElement("canvas");
  const rotated = document.createElement("canvas");
  source.width = rotated.width = image.width;
  source.height = rotated.height = image.height;
  try {
    const input = source.getContext("2d");
    const output = rotated.getContext("2d", { alpha: false });
    if (!input || !output) return;
    input.putImageData(image, 0, 0);
    output.fillStyle = "white";
    output.fillRect(0, 0, image.width, image.height);
    output.translate(image.width / 2, image.height / 2);
    // Downward y coordinates make a rightward lean counterclockwise in the canvas.
    output.rotate(angle * Math.PI / 180);
    output.drawImage(source, -image.width / 2, -image.height / 2);
    return output.getImageData(0, 0, image.width, image.height);
  } finally {
    source.width = source.height = rotated.width = rotated.height = 0;
  }
}

export function findColumnPairs(ink: Uint8Array, width: number, height: number) {
  const withoutRules = ink.slice(0, width * height);
  removeHorizontalRules(withoutRules, width, height);
  return projectColumnPairs(withoutRules, width, height);
}

export function findColumns(ink: Uint8Array, width: number, height: number) {
  const pairs = findColumnPairs(ink, width, height);
  if (pairs?.length === 1) return pairs[0];
}

function projectColumnPairs(ink: Uint8Array, width: number, height: number, mode: ColumnProjection = "whole") {
  const projection = new Uint32Array(width);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (ink[y * width + x] >= 80) projection[x] += 1;
    }
  }
  return pairProjectedColumns(projection, width, Math.max(2, height * 0.003), mode);
}

function pairProjectedColumns(
  projection: Uint32Array, width: number, minimum: number, mode: ColumnProjection, strength = projection, extendRight = false
) {
  const bands: Column[] = [];
  for (let x = 0; x < width; x += 1) {
    if (projection[x] < minimum) continue;
    const band = bands[bands.length - 1];
    if (band && x - band.right <= width * 0.014) band.right = x + 1;
    else bands.push({ left: x, right: x + 1 });
  }

  // A narrow mark at the edge, such as a workbook rule, is too small to be a column.
  let content = bands.filter(({ left, right }) => right - left >= width * 0.06);
  if (content.length > 2) {
    // Removed slivers still limit padding because they remain in bands.
    const bothEdges = content[0].left <= width * 0.02 && content[content.length - 1].right >= width * 0.98;
    const strictEdges = mode === "printed" || (mode === "whole" && bothEdges);
    content = strictEdges ? filterPrintedSlivers(content, width) : filterSparseEdgeSlivers(content, projection, width);
  }
  if (content.length < 2 || content.length > 6 || content.length % 2 !== 0) return;

  const neighbours = mode === "notebook" ? bands : substantialBands(bands, content, strength, width);
  function pad(column: Column) {
    const index = neighbours.indexOf(column);
    const padding = Math.max(3, Math.round(width * 0.018));
    const next = neighbours[index + 1];
    const rightMargin = Math.max(1, Math.round(width * 0.01));
    return {
      left: Math.max(column.left - padding, neighbours[index - 1]?.right ?? 0),
      right: extendRight
        ? next ? Math.max(column.right, next.left - rightMargin) : width
        : Math.min(column.right + padding, next?.left ?? width)
    };
  }
  const pairs: ColumnPair[] = [];
  for (let index = 0; index < content.length; index += 2) {
    const first = content[index];
    const second = content[index + 1];
    if (second.left - first.right < width * 0.035 || neighbours.indexOf(second) - neighbours.indexOf(first) !== 1) return;
    pairs.push([pad(first), pad(second)]);
  }
  return pairs;
}

function substantialBands(bands: Column[], content: Column[], projection: Uint32Array, width: number) {
  const peak = ({ left, right }: Column) => projection.subarray(left, right).reduce((highest, count) => Math.max(highest, count), 0);
  const peaks = content.map(peak).sort((a, b) => a - b);
  const medianPeak = (peaks[Math.floor(peaks.length / 2)] + peaks[Math.floor((peaks.length - 1) / 2)]) / 2;
  // Inspect ink strength here because a recurring speck can cast as many strip votes as a column.
  return bands.filter((band) => band.right - band.left >= width * 0.01 || peak(band) >= medianPeak * 0.6);
}

function filterSparseEdgeSlivers(content: Column[], projection: Uint32Array, width: number) {
  const counts = content.map(({ left, right }) => projection.subarray(left, right).reduce((total, count) => total + count, 0));
  const strongest = Math.max(...counts);
  return content.filter(({ left, right }, index) => {
    const atEdge = left <= width * 0.02 || right >= width * 0.98;
    return !atEdge || right - left >= width * 0.12 || counts[index] >= strongest * 0.25;
  });
}

function filterPrintedSlivers(content: Column[], width: number) {
  const spans = content.map(({ left, right }) => right - left);
  const keep = content.map(({ left, right }, index) => {
    if (index !== 0 && index !== content.length - 1) return true;
    if (left <= width * 0.02 || right >= width * 0.98) return false;
    const otherWidths = spans.filter((_, other) => other !== index).sort((a, b) => a - b);
    const middle = Math.floor(otherWidths.length / 2);
    const median = (otherWidths[middle] + otherWidths[Math.ceil(otherWidths.length / 2) - 1]) / 2;
    return right - left >= median * 0.6;
  });
  if (content.length % 2 === 0 && keep.filter(Boolean).length === content.length - 1) {
    const index = keep.indexOf(false);
    const edge = content[index];
    const sameRole = spans[index === 0 ? 2 : index - 2];
    // A single shorter source or translation can still match the same role in the adjacent table.
    if (edge.left > width * 0.02 && edge.right < width * 0.98 &&
      spans[index] >= sameRole * 0.6 && spans[index] <= sameRole / 0.6) keep[index] = true;
  }
  return content.filter((_, index) => keep[index]);
}

export function findVocabularyPage(ink: Uint8Array, width: number, height: number, singlePair = false): VocabularyPage | undefined {
  const headerRows = removeHorizontalRules(ink, width, height);
  const page = findWholeVocabularyPage(ink, width, height, singlePair ? "notebook" : "whole");
  return page ?? (singlePair ? undefined : pageFromTextStrips(ink, width, height, findTextStrips(ink, width, height), headerRows));
}

function findWholeVocabularyPage(ink: Uint8Array, width: number, height: number, mode: ColumnProjection): VocabularyPage | undefined {
  function findPairs(bottom: number) {
    const pairs = projectColumnPairs(ink, width, bottom, mode);
    if (pairs && (mode !== "notebook" || pairs.length === 1)) return pairs;
  }
  function page(pairs: ColumnPair[], bottom: number) {
    return { columns: pairs[0], ...(pairs.length > 1 ? { pairs } : {}), bottom };
  }
  const pairs = findPairs(height);
  if (pairs) return page(pairs, height);

  // A lower strip of fabric or desktop can fill the gutter in the full-height projection.
  // Try the region above it only when a blank margin separates it from the vocabulary columns.
  const marginHeight = Math.max(20, Math.round(height * 0.055));
  const inset = Math.round(width * 0.04);
  let blankStart = Math.floor(height / 2);
  for (let y = blankStart; y < height - marginHeight; y += 1) {
    let pixels = 0;
    for (let x = inset; x < width - inset; x += 1) {
      if (ink[y * width + x] >= 80) pixels += 1;
    }
    if (pixels <= width * 0.005) continue;
    const blankHeight = y - blankStart;
    blankStart = y + 1;
    if (blankHeight < marginHeight) continue;

    const prefix = findPairs(y);
    if (!prefix) continue;
    const minimumInk = Math.max(3, (height - y) * 0.02);
    const background = new Uint8Array(width);
    let wide = 0;
    for (let x = 0; x < width; x += 1) {
      let count = 0;
      for (let row = y; row < height && count < minimumInk; row += 1) {
        if (ink[row * width + x] >= 80) count += 1;
      }
      if (count < minimumInk) continue;
      wide += 1;
      background[x] = 1;
    }
    if (wide >= width * 0.8 && prefix.every(([first, second]) => {
      const gutter = background.subarray(first.right, second.left).reduce((total, filled) => total + filled, 0);
      return gutter >= (second.left - first.right) * 0.6;
    })) return page(prefix, y);
  }
}

async function readColumn(
  original: ImageData,
  ink: Uint8Array,
  column: Column,
  pageTop: number,
  pageBottom: number,
  recognize: (canvas: HTMLCanvasElement) => Promise<Page>,
  recognizeLine: (canvas: HTMLCanvasElement, mixed: boolean) => Promise<Page>,
  mayContainMixedText: boolean
): Promise<PrintedLine[]> {
  const { width } = original;
  const pageHeight = pageBottom - pageTop;
  const crop = document.createElement("canvas");
  const sheet = document.createElement("canvas");
  const padding = 8;
  crop.width = column.right - column.left + padding * 2;
  crop.height = pageHeight + padding * 2;
  const scale = Math.min(2, 3000 / Math.max(crop.width, crop.height));
  sheet.width = Math.round(crop.width * scale);
  sheet.height = Math.round(crop.height * scale);
  try {
    const context = crop.getContext("2d", { alpha: false });
    const sheetContext = sheet.getContext("2d", { alpha: false });
    if (!context || !sheetContext) return [];
    const image = context.createImageData(crop.width, crop.height);
    image.data.fill(255);
    for (let y = pageTop; y < pageBottom; y += 1) {
      for (let x = column.left; x < column.right; x += 1) {
        const shade = 255 - ink[y * width + x];
        const offset = ((y - pageTop + padding) * crop.width + x - column.left + padding) * 4;
        image.data[offset] = image.data[offset + 1] = image.data[offset + 2] = shade;
      }
    }
    context.putImageData(image, 0, 0);
    sheetContext.imageSmoothingQuality = "high";
    sheetContext.drawImage(crop, 0, 0, sheet.width, sheet.height);
    const data = await recognize(sheet);
    const lines = data.blocks?.flatMap(({ paragraphs }) => paragraphs.flatMap(({ lines }) => lines)) ?? [];
    const scaleY = sheet.height / crop.height;
    const scaleX = sheet.width / crop.width;
    const result: PrintedLine[] = [];
    let retries = 0;
    for (const { bbox, text, confidence } of lines) {
      let value = text.trim().replace(/[ \t]{4,}[-–—_|]+$/u, "").replace(/\s+/g, " ");
      const touchesEdge = (pageTop === 0 && bbox.y0 / scaleY <= padding + 1) ||
        (pageBottom === original.height && bbox.y1 / scaleY >= padding + pageHeight - 1);
      // Fragments cut off by the frame can show up as a continuation of the last word.
      if ((touchesEdge && confidence < 30) || !/[\p{L}\p{N}]/u.test(value)) continue;
      const mixed = mayContainMixedText && confidence < 85 && doubleQuote.test(value);
      if (!touchesEdge && retries < 5 && (mixed || confidence < 35)) {
        retries += 1;
        // Faint strokes can disappear when flattening shadows. Re-read the original pixels for this line.
        const left = Math.max(column.left, Math.floor(column.left + (bbox.x0 - 12) / scaleX - padding));
        const right = Math.min(column.right, Math.ceil(column.left + (bbox.x1 + 12) / scaleX - padding));
        const top = Math.max(pageTop, Math.floor(pageTop + (bbox.y0 - 5) / scaleY - padding));
        const bottom = Math.min(pageBottom, Math.ceil(pageTop + (bbox.y1 + 5) / scaleY - padding));
        crop.width = right - left;
        crop.height = bottom - top;
        context.putImageData(original, -left, -top, left, top, crop.width, crop.height);
        sheet.width = Math.round(crop.width * scaleX);
        sheet.height = Math.round(crop.height * scaleY);
        sheetContext.imageSmoothingQuality = "high";
        sheetContext.drawImage(crop, 0, 0, sheet.width, sheet.height);
        const retry = await recognizeLine(sheet, mixed);
        const candidate = retry.text.trim().replace(/\s+/g, " ");
        const mixedScripts = /\p{Script=Latin}/u.test(candidate) && /\p{Script=Cyrillic}/u.test(candidate);
        if (retry.confidence >= confidence + (mixed ? 3 : 12) && /\p{L}/u.test(candidate) && (!mixed || mixedScripts)) {
          const openingQuote = doubleQuote.test(value[0]) && !doubleQuote.test(candidate[0]) ? value[0] : "";
          value = openingQuote + candidate;
        }
      }
      result.push({ x: bbox.x0 / scaleX, y: (bbox.y0 + bbox.y1) / (2 * scaleY), text: value, clipped: touchesEdge });
    }
    return result.sort((a, b) => a.y - b.y);
  } finally {
    crop.width = crop.height = sheet.width = sheet.height = 0;
  }
}

type Pair = [PrintedLine | undefined, PrintedLine | undefined];

function followsWithinEntry(line: PrintedLine, previous: PrintedLine, spacing: number, wrapGap: number) {
  const gap = line.y - previous.y;
  const indent = line.x - previous.x;
  if (gap <= 0 || gap > spacing * 1.25 || /^[¿¡•]|^\d+[.)]\s/u.test(line.text)) return false;
  const continuesNote = previous.text.lastIndexOf("(") > previous.text.lastIndexOf(")") ||
    previous.text.lastIndexOf("[") > previous.text.lastIndexOf("]") || line.text.startsWith("(") || line.text.startsWith("[");
  if (sentenceEnd.test(previous.text) && !continuesNote && !previous.clipped) return false;
  if (indent >= spacing * 0.3) return true;
  if (indent <= -spacing * 0.3) return false;

  // Some pages wrap flush with the left edge. Closer line spacing or open punctuation can indicate the same entry.
  return gap < wrapGap || continuesNote || (/^[¿¡]/u.test(previous.text) && !/[?!]/u.test(previous.text));
}

function isWrappedSentence(lines: PrintedLine[]) {
  if (lines.length < 2 || !/^[¿¡\p{Lu}]/u.test(lines[0].text) || !sentenceEnd.test(lines[lines.length - 1].text)) return false;
  return lines.slice(1).every((line, index) => /^\p{Ll}/u.test(line.text) && !sentenceEnd.test(lines[index].text));
}

function markWrappedSentences(lines: PrintedLine[], minimumGap: number, wrapped: Set<PrintedLine>) {
  let start = 0;
  for (let end = 1; end <= lines.length; end += 1) {
    if (end < lines.length && lines[end].y - lines[end - 1].y < minimumGap) continue;
    const block = lines.slice(start, end);
    if (isWrappedSentence(block)) {
      for (const line of block.slice(1)) wrapped.add(line);
    }
    start = end;
  }
}

function appendCell(row: RecognizedPair, line: PrintedLine, side: 0 | 1) {
  const key = side === 0 ? "first" : "second";
  row[key] += ` ${line.text}`;
  if (line.clipped) row[side === 0 ? "firstClipped" : "secondClipped"] = true;
  return row[key];
}

function joinNearbyHalfRows(rows: RecognizedPair[], starts: number[], spacing: number) {
  const unmatched = [
    starts.filter((_, i) => rows[i].first && !rows[i].second),
    starts.filter((_, i) => rows[i].second && !rows[i].first)
  ];
  const joined: RecognizedPair[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const next = rows[i + 1];
    if (next && Boolean(row.first) !== Boolean(next.first) && Boolean(row.second) !== Boolean(next.second)) {
      const firstIndex = row.first ? i : i + 1;
      const secondIndex = row.second ? i : i + 1;
      const firstY = starts[firstIndex];
      const secondY = starts[secondIndex];
      const distance = Math.abs(firstY - secondY);
      if (distance <= spacing && unmatched[0].every((y) => Math.abs(y - secondY) >= distance) &&
          unmatched[1].every((y) => Math.abs(y - firstY) >= distance)) {
        const first = rows[firstIndex];
        const second = rows[secondIndex];
        joined.push({
          first: first.first, second: second.second,
          ...(first.firstClipped ? { firstClipped: true } : {}),
          ...(second.secondClipped ? { secondClipped: true } : {})
        });
        i += 1;
        continue;
      }
    }
    joined.push(row);
  }
  return joined;
}

export function alignColumns(left: PrintedLine[], right: PrintedLine[], separation: number, minimumPairs = 3, recoverNearby = true) {
  if (!left.length || !right.length) return;
  const columnGaps = [left, right].filter((lines) => lines.length > 1)
    .map((lines) => lines.slice(1).map(({ y }, i) => y - lines[i].y).sort((a, b) => a - b));
  const gaps = columnGaps.flat().sort((a, b) => a - b);
  // Prefer the shorter gap when there are equally many text lines and section breaks.
  const spacing = gaps[Math.floor((gaps.length - 1) / 2)];
  // A large gap can be a section break. Apply wider spacing only inside blocks that read as wrapped sentences.
  const sharedRowSpacing = Math.min(...columnGaps.map((values) => values[Math.floor(values.length * 0.8)]));
  const tolerance = spacing * 0.38;
  if (!(tolerance > 0)) return;
  const wrappedSentences = new Set<PrintedLine>();
  if (sharedRowSpacing > spacing) {
    for (const lines of [left, right]) markWrappedSentences(lines, sharedRowSpacing * 0.9, wrappedSentences);
  }
  const wrapGap = (line: PrintedLine) => (wrappedSentences.has(line) ? sharedRowSpacing : spacing) * 0.72;
  const denserSide = left.length >= right.length * 2 ? 0 : right.length >= left.length * 2 ? 1 : undefined;

  // Wrapped lines may still be paired when the geometry fits, but should not pull the row alignment away from the cell starts.
  const continuations = new Set<PrintedLine>();
  for (const lines of [left, right]) {
    let start = lines[0];
    for (const line of lines.slice(1)) {
      if (followsWithinEntry(line, start, spacing, wrapGap(line))) {
        continuations.add(line);
        start = { ...start, y: line.y, text: `${start.text} ${line.text}` };
      } else {
        start = line;
      }
    }
  }

  function match(scale: number, offset: number) {
    const pairs: Pair[] = [];
    let score = 0;
    let matched = 0;
    let i = 0;
    let j = 0;
    while (i < left.length && j < right.length) {
      const error = left[i].y * scale + offset - right[j].y;
      if (Math.abs(error) <= tolerance) {
        if (!continuations.has(left[i]) && !continuations.has(right[j])) score += 1 - 0.5 * (error / tolerance) ** 2;
        pairs.push([left[i++], right[j++]]);
        matched += 1;
      } else if (error < 0) {
        pairs.push([left[i++], undefined]);
      } else {
        pairs.push([undefined, right[j++]]);
      }
    }
    for (; i < left.length; i += 1) pairs.push([left[i], undefined]);
    for (; j < right.length; j += 1) pairs.push([undefined, right[j]]);
    return { pairs, score, matched };
  }

  // The vertical offset between columns can change down a tilted or perspective-distorted page.
  // Try starts and ends near the edges without assuming every line has a partner.
  const unshifted = match(1, 0);
  let best = unshifted;
  const maxShift = Math.max(spacing * 0.75, separation * 0.2);
  for (const start of left.slice(0, 3)) {
    for (const otherStart of right.slice(0, 3)) {
      if (Math.abs(start.y - otherStart.y) > maxShift) continue;
      for (const end of left.slice(-3)) {
        if (end.y <= start.y) continue;
        for (const otherEnd of right.slice(-3)) {
          if (Math.abs(end.y - otherEnd.y) > maxShift) continue;
          const scale = (otherEnd.y - otherStart.y) / (end.y - start.y);
          if (Math.abs(scale - 1) > 0.2) continue;
          const result = match(scale, otherStart.y - start.y * scale);
          // Prefer the smaller shift when two interpretations match nearly the same rows.
          result.score -= 0.2 * (Math.abs(start.y - otherStart.y) + Math.abs(end.y - otherEnd.y)) / spacing;
          if (result.score > best.score) best = result;
        }
      }
    }
  }
  if (!best.matched && !recoverNearby) return;

  function assembleRows(pairs: Pair[]) {
    const rows: RecognizedPair[] = [];
    const starts: number[] = [];
    const lastCells: ({ row: RecognizedPair; line: PrintedLine } | undefined)[] = [];
    let previous: Pair = [undefined, undefined];
    let previousAligned: Pair | undefined;
    for (const [index, pair] of pairs.entries()) {
      const [first, second] = pair;
      if (first && second) {
        previousAligned = pair;
      } else {
        const side = first ? 0 : 1;
        const line = pair[side];
        if (line && numberedTitle.test(line.text)) {
          const prior = previousAligned?.[side];
          const next = pairs.slice(index + 1).find(([leftLine, rightLine]) => leftLine && rightLine)?.[side];
          if (next && next.y - line.y >= spacing * 1.5 && (!prior || line.y - prior.y >= spacing * 1.5)) continue;
        }
        const lastCell = lastCells[side];
        if (recoverNearby && line && lastCell && !previous[side] && continuations.has(line) &&
            followsWithinEntry(line, lastCell.line, spacing, wrapGap(line))) {
          // The opposite column can have an unmatched row between a translation and its continuation.
          lastCell.line = { ...lastCell.line, y: line.y, text: appendCell(lastCell.row, line, side) };
          continue;
        }
      }

      const row = rows[rows.length - 1];
      const wrapped = row && pair.every((line, side) => {
        const start = previous[side];
        if (!line) return true;
        if (!start) return false;
        if (followsWithinEntry(line, start, spacing, wrapGap(line))) return true;
        // A much denser column can wrap at the same pitch as the next entry. An unmatched continuation
        // after an unfinished phrase in a complete pair provides an additional cue on these pages.
        const gap = line.y - start.y;
        return side === denserSide && !(first && second) && Boolean(row.first && row.second) &&
          gap > 0 && gap <= spacing * 1.25 && Math.abs(line.x - start.x) < spacing * 0.3 &&
          /\s/u.test(start.text) && !sentenceEnd.test(start.text) && /^\p{Ll}/u.test(line.text);
      });
      if (wrapped) {
        // The translations can wrap on the same physical line, so even a matched pair can continue a row.
        for (const side of [0, 1] as const) {
          const line = pair[side];
          const start = previous[side];
          if (!line || !start) continue;
          previous[side] = { ...start, y: line.y, text: appendCell(row, line, side) };
          lastCells[side] = { row, line: previous[side] };
        }
        continue;
      }
      const entry: RecognizedPair = { first: first?.text ?? "", second: second?.text ?? "" };
      if (first?.clipped) entry.firstClipped = true;
      if (second?.clipped) entry.secondClipped = true;
      rows.push(entry);
      starts.push(first?.y ?? second?.y ?? Number.NaN);
      previous = pair;
      if (first) lastCells[0] = { row: entry, line: first };
      if (second) lastCells[1] = { row: entry, line: second };
    }
    return recoverNearby ? joinNearbyHalfRows(rows, starts, spacing) : rows;
  }

  let finished = assembleRows(best.pairs);
  if (recoverNearby && best !== unshifted) {
    const naturalRows = assembleRows(unshifted.pairs);
    // A fit that shifts a whole section can score well before the smaller local offsets are repaired.
    const completed = (rows: RecognizedPair[]) => rows.filter(({ first, second }) => first && second).length;
    if (completed(naturalRows) > completed(finished)) finished = naturalRows;
  }
  // A wrapped cell may contain several printed lines. Assess the matches after joining them.
  const pairedRows = finished.filter(({ first, second }) => first && second).length;
  const shortWrappedScan = pairedRows === finished.length && pairedRows < 3 && left.length + right.length > pairedRows * 2;
  if (shortWrappedScan || pairedRows >= Math.max(minimumPairs, finished.length * 0.6)) return finished;
}
