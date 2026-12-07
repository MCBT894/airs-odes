import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName } from 'pdf-lib';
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
