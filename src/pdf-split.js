import { normalizeRotation } from './pdf-edit.js';
import { orient, pageGeometry } from './page-size.js';
import { appendOcrText } from './pdf-ocr.js';
import { resizePages } from './pdf-resize.js';

// PDF coordinates start at the bottom left. A clockwise quarter turn puts
// the original bottom edge on the left, and three turns put it on the right.
function halfBox({ x, y, width, height }, angle, side) {
  const offset = angle >= 180 ? 1 - side : side;
  if (angle % 180) return [x, y + offset * height / 2, width, height / 2];
  return [x + offset * width / 2, y, width / 2, height];
}

export async function splitPages(source, pages, { signal, fontBytes }, lib) {
  const { PDFDocument, PDFArray, PDFName, degrees } = lib;
  const input = await PDFDocument.load(source.bytes, { updateMetadata: false });
  signal.throwIfAborted();
  const output = await PDFDocument.create();
  const existing = new Map();
  const spreads = pages.map(({ number, index, rotation, size }) => {
    const page = input.getPage(number - 1);
    const geometry = pageGeometry(page, lib);
    const angle = normalizeRotation(geometry.rotation + rotation);
    const visible = orient(geometry.size, angle);
    const sheet = size && orient(size, angle);
    if (visible.width <= visible.height || (sheet && sheet.width <= sheet.height)) {
      throw new Error('第 ' + index + ' 页不是横版。请先旋转页面，或仅选择横版并排双页。');
    }
    // Annotations can link back to other pages, including unselected ones.
    page.node.delete(PDFName.of('Annots'));
    const result = source.ocr.get(number);
    if (result?.text.trim() && !result.native) existing.set(number, result);
    return { number, angle, view: geometry.view, sheet };
  });
  appendOcrText(input, input.getPages(), existing, fontBytes, lib);

  // One copy operation shares the original image streams between both halves.
  const copies = await output.copyPages(input, spreads.flatMap(({ number }) => [number - 1, number - 1]));
  const resized = [];
  for (const [i, page] of copies.entries()) {
    const { view, angle, sheet } = spreads[Math.floor(i / 2)];
    const box = halfBox(view, angle, i % 2);
    page.setMediaBox(...box);
    page.setCropBox(...box);
    page.setRotation(degrees(angle));
    for (const key of ['BleedBox', 'TrimBox', 'ArtBox']) page.node.delete(PDFName.of(key));
    // Each half needs its own stream list when its OCR layer is appended.
    const contents = page.node.Contents();
    if (contents instanceof PDFArray) page.node.set(PDFName.of('Contents'), contents.clone());
    output.addPage(page);
    if (sheet) {
      resized.push({ number: i + 1, size: orient({ width: sheet.width / 2, height: sheet.height }, angle) });
    }
  }
  resizePages(output, copies, resized, lib);
  return output;
}
