// Estimate paper brightness independently in each tile using its upper luminance percentile.
export function cleanScan({ data, width, height }) {
  const gray = new Uint8Array(width * height);
  for (let i = 0; i < gray.length; i++) {
    const offset = i * 4;
    gray[i] = (77 * data[offset] + 150 * data[offset + 1] + 29 * data[offset + 2]) >> 8;
  }

  const tile = Math.max(32, Math.round(Math.min(width, height) / 18));
  const columns = Math.ceil(width / tile);
  const rows = Math.ceil(height / tile);
  const paper = new Uint8Array(columns * rows);
  const histogram = new Uint32Array(256);
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      histogram.fill(0);
      const left = column * tile;
      const top = row * tile;
      const right = Math.min(left + tile, width);
      const bottom = Math.min(top + tile, height);
      let samples = 0;
      for (let y = top; y < bottom; y += 2) {
        for (let x = left; x < right; x += 2) {
          histogram[gray[y * width + x]]++;
          samples++;
        }
      }
      let remaining = Math.ceil(samples * 0.16);
      let brightness = 255;
      while ((remaining -= histogram[brightness]) > 0) brightness--;
      paper[row * columns + column] = Math.max(1, brightness);
    }
  }

  // Blend adjacent estimates so that uneven lighting and the binding shadow fade smoothly.
  const margin = Math.max(1, Math.min(width, height) * 0.04);
  const blackPoint = 0.63;
  for (let y = 0; y < height; y++) {
    const vertical = Math.max(0, Math.min(rows - 1, (y + 0.5) / tile - 0.5));
    const row = Math.floor(vertical);
    const nextRow = Math.min(row + 1, rows - 1);
    for (let x = 0; x < width; x++) {
      const horizontal = Math.max(0, Math.min(columns - 1, (x + 0.5) / tile - 0.5));
      const column = Math.floor(horizontal);
      const nextColumn = Math.min(column + 1, columns - 1);
      const upper = interpolate(paper[row * columns + column], paper[row * columns + nextColumn], horizontal - column);
      const lower = interpolate(paper[nextRow * columns + column], paper[nextRow * columns + nextColumn], horizontal - column);
      const background = interpolate(upper, lower, vertical - row);
      const index = y * width + x;
      const contrast = 1 - gray[index] / background;
      const edgeDistance = Math.min(x, width - 1 - x, y, height - 1 - y);
      const whitePoint = 0.15 + 0.16 * Math.max(0, 1 - edgeDistance / margin);
      const value = Math.round(255 * (1 - Math.max(0, Math.min(1, (contrast - whitePoint) / (blackPoint - whitePoint)))));
      gray[index] = value;
      const offset = 4 * index;
      data[offset] = data[offset + 1] = data[offset + 2] = value;
    }
  }
  return gray;
}

// Find large, unrecognized lines on sparse pages, such as a widely spaced title.
export function findMissedLines(gray, width, height, recognizedLines) {
  const covered = new Uint8Array(height);
  for (const { bbox } of recognizedLines) {
    covered.fill(1, Math.max(0, bbox.y0 - 3), Math.min(height, bbox.y1 + 3));
  }
  const minHeight = Math.max(5, Math.round(width * 0.007));
  const rectangles = [];
  let start = null;
  for (let y = 0; y <= height; y++) {
    let ink = 0;
    if (y < height && !covered[y]) {
      for (let x = 0; x < width; x++) {
        if (gray[y * width + x] < 100) ink++;
      }
    }
    if (ink >= width * 0.06) {
      start ??= y;
    } else if (start !== null) {
      if (y - start >= minHeight && y - start < width * 0.15) {
        // Find sustained ink columns so a speck near the margin cannot widen the OCR region.
        const minInk = Math.max(3, Math.round((y - start) * 0.12));
        let left = width;
        let right = 0;
        for (let x = 0; x < width; x++) {
          let hits = 0;
          for (let row = start; row < y; row++) {
            if (gray[row * width + x] < 100) hits++;
          }
          if (hits >= minInk) {
            left = Math.min(left, x);
            right = x + 1;
          }
        }
        if (right > left) {
          const padding = Math.max(minHeight, Math.round((y - start) * 0.2));
          left = Math.max(0, left - padding);
          const top = Math.max(0, start - padding);
          rectangles.push({
            left, top, width: Math.min(width, right + padding) - left,
            height: Math.min(height, y + padding) - top,
          });
        }
      }
      start = null;
    }
  }
  return rectangles;
}

function interpolate(left, right, fraction) {
  return left + (right - left) * fraction;
}
