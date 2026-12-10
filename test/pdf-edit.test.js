import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream } from 'pdf-lib';
import { appendPdfPages, exportPdf } from '../src/pdf-edit.js';
import { readPdfShapes } from '../src/pdf-shapes.js';

test('export reorders and rotates pages without detaching PDF annotations', async () => {
  const original = await PDFDocument.create();
  original.addPage([300, 400]);
  original.addPage([500, 600]);
  const source = await original.save();
  const result = await exportPdf(source, [
    { number: 2, rotation: 90 },
    { number: 1, rotation: 0 },
  ], [
    { pageNumber: 1, kind: 'note', id: 'one', rect: [20, 20, 42, 42], text: '风雅颂 · note' },
    { pageNumber: 2, kind: 'highlight', id: 'two', rect: [50, 50, 120, 65] },
  ]);
  const output = await PDFDocument.load(result);
  const [first, second] = output.getPages();
  assert.equal(first.getWidth(), 500);
  assert.equal(first.getRotation().angle, 90);
  assert.equal(second.getWidth(), 300);
  const annotation = (page) => page.node.lookup(PDFName.of('Annots'), PDFArray).lookup(0, PDFDict);
  assert.equal(String(annotation(first).get(PDFName.of('Subtype'))), '/Highlight');
  assert.equal(annotation(first).lookup(PDFName.of('QuadPoints'), PDFArray).size(), 8);
  assert.equal(String(annotation(second).get(PDFName.of('Subtype'))), '/Text');
  assert.equal(annotation(second).lookup(PDFName.of('Contents'), PDFHexString).decodeText(), '风雅颂 · note');
  assert.equal((await PDFDocument.load(source)).getPages()[0].getWidth(), 300);
});

test('selected PDF pages can be copied, edited independently and exported after batch deletion', async () => {
  const original = await PDFDocument.create();
  for (const width of [300, 400, 500]) original.addPage([width, 600]);
  const source = await original.save();
  const selected = await exportPdf(source, [{ number: 3, rotation: 90 }, { number: 1, rotation: 0 }], [
    { pageNumber: 3, kind: 'note', id: 'copied', rect: [20, 20, 42, 42], text: '拷贝的批注' },
    { pageNumber: 2, kind: 'note', id: 'excluded', rect: [20, 20, 42, 42], text: '未选中的批注' },
  ]);
  const combinedBytes = await appendPdfPages(source, selected);
  const combined = await PDFDocument.load(combinedBytes);
  assert.deepEqual(combined.getPages().map((page) => page.getWidth()), [300, 400, 500, 500, 300]);
  const [, , originalPage, copiedPage] = combined.getPages();
  assert.notEqual(copiedPage.ref, originalPage.ref);
  const annots = (page) => page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  assert.equal(annots(originalPage), undefined);
  const copiedAnnotation = annots(copiedPage).lookup(0, PDFDict);
  assert.equal(copiedAnnotation.get(PDFName.of('P')), copiedPage.ref);
  assert.equal(copiedAnnotation.lookup(PDFName.of('Contents'), PDFHexString).decodeText(), '拷贝的批注');

  const output = await PDFDocument.load(await exportPdf(combinedBytes, [
    { number: 4, rotation: 90 }, { number: 3, rotation: 0 }, { number: 5, rotation: 0 },
  ], []));
  assert.deepEqual(output.getPages().map((page) => [page.getWidth(), page.getRotation().angle]),
    [[500, 180], [500, 0], [300, 0]]);
  assert.equal(output.context.lookup(combined.getPage(1).ref), undefined);
  assert.equal(annots(output.getPage(0)).size(), 1);
  assert.equal(annots(output.getPage(1)), undefined);
});

test('export writes native shapes and preserves all quads of a text highlight', async () => {
  const original = await PDFDocument.create();
  original.addPage([300, 400]);
  const line = [20, 40, 100, 40];
  const quads = [[20, 140, 90, 140, 20, 130, 90, 130], [20, 120, 80, 120, 20, 110, 80, 110]];
  const rect = [20, 50, 100, 110];
  const bytes = await exportPdf(await original.save(), [{ number: 1, rotation: 90 }], [
    { pageNumber: 1, kind: 'line', id: 'line', rect: line, line },
    { pageNumber: 1, kind: 'circle', id: 'circle', rect },
    { pageNumber: 1, kind: 'square', id: 'square', rect },
    { pageNumber: 1, kind: 'text', id: 'text', rect: [20, 110, 90, 140], text: '两行文字', quads },
  ]);
  const output = await PDFDocument.load(bytes);
  const [page] = output.getPages();
  const entries = page.node.lookup(PDFName.of('Annots'), PDFArray);
  assert.equal(page.getRotation().angle, 90);
  assert.equal(entries.size(), 4);
  for (const [index, subtype] of ['Line', 'Circle', 'Square'].entries()) {
    const annotation = entries.lookup(index, PDFDict);
    assert.equal(String(annotation.get(PDFName.of('Subtype'))), '/' + subtype);
    const appearance = annotation.lookup(PDFName.of('AP'), PDFDict).lookup(PDFName.of('N'), PDFRawStream);
    assert.equal(String(appearance.dict.get(PDFName.of('BBox'))), String(annotation.get(PDFName.of('Rect'))));
    if (subtype === 'Line') {
      assert.equal(String(annotation.get(PDFName.of('L'))), '[ 20 40 100 40 ]');
      assert.equal(String(annotation.get(PDFName.of('Rect'))), '[ 18 38 102 42 ]');
    }
  }
  const highlight = entries.lookup(3, PDFDict);
  assert.equal(String(highlight.get(PDFName.of('Subtype'))), '/Highlight');
  assert.equal(highlight.lookup(PDFName.of('QuadPoints'), PDFArray).size(), 16);
  assert.equal(highlight.lookup(PDFName.of('Contents'), PDFHexString).decodeText(), '两行文字');
});

