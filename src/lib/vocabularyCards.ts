import type { Page } from "tesseract.js";

interface Span {
  start: number;
  end: number;
}

interface CardLine {
  continuations?: CardLine[];
  wordBreaks?: number[];
  top: number;
  bottom: number;
  left: number;
  right: number;
}

interface CardRow {
  top: number;
  bottom: number;
  lines: CardLine[];
}

type RecognizeSheet = (sheet: HTMLCanvasElement, lineIndex: 0 | 1) => Promise<Page>;

export async function recognizeVocabularyCards(source: ImageData, includeSecondLine: boolean, recognizeSheet: RecognizeSheet) {
  const layout = findVocabularyCards(source);
  if (!layout) return;

  const { cards } = layout;
  const firstLines = cards.map(([first]) => first);
  const firstText = await recognizeCardLines(source.width, layout, firstLines, (sheet) => recognizeSheet(sheet, 0));
  const secondText = includeSecondLine
    ? await recognizeCardLines(source.width, layout, cards.flatMap(([, second]) => second ? [second] : []),
      (sheet) => recognizeSheet(sheet, 1))
    : undefined;

  const recognized = cards.map(([first, second]) => ({
    first: firstText.get(first) ?? "",
    second: second ? secondText?.get(second) ?? "" : ""
  })).filter(({ first, second }) => first || second);
  if (recognized.length) return { layout: layout.kind, pairs: recognized };
}

async function recognizeCardLines(
  sourceWidth: number,
  { ink, cardHeight }: { ink: Uint8Array; cardHeight: number },
  entries: CardLine[],
  recognizeSheet: (sheet: HTMLCanvasElement) => Promise<Page>
) {
  const textByLine = new Map<CardLine, string>();
  const lines = entries.flatMap((line) => [line, ...(line.continuations ?? [])]);
  if (!lines.length) return textByLine;

  // Give each text line a white margin and keep its position so missing lines cannot shift later pairs.
  const padding = Math.max(10, Math.round(cardHeight * 0.08));
  const sheet = document.createElement("canvas");
  const extraSpace = Math.round(sourceWidth * 0.01);
  sheet.width = Math.max(...lines.map(({ right, left, wordBreaks }) =>
    right - left + (wordBreaks?.length ?? 0) * extraSpace)) + padding * 2;
  sheet.height = lines.reduce((height, line) => height + line.bottom - line.top + padding, padding);

  try {
    const context = sheet.getContext("2d", { alpha: false });
    if (!context) return textByLine;
    const image = context.createImageData(sheet.width, sheet.height);
    image.data.fill(255);
    let top = padding;
    const positions = lines.map((line) => {
      const bottom = top + line.bottom - line.top;
      for (let y = line.top; y < line.bottom; y += 1) {
        let spaces = 0;
        for (let x = line.left; x < line.right; x += 1) {
          if (line.wordBreaks?.[spaces] === x) spaces += 1;
          const shade = 255 - ink[y * sourceWidth + x];
          const offset = ((top + y - line.top) * sheet.width + padding + x - line.left + spaces * extraSpace) * 4;
          image.data.fill(shade, offset, offset + 3);
        }
      }
      const position = { line, top, bottom };
      top = bottom + padding;
      return position;
    });
    context.putImageData(image, 0, 0);

    const data = await recognizeSheet(sheet);
    for (const block of data.blocks ?? []) {
      for (const paragraph of block.paragraphs) {
        for (const { bbox, text } of paragraph.lines) {
          const center = (bbox.y0 + bbox.y1) / 2;
          const position = positions.find(({ top, bottom }) => center >= top && center < bottom);
          const value = text.trim().replace(/\s+/g, " ");
          if (!position || !/\p{L}/u.test(value)) continue;
          const existing = textByLine.get(position.line);
          textByLine.set(position.line, existing ? `${existing} ${value}` : value);
        }
      }
    }

    for (const entry of entries) {
      if (!entry.continuations) continue;
      const parts = [entry, ...entry.continuations].map((line) => textByLine.get(line));
      textByLine.set(entry, parts.filter(Boolean).join(" "));
    }
    return textByLine;
  } finally {
    sheet.width = sheet.height = 0;
  }
}

