import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, PDFName, PDFRawStream, degrees, decodePDFRawStream } from 'pdf-lib';
import { fitPage, majority, measurePages, orient, paperSizes, ptPerMm, sizeChanges } from '../src/page-size.js';
import { exportPdf } from '../src/pdf-edit.js';

const key = PDFName.of;
const values = array => array.asArray().map(n => n.asNumber());
const page = number => ({ number, rotation: 0 });

test('automatic sizing fixes just the outlier and preserves original streams and inset page boxes', async () => {
  const pdf = await PDFDocument.create();
  const cover = pdf.addPage([1600, 2300]);
  cover.drawText('Cover', { x: 100, y: 100 });
  for (let i = 0; i < 3; i++) pdf.addPage([538, 745]).setCropBox(28, 29, 481, 687);
  const bytes = await pdf.save();
  const layout = [1, 2, 3, 4].map(page);
  const rows = await measurePages(bytes, layout);
  const mode = majority(rows);
  assert.equal(mode.count, 3);
  const updates = sizeChanges(rows, mode.size);
  assert.deepEqual([...updates.keys()], [1]);
  layout[0].size = updates.get(1);
  const resized = await exportPdf(bytes, layout, []);
  const result = await PDFDocument.load(resized);
  for (const item of result.getPages()) {
    assert.deepEqual(item.getMediaBox(), { x: 0, y: 0, width: 538, height: 745 });
    assert.deepEqual(item.getCropBox(), { x: 28, y: 29, width: 481, height: 687 });
  }
  for (const [ref, stream] of (await PDFDocument.load(bytes)).context.enumerateIndirectObjects()) {
    if (stream instanceof PDFRawStream) assert.deepEqual(result.context.lookup(ref).contents, stream.contents);
  }
  const after = await measurePages(resized, [1, 2, 3, 4].map(page));
  assert.equal(sizeChanges(after, majority(after).size).size, 0);
});

test('mixed rotations, UserUnit, selection order, tied counts, repeated resize and reset', async () => {
  const pdf = await PDFDocument.create();
  const first = pdf.addPage([100, 200]);
  first.node.set(key('UserUnit'), pdf.context.obj(2));
  first.setRotation(degrees(90));
  pdf.addPage([300, 450]);
  const bytes = await pdf.save();
  const rows = await measurePages(bytes, [page(2), page(1)]);
  assert.deepEqual(rows[1].current, { width: 400, height: 200 });
  assert.deepEqual(majority(rows), { count: 1, tied: true, size: rows[0].current });
  const target = { width: 300, height: 450 };
  assert.deepEqual(sizeChanges(rows, target, true).get(1), target);
  const size = sizeChanges(rows, target).get(1);
  assert.deepEqual(size, { width: 450, height: 300 });
  const layout = [{ ...page(1), size }, page(2)];
  const changed = await measurePages(bytes, layout);
  assert.equal(sizeChanges(changed, target).size, 0);
  assert.deepEqual(sizeChanges([changed[0]], rows[1].current), new Map([[1, undefined]]));
  const resized = await exportPdf(bytes, layout, []);
  const after = await measurePages(resized, [page(1), page(2)]);
  assert.deepEqual(after[0].current, target);
  assert.equal(after[0].angle, 90);
});

test('fitting any preset to a wide or tall source keeps every edge inside and centered', () => {
  for (const [w, h] of Object.values(paperSizes)) {
    for (const angle of [0, 90]) {
      const target = orient({ width: w * ptPerMm, height: h * ptPerMm }, angle);
      for (const source of [{ width: 1600, height: 200 }, { width: 10, height: 300 }]) {
        const { x, y, scale } = fitPage(source, target);
        assert.ok(scale > 0 && x > -1e-8 && y > -1e-8);
        assert.ok(Math.abs(x * 2 + scale * source.width - target.width) < 1e-8);
        assert.ok(Math.abs(y * 2 + scale * source.height - target.height) < 1e-8);
      }
    }
  }
});

test('a shifted CropBox maps text, highlights, strokes, links and shared destinations together', async () => {
  const pdf = await PDFDocument.create();
  const first = pdf.addPage([400, 500]);
  first.setCropBox(20, 30, 200, 400);
  first.drawText('Selectable', { x: 30, y: 60 });
  const dest = pdf.context.register(pdf.context.obj([first.ref, 'XYZ', 30, 60, null]));
  pdf.catalog.set(key('OpenAction'), dest);
  const link = pdf.context.obj({ Subtype: 'Link', Rect: [20, 30, 30, 60], Dest: dest });
  first.node.set(key('Annots'), pdf.context.obj([link]));
  const result = await PDFDocument.load(await exportPdf(await pdf.save(),
    [{ ...page(1), size: { width: 600, height: 800 } }], [
      { pageNumber: 1, kind: 'highlight', rect: [20, 30, 30, 60], id: 'h' },
      { pageNumber: 1, kind: 'line', rect: [20, 30, 30, 60], line: [20, 30, 30, 60], id: 'l' },
    ]));
  const resized = result.getPage(0);
  const start = decodePDFRawStream(resized.node.Contents().lookup(0)).decode();
  assert.match(new TextDecoder().decode(start), /2 0 0 2 60 -60 cm\s+20 30 200 400 re\s+W\s+n/);
  const annotations = resized.node.Annots();
  assert.deepEqual(values(annotations.lookup(0).lookup(key('Rect'))), [100, 0, 120, 60]);
  assert.deepEqual(values(annotations.lookup(1).lookup(key('QuadPoints'))), [100, 60, 120, 60, 100, 0, 120, 0]);
  assert.deepEqual(values(annotations.lookup(2).lookup(key('L'))), [100, 0, 120, 60]);
  const action = result.catalog.lookup(key('OpenAction'));
  assert.equal(action.get(2).asNumber(), 120);
  assert.equal(action.get(3).asNumber(), 60);
});
