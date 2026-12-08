export const shapeSubtypes = { line: 'Line', circle: 'Circle', square: 'Square' };
export const shapeKinds = Object.fromEntries(Object.entries(shapeSubtypes).map(([kind, subtype]) => [subtype, kind]));
export const isShape = (kind) => Object.hasOwn(shapeSubtypes, kind);
export const defaultStroke = { color: [0.357, 0.29, 0.627], width: 2, type: 'solid' };
export const dashPattern = (width) => [4 * width, 2 * width];
export const waveAmplitude = (width) => 1.3 * width;

function waveSamples(length, width, point) {
  const cycles = Math.min(120, Math.max(1, Math.round(length / Math.max(10, width * 7))));
  const count = cycles * 12;
  return Array.from({ length: count + 1 }, (_, index) => {
    const fraction = index / count;
    return point(fraction, Math.sin(fraction * cycles * 2 * Math.PI));
  });
}

function wavySegment([x, y], [endX, endY], width, amplitude) {
  const dx = endX - x;
  const dy = endY - y;
  const length = Math.hypot(dx, dy);
  if (!length) return [[x, y]];
  return waveSamples(length, width, (fraction, wave) => [
    x + dx * fraction - dy / length * amplitude * wave,
    y + dy * fraction + dx / length * amplitude * wave,
  ]);
}

export function wavyPoints(kind, [x1, y1], [x2, y2], width) {
  const wave = waveAmplitude(width);
  if (kind === 'line') return wavySegment([x1, y1], [x2, y2], width, wave);

  const left = Math.min(x1, x2);
  const right = Math.max(x1, x2);
  const bottom = Math.min(y1, y2);
  const top = Math.max(y1, y2);
  const rx = (right - left) / 2;
  const ry = (top - bottom) / 2;
  const amplitude = Math.min(wave, rx / 2, ry / 2);
  if (kind === 'square') {
    const corners = [[left, bottom], [right, bottom], [right, top], [left, top], [left, bottom]];
    return corners.slice(0, -1).flatMap((point, index) =>
      wavySegment(point, corners[index + 1], width, amplitude).slice(index ? 1 : 0));
  }
  if (!rx || !ry) return [[left, bottom], [right, top]];
  const perimeter = Math.PI * (3 * (rx + ry) - Math.sqrt((3 * rx + ry) * (rx + 3 * ry)));
  return waveSamples(perimeter, width, (fraction, offset) => {
    const angle = 2 * Math.PI * fraction;
    const x = Math.cos(angle);
    const y = Math.sin(angle);
    const normal = Math.hypot(ry * x, rx * y);
    return [
      left + rx + rx * x + ry * x / normal * amplitude * offset,
      bottom + ry + ry * y + rx * y / normal * amplitude * offset,
    ];
  });
}
