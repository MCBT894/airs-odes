import { appendOcrText } from './pdf-ocr.js';
import { writePdfOutline } from './pdf-outline.js';
import { defaultHighlightColor, isHighlight } from './annotation-colors.js';
import { shapeSubtypes } from './shape-style.js';

export function normalizeRotation(angle) {
  return ((angle % 360) + 360) % 360;
}

function editExistingAnnotations(pages, edits, lib, shapeAppearance) {
  const { PDFArray, PDFDict, PDFName, PDFRef } = lib;
  const highlight = PDFName.of('Highlight');
  const subtype = PDFName.of('Subtype');
  const popupKey = PDFName.of('Popup');
  const quadsKey = PDFName.of('QuadPoints');
  for (const [pageNumber, pageEdits] of Map.groupBy(edits, (edit) => edit.pageNumber)) {
    const array = pages[pageNumber - 1].node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!array) continue;
    const direct = Map.groupBy(array.asArray().filter((entry) => entry instanceof PDFDict),
      (entry) => entry.get(subtype));
    for (const edit of pageEdits) {
      const { ref, directHighlight, directShape, kind, rect, color, stroke } = edit;
      const [, number, generation] = /^(\d+)R(\d*)$/.exec(ref) ?? [];
      const entry = number ? PDFRef.of(Number(number), Number(generation))
        : directShape !== undefined ? direct.get(PDFName.of(shapeSubtypes[kind]))?.[directShape]
          : direct.get(highlight)?.[directHighlight];
      const index = array.indexOf(entry);
      if (index === undefined) continue;
      const annotation = array.lookup(index, PDFDict);
      if (stroke) {
        const appearance = shapeAppearance(annotation.context, edit, lib);
        for (const [name, value] of Object.entries(appearance)) {
          if (value === undefined) annotation.delete(PDFName.of(name));
          else annotation.set(PDFName.of(name), annotation.context.obj(value));
        }
      } else if (color) {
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
  const [lib, { shapeAppearance }] = await Promise.all([import('pdf-lib'), import('./pdf-shapes.js')]);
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

  editExistingAnnotations(pages, annotationEdits, lib, shapeAppearance);

  for (const item of annotations) {
    const { pageNumber, kind, rect, text, id, quads, color } = item;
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
          : shapeAppearance(pdf.context, item, lib)),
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
