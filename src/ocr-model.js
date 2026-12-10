const han = /\p{Script=Han}/u;

export function joinWords(words) {
  return words.reduce((text, word) => text + separator(text, word) + word, '');
}

function separator(left, right) {
  return left && right && !han.test(left.at(-1)) && !han.test(right[0]) &&
    !/^[,.;:!?，。；：！？、）】》]/u.test(right) ? ' ' : '';
}

export function ocrResult(blocks, toPdfPoint, { alignLines = false } = {}) {
  function box({ x0, y0, x1, y1 }) {
    return [...toPdfPoint(x0, y1), ...toPdfPoint(x1, y1), ...toPdfPoint(x0, y0)];
  }
  const lines = [];
  for (const block of blocks ?? []) {
    for (const paragraph of block.paragraphs) {
      let paragraphStart = true;
      for (const line of paragraph.lines) {
        const words = line.words.filter(({ text, bbox }) => text.trim() && bbox.x1 > bbox.x0 && bbox.y1 > bbox.y0)
          .map(({ text, bbox }) => ({
            text: text.trim(),
            box: box(alignLines ? { ...bbox, y0: line.bbox.y0, y1: line.bbox.y1 } : bbox),
          }));
        if (words.length === 0) continue;
        const text = joinWords(words.map((word) => word.text));
        lines.push({ text, words, box: box(line.bbox), paragraphStart });
        paragraphStart = false;
      }
    }
  }
  const text = lines.map((line, index) => (index && line.paragraphStart ? '\n' : '') + line.text).join('\n');
  return { text, lines };
}

export function positionedLines(result) {
  const corrected = result.text.split(/\r?\n/).map((text) => text.trim()).filter(Boolean);
  return result.lines.slice(0, corrected.length).map((line, index) => {
    const text = index === result.lines.length - 1 ? corrected.slice(index).join(' ') : corrected[index];
    if (line.text !== text) return [{ text, box: line.box }];
    return line.words.map((word, i) => ({
      ...word,
      text: word.text + separator(word.text, line.words[i + 1]?.text),
    }));
  });
}
