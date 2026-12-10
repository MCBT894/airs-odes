import { positionedLines } from './ocr-model.js';

const number = (value) => Number(value.toFixed(5));
const hex = (value) => value.toString(16).padStart(4, '0').toUpperCase();
const unicode = (character) => Array.from({ length: character.length }, (_, i) => hex(character.charCodeAt(i))).join('');

export function appendOcrText(pdf, pages, ocr, fontBytes, { PDFString }, { fitSpaces = false } = {}) {
  const { context } = pdf;
  const targets = [...ocr].map(([page, result]) => [pages[page - 1], positionedLines(result)])
    .filter(([page, lines]) => page && lines.length);
  if (!targets.length) return;
  if (!fontBytes?.length) throw new Error('缺少 OCR 文字层字体');
  const codes = new Map();
  for (const [, lines] of targets) {
    for (const words of lines) {
      for (const { text } of words) {
        for (const character of text) {
          if (!codes.has(character)) codes.set(character, codes.size + 1);
        }
      }
    }
  }
  if (codes.size > 65535) throw new Error('OCR 文字层超出单个 PDF 字体的字符容量');

  const fontName = 'GlyphLessFont';
  const font = context.register(context.flateStream(fontBytes, { Length1: fontBytes.length }));
  const descriptor = context.register(context.obj({
    Type: 'FontDescriptor', FontName: fontName, Flags: 5, FontBBox: [0, 0, 1000, 1000],
    ItalicAngle: 0, Ascent: 1000, Descent: 0, CapHeight: 1000, StemV: 80, FontFile2: font,
  }));
  const glyphs = new Uint8Array((codes.size + 1) * 2);
  for (let cid = 1; cid <= codes.size; cid++) glyphs[2 * cid + 1] = 1;
  const descendant = context.register(context.obj({
    Type: 'Font', Subtype: 'CIDFontType2', BaseFont: fontName, FontDescriptor: descriptor, DW: 1000,
    CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Identity'), Supplement: 0 },
    CIDToGIDMap: context.register(context.flateStream(glyphs)),
  }));
  const entries = [...codes].map(([character, code]) => '<' + hex(code) + '> <' + unicode(character) + '>');
  const map = [
    '/CIDInit /ProcSet findresource begin', '12 dict begin', 'begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
    '/CMapName /AirsOcrUnicode def', '/CMapType 2 def',
    '1 begincodespacerange', '<0000> <FFFF>', 'endcodespacerange',
  ];
  for (let offset = 0; offset < entries.length; offset += 100) {
    const batch = entries.slice(offset, offset + 100);
    map.push(batch.length + ' beginbfchar', ...batch, 'endbfchar');
  }
  map.push('endcmap', 'CMapName currentdict /CMap defineresource pop', 'end', 'end');
  const type0 = context.register(context.obj({
    Type: 'Font', Subtype: 'Type0', BaseFont: fontName, Encoding: 'Identity-H',
    DescendantFonts: [descendant], ToUnicode: context.register(context.flateStream(map.join('\n'))),
  }));

  for (const [page, lines] of targets) {
    const resource = page.node.newFontDictionary('AirsOCR', type0);
    const operators = ['q', 'BT', '3 Tr', resource.toString() + ' 1 Tf'];
    for (const words of lines) {
      for (const [index, { text, box }] of words.entries()) {
        const [x, y, rightX, rightY, topX, topY] = box;
        const characters = [...text];
        const count = characters.length;
        const next = words[index + 1];
        const space = fitSpaces && next && text.endsWith(' ') ? Math.max(0, next.box[0] - rightX) : 0;
        const matrix = [(rightX - x) / (count - Number(space > 0)), (rightY - y) / count, topX - x, topY - y, x, y];
        operators.push(matrix.map(number).join(' ') + ' Tm',
          '<' + characters.slice(0, space > 0 ? -1 : count).map((char) => hex(codes.get(char))).join('') + '> Tj');
        if (space > 0) {
          matrix[0] = space;
          matrix[4] = rightX;
          operators.push(matrix.map(number).join(' ') + ' Tm', '<' + hex(codes.get(' ')) + '> Tj');
        }
      }
    }
    operators.push('ET', 'Q', '');
    page.node.addContentStream(context.register(context.flateStream(operators.join('\n'))));
  }
}
