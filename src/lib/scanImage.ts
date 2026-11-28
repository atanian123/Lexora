type ScanImage = Pick<ImageData, "width" | "height" | "data">;

function grayscale({ width, height, data }: ScanImage) {
  const gray = new Uint8Array(width * height);
  for (let i = 0; i < gray.length; i += 1) {
    const offset = i * 4;
    gray[i] = (data[offset] * 3 + data[offset + 1] * 6 + data[offset + 2]) / 10;
  }
  return gray;
}

function normalizeInk(ink: Uint8Array, width: number, height: number, threshold: number, gain: number, minimumRadius = 4) {
  const stride = width + 1;
  const sums = new Uint32Array(stride * (height + 1));
  for (let y = 0; y < height; y += 1) {
    let rowSum = 0;
    for (let x = 0; x < width; x += 1) {
      rowSum += ink[y * width + x];
      sums[(y + 1) * stride + x + 1] = sums[y * stride + x + 1] + rowSum;
    }
  }

  // Compare with nearby paper so uneven lighting and faint print from the back carry less weight.
  const radius = Math.max(minimumRadius, Math.round(Math.min(width, height) * 0.024));
  for (let y = 0; y < height; y += 1) {
    const top = Math.max(0, y - radius);
    const bottom = Math.min(height, y + radius + 1);
    for (let x = 0; x < width; x += 1) {
      const left = Math.max(0, x - radius);
      const right = Math.min(width, x + radius + 1);
      const sum = sums[bottom * stride + right] - sums[bottom * stride + left] -
        sums[top * stride + right] + sums[top * stride + left];
      const contrast = sum / ((bottom - top) * (right - left)) - ink[y * width + x];
      ink[y * width + x] = Math.min(255, Math.max(0, (contrast - threshold) * gain));
    }
  }
  return ink;
}

export function normalizePaper(image: ScanImage) {
  return normalizeInk(grayscale(image), image.width, image.height, 14, 5);
}

export function cleanPassageImage(image: ScanImage) {
  const { width, height } = image;
  const gray = grayscale(image);
  const radius = Math.max(width, height) >= 1500 ? 2 : 1;
  const diameter = radius * 2 + 1;

  // Smooth halftone dots before comparing with the surrounding paper. Keep the window small enough for letter strokes.
  const horizontal = new Uint16Array(gray.length);
  for (let y = 0; y < height; y += 1) {
    const offset = y * width;
    let sum = gray[offset] * (radius + 1);
    for (let dx = 1; dx <= radius; dx += 1) sum += gray[offset + Math.min(dx, width - 1)];
    for (let x = 0; x < width; x += 1) {
      horizontal[offset + x] = sum;
      sum += gray[offset + Math.min(width - 1, x + radius + 1)] - gray[offset + Math.max(0, x - radius)];
    }
  }
  for (let y = 0; y < height; y += 1) {
    const top = Math.max(0, y - radius);
    const bottom = Math.min(height - 1, y + radius);
    for (let x = 0; x < width; x += 1) {
      let sum = (top - y + radius) * horizontal[x] + (y + radius - bottom) * horizontal[(height - 1) * width + x];
      for (let row = top; row <= bottom; row += 1) sum += horizontal[row * width + x];
      gray[y * width + x] = Math.round(sum / (diameter * diameter));
    }
  }

  const ink = normalizeInk(gray, width, height, 22, 10, 8);
  const data = new Uint8ClampedArray(image.data.length);
  for (let i = 0; i < ink.length; i += 1) {
    const offset = i * 4;
    data[offset] = data[offset + 1] = data[offset + 2] = 255 - ink[i];
    data[offset + 3] = 255;
  }
  return { width, height, data };
}

function paperDarkness(image: ScanImage) {
  const { width, height } = image;
  const gray = grayscale(image);
  const tile = Math.max(16, Math.round(Math.min(width, height) * 0.025));
  const histogram = new Uint32Array(256);
  for (let top = 0; top < height; top += tile) {
    const bottom = Math.min(top + tile, height);
    for (let left = 0; left < width; left += tile) {
      const right = Math.min(left + tile, width);
      histogram.fill(0);
      let samples = 0;
      for (let y = top; y < bottom; y += 3) {
        for (let x = left; x < right; x += 3) {
          histogram[gray[y * width + x]] += 1;
          samples += 1;
        }
      }
      // The brightest fifth of a local tile is mostly paper, even when a shadow darkens the page.
      let paper = 255;
      let bright = histogram[paper];
      while (bright < samples * 0.2) bright += histogram[--paper];
      for (let y = top; y < bottom; y += 1) {
        const end = y * width + right;
        for (let i = y * width + left; i < end; i += 1) gray[i] = Math.max(0, paper - gray[i]);
      }
    }
  }
  return gray;
}

