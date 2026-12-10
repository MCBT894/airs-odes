import { nativeLines } from './pdf-text.js';

const indexes = new WeakMap();
const chunkSize = 1000;
const stopWords = new Set('a an the of are is for this that how what does which who tell me and in to it'.split(' '));

export function estimateTokens(text) {
  const latin = text.match(/[\x00-\x7f]/gu)?.length ?? 0;
  return Math.ceil(latin / 3 + (text.length - latin) * 1.25);
}

export function clipTokens(text, budget) {
  if (estimateTokens(text) <= budget) return text;
  if (budget <= 1) return '';
  let low = 0;
  let high = text.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (estimateTokens(text.slice(0, middle)) <= budget - 1) low = middle;
    else high = middle - 1;
  }
  return text.slice(0, low).replace(/[\uD800-\uDBFF]$/u, '').trimEnd() + '…';
}

function terms(text) {
  const words = text.normalize('NFKC').toLowerCase().match(/\p{Script=Han}+|[\p{L}\p{N}]+/gu) ?? [];
  return words.flatMap((word) => {
    if (!/\p{Script=Han}/u.test(word)) return stopWords.has(word) ? [] : [word];
    const characters = [...word];
    return characters.length === 1 ? characters : characters.slice(1).map((next, index) => characters[index] + next);
  });
}

function chunksFor(text) {
  const clean = text.replace(/[^\S\n]+/gu, ' ').replace(/\n{3,}/gu, '\n\n').trim();
  const chunks = [];
  let start = 0;
  while (start < clean.length) {
    let end = Math.min(start + chunkSize, clean.length);
    if (end < clean.length) {
      const breakAt = Math.max(...['\n', '。', '！', '？', '. '].map((separator) => clean.lastIndexOf(separator, end)));
      if (breakAt > start + chunkSize * 0.65) end = breakAt + 1;
      if (/[\uD800-\uDBFF]/u.test(clean[end - 1])) end--;
    }
    const excerpt = clean.slice(start, end).trim();
    chunks.push({ text: excerpt, words: new Set(terms(excerpt)), offset: start });
    start = end;
  }
  return chunks;
}

async function nativePage(source, number, index) {
  if (!index.has(number)) {
    const extracted = source.pdf.getPage(number).then(async (page) =>
      nativeLines((await page.getTextContent()).items).map(({ text }) => text).join('\n'));
    index.set(number, extracted);
    extracted.catch(() => index.delete(number));
  }
  return index.get(number);
}

async function indexedPage(source, number) {
  if (!indexes.has(source)) indexes.set(source, { native: new Map(), chunks: new Map() });
  const { native, chunks } = indexes.get(source);
  const ocr = source.ocr.get(number)?.text.trim();
  const cached = chunks.get(number);
  if (cached && cached.ocr === ocr) return cached.chunks;
  const text = ocr || await nativePage(source, number, native);
  const pageChunks = chunksFor(text);
  chunks.set(number, { ocr, chunks: pageChunks });
  return pageChunks;
}

function rank(chunks, question, previous, current) {
  const primary = new Set(terms(question));
  const secondary = new Set(terms(previous));
  const frequencies = new Map([...primary, ...secondary].map((term) => [term, 0]));
  for (const { words } of chunks) {
    for (const term of words) {
      if (frequencies.has(term)) frequencies.set(term, frequencies.get(term) + 1);
    }
  }
  const overview = /全文|整[篇本份]|概[述括览要]|总结|摘要|summari[sz]|overview|whole (paper|document)|main (findings|argument)/iu.test(question);
  return chunks.map((chunk, index) => {
    let score = 0;
    for (const term of chunk.words) {
      const frequency = frequencies.get(term);
      if (frequency) score += Math.log(1 + chunks.length / frequency) * (primary.has(term) ? 1 : 0.28);
    }
    const section = /(?:^|\n)\s*(?:摘\s*要|结\s*论|abstract\b|(?:\d+\.?\s+)?conclusions?\b)/iu.test(chunk.text);
    const position = index / Math.max(chunks.length - 1, 1);
    const orientation = (1 - position) ** 5 + position ** 7 * 0.55;
    score += overview ? (section ? 5 : 0) + orientation * 2 : (chunk.number === current ? 0.75 : 0) + orientation * 0.25;
    return { chunk, score };
  });
}

function selectExcerpts(chunks, question, previous, current, budget, ordered) {
  const remaining = ordered ? chunks.map((chunk) => ({ chunk, score: 0 })) : rank(chunks, question, previous, current);
  const selected = [];
  const pageHits = new Map();
  while (remaining.length && budget >= 60) {
    let best = 0;
    if (!ordered) {
      const priority = ({ chunk, score }) => score / (1 + (pageHits.get(chunk.number) ?? 0) * 0.65);
      for (let index = 1; index < remaining.length; index++) {
        if (priority(remaining[index]) > priority(remaining[best])) best = index;
      }
    }
    const [{ chunk }] = remaining.splice(best, 1);
    const label = `[第 ${chunk.page} 页]\n`;
    const excerpt = clipTokens(chunk.text, budget - estimateTokens(label) - 5);
    if (excerpt) {
      selected.push({ ...chunk, excerpt });
      budget -= estimateTokens(label + excerpt) + 5;
    }
    pageHits.set(chunk.number, (pageHits.get(chunk.number) ?? 0) + 1);
  }
  selected.sort((a, b) => a.page - b.page || a.offset - b.offset);
  return {
    text: selected.map(({ page, excerpt }) => `[第 ${page} 页]\n${excerpt}`).join('\n\n'),
    pages: [...new Map(selected.map(({ page, number }) => [page, { page, number }])).values()],
  };
}

export async function collectPdfContext(source, {
  scope, current, question, previous, selection, range, budget, signal, progress = () => {},
}) {
  if (scope === 'none') return { text: '', pages: [], unavailable: 0 };
  if (!source) throw new Error('请先打开 PDF，或选择「无 PDF」。');
  const layout = source.layout.map(({ number }, index) => ({ number, page: index + 1 }));
  if (scope === 'selection') {
    const available = new Map(layout.map(({ number, page }) => [number, page]));
    const chunks = (selection ?? []).filter(({ number }) => available.has(number))
      .flatMap(({ number, text }) => chunksFor(text).map((chunk) => ({ ...chunk, number, page: available.get(number) })));
    if (!chunks.length) throw new Error('请先在 PDF 中选中文字，再通过右键菜单添加到对话。');
    return { ...selectExcerpts(chunks, question, previous, current, budget, false), unavailable: 0 };
  }
  const targets = layout.filter(({ number, page }) =>
    scope === 'page' ? number === current : scope === 'range' ? page >= range.from && page <= range.to : true);
  const excerpts = [];
  let unavailable = 0;
  // Read in small batches to avoid queueing an entire document in the PDF worker.
  for (let start = 0; start < targets.length; start += 6) {
    signal.throwIfAborted();
    const batch = targets.slice(start, start + 6);
    const results = await Promise.allSettled(batch.map(({ number }) => indexedPage(source, number)));
    signal.throwIfAborted();
    for (const [index, result] of results.entries()) {
      if (result.status === 'fulfilled' && result.value.length) {
        for (const chunk of result.value) excerpts.push({ ...chunk, ...batch[index] });
      } else {
        unavailable++;
      }
    }
    progress(Math.min(start + batch.length, targets.length), targets.length);
  }
  if (!excerpts.length) throw new Error('所选范围没有可读取的文字。扫描件可先在「文字识别」中运行 OCR。');
  const result = selectExcerpts(excerpts, question, previous, current, budget, scope === 'page');
  return { ...result, unavailable };
}
