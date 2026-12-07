import { AnnotationMode, getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { normalizeRotation } from './pdf-edit.js';

GlobalWorkerOptions.workerSrc = workerUrl;
const assets = new URL('./vendor/', document.baseURI);

export function loadPdf(data) {
  const options = Object.fromEntries([
    ['cMapUrl', 'cmaps'],
    ['iccUrl', 'iccs'],
    ['standardFontDataUrl', 'standard_fonts'],
    ['wasmUrl', 'wasm'],
  ].map(([key, folder]) => [key, new URL(folder + '/', assets).href]));
  return getDocument({ data: data.slice(), cMapPacked: true, isEvalSupported: false, ...options });
}

export function paint(page, canvas, scale, rotation, options = {}) {
  const viewport = page.getViewport({ scale, rotation: normalizeRotation(page.rotate + rotation) });
  const pixelRatio = Math.min(options.pixelRatio ?? 1, Math.sqrt(12_000_000 / (viewport.width * viewport.height)));
  canvas.width = Math.max(1, Math.round(viewport.width * pixelRatio));
  canvas.height = Math.max(1, Math.round(viewport.height * pixelRatio));
  canvas.style.width = viewport.width + 'px';
  canvas.style.height = viewport.height + 'px';
  const task = page.render({
    canvas, viewport, transform: [pixelRatio, 0, 0, pixelRatio, 0, 0],
    annotationMode: options.annotations ? AnnotationMode.ENABLE : AnnotationMode.DISABLE,
  });
  return { viewport, task };
}

export async function recognize(page, rotation, language, logger) {
  const { createWorker } = await import('tesseract.js');
  const base = new URL('ocr/', assets).href;
  const canvas = document.createElement('canvas');
  await paint(page, canvas, 2.7, rotation).task.promise;
  const worker = await createWorker(language.split('+'), 1, {
    workerPath: base + 'worker.min.js',
    corePath: base,
    langPath: base.slice(0, -1),
    workerBlobURL: false,
    cacheMethod: 'none',
    logger,
  });
  try {
    const result = await worker.recognize(canvas);
    return result.data.text.trim();
  } finally {
    await worker.terminate();
  }
}
