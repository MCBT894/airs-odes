import { AnnotationMode, getDocument, GlobalWorkerOptions, TextLayer } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { normalizeRotation } from './pdf-edit.js';
import { positionedLines } from './ocr-model.js';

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
  const pixelRatio = Math.min(options.pixelRatio ?? 1, Math.sqrt((options.pixelLimit ?? 12_000_000) / (viewport.width * viewport.height)));
  canvas.width = Math.max(1, Math.round(viewport.width * pixelRatio));
  canvas.height = Math.max(1, Math.round(viewport.height * pixelRatio));
  canvas.style.width = viewport.width + 'px';
  canvas.style.height = viewport.height + 'px';
  const task = page.render({
    canvas, viewport, transform: [pixelRatio, 0, 0, pixelRatio, 0, 0],
    annotationMode: options.annotations ? AnnotationMode.ENABLE_STORAGE : AnnotationMode.DISABLE,
  });
  return { viewport, task };
}

export function buildTextLayer(page, viewport, container, result) {
  container.style.setProperty('--total-scale-factor', viewport.scale * viewport.userUnit);
  let textContentSource = page.streamTextContent();
  if (result?.text && !result.native) {
    const items = positionedLines(result).flatMap((line) => line.map(({ text, box }, index) => {
      const [x, y, rightX, rightY, topX, topY] = box;
      const width = Math.hypot(rightX - x, rightY - y);
      const height = Math.hypot(topX - x, topY - y);
      return {
        str: text, dir: 'ltr', width, height, fontName: 'ocr', hasEOL: index === line.length - 1,
        transform: [rightX - x, rightY - y, topX - x, topY - y, x, y],
      };
    }));
    textContentSource = { items, styles: { ocr: { fontFamily: 'sans-serif', ascent: 1 } }, lang: null };
  }
  return new TextLayer({ textContentSource, viewport, container });
}
