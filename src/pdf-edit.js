export function normalizeRotation(angle) {
  return ((angle % 360) + 360) % 360;
}

export async function exportPdf(bytes, layout, annotations) {
  const { degrees, PDFArray, PDFDocument, PDFName, PDFString, PDFHexString } = await import('pdf-lib');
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

  for (const { pageNumber, kind, rect, text, id } of annotations) {
    const page = pages[pageNumber - 1];
    const [left, bottom, right, top] = rect;
    const dict = pdf.context.obj({
      Type: 'Annot',
      Subtype: kind === 'highlight' ? 'Highlight' : 'Text',
      Rect: rect,
      P: page.ref,
      NM: PDFString.of(id),
      C: [1, 0.79, 0.21],
      F: 4,
      ...(kind === 'highlight'
        ? { QuadPoints: [left, top, right, top, left, bottom, right, bottom] }
        : { Name: 'Comment', Contents: PDFHexString.fromText(text) }),
    });
    let array = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!array) {
      array = pdf.context.obj([]);
      page.node.set(PDFName.of('Annots'), array);
    }
    array.push(pdf.context.register(dict));
  }

  return pdf.save();
}
