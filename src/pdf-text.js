import { joinWords } from './ocr-model.js';

export function nativeLines(items) {
  const lines = [];
  let text = '';
  let size = 0;
  let previous;
  let top;
  function flush() {
    if (text.trim()) lines.push({ text: text.trim(), size, top });
    text = '';
    size = 0;
    previous = undefined;
  }
  for (const item of items) {
    if (typeof item.str !== 'string') continue;
    const [, , , , x, y] = item.transform;
    const fontHeight = item.height || Math.hypot(item.transform[2], item.transform[3]);
    if (previous && Math.abs(y - previous.y) > Math.max(fontHeight, size) * 0.6) flush();
    if (item.str.trim()) {
      if (!text) top = y;
      const gap = previous ? x - previous.right : 0;
      text = gap > Math.max(fontHeight * 0.13, 1) && !text.endsWith(' ') && !item.str.startsWith(' ')
        ? joinWords([text, item.str]) : text + item.str;
      size = Math.max(size, fontHeight);
      previous = { y, right: x + item.width };
    } else if (item.str) {
      text += ' ';
    }
    if (item.hasEOL) flush();
  }
  flush();
  return lines;
}
