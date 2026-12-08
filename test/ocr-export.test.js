import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { decodePDFRawStream, degrees, PDFArray, PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { exportPdf } from '../src/pdf-edit.js';
import { ocrResult, positionedLines } from '../src/ocr-model.js';
import { createMarkdown } from '../src/markdown.js';

const bbox = { x0: 12, y0: 18, x1: 120, y1: 30 };
const sample = [
  { paragraphs: [{ lines: [{ bbox, words: ['风雅颂', '阅读', 'PDF'].map((text) => ({ text, bbox })) }] }] },
];

test('OCR stores Unicode geometry, replaces corrected text and writes an invisible text layer', async () => {
  const result = ocrResult(sample, (x, y) => [y, x]);
  assert.equal(result.text, '风雅颂阅读PDF');
  assert.deepEqual(result.lines[0].box, [30, 12, 30, 120, 18, 12]);
  result.text = '已校订 𠀀 PDF';
  assert.deepEqual(positionedLines(result)[0], [{ text: result.text, box: result.lines[0].box }]);

  const source = await PDFDocument.create();
  source.addPage([180, 240]).setRotation(degrees(90));
  source.addPage([320, 420]);
  const font = await readFile(new URL('../src/assets/ocr-glyphless.ttf', import.meta.url));
  const output = await exportPdf(await source.save(), [
    { number: 2, rotation: 0 }, { number: 1, rotation: 90 },
  ], [], new Map([[1, result]]), font);
  const reopened = await PDFDocument.load(output);
  const [unmodified, page] = reopened.getPages();
  assert.equal(unmodified.getWidth(), 320);
  assert.equal(page.getRotation().angle, 180);
  const resources = page.node.Resources().lookup(PDFName.of('Font'), PDFDict);
  const [[, fontRef]] = resources.entries();
  const type0 = reopened.context.lookup(fontRef, PDFDict);
  const cmap = new TextDecoder().decode(decodePDFRawStream(type0.lookup(PDFName.of('ToUnicode'))).decode());
  assert.match(cmap, /<D840DC00>/);
  assert.match(cmap, /<6821>/);
  const contents = page.node.lookup(PDFName.of('Contents'), PDFArray);
  const operations = new TextDecoder().decode(decodePDFRawStream(contents.lookup(contents.size() - 1)).decode());
  assert.match(operations, /\n3 Tr\n/);
  assert.match(operations, / 30 12 Tm\n/);
});

test('Markdown keeps edited page order, uses OCR corrections and preserves native headings and lists', async () => {
  const items = [
    { str: 'A heading', height: 24, width: 120, transform: [24, 0, 0, 24, 10, 160], hasEOL: true },
    { str: 'Text <literal>', height: 12, width: 72, transform: [12, 0, 0, 12, 10, 130], hasEOL: true },
    { str: '• One item', height: 12, width: 52, transform: [12, 0, 0, 12, 10, 118], hasEOL: true },
  ];
  const markdown = await createMarkdown({
    name: 'Paper [1].pdf',
    layout: [{ number: 2 }, { number: 1 }],
    ocr: new Map([[2, { text: '已校订文字' }]]),
    pdf: { async getPage() { return { async getTextContent() { return { items }; } }; } },
  });
  assert.match(markdown, /^# Paper \\\[1\\\]/);
  assert.match(markdown, /## 第 1 页\n\n已校订文字/);
  assert.match(markdown, /## 第 2 页\n\n### A heading/);
  assert.match(markdown, /Text \\<literal\\>/);
  assert.match(markdown, /- One item/);
});