export function findVocabularyCards({ width, height, data }: Pick<ImageData, "width" | "height" | "data">) {
  const brightness = new Uint8Array(width * height);
  const histogram = new Uint32Array(256);
  for (let i = 0; i < brightness.length; i += 1) {
    const offset = i * 4;
    const value = (data[offset] + data[offset + 1] + data[offset + 2]) / 3;
    brightness[i] = value;
    histogram[brightness[i]] += 1;
  }

  const background = histogram.indexOf(Math.max(...histogram));
  const backgroundPixels = histogram.slice(Math.max(0, background - 8), background + 9)
    .reduce((total, count) => total + count, 0);
  const light = background >= 200;
  if ((!light && background > 100) || backgroundPixels < brightness.length / 2) return;
  const contrastAt = (index: number) => light ? background - brightness[index] : brightness[index] - background;
  return findListCards(width, height, data, contrastAt, light) ??
    (light ? findPhraseCards(width, height, data, contrastAt) : undefined);
}

function findListCards(width: number, height: number, data: Uint8ClampedArray, contrastAt: (index: number) => number, light: boolean) {
  const dividers: Span[] = [];
  const middleLeft = Math.floor(width * 0.2);
  const middleRight = Math.ceil(width * 0.8);
  const dividerThreshold = 18;
  for (let y = 0; y < height; y += 1) {
    let dividerPixels = 0;
    for (let x = middleLeft; x < middleRight; x += 1) {
      if (contrastAt(y * width + x) >= dividerThreshold) dividerPixels += 1;
    }
    if (dividerPixels >= (middleRight - middleLeft) * 0.95) addToSpans(dividers, y, 0);
  }

  const thinDividers = dividers.filter(({ start, end }) => end - start <= height * 0.025);
  const run = findCardDividerRun(thinDividers);
  if (!run) return;
  const { firstDivider, lastDivider, cardHeight } = run;

  const middleDivider = thinDividers[Math.floor((firstDivider + lastDivider) / 2)];
  const dividerRow = Math.floor((middleDivider.start + middleDivider.end) / 2) * width;
  let left = middleLeft;
  let right = middleRight - 1;
  while (left > 0 && contrastAt(dividerRow + left - 1) >= dividerThreshold) left -= 1;
  while (right < width - 1 && contrastAt(dividerRow + right + 1) >= dividerThreshold) right += 1;
  const inset = Math.max(3, Math.round(cardHeight * 0.055));
  left += inset;
  right -= inset;

  // Repeated colored controls can leave gray antialiasing on their edges.
  // Exclude their columns near the sides as well as the colored pixels themselves.
  const colorColumns = new Uint16Array(width);
  const controlColumns = new Uint16Array(width);
  function markControls(top: number, bottom: number, minimumColor: number) {
    for (let y = top; y < bottom; y += 1) {
      for (let x = left; x <= right; x += 1) {
        const index = y * width + x;
        if (contrastAt(index) >= 35 && isColorful(data, index * 4)) colorColumns[x] += 1;
      }
    }
    for (let x = left; x <= right; x += 1) {
      if (colorColumns[x] >= minimumColor) controlColumns[x] += 1;
      colorColumns[x] = 0;
    }
  }
  // On light screens, require the same side control in multiple cards. A toolbar or footer can have color too.
  if (light) {
    for (let i = firstDivider + 1; i <= lastDivider; i += 1) {
      markControls(thinDividers[i - 1].end + 1, thinDividers[i].start, Math.max(3, cardHeight * 0.04));
    }
  } else {
    markControls(0, height, Math.max(3, height * 0.015));
  }
  const iconPadding = Math.max(3, Math.round(cardHeight * 0.04));
  const minimumControlRows = light ? 2 : 1;
  let hasSideControl = false;
  for (let x = middleLeft - 1; x >= left; x -= 1) {
    if (controlColumns[x] >= minimumControlRows) {
      hasSideControl = true;
      left = Math.min(middleLeft, x + iconPadding);
      break;
    }
  }
  for (let x = middleRight; x <= right; x += 1) {
    if (controlColumns[x] >= minimumControlRows) {
      hasSideControl = true;
      right = Math.max(middleRight - 1, x - iconPadding);
      break;
    }
  }
  if (light && !hasSideControl) return;

  // Normalize both text lines to dark ink and drop saturated UI icons.
  const ink = new Uint8Array(width * height);
  const rows: CardRow[] = [];
  for (let i = 0; i <= thinDividers.length; i += 1) {
    const top = i === 0 ? 0 : thinDividers[i - 1].end + 1;
    const bottom = i === thinDividers.length ? height : thinDividers[i].start;
    const lineRows: Span[] = [];
    const rowBounds: Array<{ left: number; right: number }> = [];
    for (let y = top; y < bottom; y += 1) {
      let pixels = 0;
      let first = right;
      let last = left;
      for (let x = left; x <= right; x += 1) {
        const index = y * width + x;
        const contrast = contrastAt(index);
        if (contrast < 16) continue;
        if (isColorful(data, index * 4)) continue;
        ink[index] = Math.min(255, (contrast - 12) * 5);
        first = Math.min(first, x);
        last = x;
        pixels += 1;
      }

      if (pixels < 2) continue;
      rowBounds[y - top] = { left: first, right: last };
      addToSpans(lineRows, y, Math.max(2, Math.round(cardHeight * 0.045)));
    }

    const lines = lineRows.filter(({ start, end }) => end - start + 1 >= cardHeight * 0.075)
      .map(({ start, end }) => {
        const bounds = rowBounds.slice(start - top, end - top + 1).filter(Boolean);
        return {
          top: start,
          bottom: end + 1,
          left: Math.min(...bounds.map((row) => row.left)),
          right: Math.max(...bounds.map((row) => row.right)) + 1
        };
      });
    rows.push({ top, bottom, lines });
  }

  // Require repeated, aligned text pairs before using the card layout for OCR.
  const isPair = ({ lines }: CardRow) => lines.length === 2 &&
    Math.abs(lines[0].left - lines[1].left) <= cardHeight * 0.12 &&
    lines[1].top - lines[0].top < cardHeight / 2;
  let firstCard = firstDivider + 1;
  let lastCard = lastDivider;
  // A toolbar can have the same height as a card. Keep only paired rows at the ends of the run.
  while (firstCard <= lastCard && !isPair(rows[firstCard])) firstCard += 1;
  while (lastCard >= firstCard && !isPair(rows[lastCard])) lastCard -= 1;
  if (lastCard - firstCard < 1) return;
  const runRows = rows.slice(firstCard, lastCard + 1);
  if (!runRows.every(isPair)) return;

  const firstLineOffset = runRows.reduce((sum, row) => sum + row.lines[0].top - row.top, 0) / runRows.length;
  const secondLineOffset = runRows.reduce((sum, row) => sum + row.lines[1].top - row.top, 0) / runRows.length;
  const firstLineLeft = runRows.reduce((sum, row) => sum + row.lines[0].left, 0) / runRows.length;
  const matchesTitle = ({ top, lines: [title] }: CardRow, croppedTop = false) => title &&
    Math.abs(title.left - firstLineLeft) <= cardHeight * 0.12 &&
    (croppedTop || Math.abs(title.top - top - firstLineOffset) < cardHeight * 0.1);

  // A complete card can be taller than its neighbours or start at the screenshot edge.
  while (firstCard > 0 && isPair(rows[firstCard - 1]) && matchesTitle(rows[firstCard - 1], firstCard === 1)) firstCard -= 1;
  while (lastCard + 1 < rows.length && isPair(rows[lastCard + 1]) && matchesTitle(rows[lastCard + 1])) lastCard += 1;
  const cards = rows.slice(firstCard, lastCard + 1).map(({ lines }) => lines);
  const trailing = rows[lastCard + 1];
  if (trailing?.lines.length === 1 && matchesTitle(trailing) && trailing.bottom - trailing.top < secondLineOffset + cardHeight * 0.12) {
    cards.push(trailing.lines);
  }
  return { kind: "cards" as const, cards, ink, cardHeight };
}

