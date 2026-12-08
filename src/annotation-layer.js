import { colorCss } from './annotation-colors.js';

export const annotationLabels = {
  highlight: '区域高亮',
  text: '文字高亮',
  note: '便签',
  line: '线条',
  circle: '圆框',
  square: '方框',
};

const pdfKinds = { Highlight: 'highlight', Text: 'note', Line: 'line', Circle: 'circle', Square: 'square' };
const isRef = (id) => /^\d+R\d*$/.test(id);
const isDirectHighlight = ({ subtype, id }) => subtype === 'Highlight' && !isRef(id);
const svg = (name) => document.createElementNS('http://www.w3.org/2000/svg', name);

function attributes(element, values) {
  for (const [name, value] of Object.entries(values)) element.setAttribute(name, value);
}

export async function readAnnotations(page) {
  const annotations = await page.getAnnotations({ intent: 'display' });
  const directHighlights = new Map();
  if (annotations.some(isDirectHighlight)) {
    // Include hidden entries so the ordinal also matches the original PDF annotation array.
    const all = await page.getAnnotations({ intent: 'any' });
    all.filter(isDirectHighlight).forEach(({ id }, index) => directHighlights.set(id, index));
  }
  return annotations.flatMap(({ id, subtype, rect, contentsObj, quadPoints, hasAppearance, lineCoordinates, color }) => {
    const kind = pdfKinds[subtype];
    if (!kind || !rect?.every(Number.isFinite)) return [];
    const text = contentsObj?.str ?? '';
    const quads = [];
    for (let i = 0; i + 8 <= (quadPoints?.length ?? 0); i += 8) {
      quads.push(Array.from(quadPoints.slice(i, i + 8)));
    }
    // PDF.js normalizes these coordinates, which preserves the direction only for axis-aligned lines.
    const line = lineCoordinates && (lineCoordinates[0] === lineCoordinates[2] || lineCoordinates[1] === lineCoordinates[3])
      ? lineCoordinates : undefined;
    return [{
      id: 'pdf-' + page.pageNumber + '-' + id, pageNumber: page.pageNumber, imported: true,
      pdfId: id, ref: isRef(id) ? id : undefined, directHighlight: directHighlights.get(id),
      color: color ? Array.from(color, (value) => value / 255) : undefined,
      kind: kind === 'highlight' && text ? 'text' : kind, rect, text, quads, line,
      drawnByPdf: kind !== 'note' || hasAppearance,
    }];
  });
}

export function annotationLabel(item) {
  return annotationLabels[item.kind];
}

export function drawMark(group, kind, from, to) {
  const [x1, y1] = from;
  const [x2, y2] = to;
  const x = Math.min(x1, x2);
  const y = Math.min(y1, y2);
  const width = Math.abs(x2 - x1);
  const height = Math.abs(y2 - y1);
  const name = { line: 'line', circle: 'ellipse' }[kind] ?? 'rect';
  const shape = group.firstElementChild ?? group.appendChild(svg(name));
  if (name === 'line') attributes(shape, { x1, y1, x2, y2 });
  else if (name === 'ellipse') attributes(shape, { cx: x + width / 2, cy: y + height / 2, rx: width / 2, ry: height / 2 });
  else attributes(shape, { x, y, width, height, rx: kind === 'note' ? 3 : 0 });
  if (kind === 'note' && !group.classList.contains('imported')) {
    const icon = group.appendChild(svg('text'));
    attributes(icon, { x: x + width / 2, y: y + height / 2, 'font-size': Math.min(16, height * 0.8) });
    icon.textContent = '✎';
  }
}

export function drawingGroup(kind, color) {
  const group = svg('g');
  group.setAttribute('class', 'mark ' + kind);
  if (color) group.style.setProperty('--highlight-color', colorCss(color));
  return group;
}

export function createAnnotationLayer(marks, items, viewport, selectedId) {
  const layer = svg('svg');
  layer.setAttribute('class', 'annotation-layer');
  for (const item of items) {
    const group = drawingGroup(item.kind, item.color);
    if (item.drawnByPdf) group.classList.add('imported');
    attributes(group, {
      'data-annotation-id': item.id, tabindex: 0, role: 'button',
      'aria-pressed': String(item.id === selectedId),
      'aria-label': [annotationLabel(item), item.text].filter(Boolean).join('，'),
    });
    const title = group.appendChild(svg('title'));
    title.textContent = item.text || annotationLabel(item);
    const drawing = group.appendChild(svg('g'));
    if (item.line) {
      const { line } = item;
      drawMark(drawing, 'line', viewport.convertToViewportPoint(line[0], line[1]),
        viewport.convertToViewportPoint(line[2], line[3]));
      const hit = drawing.firstElementChild.cloneNode();
      hit.classList.add('line-hit');
      drawing.prepend(hit);
    } else {
      const boxes = item.quads?.length ? item.quads : [item.rect];
      for (const box of boxes) {
        const points = [];
        for (let i = 0; i < box.length; i += 2) points.push(viewport.convertToViewportPoint(box[i], box[i + 1]));
        const xs = points.map(([x]) => x);
        const ys = points.map(([, y]) => y);
        const part = drawing.appendChild(svg('g'));
        if (item.drawnByPdf) part.classList.add('imported');
        drawMark(part, item.kind === 'line' ? 'square' : item.kind, [Math.min(...xs), Math.min(...ys)],
          [Math.max(...xs), Math.max(...ys)]);
      }
    }
    layer.append(group);
  }
  marks.replaceChildren(layer);
}