test('export saves chosen highlight colors and applies edits to annotations from the original PDF', async () => {
  const original = await PDFDocument.create();
  const page = original.addPage([300, 400]);
  original.addPage([500, 600]);
  const originalEntries = original.context.obj([]);
  page.node.set(PDFName.of('Annots'), originalEntries);
  for (const rect of [[10, 10, 50, 20], [20, 40, 100, 50]]) {
    originalEntries.push(original.context.register(original.context.obj({
      Type: 'Annot', Subtype: 'Highlight', Rect: rect, C: [1, 1, 0],
      AP: { N: original.context.register(original.context.formXObject([], { BBox: rect })) },
    })));
  }
  const [removed, recolored] = originalEntries.asArray();
  for (const rect of [[10, 60, 50, 70], [20, 80, 100, 90]]) {
    originalEntries.push(original.context.obj({ Type: 'Annot', Subtype: 'Highlight', Rect: rect }));
  }
  const originalId = (ref) => ref.objectNumber + 'R';
  const bytes = await exportPdf(await original.save(), [{ number: 2, rotation: 0 }, { number: 1, rotation: 90 }], [
    { pageNumber: 1, kind: 'text', id: 'pink', rect: [20, 100, 80, 110], color: [0.98, 0.49, 0.67] },
  ], new Map(), undefined, undefined, [
    { pageNumber: 1, ref: originalId(removed) },
    { pageNumber: 1, ref: originalId(recolored), color: [0.34, 0.68, 0.98] },
    { pageNumber: 1, directHighlight: 0 },
    { pageNumber: 1, directHighlight: 1, rect: [20, 80, 100, 90], color: [0.4, 0.8, 0.39] },
  ]);
  const output = await PDFDocument.load(bytes);
  const [, rotatedPage] = output.getPages();
  const entries = rotatedPage.node.lookup(PDFName.of('Annots'), PDFArray);
  assert.equal(entries.size(), 3);
  assert.equal(entries.get(0), recolored);
  assert.equal(entries.lookup(0, PDFDict).get(PDFName.of('AP')), undefined);
  assert.equal(String(entries.lookup(0, PDFDict).get(PDFName.of('C'))), '[ 0.34 0.68 0.98 ]');
  assert.equal(String(entries.lookup(1, PDFDict).get(PDFName.of('C'))), '[ 0.4 0.8 0.39 ]');
  assert.equal(entries.lookup(1, PDFDict).lookup(PDFName.of('QuadPoints'), PDFArray).size(), 8);
  assert.equal(String(entries.lookup(2, PDFDict).get(PDFName.of('C'))), '[ 0.98 0.49 0.67 ]');
});

test('shape styles render in PDF and can be edited again without changing their geometry', async () => {
  const original = await PDFDocument.create();
  original.addPage([300, 400]);
  const layout = [{ number: 1, rotation: 90 }];
  const wavy = { type: 'wavy', color: [0.2, 0.1, 0.6], width: 4 };
  const dashed = { type: 'dashed', color: [0.8, 0.1, 0.3], width: 3 };
  const line = [20, 160, 120, 40];
  const rect = [20, 40, 120, 160];
  const bytes = await exportPdf(await original.save(), layout, [
    { pageNumber: 1, kind: 'line', id: 'wave', rect, line, stroke: wavy },
    { pageNumber: 1, kind: 'square', id: 'dash', rect, stroke: dashed },
    { pageNumber: 1, kind: 'circle', id: 'ellipse', rect, stroke: wavy },
  ]);
  const shapes = (await readPdfShapes(bytes)).get(1);
  const [[ref, originalLine], [, square], [, circle]] = [...shapes.entries()];
  assert.deepEqual(originalLine, { rect, line, stroke: wavy });
  assert.deepEqual(square.stroke, dashed);
  assert.deepEqual(circle.stroke, wavy);
  const annotations = (pdf) => pdf.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray);
  const appearance = (annotation) => {
    const stream = annotation.lookup(PDFName.of('AP'), PDFDict).lookup(PDFName.of('N'), PDFRawStream);
    return new TextDecoder().decode(decodePDFRawStream(stream).decode());
  };
  const entries = annotations(await PDFDocument.load(bytes));
  assert.ok((appearance(entries.lookup(0, PDFDict)).match(/ l\n/g) ?? []).length > 20);
  assert.match(appearance(entries.lookup(1, PDFDict)), /\[12 6\] 0 d/);
  assert.match(appearance(entries.lookup(2, PDFDict)), / h\n|\nh\n/);

  const updated = await exportPdf(bytes, [{ number: 1, rotation: 0 }], [], new Map(), undefined, undefined, [
    { ...originalLine, pageNumber: 1, ref, kind: 'line', stroke: dashed },
  ]);
  assert.deepEqual((await readPdfShapes(updated)).get(1).get(ref), { ...originalLine, stroke: dashed });
  const [entry] = annotations(await PDFDocument.load(updated)).asArray();
  assert.equal(entry.objectNumber, Number(ref.slice(0, -1)));
  const edited = annotations(await PDFDocument.load(updated)).lookup(0, PDFDict);
  assert.equal(edited.get(PDFName.of('AirsOdesStroke')), undefined);
  assert.match(appearance(edited), /\[12 6\] 0 d/);
});
