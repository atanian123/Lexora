import type { Page } from "tesseract.js";
import type { ScannedWord } from "./vocabularyScan";
import type { RecognizedPair } from "./vocabularyColumns";
import { findBracketNotes } from "./vocabularyNotes";

function splitOutsideNotes(value: string, separator: RegExp): string[] {
  const search = findBracketNotes(value).reduce((masked, { start, end }) =>
    masked.slice(0, start) + "_".repeat(end - start) + masked.slice(end), value);
  let start = 0;
  const parts = [...search.matchAll(separator)].map((match) => {
    const part = value.slice(start, match.index).trim();
    start = match.index + match[0].length;
    return part;
  });
  parts.push(value.slice(start).trim());
  return parts;
}

function explicitPairFields(record: string): string[] {
  return splitOutsideNotes(record, /\s*[:：=–—]\s*|\s+-\s*|-\s+/g);
}

function repeatedWordPair(record: string): string[] | undefined {
  const parts = /^(\p{L}[\p{L}\p{M}]*)-(\p{L}[\p{L}\p{M}]*)$/u.exec(record);
  if (parts && parts[1].normalize("NFC").toLocaleLowerCase() === parts[2].normalize("NFC").toLocaleLowerCase()) {
    return parts.slice(1);
  }
}

const isField = (text: string) => /\p{L}/u.test(text) && !/^\s*\d/u.test(text);

export function formatNotebookColumns(pairs: readonly RecognizedPair[]): string {
  return pairs.map(({ first, second }) => `${first} | ${second}`.trim()).join("\n");
}

type InkImage = Pick<ImageData, "width" | "height" | "data">;

interface InkMark {
  left: number;
  right: number;
  top: number;
  bottom: number;
  x: number;
  y: number;
  area: number;
}

interface NotebookDashLayout {
  left: number;
  right: number;
  rows: number[];
  spacing: number;
}

function notebookRowRange({ rows, spacing }: NotebookDashLayout, index: number) {
  const center = rows[index];
  return {
    top: index === 0 ? center - spacing * 1.3 : (rows[index - 1] + center) / 2,
    bottom: index === rows.length - 1 ? center + spacing * 1.3 : (center + rows[index + 1]) / 2
  };
}

function inkMarks({ width, height, data }: InkImage) {
  const visited = new Uint8Array(width * height);
  const marks: InkMark[] = [];
  const pixels: number[] = [];
  for (let i = 0; i < visited.length; i += 1) {
    if (visited[i] || data[i * 4] > 127) continue;
    pixels.length = 0;
    pixels.push(i);
    visited[i] = 1;
    let left = i % width;
    let right = left;
    let top = Math.floor(i / width);
    let bottom = top;
    for (let j = 0; j < pixels.length; j += 1) {
      const x = pixels[j] % width;
      const y = Math.floor(pixels[j] / width);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      for (let row = Math.max(y - 1, 0); row <= Math.min(y + 1, height - 1); row += 1) {
        for (let column = Math.max(x - 1, 0); column <= Math.min(x + 1, width - 1); column += 1) {
          const next = row * width + column;
          if (visited[next] || data[next * 4] > 127) continue;
          visited[next] = 1;
          pixels.push(next);
        }
      }
    }
    if (pixels.length >= 4) marks.push({ left, right, top, bottom, x: (left + right) / 2, y: (top + bottom) / 2, area: pixels.length });
  }
  return marks;
}

export function findNotebookDashLayout(image: InkImage, spacing: number): NotebookDashLayout | undefined {
  const marks = inkMarks(image);
  const possible = marks.filter((mark) => {
    const width = mark.right - mark.left + 1;
    const height = mark.bottom - mark.top + 1;
    if (mark.x < image.width * 0.15 || mark.x > image.width * 0.85 || width < spacing * 0.09 ||
        width > spacing * 1.2 || height > Math.max(3, spacing * 0.34) || width < height * 1.1 ||
        mark.area < width * height * 0.25) return false;

    const nearby = marks.filter((other) => other !== mark && other.area >= 8 && Math.abs(other.y - mark.y) < spacing * 0.8);
    const margin = spacing * 0.28;
    return nearby.some((other) => other.right < mark.left - margin) && nearby.some((other) => other.left > mark.right + margin) &&
      !nearby.some((other) => other.bottom - other.top >= spacing * 0.42 &&
        other.right >= mark.left - margin && other.left <= mark.right + margin);
  });
  const dashes = possible.filter((mark) => {
    const width = mark.right - mark.left + 1;
    return width >= spacing * 0.18 && width >= (mark.bottom - mark.top + 1) * 2;
  });

  let best: InkMark[] = [];
  for (const dash of dashes) {
    const group = dashes.filter(({ x }) => Math.abs(x - dash.x) <= spacing * 0.65).sort((a, b) => a.y - b.y);
    const rows: InkMark[] = [];
    for (const mark of group) {
      const last = rows[rows.length - 1];
      if (!last || mark.y - last.y >= spacing * 0.75) rows.push(mark);
      else if (mark.area > last.area) rows[rows.length - 1] = mark;
    }
    if (rows.length > best.length) best = rows;
  }
  if (best.length < 4) return;
  const left = Math.min(...best.map((mark) => mark.left));
  const right = Math.max(...best.map((mark) => mark.right));
  const candidates = possible.filter(({ x }) => x >= left && x <= right);
  const gaps = best.slice(1).map((mark, index) => mark.y - best[index].y).sort((a, b) => a - b);
  const pitch = gaps[Math.floor(gaps.length / 2)];
  const rows = best.map(({ y }) => y);

  // A compressed photo can leave only a short fragment of a dash. Recover it at the established row cadence.
  const expected = [rows[0] - pitch, rows[rows.length - 1] + pitch];
  for (let i = 1; i < rows.length; i += 1) {
    const gap = rows[i] - rows[i - 1];
    if (Math.abs(gap - 2 * pitch) <= pitch * 0.3) expected.push((rows[i] + rows[i - 1]) / 2);
  }
  for (const y of expected) {
    const nearest = candidates.reduce<InkMark | undefined>((best, candidate) =>
      Math.abs(candidate.y - y) <= pitch * 0.22 && (!best || Math.abs(candidate.y - y) < Math.abs(best.y - y)) ? candidate : best, undefined);
    if (nearest) rows.push(nearest.y);
  }
  return {
    left,
    right,
    rows: rows.sort((a, b) => a - b),
    spacing
  };
}