interface GridPeak {
  start: number;
  end: number;
  center: number;
}

interface GridAxis {
  spacing: number;
  lines: GridPeak[];
}

function gridAxis(projection: Uint32Array, span: number, minimum: number, maximum: number) {
  const sorted = projection.slice().sort();
  const baseline = sorted[Math.floor(sorted.length / 2)];
  const threshold = Math.max(3, span * 0.09, baseline + span * 0.045);
  const peaks: GridPeak[] = [];
  for (let start = 0; start < projection.length;) {
    if (projection[start] < threshold) {
      start += 1;
      continue;
    }
    let end = start + 1;
    while (end < projection.length && projection[end] >= threshold) end += 1;
    if (end - start <= maximum * 0.4) peaks.push({ start, end, center: (start + end - 1) / 2 });
    start = end;
  }

  let best: { spacing: number; lines: GridPeak[] } | undefined;
  for (const [index, first] of peaks.entries()) {
    const lines = [first];
    let spacing = 0;
    for (const peak of peaks.slice(index + 1)) {
      const gap = peak.center - lines[lines.length - 1].center;
      if (gap < (spacing ? spacing * 0.8 : minimum)) continue;
      if (gap > (spacing ? spacing * 1.2 : maximum)) break;
      spacing = (spacing * (lines.length - 1) + gap) / lines.length;
      lines.push(peak);
    }
    if (lines.length < 6 || spacing < minimum || spacing > maximum || lines.length <= (best?.lines.length ?? 0)) continue;
    const regular = lines.every((peak, i) => peak.end - peak.start <= spacing * 0.4 &&
      (i === 0 || Math.abs(peak.center - lines[i - 1].center - spacing) <= spacing * 0.2));
    if (regular) best = { spacing, lines };
  }
  if (!best) return;
  const origin = best.lines[0].center;
  const spacing = best.spacing;
  const lines = peaks.filter((peak) => {
    const offset = (peak.center - origin) / spacing;
    return best.lines.includes(peak) || (peak.end - peak.start <= spacing * 0.4 && Math.abs(offset - Math.round(offset)) <= 0.2);
  });
  return { spacing, lines };
}

function isFaintRule(data: ScanImage["data"], darkness: Uint8Array, i: number) {
  const shade = darkness[i];
  if (shade < 12 || shade > 128) return false;
  if (shade <= 80) return true;
  const offset = i * 4;
  const red = data[offset], green = data[offset + 1], blue = data[offset + 2];
  return Math.max(red, green, blue) - Math.min(red, green, blue) <= 32;
}

function crossesGridCells(image: ScanImage, darkness: Uint8Array, axis: GridAxis, other: GridAxis, vertical: boolean) {
  const length = vertical ? image.width : image.height;
  const span = vertical ? image.height : image.width;
  const stride = vertical ? 1 : image.width;
  const crossStride = vertical ? image.width : 1;
  const cells: [number, number][] = [];
  for (let i = 1; i < other.lines.length; i += 1) {
    const start = other.lines[i - 1].center;
    const gap = other.lines[i].center - start;
    const middle = start + gap / 2;
    if (middle >= span * 0.2 && middle < span * 0.8 && Math.abs(gap - other.spacing) <= other.spacing * 0.2) {
      cells.push([Math.round(start + gap / 4), Math.round(start + gap * 0.75)]);
    }
  }
  if (cells.length < 3) return false;
  const margin = Math.max(1, Math.round(axis.spacing * 0.15));
  const continuous = axis.lines.filter(({ start, end }) => {
    const left = Math.max(0, start - margin);
    const right = Math.min(length, end + margin);
    const covered = cells.filter((cell) => cell.every((across) => {
      for (let position = left; position < right; position += 1) {
        if (isFaintRule(image.data, darkness, position * stride + across * crossStride)) return true;
      }
      return false;
    }));
    return covered.length >= cells.length * 0.6;
  });
  return continuous.length >= Math.max(6, axis.lines.length * 0.6);
}

