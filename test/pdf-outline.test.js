import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as lib from 'pdf-lib';
import { moveOutline } from '../src/outline-model.js';
import { exportPdf } from '../src/pdf-edit.js';
import { readPdfOutline, writePdfOutline } from '../src/pdf-outline.js';

const item = (id, children = [], target = null) => ({ id, title: id, expanded: true, children, target });

test('outline dragging nests, reorders and promotes subtrees without creating cycles', () => {
  const section = item('section', [item('subsection')]);
  const entries = [item('intro'), section, item('appendix')];
  assert.equal(moveOutline(entries, 'section', 'subsection', 'inside'), false);
  assert.equal(moveOutline(entries, 'appendix', 'section', 'inside'), true);
  assert.deepEqual(section.children.map(({ id }) => id), ['subsection', 'appendix']);
  assert.equal(moveOutline(entries, 'appendix', 'subsection', 'before'), true);
  assert.deepEqual(section.children.map(({ id }) => id), ['appendix', 'subsection']);
  assert.equal(moveOutline(entries, 'section', 'intro', 'before'), true);
  assert.equal(moveOutline(entries, 'appendix', null, 'after'), true);
  assert.deepEqual(entries.map(({ id }) => id), ['section', 'intro', 'appendix']);
  assert.deepEqual(section.children.map(({ id }) => id), ['subsection']);
});

test('export round-trips UTF-16 outline titles, nested items, native actions and page references', async () => {
  const { PDFDocument, PDFName, PDFString } = lib;
  const source = await PDFDocument.create();
  const first = source.addPage([180, 240]);
  const second = source.addPage([320, 420]);
  writePdfOutline(source, [first, second], [
    item('原有书签', [], { pageNumber: 2, point: [20, 350] }),
    item('外部资源'),
  ], lib);
  const out = source.catalog.lookup(PDFName.of('Outlines'));
  const external = out.lookup(PDFName.of('Last'));
  external.set(PDFName.of('A'), source.context.obj({ S: 'URI', URI: PDFString.of('https://example.com') }));
  external.set(PDFName.of('F'), source.context.obj(2));
  const bytes = await source.save();
  const entries = await readPdfOutline(bytes);
  assert.deepEqual(entries[0].target, { pageNumber: 2, point: [20, 350] });
  const chapter = item('新增章节', [item('二级标题', [], { pageNumber: 1, point: [40, 100] })]);
  chapter.expanded = false;
  entries.push(chapter);
  assert.ok(moveOutline(entries, chapter.id, entries[0].id, 'inside'));

  const result = await exportPdf(bytes, [{ number: 2, rotation: 0 }, { number: 1, rotation: 0 }],
    [], new Map(), undefined, entries);
  const reopened = await readPdfOutline(result);
  assert.equal(reopened[0].title, '原有书签');
  assert.equal(reopened[0].target.pageNumber, 1);
  assert.equal(reopened[0].children[0].expanded, false);
  assert.deepEqual(reopened[0].children[0].children[0].target, { pageNumber: 2, point: [40, 100] });

  const pdf = await PDFDocument.load(result);
  const root = pdf.catalog.lookup(PDFName.of('Outlines'));
  const firstNode = root.lookup(PDFName.of('First'));
  const lastNode = root.lookup(PDFName.of('Last'));
  assert.equal(firstNode.lookup(PDFName.of('Parent')), root);
  assert.equal(firstNode.lookup(PDFName.of('Next')), lastNode);
  assert.equal(lastNode.lookup(PDFName.of('Prev')), firstNode);
  assert.equal(root.lookup(PDFName.of('Count')).asNumber(), 3);
  assert.equal(lastNode.lookup(PDFName.of('A')).lookup(PDFName.of('URI')).decodeText(), 'https://example.com');
  assert.equal(lastNode.lookup(PDFName.of('F')).asNumber(), 2);
});