// Phrase bubbles have variable widths and heights. Group nearby lines, then
// use the change from dark to muted text to locate the language boundary.
function findPhraseCards(width: number, height: number, data: Uint8ClampedArray, contrastAt: (index: number) => number) {
  const spans: Span[] = [];
  const ink = new Uint8Array(width * height);
  const textStart = Math.round(width * 0.21);
  for (let y = 0; y < height; y += 1) {
    let pixels = 0;
    for (let x = textStart; x < width; x += 1) {
      const index = y * width + x;
      const contrast = contrastAt(index);
      // Discard pale outlines and dotted underlines before looking for lines.
      if (contrast < 44 || isColorful(data, index * 4)) continue;
      ink[index] = contrast;
      pixels += 1;
    }
    if (pixels >= 2) addToSpans(spans, y, Math.round(width * 0.009));
  }

  const cards: CardLine[][] = [];
  const lines = spans.filter(({ start, end }) => end - start + 1 >= width * 0.022);
  for (let i = 0; i < lines.length;) {
    const first = i++;
    while (i < lines.length && lines[i].start - lines[i - 1].end < width * 0.075) i += 1;
    if (i - first < 2) continue;
    const target: CardLine[] = [];
    const translation: CardLine[] = [];
    for (const { start, end } of lines.slice(first, i)) {
      let left = width;
      let right = 0;
      let peak = 0;
      for (let y = start; y <= end; y += 1) {
        for (let x = textStart; x < width; x += 1) {
          const value = ink[y * width + x];
          if (!value) continue;
          left = Math.min(left, x);
          right = Math.max(right, x + 1);
          peak = Math.max(peak, value);
        }
      }
      const line = { top: start, bottom: end + 1, left, right };
      if (peak >= 130) target.push(line);
      else translation.push(line);
    }
    if (!target.length || !translation.length || target[target.length - 1].bottom > translation[0].top) continue;
    if ([...target, ...translation].some(({ left }) => left > width * 0.25)) continue;

    // Require a colored speaker control beside each phrase, away from page headers.
    let color = 0;
    for (let y = target[0].top; y < target[target.length - 1].bottom; y += 1) {
      for (let x = Math.floor(width * 0.12); x < textStart; x += 1) {
        if (isColorful(data, (y * width + x) * 4)) color += 1;
      }
    }
    if (color < width * width * 0.0005) continue;
    for (const line of [...target, ...translation]) {
      const underlined = line.top < translation[0].top;
      for (let y = line.top; y < line.bottom; y += 1) {
        for (let x = line.left; x < line.right; x += 1) {
          const index = y * width + x;
          ink[index] = Math.min(255, underlined ? ink[index] * 1.5 : Math.max(0, contrastAt(index) - 20) * 4);
        }
      }
      line.wordBreaks = phraseWordBreaks(line, width, ink, underlined ? contrastAt : undefined);
    }
    cards.push([target, translation].map(([line, ...continuations]) => ({ ...line, continuations })));
  }
  if (cards.length >= 2) return { kind: "phrases" as const, cards, ink, cardHeight: width * 0.25 };
}

