import { dashPattern, defaultStroke, shapeKinds, shapeSubtypes, waveAmplitude, wavyPoints } from './shape-style.js';

const strokeKey = 'AirsOdesStroke';

export function shapeAppearance(context, { kind, rect, line, stroke = defaultStroke }, lib) {
  const { closePath, drawEllipse, lineTo, moveTo, rectangle, rgb, setDashPattern, setLineCap,
    setLineJoin, setLineWidth, setStrokingColor, stroke: paintStroke } = lib;
  const [left, bottom, right, top] = rect;
  const { color, width, type } = stroke;
  const dashed = type === 'dashed';
  const wavy = type === 'wavy';
  const dash = dashed ? dashPattern(width) : [];
  const padding = wavy ? waveAmplitude(width) + width : width;
  const bounds = [left - padding, bottom - padding, right + padding, top + padding];
  const borderColor = rgb(...color);
  let operators;
  if (kind === 'circle' && !wavy) {
    operators = drawEllipse({
      x: (left + right) / 2, y: (bottom + top) / 2,
      xScale: (right - left) / 2, yScale: (top - bottom) / 2,
      borderColor, borderWidth: width, borderDashArray: dash, borderLineCap: 1,
    });
  } else {
    let path;
    if (wavy) {
      const [x1, y1, x2, y2] = line ?? rect;
      const [first, ...rest] = wavyPoints(kind, [x1, y1], [x2, y2], width);
      path = [moveTo(...first), ...rest.map((point) => lineTo(...point))];
      if (kind !== 'line') path.push(closePath());
    } else {
      path = kind === 'line' ? [moveTo(line[0], line[1]), lineTo(line[2], line[3])]
        : [rectangle(left, bottom, right - left, top - bottom)];
    }
    operators = [setStrokingColor(borderColor), setLineWidth(width), setDashPattern(dash, 0),
      setLineCap(1), setLineJoin(1), ...path, paintStroke()];
  }
  const appearance = context.register(context.formXObject(operators, { BBox: bounds }));
  return {
    Subtype: shapeSubtypes[kind], Rect: bounds, C: color, AP: { N: appearance },
    BS: { W: width, S: dashed ? 'D' : 'S', ...(dashed ? { D: dash } : {}) },
    [strokeKey]: wavy ? 'Wavy' : undefined,
    ...(kind === 'line' ? { L: line } : { RD: Array(4).fill(padding) }),
  };
}

export async function readPdfShapes(bytes) {
  const { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRef } = await import('pdf-lib');
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const numbers = (value) => value instanceof PDFArray
    ? value.asArray().map((entry) => value.context.lookup(entry)).map((entry) => entry instanceof PDFNumber ? entry.asNumber() : NaN)
    : [];
  const result = new Map();
  for (const [index, page] of pdf.getPages().entries()) {
    const annotations = page.node.lookup(PDFName.of('Annots'));
    if (!(annotations instanceof PDFArray)) continue;
    const shapes = new Map();
    const direct = new Map();
    for (const entry of annotations.asArray()) {
      const annotation = pdf.context.lookup(entry);
      if (!(annotation instanceof PDFDict)) continue;
      const subtype = annotation.lookup(PDFName.of('Subtype'));
      const kind = subtype instanceof PDFName && shapeKinds[subtype.decodeText()];
      if (!kind) continue;
      let key;
      if (entry instanceof PDFRef) {
        key = entry.objectNumber + 'R' + (entry.generationNumber || '');
      } else {
        const ordinal = direct.get(kind) ?? 0;
        direct.set(kind, ordinal + 1);
        key = kind + ':' + ordinal;
      }
      const bounds = numbers(annotation.lookup(PDFName.of('Rect')));
      const line = kind === 'line' ? numbers(annotation.lookup(PDFName.of('L'))) : undefined;
      if (bounds.length !== 4 || !bounds.every(Number.isFinite) ||
        line && (line.length !== 4 || !line.every(Number.isFinite))) continue;
      const border = annotation.lookup(PDFName.of('BS'));
      const legacyBorder = annotation.lookup(PDFName.of('Border'));
      const borderWidth = border instanceof PDFDict ? border.lookup(PDFName.of('W')) : null;
      const rawWidth = borderWidth instanceof PDFNumber ? borderWidth.asNumber() : numbers(legacyBorder)[2];
      const width = Number.isFinite(rawWidth) && rawWidth > 0 ? rawWidth : defaultStroke.width;
      const dashed = border instanceof PDFDict && border.get(PDFName.of('S')) === PDFName.of('D') ||
        legacyBorder instanceof PDFArray && legacyBorder.lookup(3) instanceof PDFArray;
      const type = annotation.get(PDFName.of(strokeKey)) === PDFName.of('Wavy') ? 'wavy' : dashed ? 'dashed' : 'solid';
      const color = numbers(annotation.lookup(PDFName.of('C')));
      const differences = numbers(annotation.lookup(PDFName.of('RD')));
      const [left, top, right, bottom] = differences.length === 4 && differences.every(Number.isFinite)
        ? differences : Array(4).fill(width / 2);
      const [x1, y1, x2, y2] = line ?? bounds;
      const rect = [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];
      const inner = [rect[0] + left, rect[1] + bottom, rect[2] - right, rect[3] - top];
      shapes.set(key, {
        rect: kind !== 'line' && inner[2] > inner[0] && inner[3] > inner[1] ? inner : rect, line,
        stroke: { width, type, color: color.length === 3 && color.every((n) => n >= 0 && n <= 1) ? color : defaultStroke.color },
      });
    }
    if (shapes.size) result.set(index + 1, shapes);
  }
  return result;
}
