import { cp, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const modules = resolve('node_modules');
const target = resolve('public/vendor');
const ocr = join(target, 'ocr');
await mkdir(ocr, { recursive: true });

const pdfjs = join(modules, 'pdfjs-dist');
for (const name of ['cmaps', 'iccs', 'standard_fonts', 'wasm']) {
  await cp(join(pdfjs, name), join(target, name), { recursive: true });
}
await cp(join(pdfjs, 'LICENSE'), join(target, 'PDF.js-LICENSE'));
await cp(join(modules, 'pdf-lib', 'LICENSE.md'), join(target, 'pdf-lib-LICENSE.md'));
await cp(join(modules, 'tesseract.js', 'LICENSE.md'), join(ocr, 'Tesseract.js-LICENSE.md'));
for (const name of ['worker.min.js', 'worker.min.js.LICENSE.txt']) {
  await cp(join(modules, 'tesseract.js', 'dist', name), join(ocr, name));
}
const core = join(modules, 'tesseract.js-core');
for (const name of ['tesseract-core-lstm.wasm.js', 'tesseract-core-simd-lstm.wasm.js']) {
  await cp(join(core, name), join(ocr, name));
}
await cp(join(core, 'LICENSE'), join(ocr, 'Tesseract-core-LICENSE'));
await cp('src/assets/NOTICE.md', join(ocr, 'GLYPHLESS-FONT-NOTICE.md'));
const models = ['eng', 'chi_sim'];
for (const lang of models) {
  const filename = lang + '.traineddata.gz';
  await cp(join(modules, '@tesseract.js-data', lang, '4.0.0_best_int', filename), join(ocr, filename));
}
await writeFile(join(ocr, 'MODEL-SOURCE.txt'),
  'Integer LSTM language data distributed by https://github.com/naptha/tessdata (Apache-2.0).\n');