function phraseWordBreaks(line: CardLine, width: number, ink: Uint8Array, underline?: (index: number) => number) {
  const breaks: number[] = [];
  // A break in the dotted underline is evidence for a narrow space only
  // when there are actual dots under the letters on both sides.
  function hasDots(left: number, right: number) {
    if (!underline) return false;
    for (let y = line.bottom; y < line.bottom + width * 0.022; y += 1) {
      for (let x = left; x <= right; x += 1) {
        if (underline(y * width + x) >= 19) return true;
      }
    }
    return false;
  }
  const radius = Math.max(1, Math.round(width * 0.0035));
  const reach = Math.round(width * 0.02);
  let gap = 0;
  for (let x = line.left; x < line.right; x += 1) {
    let peak = 0;
    for (let y = line.top; y < line.bottom; y += 1) peak = Math.max(peak, ink[y * width + x]);
    if (peak < 100) {
      gap += 1;
      continue;
    }
    const middle = x - Math.ceil(gap / 2);
    if (gap >= width * 0.013) breaks.push(middle);
    else if (underline && gap >= width * 0.006 && !hasDots(middle - radius, middle + radius) &&
      hasDots(middle - reach, middle - radius) && hasDots(middle + radius, middle + reach)) breaks.push(middle);
    gap = 0;
  }
  return breaks;
}

function findCardDividerRun(dividers: Span[]) {
  const gaps = dividers.slice(1).map(({ start }, index) => start - dividers[index].start);
  let firstDivider = 0;
  let lastDivider = 0;
  // Toolbars and the navigation bar can add dividers outside the equally spaced list.
  for (let first = 0; first < gaps.length; first += 1) {
    const gap = gaps[first];
    if (gap < 32) continue;
    let last = first + 1;
    while (last < gaps.length && Math.abs(gaps[last] - gap) < gap * 0.2) last += 1;
    if (last - first > lastDivider - firstDivider) {
      firstDivider = first;
      lastDivider = last;
    }
  }
  if (lastDivider - firstDivider < 2) return;
  const orderedGaps = gaps.slice(firstDivider, lastDivider).sort((a, b) => a - b);
  const cardHeight = orderedGaps[Math.floor(orderedGaps.length / 2)];
  return { firstDivider, lastDivider, cardHeight };
}

function isColorful(data: Uint8ClampedArray, offset: number) {
  const r = data[offset];
  const g = data[offset + 1];
  const b = data[offset + 2];
  const low = Math.min(r, g, b);
  return Math.max(r, g, b) - low > Math.max(34, low * 0.55);
}

function addToSpans(spans: Span[], position: number, allowedGap: number) {
  const previous = spans[spans.length - 1];
  if (previous && position - previous.end <= allowedGap + 1) previous.end = position;
  else spans.push({ start: position, end: position });
}
