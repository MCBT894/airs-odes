const name = (lib, key) => lib.PDFName.of(key);

function originalOutlines(pdf, lib) {
  const rootKey = name(lib, 'Outlines');
  const rootRef = pdf.catalog.get(rootKey);
  const root = pdf.context.lookupMaybe(rootRef, lib.PDFDict);
  const originals = new Map();
  const seen = new Set();

  function walk(parent, prefix = '') {
    const siblings = [];
    let next = parent.get(name(lib, 'First'));
    while (next) {
      const dict = pdf.context.lookupMaybe(next, lib.PDFDict);
      if (!dict || seen.has(dict)) break;
      seen.add(dict);
      const id = prefix + siblings.length;
      const raw = { id, ref: next, dict, children: [] };
      originals.set(id, raw);
      raw.children = walk(dict, id + '/');
      siblings.push(raw);
      next = dict.get(name(lib, 'Next'));
    }
    return siblings;
  }

  return { root, rootRef, originals, items: root ? walk(root) : [] };
}

function readDestination(dict, pdf, lib, pageNumbers) {
  const { PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFString } = lib;
  const action = dict.lookupMaybe(name(lib, 'A'), PDFDict);
  const raw = dict.get(name(lib, 'Dest')) ??
    (action?.get(name(lib, 'S')) === name(lib, 'GoTo') ? action.get(name(lib, 'D')) : undefined);
  const dest = pdf.context.lookup(raw);
  if (dest instanceof PDFName || dest instanceof PDFString || dest instanceof PDFHexString) {
    return { named: dest.decodeText() };
  }
  if (!(dest instanceof PDFArray)) return null;
  const ref = dest.get(0);
  const pageNumber = ref instanceof PDFNumber ? ref.asNumber() + 1 : pageNumbers.get(String(ref));
  if (!pageNumber) return null;
  return { pageNumber, point: destinationPoint(dest.get(1)?.decodeText(), (i) => {
    const value = dest.get(i);
    return value instanceof PDFNumber ? value.asNumber() : null;
  }) };
}

export function destinationPoint(kind, at) {
  if (kind === 'XYZ') return [at(2), at(3)];
  if (kind === 'FitH' || kind === 'FitBH') return [null, at(2)];
  if (kind === 'FitV' || kind === 'FitBV') return [at(2), null];
  if (kind === 'FitR') return [at(2), at(5)];
  return null;
}

export async function readPdfOutline(bytes) {
  const lib = await import('pdf-lib');
  const pdf = await lib.PDFDocument.load(bytes, { updateMetadata: false });
  const { items } = originalOutlines(pdf, lib);
  if (!items.length) return [];
  const pageNumbers = new Map(pdf.getPages().map(({ ref }, index) => [String(ref), index + 1]));
  function parse({ id, dict, children }) {
    const title = dict.lookupMaybe(name(lib, 'Title'), lib.PDFString, lib.PDFHexString);
    const count = dict.lookupMaybe(name(lib, 'Count'), lib.PDFNumber);
    return {
      id: 'existing:' + id, originalId: id, title: title?.decodeText() || '未命名条目',
      expanded: (count?.asNumber() ?? 0) >= 0,
      target: readDestination(dict, pdf, lib, pageNumbers),
      children: children.map(parse),
    };
  }
  return items.map(parse);
}

export function writePdfOutline(pdf, pages, outline, lib) {
  const { context } = pdf;
  const { PDFHexString, PDFRef } = lib;
  const { root, rootRef, originals } = originalOutlines(pdf, lib);
  const key = (value) => name(lib, value);
  if (!outline.length) {
    pdf.catalog.delete(key('Outlines'));
    return;
  }
  const rootDict = root?.clone(context) ?? context.obj({ Type: 'Outlines' });
  const newRootRef = rootRef instanceof PDFRef ? rootRef : context.nextRef();
  context.assign(newRootRef, rootDict);

  function writeSiblings(entries, parentRef, parentDict) {
    const nodes = entries.map((entry) => {
      const original = originals.get(entry.originalId);
      const dict = original?.dict.clone(context) ?? context.obj({});
      const ref = original?.ref instanceof PDFRef ? original.ref : context.nextRef();
      context.assign(ref, dict);
      return { dict, ref, entry, original };
    });
    let visible = 0;
    for (const [index, { dict, ref, entry, original }] of nodes.entries()) {
      for (const field of ['First', 'Last', 'Count', 'Prev', 'Next']) dict.delete(key(field));
      dict.set(key('Parent'), parentRef);
      dict.set(key('Title'), PDFHexString.fromText(entry.title));
      if (index > 0) dict.set(key('Prev'), nodes[index - 1].ref);
      if (index + 1 < nodes.length) dict.set(key('Next'), nodes[index + 1].ref);
      if (!original && entry.target?.pageNumber) {
        const page = pages[entry.target.pageNumber - 1];
        const [x, y] = entry.target.point ?? [null, null];
        if (page) dict.set(key('Dest'), context.obj([page.ref, 'XYZ', x, y, null]));
      }
      const descendants = entry.children.length ? writeSiblings(entry.children, ref, dict) : 0;
      if (descendants) dict.set(key('Count'), context.obj(entry.expanded ? descendants : -descendants));
      visible += 1 + (entry.expanded ? descendants : 0);
    }
    parentDict.set(key('First'), nodes[0].ref);
    parentDict.set(key('Last'), nodes.at(-1).ref);
    return visible;
  }

  const visible = writeSiblings(outline, newRootRef, rootDict);
  rootDict.set(key('Count'), context.obj(visible));
  pdf.catalog.set(key('Outlines'), newRootRef);
}
