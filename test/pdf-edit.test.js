import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream } from 'pdf-lib';
import { exportPdf } from '../src/pdf-edit.js';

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