function gridAxes(image: ScanImage, darkness: Uint8Array) {
  const { width, height, data } = image;
  const rows = new Uint32Array(height);
  const columns = new Uint32Array(width);
  // A central band reduces the effect of the page edge and small slants on a faint, thin line.
  const left = Math.floor(width * 0.2);
  const right = width - left;
  const top = Math.floor(height * 0.2);
  const bottom = height - top;
  for (let y = 0; y < height; y += 1) {
    const inMiddle = y >= top && y < bottom;
    const start = inMiddle ? 0 : left;
    const end = inMiddle ? width : right;
    for (let x = start; x < end; x += 1) {
      const i = y * width + x;
      if (!isFaintRule(data, darkness, i)) continue;
      if (x >= left && x < right) rows[y] += 1;
      if (inMiddle) columns[x] += 1;
    }
  }
  const side = Math.min(width, height);
  for (const upper of [0.04, 0.045]) {
    const x = gridAxis(columns, bottom - top, side * 0.012, side * upper);
    const y = gridAxis(rows, right - left, side * 0.012, side * upper);
    if (!x || !y) continue;
    // A close crop can make the cells larger relative to the frame. Require a nearly square grid in that case.
    if (upper > 0.04 && Math.abs(x.spacing - y.spacing) > Math.max(x.spacing, y.spacing) * 0.2) continue;
    // A repeated letter edge can create a projection peak, but a grid rule continues across the cells.
    if (crossesGridCells(image, darkness, x, y, true) && crossesGridCells(image, darkness, y, x, false)) return { x, y };
  }
}

export function detectGridPaper(image: ScanImage) {
  const grid = gridAxes(image, paperDarkness(image));
  if (grid) return { spacingX: grid.x.spacing, spacingY: grid.y.spacing };
}

function markGridLines(peaks: GridPeak[], darkness: Uint8Array, width: number, height: number, vertical: boolean) {
  const length = vertical ? width : height;
  const span = vertical ? height : width;
  const stride = vertical ? 1 : width;
  const crossStride = vertical ? width : 1;
  const marked = new Uint8Array(length);
  for (const { start, end, center } of peaks) {
    let total = 0;
    let samples = 0;
    for (let across = 0; across < span; across += Math.max(1, Math.floor(span / 80))) {
      const shade = darkness[Math.round(center) * stride + across * crossStride];
      if (shade < 12 || shade > 128) continue;
      total += shade;
      samples += 1;
    }
    // Preserve strokes at crossings only when they are appreciably darker than the local rule.
    const cutoff = samples ? Math.round(total / samples) + 26 : 112;
    marked.fill(cutoff, Math.max(0, start - 1), Math.min(length, end + 1));
  }
  return marked;
}

function gridCrossingCutoff(x: GridAxis, y: GridAxis, darkness: Uint8Array, width: number, height: number) {
  const crossings: number[] = [];
  for (const horizontal of y.lines) {
    const row = Math.round(horizontal.center);
    for (const vertical of x.lines) {
      const column = Math.round(vertical.center);
      let shade = 0;
      for (let dy = Math.max(0, row - 1); dy <= Math.min(height - 1, row + 1); dy += 1) {
        for (let dx = Math.max(0, column - 1); dx <= Math.min(width - 1, column + 1); dx += 1) {
          shade = Math.max(shade, darkness[dy * width + dx]);
        }
      }
      crossings.push(shade);
    }
  }
  // Overlapping rules can print darker than either rule alone. Sample their shared shade as well.
  crossings.sort((a, b) => a - b);
  return crossings[Math.floor(crossings.length * 0.75)] + 26;
}

function coloredGridCutoffs(image: ScanImage, darkness: Uint8Array, grid: { x: GridAxis; y: GridAxis } | undefined) {
  const cutoffs = new Uint8Array(3);
  if (!grid) return cutoffs;
  const samples: number[][] = [[], [], []];
  let usable = 0;
  for (const row of grid.y.lines) {
    for (const column of grid.x.lines) {
      const i = Math.round(row.center) * image.width + Math.round(column.center);
      const shade = darkness[i];
      if (shade < 12 || shade > 160) continue;
      usable += 1;
      const offset = i * 4;
      const red = image.data[offset], green = image.data[offset + 1], blue = image.data[offset + 2];
      if (red - Math.max(green, blue) > 18) samples[0].push(shade);
      if (green - Math.max(red, blue) > 18) samples[1].push(shade);
      if (blue - Math.max(red, green) > 18) samples[2].push(shade);
    }
  }
  // Measure the grid at many intersections so pen strokes crossing a few lines do not set the cutoff.
  for (const [channel, shades] of samples.entries()) {
    if (shades.length < Math.max(6, usable * 0.25)) continue;
    shades.sort((a, b) => a - b);
    cutoffs[channel] = shades[Math.floor(shades.length * 0.75)] + 26;
  }
  return cutoffs;
}

