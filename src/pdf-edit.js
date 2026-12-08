import { appendOcrText } from './pdf-ocr.js';
import { writePdfOutline } from './pdf-outline.js';
import { defaultHighlightColor, isHighlight } from './annotation-colors.js';

export function normalizeRotation(angle) {
  return ((angle % 360) + 360) % 360;
}

const shapeSubtypes = { line: 'Line', circle: 'Circle', square: 'Square' };

function shapeAnnotation(context, kind, rect, line, lib) {
  const { drawEllipse, lineTo, moveTo, rectangle, rgb, setLineWidth, setStrokingColor, stroke } = lib;
  const [left, bottom, right, top] = rect;
  const color = [0.357, 0.29, 0.627];
  const width = 2;
  const borderColor = rgb(...color);
  const bounds = [left - width, bottom - width, right + width, top + width];
  let operators;
  if (kind === 'circle') {
    operators = drawEllipse({
      x: (left + right) / 2, y: (bottom + top) / 2,
      xScale: (right - left) / 2, yScale: (top - bottom) / 2,
      borderColor, borderWidth: width,
    });
  } else {
    const path = kind === 'line'
      ? [moveTo(line[0], line[1]), lineTo(line[2], line[3])]
      : [rectangle(left, bottom, right - left, top - bottom)];
    operators = [setStrokingColor(borderColor), setLineWidth(width), ...path, stroke()];
  }
  const appearance = context.register(context.formXObject(operators, { BBox: bounds }));
  return {
    Subtype: shapeSubtypes[kind], Rect: bounds, C: color, BS: { W: width, S: 'S' }, AP: { N: appearance },
    ...(kind === 'line' ? { L: line } : { RD: [width, width, width, width] }),
  };
}

function editExistingAnnotations(pages, edits, { PDFArray, PDFDict, PDFName, PDFRef }) {
  const highlight = PDFName.of('Highlight');
  const subtype = PDFName.of('Subtype');
  const popupKey = PDFName.of('Popup');
  const quadsKey = PDFName.of('QuadPoints');
  for (const [pageNumber, pageEdits] of Map.groupBy(edits, (edit) => edit.pageNumber)) {
    const array = pages[pageNumber - 1].node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!array) continue;
    const direct = array.asArray().filter((entry) => entry instanceof PDFDict && entry.get(subtype) === highlight);
    for (const { ref, directHighlight, rect, color } of pageEdits) {
      const [, number, generation] = /^(\d+)R(\d*)$/.exec(ref) ?? [];
      const entry = number ? PDFRef.of(Number(number), Number(generation)) : direct[directHighlight];
      const index = array.indexOf(entry);
      if (index === undefined) continue;
      const annotation = array.lookup(index, PDFDict);
      if (color) {
        annotation.set(PDFName.of('C'), annotation.context.obj(color));
        annotation.set(PDFName.of('CA'), annotation.context.obj(0.4));
        annotation.delete(PDFName.of('AP'));
        const quads = annotation.lookup(quadsKey);
        if (rect && (!(quads instanceof PDFArray) || quads.size() < 8 || quads.size() % 8)) {
          const [left, bottom, right, top] = rect;
          annotation.set(quadsKey, annotation.context.obj([left, top, right, top, left, bottom, right, bottom]));
        }
      } else {
        array.remove(index);
        const popupIndex = array.indexOf(annotation.get(popupKey));
        if (popupIndex !== undefined) array.remove(popupIndex);
      }
    }
  }
}

export async function exportPdf(bytes, layout, annotations, ocr = new Map(), fontBytes, outline, annotationEdits = []) {
  const lib = await import('pdf-lib');
  const { degrees, PDFArray, PDFDocument, PDFName, PDFString, PDFHexString } = lib;
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const pages = pdf.getPages();
  const order = [...pages];

  for (const [index, { number, rotation }] of layout.entries()) {
    const page = pages[number - 1];
    const currentIndex = order.indexOf(page);
    if (currentIndex !== index) {
      pdf.removePage(currentIndex);
      pdf.insertPage(index, page);
      order.splice(currentIndex, 1);
      order.splice(index, 0, page);
    }
    page.setRotation(degrees(normalizeRotation(page.getRotation().angle + rotation)));
  }

  editExistingAnnotations(pages, annotationEdits, lib);

  for (const { pageNumber, kind, rect, text, id, quads, line, color } of annotations) {
    const page = pages[pageNumber - 1];
    const [left, bottom, right, top] = rect;
    const highlight = isHighlight({ kind });
    const dict = pdf.context.obj({
      Type: 'Annot',
      Subtype: highlight ? 'Highlight' : 'Text',
      Rect: rect,
      P: page.ref,
      NM: PDFString.of(id),
      C: color ?? defaultHighlightColor,
      F: 4,
      ...(highlight
        ? {
          CA: 0.4,
          QuadPoints: quads?.flat() ?? [left, top, right, top, left, bottom, right, bottom],
          ...(text ? { Contents: PDFHexString.fromText(text) } : {}),
        }
        : kind === 'note' ? { Name: 'Comment', Contents: PDFHexString.fromText(text) }
          : shapeAnnotation(pdf.context, kind, rect, line, lib)),
    });
    let array = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!array) {
      array = pdf.context.obj([]);
      page.node.set(PDFName.of('Annots'), array);
    }
    array.push(pdf.context.register(dict));
  }

  appendOcrText(pdf, pages, ocr, fontBytes, { PDFString });
  if (outline) writePdfOutline(pdf, pages, outline, lib);
  return pdf.save();
}
