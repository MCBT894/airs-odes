import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { exportPdf } from '../src/pdf-edit.js';
import { pdfTarget, saveOriginal } from '../desktop/pdf-save.cjs';
import { applicationMenu } from '../desktop/menu.cjs';

test('File > Save dispatches Command/Ctrl+S to the active reader', () => {
  for (const platform of ['darwin', 'win32', 'linux']) {
    const calls = [];
    const menu = applicationMenu(platform, { page: action => calls.push(action) });
    const item = menu.find(item => item.label === '文件').submenu.find(item => item.label === '保存');
    assert.equal(item.accelerator, 'CommandOrControl+S');
    item.click();
    assert.deepEqual(calls, ['save']);
  }
});

test('save edits and undo to the same PDF, reject stale and invalid writes', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'airs-save-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, '测试.pdf');
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const original = await pdf.save();
  await writeFile(path, original);
  const target = await pdfTarget(path);
  const otherTab = await pdfTarget(path);
  const rotated = await exportPdf(original, [{ number: 1, rotation: 90 }], []);
  await saveOriginal(target, rotated);
  assert.equal((await PDFDocument.load(await readFile(path))).getPage(0).getRotation().angle, 90);
  await assert.rejects(saveOriginal(otherTab, original), /修改/);
  await assert.rejects(saveOriginal(target, new Uint8Array(4)), /无效/);
  assert.deepEqual(await readFile(path), Buffer.from(rotated));
  await saveOriginal(target, original);
  assert.deepEqual(await readFile(path), Buffer.from(original));
  await writeFile(path, 'external');
  await assert.rejects(saveOriginal(target, rotated), /修改/);
  assert.equal(await readFile(path, 'utf8'), 'external');
  assert.deepEqual(await readdir(dir), ['测试.pdf']);
});
