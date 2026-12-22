import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as lib from 'pdf-lib';
import { splitPages } from '../src/pdf-split.js';
import { appendOcrText } from '../src/pdf-ocr.js';

const { PDFDocument, degrees, PDFName } = lib;

async function split(pdf, pages, options = {}) {
  const source = { bytes: await pdf.save(), ocr: new Map() };
  return splitPages(source, pages, { signal: new AbortController().signal, ...options }, lib);
}

test('split follows display order, crop offsets and combined rotations on all four axes', async () => {
  const input = await PDFDocument.create();
  input.addPage([620, 880]).setRotation(degrees(270));
  input.addPage([900, 620]).setCropBox(10, 20, 840, 580);
  input.addPage([10, 15]); // not selected
  input.addPage([900, 620]).setRotation(degrees(90));
  input.addPage([620, 880]).setRotation(degrees(90));
  const output = await split(input, [
    { number: 2, rotation: 0 }, { number: 1, rotation: 0 },
    { number: 4, rotation: 90 }, { number: 5, rotation: 0 },
  ]);
  const reopened = await PDFDocument.load(await output.save());
  const boxes = reopened.getPages().map(page => {
    const { x, y, width, height } = page.getCropBox();
    assert.deepEqual(page.getMediaBox(), page.getCropBox());
    return [page.getRotation().angle, x, y, width, height];
  });
  assert.deepEqual(boxes, [
    [0, 10, 20, 420, 580], [0, 430, 20, 420, 580],
    [270, 0, 440, 620, 440], [270, 0, 0, 620, 440],
    [180, 450, 0, 450, 620], [180, 0, 0, 450, 620],
    [90, 0, 0, 620, 440], [90, 0, 440, 620, 440],
  ]);
});

test('a portrait page aborts the selection with its displayed page number', async () => {
  const input = await PDFDocument.create();
  input.addPage([660, 540]);
  input.addPage([800, 600]);
  await assert.rejects(split(input, [
    { number: 1, rotation: 0, index: 2 }, { number: 2, rotation: 90, index: 7 },
  ]), /第 7 页不是横版/);
});

test('OCR can be appended independently without duplicating native content streams', async () => {
  const input = await PDFDocument.create();
  const spread = input.addPage([840, 590]);
  spread.drawText('Left', { x: 50, y: 200 });
  spread.node.set(PDFName.of('Annots'), input.context.obj([]));
  const output = await split(input, [{ number: 1, rotation: 0 }]);
  const [left, right] = output.getPages();
  assert.equal(left.node.Annots(), undefined);
  assert.equal(left.node.Contents().get(0), right.node.Contents().get(0));
  const font = await readFile(new URL('../src/assets/ocr-glyphless.ttf', import.meta.url));
  const word = { text: 'Right', box: [460, 195, 500, 195, 460, 210] };
  const result = { text: word.text, lines: [{ ...word, words: [word] }] };
  appendOcrText(output, [left, right], new Map([[2, result]]), font, lib);
  const reopened = await PDFDocument.load(await output.save());
  const [a, b] = reopened.getPages();
  assert.equal(a.node.Contents().size(), 1);
  assert.ok(b.node.Contents().size() > 1);
});

test('split carries over adjusted sheet size and honors cancellation', async () => {
  const input = await PDFDocument.create();
  input.addPage([600, 840]).setRotation(degrees(270));
  const pages = [{ number: 1, rotation: 0, size: { width: 500, height: 800 } }];
  const output = await split(input, pages);
  for (const page of output.getPages()) {
    assert.deepEqual(page.getSize(), { width: 500, height: 400 });
    assert.equal(page.getRotation().angle, 270);
  }
  await assert.rejects(split(input, pages, { signal: AbortSignal.abort() }), { name: 'AbortError' });
});
