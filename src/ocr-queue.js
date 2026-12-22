import { paint } from './pdf-view.js';
import { ocrResult } from './ocr-model.js';

const assets = new URL('./vendor/ocr/', document.baseURI);

export function hasNativeText(content) {
  return content.items.map(({ str }) => str ?? '').join('').replace(/\s/gu, '').length > 18;
}

export function waitForTask(task, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    task.then(
      (value) => { signal.removeEventListener('abort', abort); resolve(value); },
      (error) => { signal.removeEventListener('abort', abort); reject(error); },
    );
  });
}

export async function createOcrWorker(language, logger) {
  const { createWorker } = await import('tesseract.js');
  const startup = Promise.withResolvers();
  createWorker(language.split('+'), 1, {
    workerPath: new URL('worker.min.js', assets).href,
    corePath: assets.href,
    langPath: assets.href.slice(0, -1),
    workerBlobURL: false,
    cacheMethod: 'none',
    logger,
    errorHandler: startup.reject,
  }).then(startup.resolve, startup.reject);
  return startup.promise;
}

export async function runOcr(pdf, pages, {
  language, concurrency, signal, onProgress, onResult, shouldSkip, force = false,
  hasText = hasNativeText, scale = 2.8,
}) {
  const report = { done: 0, recognized: 0, blank: 0, skipped: 0, failed: [] };
  const inFlight = new Map();
  let next = 0;

  function progress() {
    onProgress({
      ...report, active: [...inFlight.keys()], fraction: (report.done +
        [...inFlight.values()].reduce((sum, value) => sum + value, 0)) / pages.length,
    });
  }

  async function lane() {
    let worker;
    let activePage;
    try {
      while (!signal.aborted && next < pages.length) {
        const { number, rotation, index } = pages[next++];
        activePage = index;
        inFlight.set(index, 0);
        progress();
        let page;
        let canvas;
        let render;
        try {
          if (shouldSkip(number)) {
            report.skipped++;
            continue;
          }
          page = await pdf.getPage(number);
          signal.throwIfAborted();
          const native = hasText(await page.getTextContent());
          if (!force && native) {
            report.skipped++;
            continue;
          }
          signal.throwIfAborted();
          if (!worker) {
            worker = await createOcrWorker(language, ({ progress: ratio, status }) => {
              if (inFlight.has(activePage) && status === 'recognizing text') {
                inFlight.set(activePage, Math.max(0, Math.min(1, ratio)));
                progress();
              }
            });
          }
          signal.throwIfAborted();
          canvas = document.createElement('canvas');
          render = paint(page, canvas, scale, rotation, { pixelLimit: 5_000_000 });
          await waitForTask(render.task.promise, signal);
          const { data } = await waitForTask(worker.recognize(canvas, {}, { blocks: true, text: true }), signal);
          const { viewport } = render;
          const sx = viewport.width / canvas.width;
          const sy = viewport.height / canvas.height;
          const result = ocrResult(data.blocks, (x, y) => viewport.convertToPdfPoint(x * sx, y * sy));
          onResult(number, { ...result, language, native });
          if (result.text) report.recognized++;
          else report.blank++;
        } catch (error) {
          if (!signal.aborted) {
            report.failed.push(index);
            console.error('OCR failed on page', index, error);
            if (!worker && canvas === undefined && page) throw error;
          }
        } finally {
          if (signal.aborted) render?.task.cancel();
          if (canvas) canvas.width = canvas.height = 0;
          page?.cleanup();
          inFlight.delete(index);
          if (!signal.aborted) report.done++;
          progress();
        }
      }
    } finally {
      if (worker) await worker.terminate();
    }
  }

  const lanes = await Promise.allSettled(Array.from({ length: Math.min(concurrency, pages.length) }, lane));
  const failed = lanes.find(({ status }) => status === 'rejected');
  if (failed && !signal.aborted && report.done < pages.length) throw failed.reason;
  return report;
}
