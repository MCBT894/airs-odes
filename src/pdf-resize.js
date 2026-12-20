import { fitPage, pageGeometry } from './page-size.js';

function transformAnnotations(page, { x, y, scale }, { PDFArray, PDFDict, PDFName, PDFNumber }) {
  const key = PDFName.of;
  const { context } = page.node;
  const annotations = page.node.lookupMaybe(key('Annots'), PDFArray);
  function transform(array, positions) {
    return context.obj(array.asArray().map((entry, i) => {
      const value = context.lookup(entry);
      if (value instanceof PDFArray) return transform(value, positions);
      if (!(value instanceof PDFNumber)) return entry;
      return value.asNumber() * scale + (positions ? (i % 2 ? y : x) : 0);
    }));
  }
  for (const entry of annotations?.asArray() ?? []) {
    const annot = context.lookup(entry);
    if (!(annot instanceof PDFDict)) continue;
    for (const name of ['Rect', 'QuadPoints', 'Vertices', 'InkList', 'L', 'CL', 'RD', 'Border']) {
      const array = annot.lookup(key(name));
      if (array instanceof PDFArray) annot.set(key(name), transform(array, !['RD', 'Border'].includes(name)));
    }
    const border = annot.lookup(key('BS'));
    if (border instanceof PDFDict) {
      const copy = border.clone();
      const width = border.lookup(key('W'));
      const dash = border.lookup(key('D'));
      if (width instanceof PDFNumber) copy.set(key('W'), context.obj(width.asNumber() * scale));
      if (dash instanceof PDFArray) copy.set(key('D'), transform(dash, false));
      annot.set(key('BS'), copy);
    }
  }
}

// Local destinations can be shared by links, outlines, the names tree and OpenAction.
function transformDestinations(pdf, transforms, { PDFArray, PDFDict, PDFName, PDFNumber }) {
  const pending = [pdf.catalog];
  const visited = new Set();
  while (pending.length) {
    const value = pdf.context.lookup(pending.pop());
    if (visited.has(value)) continue;
    if (value instanceof PDFDict) {
      visited.add(value);
      for (const child of value.values()) pending.push(child);
    } else if (value instanceof PDFArray) {
      visited.add(value);
      const matrix = transforms.get(value.get(0));
      const type = value.get(1);
      if (!matrix || !(type instanceof PDFName)) {
        for (const child of value.asArray()) pending.push(child);
        continue;
      }
      const axes = { XYZ: 'xy', FitH: 'y', FitBH: 'y', FitV: 'x', FitBV: 'x', FitR: 'xyxy' }[type.decodeText()];
      if (typeof axes !== 'string') continue;
      for (let i = 0; i < axes.length; i++) {
        const coordinate = value.lookup(i + 2);
        if (coordinate instanceof PDFNumber) {
          value.set(i + 2, PDFNumber.of(coordinate.asNumber() * matrix.scale + matrix[axes[i]]));
        }
      }
    }
  }
}

export function resizePages(pdf, pages, layout, lib) {
  const { PDFName, PDFArray, pushGraphicsState, concatTransformationMatrix, rectangle, clip, endPath } = lib;
  const { context } = pdf;
  const transforms = new Map();
  for (const { number, size } of layout) {
    if (!size) continue;
    const page = pages[number - 1];
    const { view } = pageGeometry(page, lib);
    const { width, height } = size;
    const fit = fitPage(view, size);
    const scale = fit.scale;
    const [left, bottom, mediaWidth, mediaHeight] = size.media ?? [0, 0, width, height];
    const x = fit.x - view.x * scale - left;
    const y = fit.y - view.y * scale - bottom;
    const contents = page.node.get(PDFName.of('Contents'));
    if (contents) {
      // Wrap, never re-encode, original streams. Keep previously hidden printer
      // marks outside the visible area even when the new sheet has side margins.
      const start = context.contentStream([pushGraphicsState(), concatTransformationMatrix(scale, 0, 0, scale, x, y),
        rectangle(view.x, view.y, view.width, view.height), clip(), endPath()]);
      const streams = context.lookup(contents);
      page.node.set(PDFName.of('Contents'), context.obj([context.register(start),
        ...(streams instanceof PDFArray ? streams.asArray() : [contents]), context.getPopGraphicsStateContentStream()]));
    }
    page.node.delete(PDFName.of('UserUnit'));
    page.setMediaBox(0, 0, mediaWidth, mediaHeight);
    page.setCropBox(-left, -bottom, width, height);
    for (const key of ['BleedBox', 'TrimBox', 'ArtBox']) {
      if (page.node.has(PDFName.of(key))) page.node.set(PDFName.of(key), context.obj([-left, -bottom, width - left, height - bottom]));
    }
    const matrix = { x, y, scale };
    transformAnnotations(page, matrix, lib);
    transforms.set(page.ref, matrix);
  }
  if (transforms.size) transformDestinations(pdf, transforms, lib);
}
