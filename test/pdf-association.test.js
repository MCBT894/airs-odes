import test from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import association from '../desktop/pdf-association.cjs';

test('desktop launch accepts local PDF paths and file URLs once per launch', () => {
  const cwd = resolve('launch-folder');
  const relative = '报告 draft.PDF';
  const file = join(cwd, relative);
  const second = join(cwd, 'Second.pdf');
  assert.deepEqual(association.pdfPaths([
    '--profile=example.pdf', 'https://example.test/a.pdf', 'readme.txt',
    relative, pathToFileURL(file).href, pathToFileURL(second).href,
  ], cwd), [file, second]);
});

test('AppImage desktop entry treats executable paths as literals and receives one PDF', () => {
  const file = resolve('Reports $ "100%"', 'Airs & Odes.AppImage');
  const entry = association.appImageDesktopEntry(file);
  const command = entry.split('\n').find((line) => line.startsWith('Exec='));
  assert.ok(command.endsWith('" %f'));
  assert.ok(command.includes('100%%'));
  assert.ok(command.includes('\\\\$'));
  assert.ok(command.includes('\\\\"'));
  assert.match(entry, /\nMimeType=application\/pdf;\n/u);
});