export function isolatePenInk(image: ScanImage) {
  const { width, height } = image;
  const darkness = paperDarkness(image);
  const data = new Uint8ClampedArray(image.data.length).fill(255);
  const hue = new Uint8Array(darkness.length);
  const primaryCounts = new Uint32Array(3);
  const grid = gridAxes(image, darkness);
  const gridCutoffs = coloredGridCutoffs(image, darkness, grid);
  // Small photos blend the edges of narrow colored strokes into the paper.
  const separation = Math.min(width, height) < 1200 ? 20 : 25;
  let colored = 0;
  for (let i = 0; i < darkness.length; i += 1) {
    if (darkness[i] < 12) continue;
    const offset = i * 4;
    const red = image.data[offset], green = image.data[offset + 1], blue = image.data[offset + 2];
    const maximum = Math.max(red, green, blue);
    const minimum = Math.min(red, green, blue);
    const middle = red + green + blue - maximum - minimum;
    const channel = maximum === red ? 0 : maximum === green ? 1 : 2;
    if (darkness[i] < gridCutoffs[channel]) continue;
    if (maximum - middle > separation) {
      hue[i] = channel + 1;
      primaryCounts[channel] += 1;
      colored += 1;
    } else if (darkness[i] >= 30 && maximum - minimum >= 45) {
      hue[i] = 4;
      colored += 1;
    }
  }
  // When there is a colored pen, its channel separation is more reliable than the grid's shade.
  const enoughInk = colored >= Math.max(16, darkness.length * 0.0001);
  const dominant = primaryCounts.findIndex((count) => count > colored * 0.75) + 1;
  for (let i = 0; i < hue.length; i += 1) {
    if (!hue[i] || (enoughInk && dominant && hue[i] !== dominant)) continue;
    const offset = i * 4;
    data[offset] = data[offset + 1] = data[offset + 2] = 0;
  }
  if (enoughInk) {
    if (dominant) restorePenEdges(image, hue, dominant, data, darkness, gridCutoffs[dominant - 1]);
    return { width, height, data };
  }

  const rows = markGridLines(grid?.y.lines ?? [], darkness, width, height, false);
  const columns = markGridLines(grid?.x.lines ?? [], darkness, width, height, true);
  const crossingCutoff = grid ? gridCrossingCutoff(grid.x, grid.y, darkness, width, height) : 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = y * width + x;
      const crossing = rows[y] && columns[x] ? crossingCutoff : 0;
      if (darkness[i] < Math.max(38, rows[y], columns[x], crossing)) continue;
      const offset = i * 4;
      data[offset] = data[offset + 1] = data[offset + 2] = 0;
    }
  }
  return { width, height, data };
}

function restorePenEdges(
  { width, height, data }: ScanImage, seeds: Uint8Array, hue: number, ink: Uint8ClampedArray, darkness: Uint8Array, gridCutoff: number
) {
  const channel = hue - 1;
  const radius = Math.max(1, Math.min(3, Math.round(Math.min(width, height) / 500)));
  for (let i = 0; i < seeds.length; i += 1) {
    const offset = i * 4;
    if (ink[offset] === 0 || darkness[i] < gridCutoff || data[offset + channel] -
      Math.max(data[offset + (channel + 1) % 3], data[offset + (channel + 2) % 3]) < 8) continue;
    const x = i % width;
    const y = Math.floor(i / width);
    let found = false;
    for (let row = Math.max(0, y - radius); row <= Math.min(height - 1, y + radius) && !found; row += 1) {
      found = seeds.subarray(
        row * width + Math.max(0, x - radius),
        row * width + Math.min(width, x + radius + 1)
      ).includes(hue);
    }
    if (found) ink[offset] = ink[offset + 1] = ink[offset + 2] = 0;
  }
}
