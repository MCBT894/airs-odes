export const ptPerMm = 72 / 25.4;
export const paperSizes = {
  A4: [210, 297], A3: [297, 420], A5: [148, 210], A6: [105, 148],
  A2: [420, 594], A1: [594, 841], A0: [841, 1189],
  B5: [176, 250], B4: [250, 353], Letter: [215.9, 279.4],
  Legal: [215.9, 355.6], Tabloid: [279.4, 431.8],
};

export function orient(size, rotation) {
  if (!(rotation % 180)) return size;
  const rotated = { width: size.height, height: size.width };
  if (size.media) {
    const [x, y, w, h] = size.media;
    rotated.media = [y, x, h, w];
  }
  return rotated;
}

export function fitPage(source, target) {
  const scale = Math.min(target.width / source.width, target.height / source.height);
  return { scale, x: (target.width - source.width * scale) / 2,
    y: (target.height - source.height * scale) / 2 };
}

// Use the same visible intersection as PDF.js. Keep the original print margins
// for matching a book whose CropBox is inset from its MediaBox.
export function pageGeometry(page, { PDFName, PDFNumber }) {
  const unit = page.node.lookupMaybe(PDFName.of('UserUnit'), PDFNumber)?.asNumber() ?? 1;
  const media = page.getMediaBox();
  const crop = page.getCropBox();
  const x = Math.max(media.x, crop.x);
  const y = Math.max(media.y, crop.y);
  const width = Math.min(media.x + media.width, crop.x + crop.width) - x;
  const height = Math.min(media.y + media.height, crop.y + crop.height) - y;
  const view = width > 0 && height > 0 ? { x, y, width, height } : media;
  const size = { width: view.width * unit, height: view.height * unit };
  if (view.width !== media.width || view.height !== media.height) {
    size.media = [(media.x - view.x) * unit, (media.y - view.y) * unit, media.width * unit, media.height * unit];
  }
  if (![size.width, size.height].every(n => Number.isFinite(n) && n > 0)) throw new Error('无效的 PDF 页面尺寸。');
  return { view, size, rotation: page.getRotation().angle };
}

export async function measurePages(bytes, layout) {
  const lib = await import('pdf-lib');
  const pdf = await lib.PDFDocument.load(bytes, { updateMetadata: false });
  const pages = pdf.getPages();
  return layout.map(({ number, rotation, size }) => {
    const original = pageGeometry(pages[number - 1], lib);
    const angle = original.rotation + rotation;
    return { number, angle, original: original.size, current: orient(size ?? original.size, angle) };
  });
}

function sameSize(a, b) {
  return Math.abs(a.width - b.width) < 0.0001 && Math.abs(a.height - b.height) < 0.0001;
}

export function majority(rows) {
  const groups = Map.groupBy(rows, ({ current: { width, height } }) =>
    Math.round(width * 10) + '/' + Math.round(height * 10));
  const [winner, second] = [...groups.values()].sort((a, b) => b.length - a.length);
  return { size: winner[0].current, count: winner.length, tied: winner.length === second?.length };
}

export function sizeChanges(rows, target, keepOrientation = false) {
  const changes = new Map();
  for (const { number, angle, current, original } of rows) {
    const swap = keepOrientation && (current.width > current.height) !== (target.width > target.height);
    const next = orient(target, swap ? 90 : 0);
    if (sameSize(current, next)) continue;
    const size = orient(next, angle);
    changes.set(number, sameSize(size, original) ? undefined : size);
  }
  return changes;
}
