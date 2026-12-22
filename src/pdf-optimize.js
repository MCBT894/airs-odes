import { resizePages } from './pdf-resize.js';
import { orient } from './page-size.js';
import { cleanScan, findMissedLines } from './scan-cleanup.js';
import { ocrResult } from './ocr-model.js';
import { appendOcrText } from './pdf-ocr.js';
import { createOcrWorker, runOcr, waitForTask } from './ocr-queue.js';
import { loadPdf, paint } from './pdf-view.js';
import { splitPages } from './pdf-split.js';

export async function splitSpreads(source, pages, { language, fontBytes, signal, onProgress }) {
  const lib = await import('pdf-lib');
  const output = await splitPages(source, pages, { signal, fontBytes }, lib);
  signal.throwIfAborted();
  const bytes = await output.save();
  signal.throwIfAborted();

  // Read the new page boxes so text detection and OCR use exactly the
  // same visible bounds and rotation as the exported single pages.
  const task = loadPdf(bytes);
  const ocr = new Map();
  try {
    const pdf = await waitForTask(task.promise, signal);
    const singles = output.getPages().map((_, i) => ({ number: i + 1, index: i + 1, rotation: 0 }));
    const report = await runOcr(pdf, singles, {
      language, signal, onProgress, concurrency: 2, scale: 300 / 72,
      shouldSkip: () => false,
      hasText: ({ items }) => items.some(({ str }) => str?.trim()),
      onResult(number, result) {
        if (result.text) ocr.set(number, result);
      },
    });
    signal.throwIfAborted();
    if (report.failed.length) throw new Error('切分后的第 ' + report.failed.join('、') + ' 页识别失败。');
  } finally {
    await task.destroy();
  }
  if (!ocr.size) return bytes;
  appendOcrText(output, output.getPages(), ocr, fontBytes, lib);
  return output.save();
}

export async function optimizePdf(pdf, pages, { language, fontBytes, signal, onProgress }) {
  const lib = await import('pdf-lib');
  const output = await lib.PDFDocument.create();
  const ocr = new Map();
  const resized = [];
  let index = 0;
  let recoveringLines = false;
  const pendingWorker = createOcrWorker(language, ({ status, progress }) => {
    if (status === 'recognizing text' && !signal.aborted && !recoveringLines) {
      onProgress(index, 0.2 + 0.7 * progress);
    }
  });
  let worker;
  try {
    worker = await waitForTask(pendingWorker, signal);
    for (index = 0; index < pages.length; index++) {
      signal.throwIfAborted();
      onProgress(index, 0);
      const { number, rotation } = pages[index];
      const canvas = document.createElement('canvas');
      let render;
      let page;
      try {
        page = await pdf.getPage(number);
        signal.throwIfAborted();
        render = paint(page, canvas, 300 / 72, rotation, { pixelLimit: 6_000_000 });
        await waitForTask(render.task.promise, signal);
        const context = canvas.getContext('2d');
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
        const gray = cleanScan(pixels);
        context.putImageData(pixels, 0, 0);
        onProgress(index, 0.2);
        const width = render.viewport.width / render.viewport.scale;
        const height = render.viewport.height / render.viewport.scale;
        const target = output.addPage([width, height]);
        if (pages[index].size) {
          resized.push({ number: index + 1, size: orient(pages[index].size, page.rotate + rotation) });
        }
        embedGrayScan(target, gray, canvas.width, canvas.height, lib);

        if (gray.some((value) => value < 220)) {
          const { data } = await waitForTask(worker.recognize(canvas, {}, { blocks: true }), signal);
          const toPdfPoint = (x, y) => [
            x * width / canvas.width, height - y * height / canvas.height,
          ];
          const result = ocrResult(data.blocks, toPdfPoint, { alignLines: true });
          if (result.lines.length <= 8) {
            recoveringLines = true;
            const lines = (data.blocks ?? []).flatMap(({ paragraphs }) => paragraphs.flatMap((paragraph) => paragraph.lines));
            for (const rectangle of findMissedLines(gray, canvas.width, canvas.height, lines)) {
              signal.throwIfAborted();
              const { left, top, width, height } = rectangle;
              const crop = document.createElement('canvas');
              crop.width = width;
              crop.height = height;
              try {
                crop.getContext('2d').drawImage(canvas, left, top, width, height, 0, 0, width, height);
                const { data: line } = await waitForTask(worker.recognize(crop, {
                  tessedit_pageseg_mode: '7',
                }, { blocks: true }), signal);
                if (line.confidence >= 60) {
                  const recovered = ocrResult(line.blocks, (x, y) => toPdfPoint(x + left, y + top), { alignLines: true });
                  result.lines.push(...recovered.lines);
                }
              } finally {
                crop.width = crop.height = 0;
              }
            }
            if (result.lines.length > lines.length) {
              result.lines.sort((a, b) => b.box[5] - a.box[5]);
              result.text = result.lines.map((line) => line.text).join('\n');
            }
            recoveringLines = false;
          }
          if (result.text) ocr.set(index + 1, result);
        }
        onProgress(index, 1);
      } catch (error) {
        if (signal.aborted) throw signal.reason;
        throw new Error('第 ' + pages[index].index + ' 页处理失败。' + (error.message ?? error), { cause: error });
      } finally {
        if (signal.aborted) render?.task.cancel();
        canvas.width = canvas.height = 0;
        page?.cleanup();
      }
    }
    signal.throwIfAborted();
    appendOcrText(output, output.getPages(), ocr, fontBytes, lib, { fitSpaces: true });
    resizePages(output, output.getPages(), resized, lib);
    const bytes = await output.save();
    signal.throwIfAborted();
    return bytes;
  } finally {
    if (worker) await worker.terminate();
    else void pendingWorker.then((started) => started.terminate()).catch(() => {});
  }
}

function embedGrayScan(page, gray, width, height, { drawObject, pushGraphicsState, popGraphicsState, scale }) {
  const { context } = page.node;
  const stream = context.flateStream(gray, {
    Type: 'XObject', Subtype: 'Image', Width: width, Height: height,
    ColorSpace: 'DeviceGray', BitsPerComponent: 8,
  });
  const image = page.node.newXObject('CleanScan', context.register(stream));
  page.pushOperators(pushGraphicsState(), scale(page.getWidth(), page.getHeight()), drawObject(image), popGraphicsState());
}