export function readNotebookDashRows(layout: NotebookDashLayout, blocks: Page["blocks"]): RecognizedPair[] {
  const { left, right, rows } = layout;
  const ranges = rows.map((_, index) => notebookRowRange(layout, index));
  const cells = rows.map(() => ({ first: [] as string[], second: [] as string[] }));
  for (const { paragraphs } of blocks ?? []) {
    for (const { lines } of paragraphs) {
      for (const { words } of lines) {
        for (const { text, bbox } of words) {
          const x = (bbox.x0 + bbox.x1) / 2;
          if ((x >= left && x <= right) || !/[\p{L}\p{N}]/u.test(text)) continue;
          const y = (bbox.y0 + bbox.y1) / 2;
          const row = ranges.findIndex(({ top, bottom }) => y >= top && y < bottom);
          if (row >= 0) cells[row][x < left ? "first" : "second"].push(text.replace(/\|/g, "").trim());
        }
      }
    }
  }
  return cells.map(({ first, second }) => ({ first: first.join(" "), second: second.join(" ") }));
}

export function parseNotebookColumns(text: string, translationFirst: boolean): ScannedWord[] {
  return text.split(/\r?\n/).flatMap((line) => {
    const [first, ...others] = splitOutsideNotes(line, /\t+|(?<!\S)\|(?!\S)/g);
    const second = others.join(" | ");
    if (!first && !second) return [];
    return [translationFirst ? { targetText: second, translations: first } : { targetText: first, translations: second }];
  });
}

export function parsePastedNotebookColumns(text: string, translationFirst: boolean): ScannedWord[] {
  const lines = text.split(/\r\n?|\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length < 4 || lines.length % 2 !== 0) return [];
  if (lines.some((line) => !/\p{L}/u.test(line) || explicitPairFields(line).length > 1 ||
      splitOutsideNotes(line, /[,;\t|]/g).length > 1)) return [];

  const half = lines.length / 2;
  return lines.slice(0, half).map((first, index) => {
    const second = lines[index + half];
    return translationFirst ? { targetText: second, translations: first } : { targetText: first, translations: second };
  });
}

export function parseNotebookPairs(text: string, translationFirst: boolean): ScannedWord[] {
  const rows: ScannedWord[] = [];
  function add(fields: string[]) {
    if (fields.length < 2 || !fields.every(isField)) return;
    const source = translationFirst ? fields.slice(1) : fields.slice(0, -1);
    const translation = translationFirst ? fields[0] : fields[fields.length - 1];
    rows.push({ targetText: source.join(" / "), translations: translation });
  }

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^(?:[•●]|\d+[.)])\s+/, "");
    const chunks = splitOutsideNotes(line, /;/g).filter(Boolean);
    const commaFields = chunks.map((chunk) => splitOutsideNotes(chunk, /,/g));
    // Require the comma format to be consistent across the line. A single comma can join untranslated words.
    const commaPairs = chunks.length > 1 && chunks.every((chunk, index) => explicitPairFields(chunk).length === 1 &&
      commaFields[index].length === 2 && commaFields[index].every(isField));
    if (commaPairs) {
      commaFields.forEach(add);
      continue;
    }
    const hasExplicitPairs = chunks.length > 1 && chunks.some((chunk) => {
      const fields = explicitPairFields(chunk);
      return fields.length > 1 && fields.every(isField);
    });
    for (const chunk of chunks) {
      const commaParts = splitOutsideNotes(chunk, /,/g);
      let record = "";
      for (const part of commaParts) {
        if (!part) continue;
        // In a list with explicit pairs, a repeated term such as «коридор-коридор» can stand for both fields.
        const repeated = hasExplicitPairs ? repeatedWordPair(part) : undefined;
        if (repeated) {
          add(explicitPairFields(record));
          add(repeated);
          record = "";
        } else if (record && explicitPairFields(part).length > 1) {
          add(explicitPairFields(record));
          record = part;
        } else {
          record = record ? `${record}, ${part}` : part;
        }
      }
      add(explicitPairFields(record));
    }
  }
  return rows;
}
