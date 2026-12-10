import { joinWords } from './ocr-model.js';
import { nativeLines } from './pdf-text.js';

function escapeMarkdown(text) {
  return text.replace(/[\\`*_{}\[\]<>#!|&~]/g, '\\$&');
}

function formatLines(lines) {
  const sizes = lines.map(({ size }) => size).filter(Boolean).sort((a, b) => a - b);
  const median = sizes[Math.floor(sizes.length / 2)];
  const sections = [];
  let paragraph = [];
  function flush() {
    if (paragraph.length) sections.push(joinWords(paragraph.map(escapeMarkdown)));
    paragraph = [];
  }
  let previous;
  let inList = false;
  for (const line of lines) {
    const bullet = line.text.match(/^([•●▪◦·*+-]|\d{1,3}[.)])\s+(.+)$/u);
    const heading = median && line.size >= median * 1.28 && line.text.length <= 90;
    if (heading || !line.text || bullet || inList ||
        (previous && median && Math.abs(previous.top - line.top) >= median * 1.7)) flush();
    if (heading) sections.push('### ' + escapeMarkdown(line.text));
    else if (bullet) {
      const entry = (/^\d/.test(bullet[1]) ? parseInt(bullet[1], 10) + '. ' : '- ') + escapeMarkdown(bullet[2]);
      if (inList) sections[sections.length - 1] += '\n' + entry;
      else sections.push(entry);
    } else if (line.text) paragraph.push(line.text);
    inList = Boolean(bullet);
    previous = line;
  }
  flush();
  return sections.join('\n\n');
}

export async function createMarkdown(source, onPage = () => {}) {
  const name = source.name.replace(/\.pdf$/i, '').replace(/\s+/gu, ' ');
  const document = ['# ' + escapeMarkdown(name)];
  for (const [index, { number }] of source.layout.entries()) {
    const result = source.ocr.get(number);
    const page = await source.pdf.getPage(number);
    const lines = result?.text ? result.text.split(/\r?\n/).map((text) => ({ text: text.trim() }))
      : nativeLines((await page.getTextContent()).items);
    document.push('## 第 ' + (index + 1) + ' 页', formatLines(lines));
    onPage(index + 1);
  }
  return document.filter(Boolean).join('\n\n') + '\n';
}
