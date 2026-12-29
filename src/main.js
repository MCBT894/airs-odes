import './style.css';
import { appendPdfPages, exportPdf } from './pdf-edit.js';
import { loadPdf, observePagePreviews } from './pdf-view.js';
import { createContinuousView } from './continuous-view.js';
import { showSizeDialog } from './size-dialog.js';
import { orient } from './page-size.js';
import { createPageOrganizer } from './page-organizer.js';
import { runOcr } from './ocr-queue.js';
import { createOutlinePanel } from './outline-panel.js';
import { destinationPoint, readPdfOutline } from './pdf-outline.js';
import { annotationLabel, drawingGroup, drawMark, readAnnotations } from './annotation-layer.js';
import { colorCss, defaultHighlightColor, highlightColors, isHighlight } from './annotation-colors.js';
import { defaultStroke, isShape } from './shape-style.js';
import { createAiChat } from './ai-chat.js';
import { setupPdfGuide } from './pdf-guide.js';
import { setupPaneResize } from './pane-resize.js';
import ocrFontUrl from './assets/ocr-glyphless.ttf?url&no-inline';

const byId = (id) => document.getElementById(id);
const ui = Object.fromEntries([
  'filename', 'dirty', 'file', 'pages', 'page-count', 'stage', 'welcome', 'document',
  'status', 'page-number', 'previous', 'next', 'save', 'export-copy', 'rotate', 'move-up', 'move-down', 'zoom-in',
  'zoom-out', 'fit', 'language', 'recognize', 'ocr-label', 'ocr-result', 'export-text', 'notes',
  'note-dialog', 'note-text', 'releases', 'annotation-tools', 'highlight-tools', 'recognize-all', 'export-md',
  'ocr-dialog', 'ocr-dialog-title', 'ocr-progress', 'ocr-progress-state', 'ocr-progress-details',
  'ocr-progress-errors', 'cancel-ocr', 'close-ocr', 'pages-tab', 'outline-tab',
  'outline-panel', 'selection-menu', 'add-outline', 'add-ai-context', 'notes-tab', 'ocr-tab', 'ocr-panel', 'ai-tab', 'ai-panel',
  'shape-color', 'shape-width',
  'page-size', 'undo-page', 'redo-page', 'insert-file', 'organizer-tab', 'organizer-panel', 'web-edit',
  'optimize-dialog', 'optimize-form', 'optimize-range', 'optimize-language',
  'optimize-progress', 'optimize-status', 'optimize-cancel', 'optimize-submit',
].map((id) => [id, byId(id)]));
const modes = [...document.querySelectorAll('[data-mode]')];
const tools = [...document.querySelectorAll('[data-tool]')];
const toolMenus = [...document.querySelectorAll('[data-tool-menu]')];
const strokeTypes = [...document.querySelectorAll('[data-stroke-type]')];
const textHighlight = tools.find((button) => button.dataset.tool === 'text');
const documentControls = [...document.querySelectorAll('[data-doc]')];
const state = {
  source: null, index: 0, mode: 'read', tool: 'select', color: defaultHighlightColor, annotations: [], selectedAnnotation: null, editing: false,
  shapeStroke: defaultStroke,
  ocrJob: null, saving: false, dirty: false, ocrRevision: 0,
};
let view;
let thumbnailObserver;
let gesture;
let zoomFrame;
let wheelZoom;
let pageClipboard;
let clipboardSize = 0;
const systemFiles = [];
const desktop = window.airsDesktop;
const pdfGuide = setupPdfGuide(desktop);
let guidePending = false;
let lastReaderState;

const current = () => state.source?.layout[state.index];
const status = (message) => { ui.status.textContent = message; };
const changes = () => JSON.stringify([state.source.layout, state.annotations, [...state.source.annotationEdits],
  state.ocrRevision, state.source.outlineRevision]);
const updateDirty = () => {
  state.dirty = changes() !== state.source.savedState;
  reportReaderState();
};
const pageBusy = () => Boolean(state.editing || state.saving || state.ocrJob);

function reportReaderState() {
  if (!desktop) return;
  const busy = Boolean(state.ocrJob || state.saving || (state.source && state.editing));
  const flags = Number(state.dirty) + 2 * Number(busy);
  if (flags === lastReaderState) return;
  lastReaderState = flags;
  desktop.reportReaderState(state.dirty, busy);
}

const organizer = createPageOrganizer(ui['organizer-panel'], {
  navigate: goTo,
  move: movePages,
  perform: organizePages,
});

const aiChat = createAiChat({
  getSource: () => state.source,
  getCurrentPage: () => current()?.number,
  navigate(number) {
    const index = state.source?.layout.findIndex((page) => page.number === number);
    if (index >= 0) goTo(index);
  },
});

const outlinePanel = createOutlinePanel(ui['outline-panel'], {
  navigate: navigateOutline,
  changed() {
    state.source.outlineRevision++;
    updateDirty();
    controls();
    status('已调整大纲');
  },
  announce: status,
});

async function loadOutline(source) {
  source.outlineLoad ??= readPdfOutline(source.bytes).then((entries) => {
    source.outline = entries;
    if (source === state.source) outlinePanel.load(entries);
    return entries;
  }).catch((error) => {
    source.outlineLoad = null;
    throw error;
  });
  return source.outlineLoad;
}

function showSidebar(panel) {
  const outline = panel === 'outline';
  ui.pages.hidden = outline;
  ui['outline-panel'].hidden = !outline;
  ui['pages-tab'].setAttribute('aria-pressed', String(!outline));
  ui['outline-tab'].setAttribute('aria-pressed', String(outline));
  ui.pages.closest('.shelf').dataset.panel = panel;
  if (outline && state.source && !state.source.outline) {
    const source = state.source;
    ui['outline-panel'].textContent = '正在读取大纲…';
    void loadOutline(source).catch((error) => {
      if (source === state.source) ui['outline-panel'].textContent = '无法读取大纲。' + error.message;
    });
  }
}

async function navigateOutline(target) {
  const source = state.source;
  if (!target) {
    status('此条目没有指向本文档的页面');
    return;
  }
  try {
    let { pageNumber, point } = target;
    if (target.named) {
      const dest = await source.pdf.getDestination(target.named);
      if (dest) {
        const [ref, kind] = dest;
        pageNumber = (Number.isInteger(ref) ? ref : await source.pdf.getPageIndex(ref)) + 1;
        point = destinationPoint(kind?.name, (index) => dest[index] ?? null);
      }
    }
    if (source !== state.source) return;
    const index = source.layout.findIndex(({ number }) => number === pageNumber);
    if (index >= 0) goTo(index, point);
    else status('找不到此大纲条目的目标页面');
  } catch (error) {
    if (source === state.source) status('无法跳到大纲位置。' + error.message);
  }
}

ui['pages-tab'].onclick = () => showSidebar('pages');
ui['outline-tab'].onclick = () => showSidebar('outline');

function controls() {
  const count = state.source?.layout.length ?? 0;
  documentControls.forEach((element) => { element.disabled = !count; });
  ui.previous.disabled = !count || state.index === 0;
  ui.next.disabled = !count || state.index === count - 1;
  ui['move-up'].disabled = ui.previous.disabled || pageBusy();
  ui['move-down'].disabled = ui.next.disabled || pageBusy();
  ui.rotate.disabled = ui['page-size'].disabled = !count || pageBusy();
  ui['undo-page'].disabled = !state.source?.undo.length || pageBusy();
  ui['redo-page'].disabled = !state.source?.redo.length || pageBusy();
  for (const id of ['recognize', 'recognize-all', 'language', 'save', 'export-copy', 'export-md', 'web-edit']) {
    ui[id].disabled = !count || pageBusy();
  }
  organizer.sync(current()?.number, pageBusy(), clipboardSize);
  updateSelection();
  updateShapeStrokeControls();
  ui.dirty.hidden = !state.dirty;
  ui['page-count'].textContent = count;
  ui['page-number'].textContent = count ? (state.index + 1) + ' / ' + count : '— / —';
  ui.welcome.hidden = Boolean(count);
  ui.document.hidden = !count;
  reportReaderState();
  void openNextSystemFile();
}

function setMode(mode) {
  state.mode = mode;
  const annotate = mode === 'annotate';
  ui['annotation-tools'].hidden = !annotate;
  for (const button of modes) {
    button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
    if (button.dataset.mode === 'annotate') button.setAttribute('aria-expanded', String(annotate));
  }
  if (annotate && ui['organizer-panel'].hidden) showInspector('notes');
  showToolMenu(annotate && isShape(state.selectedAnnotation?.kind) ? 'shapes' : 'selection');
  setTool('select');
}

function showToolMenu(menu) {
  for (const button of toolMenus) {
    const expanded = button.dataset.toolMenu === menu;
    button.setAttribute('aria-expanded', String(expanded));
    byId(button.getAttribute('aria-controls')).hidden = !expanded;
  }
}

function applyTool({ marks }) {
  marks.dataset.tool = state.mode === 'read' ? 'read' : state.tool;
  marks.classList.toggle('drawing', !['read', 'select', 'text'].includes(marks.dataset.tool));
}

function setTool(tool) {
  cancelGesture();
  state.tool = tool;
  for (const frame of view?.frames ?? []) {
    if (frame.viewport) applyTool(frame);
  }
  for (const button of tools) button.setAttribute('aria-pressed', String(button.dataset.tool === tool));
  if (state.source) status({
    select: state.mode === 'read' ? '阅读模式' : '点击页面或右栏的批注进行选择',
    text: '选中文字后，点击「高亮所选文字」',
    highlight: '在页面上拖出需要高亮的区域',
    note: '点击页面上的位置添加便签',
    line: '在页面上拖动以绘制线条',
    circle: '在页面上拖动以绘制圆框',
    square: '在页面上拖动以绘制方框',
  }[tool]);
  updateSelection();
}

function showInspector(panel) {
  for (const [name, id] of [['notes', 'notes'], ['ocr', 'ocr-panel'], ['ai', 'ai-panel'], ['organizer', 'organizer-panel']]) {
    ui[id].hidden = panel !== name;
    ui[name + '-tab'].setAttribute('aria-pressed', String(panel === name));
  }
  if (panel === 'organizer' && state.source) organizer.show(state.source, current()?.number);
}

ui['notes-tab'].onclick = () => showInspector('notes');
ui['ocr-tab'].onclick = () => showInspector('ocr');
ui['ai-tab'].onclick = () => showInspector('ai');
ui['organizer-tab'].onclick = () => showInspector('organizer');

function showText() {
  const result = state.source?.ocr.get(current().number);
  const text = result?.lines.length ? result.text : undefined;
  ui['ocr-result'].value = text ?? '';
  for (const id of ['ocr-label', 'ocr-result', 'export-text']) ui[id].hidden = text === undefined;
  ui['export-text'].disabled = !text?.trim();
}

function showNotes() {
  const active = document.activeElement;
  const focused = ui.notes.contains(active) && active.dataset.annotationId;
  ui.notes.replaceChildren();
  const source = state.source;
  if (!source) return;
  const local = Map.groupBy(state.annotations, (item) => item.pageNumber);
  const list = document.createDocumentFragment();
  for (const [index, { number }] of source.layout.entries()) {
    const items = [...(local.get(number) ?? []), ...importedAnnotations(number)];
    if (!items.length) continue;
    const heading = document.createElement('h2');
    heading.className = 'notes-page';
    heading.textContent = '第 ' + (index + 1) + ' 页';
    list.append(heading);
    for (const item of items) {
      const row = document.createElement('div');
      row.className = 'note-row';
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'note-link';
      button.dataset.annotationId = item.id;
      const label = document.createElement('strong');
      label.textContent = annotationLabel(item);
      button.append(label);
      if (item.text) {
        const content = document.createElement('span');
        content.textContent = item.text;
        button.append(content);
      }
      button.onclick = () => selectAnnotation(item, { locate: true });
      row.append(button);
      if (editableAnnotation(item)) {
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.textContent = '删除';
        remove.setAttribute('aria-label', '删除' + annotationLabel(item));
        remove.onclick = () => removeAnnotation(item);
        row.append(remove);
      }
      list.append(row);
    }
  }
  if (source.annotationsLoading || source.annotationReadFailed || !list.childElementCount) {
    const empty = document.createElement('p');
    empty.textContent = source.annotationsLoading ? '正在读取 PDF 批注…'
      : source.annotationReadFailed ? '部分页面的 PDF 批注读取失败。' : '文档暂无批注。';
    list.append(empty);
  }
  ui.notes.append(list);
  updateAnnotationSelection();
  if (focused) annotationElement(ui.notes, focused)?.focus({ preventScroll: true });
}

function importedAnnotations(number) {
  const { pdfAnnotations, annotationEdits } = state.source;
  return (pdfAnnotations.get(number) ?? []).flatMap((item) => {
    const edit = annotationEdits.get(item.id);
    if (!edit) return [item];
    if (edit.stroke) return [{ ...item, stroke: edit.stroke, drawnByPdf: false }];
    return edit.color ? [{ ...item, color: edit.color, drawnByPdf: false }] : [];
  });
}

function pageAnnotations(number) {
  return [...importedAnnotations(number),
    ...state.annotations.filter((item) => item.pageNumber === number)];
}

function editableAnnotation(item) {
  return item && (!item.imported || item.ref || Number.isInteger(item.directHighlight) || Number.isInteger(item.directShape));
}

function editImported(item, changes = {}) {
  const { pageNumber, ref, directHighlight, directShape, rect, kind, line } = item;
  state.source.annotationEdits.set(item.id, { pageNumber, ref, directHighlight, directShape, rect, kind, line, ...changes });
  state.source.pdf.annotationStorage.setValue(item.pdfId, { noView: true, noPrint: true });
  view.repaint(item.pageNumber);
}

function removeAnnotation(item) {
  if (!editableAnnotation(item)) return;
  if (item.imported) editImported(item);
  else state.annotations = state.annotations.filter(({ id }) => id !== item.id);
  if (state.selectedAnnotation?.id === item.id) state.selectedAnnotation = null;
  view.refreshMarks(item.pageNumber);
  updateDirty();
  controls();
  showNotes();
  status('已删除' + annotationLabel(item));
}

function annotationElement(container, id) {
  return container.querySelector(`[data-annotation-id="${CSS.escape(id)}"]`);
}

function updateAnnotationSelection() {
  const selected = state.selectedAnnotation?.id;
  for (const element of document.querySelectorAll('#document [data-annotation-id], #notes [data-annotation-id]')) {
    element.setAttribute('aria-pressed', String(element.dataset.annotationId === selected));
  }
}

function selectAnnotation(item, { locate = false } = {}) {
  if (item && selectedRange()) document.getSelection().removeAllRanges();
  state.selectedAnnotation = item;
  updateAnnotationSelection();
  updateSelection();
  updateShapeStrokeControls();
  if (!item) return;
  if (state.mode === 'annotate' && isShape(item.kind)) {
    showToolMenu('shapes');
    if (!isShape(state.tool)) setTool('select');
  }
  if (!locate) {
    showInspector('notes');
    if (!annotationElement(ui.notes, item.id)) showNotes();
    annotationElement(ui.notes, item.id)?.scrollIntoView({ block: 'nearest' });
    return;
  }
  const index = state.source.layout.findIndex(({ number }) => number === item.pageNumber);
  const quad = item.quads?.[0];
  const [x1, y1, x2, y2] = quad ? [...quad.slice(0, 2), ...quad.slice(6, 8)] : item.rect;
  goTo(index, [(x1 + x2) / 2, (y1 + y2) / 2], true);
}

function loadPageAnnotations(source, number) {
  if (!source.annotationLoads.has(number)) {
    const pdf = source.pdf;
    const task = pdf.getPage(number).then((page) => {
      if (source === state.source && pdf === source.pdf) view.measure(page);
      return readAnnotations(page, async (pageNumber) => {
        source.shapeMetadata ??= import('./pdf-shapes.js').then(({ readPdfShapes }) => readPdfShapes(source.bytes)).catch((error) => {
          console.error('PDF shape metadata:', error);
          return new Map();
        });
        return (await source.shapeMetadata).get(pageNumber);
      });
    }).then((items) => {
      source.pdfAnnotations.set(number, items);
    }).catch(() => {
      if (pdf !== source.pdf && source === state.source) {
        source.annotationLoads.delete(number);
        return loadPageAnnotations(source, number);
      }
      source.annotationReadFailed = true;
    });
    source.annotationLoads.set(number, task);
  }
  return source.annotationLoads.get(number);
}

async function loadDocumentAnnotations(source) {
  for (let number = 1; number <= source.pdf.numPages && source === state.source; number += 8) {
    await Promise.all(Array.from({ length: Math.min(8, source.pdf.numPages - number + 1) },
      (_, index) => loadPageAnnotations(source, number + index)));
  }
  source.annotationsLoading = false;
  if (source === state.source) showNotes();
}

function selectedRange() {
  const selection = document.getSelection();
  if (selection?.isCollapsed || !selection?.rangeCount) return null;
  const range = selection.getRangeAt(0);
  const first = view?.frameAt(range.startContainer);
  const last = view?.frameAt(range.endContainer);
  return first?.text.contains(range.startContainer) && last?.text.contains(range.endContainer) ? range : null;
}

function selectionParts(range) {
  const first = view.frameAt(range.startContainer);
  const last = view.frameAt(range.endContainer);
  return view.frames.slice(first.index, last.index + 1).flatMap((frame) => {
    if (!frame.viewport) return [];
    const part = document.createRange();
    part.selectNodeContents(frame.text);
    if (frame === first) part.setStart(range.startContainer, range.startOffset);
    if (frame === last) part.setEnd(range.endContainer, range.endOffset);
    const text = part.toString().trim();
    const quads = text ? selectedQuads(part, frame) : [];
    return quads.length ? [{ frame, text, quads }] : [];
  });
}

function selectedQuads(range, frame) {
  const { bounds: paper, toPdf } = pageCoordinates(frame);
  const quads = [];
  const nodes = document.createTreeWalker(frame.text, NodeFilter.SHOW_TEXT);
  const segment = document.createRange();
  for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
    if (!range.intersectsNode(node)) continue;
    segment.setStart(node, range.startContainer === node ? range.startOffset : 0);
    segment.setEnd(node, range.endContainer === node ? range.endOffset : node.length);
    if (!segment.toString().trim()) continue;
    for (const rect of segment.getClientRects()) {
      const left = Math.max(0, rect.left - paper.left);
      const top = Math.max(0, rect.top - paper.top);
      const right = Math.min(paper.width, rect.right - paper.left);
      const bottom = Math.min(paper.height, rect.bottom - paper.top);
      if (right - left <= 0.5 || bottom - top <= 0.5) continue;
      quads.push([
        ...toPdf(left, top), ...toPdf(right, top),
        ...toPdf(left, bottom), ...toPdf(right, bottom),
      ]);
    }
  }
  return quads;
}

const swatches = highlightColors.map(([label, color]) => {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'swatch';
  button.title = button.ariaLabel = label;
  button.style.setProperty('--swatch', colorCss(color));
  button.onmousedown = (event) => event.preventDefault();
  button.onclick = () => {
    state.color = color;
    const item = state.selectedAnnotation;
    if (editableAnnotation(item) && isHighlight(item) && !selectedRange()) {
      if (item.imported) editImported(item, { color });
      else item.color = color;
      state.selectedAnnotation = { ...item, color };
      view.refreshMarks(item.pageNumber);
      updateDirty();
      controls();
      status('已将高亮改为' + label);
    } else {
      updateSelection();
    }
  };
  return ui['highlight-tools'].appendChild(button);
});

function updateSelection() {
  const range = selectedRange();
  textHighlight.classList.toggle('selection-ready', state.mode === 'annotate' && Boolean(range));
  const selected = state.selectedAnnotation;
  const color = !range && isHighlight(selected) ? selected.color ?? defaultHighlightColor : state.color;
  swatches.forEach((button, index) => {
    button.setAttribute('aria-pressed', String(colorCss(color) === colorCss(highlightColors[index][1])));
  });
}

function updateShapeStrokeControls() {
  const { color, width, type } = state.selectedAnnotation?.stroke ?? state.shapeStroke;
  ui['shape-color'].value = '#' + color.map((value) => Math.round(value * 255).toString(16).padStart(2, '0')).join('');
  ui['shape-width'].value = width;
  for (const button of strokeTypes) button.setAttribute('aria-pressed', String(button.dataset.strokeType === type));
}

function setShapeStroke(patch) {
  const item = state.selectedAnnotation;
  const previous = item?.stroke ?? state.shapeStroke;
  const stroke = { ...previous, ...patch };
  const changed = stroke.width !== previous.width || stroke.type !== previous.type || colorCss(stroke.color) !== colorCss(previous.color);
  state.shapeStroke = stroke;
  if (item?.stroke && editableAnnotation(item) && changed) {
    if (item.imported) editImported(item, { stroke });
    else item.stroke = stroke;
    state.selectedAnnotation = { ...item, stroke };
    view.refreshMarks(item.pageNumber);
    updateDirty();
    controls();
    status('已更新' + annotationLabel(item) + '样式');
  } else {
    updateShapeStrokeControls();
  }
}

ui['shape-color'].onchange = () => {
  const hex = ui['shape-color'].value.slice(1);
  setShapeStroke({ color: [0, 2, 4].map((index) => Number.parseInt(hex.slice(index, index + 2), 16) / 255) });
};
ui['shape-width'].onchange = () => {
  const input = ui['shape-width'];
  const width = input.valueAsNumber;
  if (width >= Number(input.min) && width <= Number(input.max)) setShapeStroke({ width });
  else updateShapeStrokeControls();
};
for (const button of strokeTypes) button.onclick = () => setShapeStroke({ type: button.dataset.strokeType });

document.addEventListener('selectionchange', () => {
  updateSelection();
  if (!selectedRange()) view?.refresh();
});
textHighlight.onmousedown = (event) => event.preventDefault();
textHighlight.onclick = () => {
  const range = selectedRange();
  setTool('text');
  if (!range) return;
  const items = selectionParts(range).map(({ frame, text, quads }) => {
    const rect = [Infinity, Infinity, -Infinity, -Infinity];
    for (const quad of quads) {
      for (let i = 0; i < quad.length; i += 2) {
        rect[0] = Math.min(rect[0], quad[i]);
        rect[1] = Math.min(rect[1], quad[i + 1]);
        rect[2] = Math.max(rect[2], quad[i]);
        rect[3] = Math.max(rect[3], quad[i + 1]);
      }
    }
    return makeMark(frame.number, 'text', rect, { text, quads, color: state.color });
  });
  if (!items.length) return;
  document.getSelection().removeAllRanges();
  addMarks(items);
  status('已高亮所选文字');
};

function pageCoordinates({ content, viewport }) {
  const bounds = content.getBoundingClientRect();
  const rx = viewport.width / bounds.width;
  const ry = viewport.height / bounds.height;
  return { bounds, rx, ry, toPdf: (x, y) => viewport.convertToPdfPoint(x * rx, y * ry) };
}

let menuSelection;
function closeSelectionMenu() {
  ui['selection-menu'].hidden = true;
  menuSelection = null;
}

ui.stage.addEventListener('contextmenu', (event) => {
  const range = selectedRange();
  const title = range?.toString().trim().replace(/\s+/gu, ' ');
  if (!title || !view?.frameAt(event.target)) return;
  const parts = selectionParts(range);
  const [first] = parts;
  if (!first) return;
  event.preventDefault();
  menuSelection = { source: state.source, title,
    parts: parts.map(({ frame, text }) => ({ number: frame.number, text })),
    target: { pageNumber: first.frame.number, point: first.quads[0].slice(0, 2) } };
  const menu = ui['selection-menu'];
  ui['add-outline'].hidden = state.mode !== 'read';
  menu.hidden = false;
  menu.style.left = Math.max(0, Math.min(event.clientX, window.innerWidth - menu.offsetWidth - 5)) + 'px';
  menu.style.top = Math.max(0, Math.min(event.clientY, window.innerHeight - menu.offsetHeight - 5)) + 'px';
  (state.mode === 'read' ? ui['add-outline'] : ui['add-ai-context']).focus({ preventScroll: true });
});

document.addEventListener('pointerdown', (event) => {
  if (!ui['selection-menu'].contains(event.target)) closeSelectionMenu();
});
ui.stage.addEventListener('scroll', closeSelectionMenu, { passive: true });
ui['selection-menu'].addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closeSelectionMenu();
});
ui['add-outline'].onclick = async () => {
  const selection = menuSelection;
  closeSelectionMenu();
  if (!selection || selection.source !== state.source) return;
  try {
    const entries = await loadOutline(selection.source);
    if (selection.source !== state.source) return;
    const item = { id: crypto.randomUUID(), title: selection.title, target: selection.target, children: [], expanded: true };
    entries.push(item);
    selection.source.outlineRevision++;
    updateDirty();
    controls();
    showSidebar('outline');
    outlinePanel.added(item);
  } catch (error) {
    if (selection.source === state.source) status('无法添加大纲条目。' + error.message);
  }
};
ui['add-ai-context'].onclick = () => {
  const selection = menuSelection;
  closeSelectionMenu();
  if (selection?.source !== state.source) return;
  showInspector('ai');
  aiChat.attach(selection.parts);
};

function buildPageList() {
  thumbnailObserver?.disconnect();
  ui.pages.replaceChildren();
  const source = state.source;
  thumbnailObserver = observePagePreviews(ui.pages, source, 87, 107);
  source.layout.forEach(({ number, rotation }, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'thumbnail';
    button.dataset.page = number;
    button.dataset.rotation = rotation;
    button.setAttribute('aria-label', '第 ' + (index + 1) + ' 页');
    const preview = document.createElement('div');
    preview.append(document.createElement('canvas'));
    const label = document.createElement('span');
    label.textContent = index + 1;
    button.append(preview, label);
    button.onclick = () => goTo(index);
    ui.pages.append(button);
    thumbnailObserver.observe(button);
  });
  selectThumbnail();
}

function selectThumbnail() {
  ui.pages.querySelector('[aria-current="page"]')?.removeAttribute('aria-current');
  const thumbnail = ui.pages.children[state.index];
  thumbnail?.setAttribute('aria-current', 'page');
  if (!ui.pages.hidden) thumbnail?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function activatePage(index) {
  if (state.index === index) return;
  state.index = index;
  selectThumbnail();
  controls();
  showText();
}

function goTo(index, point, center = false) {
  if (!view || index < 0 || index >= state.source.layout.length) return;
  stopZoom();
  closeSelectionMenu();
  cancelGesture();
  void view.goTo(index, { point, center });
}

async function openFile(file) {
  if (!file || pageBusy() || document.querySelector('dialog[open]')) return;
  if (state.dirty && !window.confirm('另开文档会舍弃尚未保存的改动。继续打开？')) return;
  state.editing = true;
  controls();
  let task;
  status('正在读取 ' + file.name);
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    task = loadPdf(bytes);
    const pdf = await task.promise;
    if (!pdf.numPages) throw new Error('文档没有页面');
    const firstPage = await pdf.getPage(1);
    const previous = state.source;
    stopZoom();
    cancelGesture();
    view?.destroy();
    state.source = {
      bytes, pdf, task, name: file.name, ocr: new Map(), undo: [], redo: [],
      outline: null, outlineLoad: null, outlineRevision: 0,
      pdfAnnotations: new Map(), annotationEdits: new Map(), annotationLoads: new Map(), annotationsLoading: true,
      layout: Array.from({ length: pdf.numPages }, (_, index) => ({ number: index + 1, rotation: 0 })),
    };
    state.index = 0;
    aiChat.documentChanged();
    state.annotations = [];
    state.selectedAnnotation = null;
    state.ocrRevision = 0;
    state.source.savedState = changes();
    state.source.originalState = state.source.savedState;
    updateDirty();
    ui.filename.textContent = file.name;
    document.title = file.name + ' · 风雅颂';
    outlinePanel.load([]);
    showSidebar('pages');
    if (ui['ai-panel'].hidden && ui['organizer-panel'].hidden) showInspector('notes');
    showNotes();
    setMode('read');
    controls();
    view = makeReaderView(firstPage);
    buildPageList();
    organizer.clear();
    if (!ui['organizer-panel'].hidden) organizer.rebuild(state.source, current().number);
    showText();
    goTo(0);
    void loadDocumentAnnotations(state.source);
    if (previous) void previous.task.destroy().catch(console.error);
    status('已打开 · ' + pdf.numPages + ' 页');
  } catch (error) {
    if (task) void task.destroy().catch(console.error);
    status(error.name === 'PasswordException' ? '此 PDF 已加密。首版支持打开未加密文档。'
      : '无法打开 PDF。' + error.message);
  } finally {
    state.editing = false;
    ui.file.value = '';
    controls();
  }
}

function makeReaderView(firstPage, initialScale) {
  const source = state.source;
  return createContinuousView(ui.stage, ui.document, source, firstPage, {
    active: activatePage,
    annotations: pageAnnotations,
    selected: () => state.selectedAnnotation?.id,
    loadAnnotations: (number) => loadPageAnnotations(source, number),
    keep: (frame) => gesture?.frame === frame || selectedRange()?.intersectsNode(frame.text),
    applyTool, initialScale,
    zoom: (scale) => { ui.fit.textContent = scale ? Math.round(scale * 100) + '%' : '适合宽度'; },
    error: (number, error) => status('无法渲染 PDF 第 ' + number + ' 页。' + error.message),
  });
}

async function openNextSystemFile() {
  if (pageBusy() || document.querySelector('dialog[open]')) return;
  if (!systemFiles.length) {
    if (guidePending) {
      guidePending = false;
      pdfGuide?.suggest();
    }
    return;
  }
  const { id, name } = systemFiles.shift();
  await openFile({
    name,
    async arrayBuffer() {
      const response = await fetch('/incoming-pdf/' + encodeURIComponent(id));
      if (!response.ok) throw new Error('无法从系统读取此文件。');
      return response.arrayBuffer();
    },
  });
  void window.airsDesktop.discardPdf(id).catch(console.error);
  if (systemFiles.length) void openNextSystemFile();
}

function snapshotPages() {
  return { layout: structuredClone(state.source.layout), index: state.index, selection: organizer.selected() };
}

function recordPages() {
  const { undo, redo } = state.source;
  undo.push(snapshotPages());
  if (undo.length > 50) undo.shift();
  redo.length = 0;
}

function restorePages(action) {
  const source = state.source;
  if (!source || pageBusy() || !source[action].length) return;
  source[action === 'undo' ? 'redo' : 'undo'].push(snapshotPages());
  const { layout, index, selection } = source[action].pop();
  source.layout = layout;
  state.index = index;
  state.selectedAnnotation = null;
  refreshPageLayout(selection);
  status(action === 'undo' ? '已撤销页面操作' : '已重做页面操作');
}

function applySizes(changes) {
  if (!changes.size) return status('已是原始尺寸');
  recordPages();
  for (const page of state.source.layout) {
    if (!changes.has(page.number)) continue;
    const size = changes.get(page.number);
    if (size) page.size = size;
    else delete page.size;
  }
  refreshPageLayout();
  status('已调整 ' + changes.size + ' 页的尺寸 · 可保存或导出副本');
}

async function pageAction(action) {
  if (document.querySelector('dialog[open]')) return;
  const source = state.source;
  if (!source) return status('请先打开 PDF');
  if (pageBusy()) return status('请等待当前操作完成');
  if (action === 'save') return savePdf(undefined, true);
  if (action === 'organize') return showInspector('organizer');
  if (action === 'clean-scan' || action === 'split-spreads') return showOptimization(action);
  if (action === 'undo' || action === 'redo') return restorePages(action);
  if (action === 'reset') return applySizes(new Map(source.layout.filter(page => page.size).map(page => [page.number, undefined])));
  state.editing = true;
  controls();
  status('正在读取页面尺寸…');
  try {
    const selected = new Set(organizer.selected());
    await showSizeDialog(source, state.index, selected, action === 'size' ? 'all' : action, selectPages, applySizes);
    status('可预览页面尺寸并应用调整');
  } catch (error) {
    status('无法读取页面尺寸。' + error.message);
  } finally {
    state.editing = false;
    controls();
  }
}

desktop?.onPageAction(pageAction);
ui['page-size'].onclick = () => pageAction('size');
ui['undo-page'].onclick = () => restorePages('undo');
ui['redo-page'].onclick = () => restorePages('redo');

function editPage(direction) {
  if (pageBusy()) return;
  const layout = state.source.layout;
  if (direction === 0) {
    recordPages();
    current().rotation = (current().rotation + 90) % 360;
  } else {
    const next = state.index + direction;
    if (next < 0 || next >= layout.length) return;
    recordPages();
    [layout[state.index], layout[next]] = [layout[next], layout[state.index]];
    state.index = next;
  }
  refreshPageLayout();
  status(direction === 0 ? '已旋转当前页' : '已调整页面顺序');
}

function refreshPageLayout(selection, firstPage) {
  updateDirty();
  stopZoom();
  cancelGesture();
  document.getSelection().removeAllRanges();
  if (firstPage) {
    const scale = view.customScale;
    view.destroy();
    view = makeReaderView(firstPage, scale);
  } else view.setLayout(state.source.layout);
  buildPageList();
  organizer.rebuild(state.source, current().number, selection);
  showNotes();
  showText();
  goTo(state.index);
  controls();
}

function movePages(numbers, target, after) {
  if (pageBusy()) return;
  const source = state.source;
  const layout = source.layout;
  const active = current();
  const selected = new Set(numbers);
  const targetIndex = layout.findIndex(({ number }) => number === target);
  if (targetIndex < 0) return;
  const rest = layout.filter(({ number }) => !selected.has(number));
  const index = layout.slice(0, targetIndex + Number(after)).filter(({ number }) => !selected.has(number)).length;
  const reordered = rest.slice(0, index).concat(layout.filter(({ number }) => selected.has(number)), rest.slice(index));
  if (reordered.every((page, position) => page === layout[position])) return;
  recordPages();
  source.layout = reordered;
  state.index = reordered.indexOf(active);
  refreshPageLayout();
  status('已移动 ' + numbers.length + ' 页');
}

async function pagesToInsert(file, reference) {
  const { PDFDocument } = await import('pdf-lib');
  if (file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
    const count = pdf.getPageCount();
    if (!count) throw new Error('所选文档没有页面。');
    return { bytes, ocr: Array(count).fill(null) };
  }
  const page = await state.source.pdf.getPage(reference.number);
  const size = orient(reference.size ?? page.getViewport({ scale: 1, rotation: 0 }), page.rotate + reference.rotation);
  const pdf = await PDFDocument.create();
  pdf.addPage([size.width, size.height]);
  return { bytes: await pdf.save(), ocr: [null] };
}

async function organizePages(action, numbers, file) {
  const source = state.source;
  if (!source || pageBusy()) return;
  const selected = new Set(numbers);
  if (action === 'size') return pageAction('selected');
  if (action === 'left' || action === 'right') {
    recordPages();
    for (const page of source.layout) {
      if (selected.has(page.number)) page.rotation = (page.rotation + (action === 'left' ? 270 : 90)) % 360;
    }
    refreshPageLayout(numbers);
    status('已旋转 ' + numbers.length + ' 页');
    return;
  }
  if (action === 'insert' && !file) {
    const picker = ui['insert-file'];
    picker.value = '';
    picker.onchange = () => {
      picker.onchange = null;
      if (picker.files[0] && source === state.source) void organizePages('insert', numbers, picker.files[0]);
    };
    picker.click();
    return;
  }
  if (action === 'extract') return savePdf(selected);
  if (action === 'remove') {
    if (!selected.size || selected.size === source.layout.length) return;
    const active = current();
    const index = source.layout.slice(0, state.index).filter(({ number }) => !selected.has(number)).length;
    recordPages();
    source.layout = source.layout.filter(({ number }) => !selected.has(number));
    state.index = selected.has(active.number) ? Math.min(index, source.layout.length - 1) : source.layout.indexOf(active);
    if (selected.has(state.selectedAnnotation?.pageNumber)) state.selectedAnnotation = null;
    refreshPageLayout([]);
    status('已删除 ' + numbers.length + ' 页');
    return;
  }

  state.editing = true;
  controls();
  let task;
  status(action === 'copy' ? '正在拷贝页面…' : '正在插入页面…');
  try {
    const layout = source.layout.filter(({ number }) => selected.has(number));
    const insertAt = (layout.length ? source.layout.indexOf(layout.at(-1)) : state.index) + 1;
    let copied;
    if (action === 'paste') copied = desktop ? await desktop.pageClipboard.paste() : pageClipboard;
    else if (action === 'blank' || action === 'insert') copied = await pagesToInsert(file, layout.at(-1) ?? current());
    else {
      // Keep OCR and size edits in source coordinates until the final export.
      copied = {
        ocr: layout.map(({ number }) => structuredClone(source.ocr.get(number))),
        sizes: layout.map(({ size }) => size),
        bytes: await exportPdf(source.bytes, layout.map(({ number, rotation }) => ({ number, rotation })),
          state.annotations, undefined, undefined, undefined, [...source.annotationEdits.values()]),
      };
    }
    if (action === 'copy') {
      if (desktop) await desktop.pageClipboard.copy(copied);
      else pageClipboard = copied;
      clipboardSize = copied.ocr.length;
      status('已拷贝 ' + numbers.length + ' 页');
      return;
    }
    if (!copied) return;

    const bytes = await appendPdfPages(source.bytes, copied.bytes);
    task = loadPdf(bytes);
    const pdf = await task.promise;
    const firstPage = await pdf.getPage(1);
    const previous = source.task;
    const firstNumber = source.pdf.numPages + 1;
    const added = copied.ocr.map((result, index) => {
      const number = firstNumber + index;
      if (result) source.ocr.set(number, result);
      return { number, rotation: 0, size: copied.sizes?.[index] };
    });
    for (const items of source.pdfAnnotations.values()) {
      for (const { id, pdfId } of items) {
        if (source.annotationEdits.has(id)) pdf.annotationStorage.setValue(pdfId, { noView: true, noPrint: true });
      }
    }
    recordPages();
    Object.assign(source, { bytes, pdf, task, originalState: null, shapeMetadata: null });
    task = null;
    source.layout = source.layout.slice(0, insertAt).concat(added, source.layout.slice(insertAt));
    state.index = insertAt;
    refreshPageLayout(added.map(({ number }) => number), firstPage);
    void previous.destroy().catch(console.error);
    // The new reader has no cached dimensions for previously measured pages.
    for (const { number } of source.layout) {
      if (number >= firstNumber) continue;
      void pdf.getPage(number).then(page => {
        if (source === state.source && pdf === source.pdf) view.measure(page);
      }).catch(() => {});
    }
    void Promise.all(added.map(({ number }) => loadPageAnnotations(source, number))).then(() => {
      if (source === state.source) showNotes();
    });
    status((action === 'paste' ? '已粘贴 ' : '已插入 ') + added.length + ' 页' + (action === 'duplicate' ? '副本' : ''));
  } catch (error) {
    if (task) void task.destroy().catch(console.error);
    status('无法完成页面操作。' + error.message);
  } finally {
    state.editing = false;
    controls();
  }
}

function localPoint(event, frame) {
  const { bounds, rx, ry } = pageCoordinates(frame);
  return [
    Math.max(0, Math.min(bounds.width, event.clientX - bounds.left)) * rx,
    Math.max(0, Math.min(bounds.height, event.clientY - bounds.top)) * ry,
  ];
}

function pdfRect(view, [x1, y1], [x2, y2]) {
  const [a, b] = view.convertToPdfPoint(x1, y1);
  const [c, d] = view.convertToPdfPoint(x2, y2);
  return [Math.min(a, c), Math.min(b, d), Math.max(a, c), Math.max(b, d)];
}

function cancelGesture() {
  if (!gesture) return;
  const { preview, pointerId, frame } = gesture;
  gesture = null;
  preview.remove();
  if (frame.marks.hasPointerCapture(pointerId)) frame.marks.releasePointerCapture(pointerId);
}

function makeMark(pageNumber, kind, rect, details) {
  return { id: crypto.randomUUID(), pageNumber, kind, rect, ...details };
}

function addMarks(items) {
  state.annotations.push(...items);
  updateDirty();
  controls();
  for (const number of new Set(items.map((item) => item.pageNumber))) view.refreshMarks(number);
  showNotes();
  const item = items.at(-1);
  selectAnnotation(item);
  status('已添加' + annotationLabel(item));
}

ui.document.addEventListener('click', (event) => {
  const frame = view?.frameAt(event.target);
  const clicked = event.target.closest('[data-annotation-id]');
  if (!frame?.viewport || (!clicked && (selectedRange() || frame.marks.classList.contains('drawing')))) return;
  frame.marks.classList.add('hit-testing');
  const hits = new Set(document.elementsFromPoint(event.clientX, event.clientY)
    .map((element) => element.closest('[data-annotation-id]')?.dataset.annotationId)
    .filter(Boolean));
  frame.marks.classList.remove('hit-testing');
  const ids = [...hits];
  const index = ids.indexOf(state.selectedAnnotation?.id);
  const item = ids.length ? pageAnnotations(frame.number).find(({ id }) => id === ids[(index + 1) % ids.length]) : null;
  selectAnnotation(item);
});

ui.document.addEventListener('keydown', (event) => {
  if (!['Enter', ' '].includes(event.key)) return;
  const frame = view?.frameAt(event.target);
  if (!frame) return;
  const item = pageAnnotations(frame.number).find(({ id }) => id === event.target.dataset.annotationId);
  if (!item) return;
  event.preventDefault();
  selectAnnotation(item);
});

ui.document.addEventListener('pointerdown', (event) => {
  const frame = view?.frameAt(event.target);
  if (!frame?.viewport || !frame.content.contains(event.target) || !frame.marks.classList.contains('drawing') || event.button !== 0 || gesture ||
    event.target.closest('[data-annotation-id]')) return;
  document.getSelection().removeAllRanges();
  const { viewport, marks, number } = frame;
  const from = localPoint(event, frame);
  const kind = state.tool;
  if (kind === 'note') {
    const size = Math.min(23 * viewport.scale, viewport.width, viewport.height);
    const x = Math.min(from[0], viewport.width - size);
    const y = Math.min(from[1], viewport.height - size);
    const rect = pdfRect(viewport, [x, y], [x + size, y + size]);
    const noteDialog = ui['note-dialog'];
    noteDialog.returnValue = 'cancel';
    ui['note-text'].value = '';
    noteDialog.onclose = () => {
      const text = ui['note-text'].value.trim();
      if (noteDialog.returnValue === 'save' && text) addMarks([makeMark(number, 'note', rect, { text })]);
    };
    noteDialog.showModal();
    return;
  }
  marks.setPointerCapture(event.pointerId);
  const color = kind === 'highlight' ? state.color : undefined;
  const stroke = isShape(kind) ? state.shapeStroke : undefined;
  const preview = drawingGroup(kind, color);
  marks.querySelector('svg').append(preview);
  gesture = { frame, kind, from, color, stroke, preview, pointerId: event.pointerId };
});
document.addEventListener('pointermove', (event) => {
  if (gesture?.pointerId !== event.pointerId) return;
  const { preview, kind, from, stroke, frame } = gesture;
  drawMark(preview, kind, from, localPoint(event, frame), { stroke, viewport: frame.viewport });
});
document.addEventListener('pointerup', (event) => {
  if (gesture?.pointerId !== event.pointerId) return;
  const { kind, from, frame, color, stroke } = gesture;
  const { viewport } = frame;
  const to = localPoint(event, frame);
  cancelGesture();
  const dx = Math.abs(from[0] - to[0]);
  const dy = Math.abs(from[1] - to[1]);
  const rect = pdfRect(viewport, from, to);
  if (kind === 'line' ? Math.hypot(dx, dy) < 4 : dx < 4 || dy < 4) return;
  if (kind === 'line') {
    const line = [...viewport.convertToPdfPoint(...from), ...viewport.convertToPdfPoint(...to)];
    addMarks([makeMark(frame.number, kind, rect, { line, stroke })]);
  } else {
    addMarks([makeMark(frame.number, kind, rect, { color, stroke })]);
  }
  view.refresh();
});
document.addEventListener('pointercancel', (event) => {
  if (gesture?.pointerId === event.pointerId) cancelGesture();
});
window.addEventListener('blur', cancelGesture);

function download(data, type, filename) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

ui.save.hidden = !desktop;
ui.save.title = desktop?.pdfGuide.platform === 'darwin' ? '保存到原文件 (⌘S)' : '保存到原文件 (Ctrl+S)';
ui.save.onclick = () => pageAction('save');
ui['export-copy'].onclick = () => savePdf();

async function savePdf(selected, overwrite = false) {
  if (overwrite && !state.dirty) return status('没有未保存的改动');
  const source = state.source;
  state.saving = true;
  controls();
  try {
    const snapshot = changes();
    const layout = structuredClone(source.layout.filter(page => !selected || selected.has(page.number)));
    const annotations = structuredClone(state.annotations);
    const annotationEdits = structuredClone([...source.annotationEdits.values()]);
    const ocr = structuredClone(new Map([...source.ocr].filter(([, result]) => !result.native && result.text.trim())));
    const outline = selected ? [] : source.outlineRevision ? structuredClone(source.outline) : undefined;
    const fontBytes = ocr.size ? new Uint8Array(await (await fetch(ocrFontUrl)).arrayBuffer()) : undefined;
    const contents = !selected && snapshot === source.originalState ? source.bytes
      : await exportPdf(source.bytes, layout, annotations, ocr, fontBytes, outline, annotationEdits);
    const name = source.name.replace(/\.pdf$/i, '') + (selected ? ' - 提取页面.pdf' : ' - 风雅颂.pdf');
    if (overwrite) {
      await desktop.savePdf(contents);
      source.savedState = snapshot;
      updateDirty();
      status(state.dirty ? '已保存 PDF，仍有新的改动待保存' : '已保存到原文件');
    } else if (desktop) {
      if (await desktop.exportFile(name, contents, 'pdf')) status('已保存 PDF 副本');
    } else {
      download(contents, 'application/pdf', name);
      status('已请求下载 PDF 副本');
    }
  } catch (error) {
    status(overwrite ? '保存失败，请导出副本。' + error.message : '无法导出 PDF。' + error.message);
  } finally {
    state.saving = false;
    controls();
  }
}

const optimizeDialog = ui['optimize-dialog'];
const optimizeRange = ui['optimize-range'];
const optimizeLanguage = ui['optimize-language'];
const optimizeProgress = ui['optimize-progress'];
const optimizeStatus = ui['optimize-status'];
const optimizeCancel = ui['optimize-cancel'];
const optimizeSubmit = ui['optimize-submit'];
let optimizeJob;

optimizeLanguage.replaceChildren(...Array.from(ui.language.options, (option) => option.cloneNode(true)));
function showOptimization(action) {
  const split = action === 'split-spreads';
  optimizeDialog.dataset.action = action;
  byId('optimize-title').textContent = split ? '切页重排' : '扫描件清理';
  byId('clean-description').hidden = split;
  byId('split-description').hidden = !split;
  optimizeSubmit.textContent = split ? '切页并导出' : '清理并导出';
  optimizeRange.value = split ? '全部' : String(state.index + 1);
  optimizeStatus.hidden = optimizeProgress.hidden = true;
  optimizeLanguage.value = ui.language.value;
  optimizeDialog.showModal();
  optimizeRange.select();
}
optimizeCancel.onclick = () => {
  if (!optimizeJob) {
    optimizeDialog.close();
    return;
  }
  optimizeJob.abort();
  optimizeCancel.disabled = true;
  optimizeStatus.textContent = '正在停止…';
};
optimizeDialog.oncancel = (event) => {
  if (!optimizeJob) return;
  event.preventDefault();
  optimizeCancel.click();
};
optimizeDialog.onclose = () => { void openNextSystemFile(); };

ui['optimize-form'].onsubmit = async (event) => {
  event.preventDefault();
  const source = state.source;
  if (!source || pageBusy()) return;
  const pages = selectPages(optimizeRange.value, source.layout);
  optimizeStatus.hidden = false;
  if (!pages.length) {
    optimizeStatus.textContent = '请输入 1 至 ' + source.layout.length + ' 之间的有效页码或范围。';
    optimizeRange.focus();
    return;
  }
  optimizeJob = new AbortController();
  const { signal } = optimizeJob;
  state.saving = true;
  controls();
  optimizeRange.disabled = optimizeLanguage.disabled = optimizeSubmit.disabled = true;
  optimizeProgress.hidden = false;
  optimizeProgress.value = 0;
  optimizeStatus.textContent = '正在准备优化…';
  try {
    const split = optimizeDialog.dataset.action === 'split-spreads';
    const count = split ? pages.length * 2 : pages.length;
    const [{ optimizePdf, splitSpreads }, font] = await Promise.all([import('./pdf-optimize.js'), fetch(ocrFontUrl, { signal })]);
    if (!font.ok) throw new Error('无法加载文字层字体。');
    const options = {
      language: optimizeLanguage.value,
      fontBytes: new Uint8Array(await font.arrayBuffer()),
      signal,
    };
    let bytes;
    if (split) {
      optimizeStatus.textContent = '正在切分双页…';
      bytes = await splitSpreads(source, pages, {
        ...options,
        onProgress({ fraction, done }) {
          optimizeProgress.value = fraction;
          optimizeStatus.textContent = done === count ? '正在生成 PDF…'
            : '正在检查文字并按需识别 · 已处理 ' + done + ' / ' + count + ' 页';
        },
      });
    } else {
      bytes = await optimizePdf(source.pdf, pages, {
        ...options,
        onProgress(index, fraction) {
          optimizeProgress.value = (index + fraction) / count;
          optimizeStatus.textContent = index + fraction === count ? '正在生成 PDF…'
            : '正在清理第 ' + pages[index].index + ' 页（' + (index + 1) + ' / ' + count + '）';
        },
      });
    }
    signal.throwIfAborted();
    const name = source.name.replace(/\.pdf$/i, '') + (split ? ' - 切页重排.pdf' : ' - 优化.pdf');
    optimizeCancel.disabled = true;
    if (window.airsDesktop) {
      const saved = await window.airsDesktop.exportFile(name, bytes, 'pdf');
      if (!saved) {
        optimizeStatus.textContent = '已取消保存。';
        return;
      }
    } else {
      download(bytes, 'application/pdf', name);
    }
    status('已导出优化 PDF · ' + count + ' 页');
    optimizeDialog.close();
  } catch (error) {
    optimizeStatus.textContent = signal.aborted ? '已停止优化。' : '无法优化 PDF。' + (error.message ?? error);
  } finally {
    optimizeJob = null;
    state.saving = false;
    optimizeRange.disabled = optimizeLanguage.disabled = optimizeSubmit.disabled = optimizeCancel.disabled = false;
    controls();
  }
};

function selectPages(value, layout) {
  if (value.trim() === '全部') return layout.map((page, index) => ({ ...page, index: index + 1 }));
  const selected = new Set();
  for (const part of value.split(/[,，、]/u)) {
    const match = /^(\d+)\s*(?:[-–—至]\s*(\d+))?$/u.exec(part.trim());
    if (!match) return [];
    const first = Number(match[1]);
    const last = Number(match[2] ?? match[1]);
    if (first < 1 || last < first || last > layout.length) return [];
    for (let page = first; page <= last; page++) selected.add(page);
  }
  return layout.flatMap((page, index) => selected.has(index + 1) ? [{ ...page, index: index + 1 }] : []);
}

function replaceOcrResult(source, number, result) {
  const previous = source.ocr.get(number);
  source.ocr.set(number, result);
  view.refreshText(number);
  if ((!result.native && result.text) || (previous && !previous.native && previous.text)) {
    state.ocrRevision++;
    updateDirty();
    ui.dirty.hidden = !state.dirty;
  }
}

async function recognizePages(all, { exportMarkdown = false } = {}) {
  const source = state.source;
  if (!source || pageBusy()) return null;
  const pages = all ? source.layout.map((item, index) => ({ ...item, index: index + 1 }))
    : [{ ...current(), index: state.index + 1 }];
  const language = ui.language.value;
  const job = new AbortController();
  state.ocrJob = job;
  controls();
  const progress = ui['ocr-progress'];
  const dialog = ui['ocr-dialog'];
  const operation = exportMarkdown ? '准备 Markdown 导出' : all ? '识别整本' : '识别当前页';
  ui['ocr-dialog-title'].textContent = operation;
  progress.value = 0;
  ui['ocr-progress-state'].textContent = '正在准备…';
  ui['ocr-progress-details'].textContent = '已处理 0 / ' + pages.length + ' 页';
  ui['ocr-progress-errors'].hidden = true;
  ui['close-ocr'].hidden = true;
  ui['cancel-ocr'].hidden = false;
  ui['cancel-ocr'].disabled = false;
  if (all) dialog.showModal();
  status(operation + '…');
  let report;
  try {
    const concurrency = all ? Math.min(3, Math.max(1, Math.floor((navigator.hardwareConcurrency || 2) / 2))) : 1;
    report = await runOcr(source.pdf, pages, {
      language, concurrency, signal: job.signal, force: !all,
      shouldSkip: (number) => all && source.ocr.get(number)?.language === language,
      onResult: (number, result) => replaceOcrResult(source, number, result),
      onProgress: ({ fraction, done, active, skipped, failed }) => {
        progress.value = fraction;
        const percent = Math.floor(fraction * 100);
        const phase = active.length ? '正在处理第 ' + active.join('、') + ' 页 · ' + percent + '%' : '正在处理…';
        ui['ocr-progress-state'].textContent = job.signal.aborted ? '正在停止…' : phase;
        ui['ocr-progress-details'].textContent = '已处理 ' + done + ' / ' + pages.length + ' 页 · 跳过 ' + skipped
          + ' 页 · 失败 ' + failed.length + ' 页';
        if (!all) status(phase);
      },
    });
    let outcome = job.signal.aborted ? '已停止，已识别的页面已保留'
      : '识别完成 · 识别 ' + report.recognized + ' 页 · 跳过 ' + report.skipped + ' 页';
    if (report.blank) outcome += ' · 无文字 ' + report.blank + ' 页';
    if (report.failed.length) {
      outcome += ' · 失败 ' + report.failed.length + ' 页';
      ui['ocr-progress-errors'].textContent = '未完成页面：' + report.failed.slice().sort((a, b) => a - b).join('、');
      ui['ocr-progress-errors'].hidden = false;
    }
    ui['ocr-progress-state'].textContent = outcome;
    status(outcome);
  } catch (error) {
    const outcome = 'OCR 无法完成。' + (error.message ?? String(error));
    ui['ocr-progress-state'].textContent = outcome;
    status(outcome);
  } finally {
    state.ocrJob = null;
    ui['cancel-ocr'].hidden = true;
    ui['close-ocr'].hidden = false;
    controls();
    showText();
  }
  if (exportMarkdown && !job.signal.aborted && report && !report.failed.length && dialog.open) dialog.close();
  return job.signal.aborted ? null : report;
}

ui.recognize.onclick = () => recognizePages(false);
ui['recognize-all'].onclick = () => recognizePages(true);
ui['cancel-ocr'].onclick = () => {
  state.ocrJob?.abort();
  ui['cancel-ocr'].disabled = true;
  ui['ocr-progress-state'].textContent = '正在停止…';
};
ui['close-ocr'].onclick = () => ui['ocr-dialog'].close();
ui['ocr-dialog'].oncancel = (event) => {
  if (!state.ocrJob) return;
  event.preventDefault();
  ui['cancel-ocr'].click();
};

ui['ocr-result'].oninput = () => {
  const text = ui['ocr-result'].value;
  const number = current().number;
  const result = state.source.ocr.get(number);
  if (!result || result.text === text) return;
  replaceOcrResult(state.source, number, { ...result, text });
  ui['export-text'].disabled = !text.trim();
};

ui['export-md'].onclick = async () => {
  const source = state.source;
  if (!source || state.saving || state.ocrJob) return;
  const report = await recognizePages(true, { exportMarkdown: true });
  if (!report || report.failed.length) return;
  state.saving = true;
  controls();
  try {
    const { createMarkdown } = await import('./markdown.js');
    const contents = await createMarkdown(source, (page) => {
      status('正在整理 Markdown · ' + page + ' / ' + source.layout.length + ' 页');
    });
    const name = source.name.replace(/\.pdf$/i, '') + '.md';
    if (window.airsDesktop) {
      if (await window.airsDesktop.exportFile(name, new TextEncoder().encode(contents), 'md')) status('已导出 Markdown');
    } else {
      download(contents, 'text/markdown;charset=utf-8', name);
      status('已请求下载 Markdown');
    }
  } catch (error) {
    status('无法导出 Markdown。' + error.message);
  } finally {
    state.saving = false;
    controls();
  }
};

ui['export-text'].onclick = async () => {
  const contents = state.source.ocr.get(current().number).text;
  const name = state.source.name.replace(/\.pdf$/i, '') + ' - 第 ' + (state.index + 1) + ' 页.txt';
  try {
    if (window.airsDesktop) {
      if (await window.airsDesktop.exportFile(name, new TextEncoder().encode(contents), 'txt')) status('已保存文字');
    } else {
      download(contents, 'text/plain;charset=utf-8', name);
    }
  } catch (error) {
    status('无法导出文字。' + error.message);
  }
};

if (!desktop) {
  const editMenu = ui['web-edit'];
  editMenu.hidden = false;
  editMenu.onchange = () => {
    void pageAction(editMenu.value);
    editMenu.value = '';
  };
  ui.releases.hidden = false;
  ui.releases.onclick = () => window.open('https://github.com/MCBT894/airs-odes/releases', '_blank', 'noopener,noreferrer');
}
ui.previous.onclick = () => goTo(state.index - 1);
ui.next.onclick = () => goTo(state.index + 1);
ui.rotate.onclick = () => editPage(0);
ui['move-up'].onclick = () => editPage(-1);
ui['move-down'].onclick = () => editPage(1);
function stopZoom() {
  cancelAnimationFrame(zoomFrame);
  zoomFrame = null;
  wheelZoom = null;
}

ui.fit.onclick = () => {
  stopZoom();
  view?.fit();
};

function previewZoom(multiplier, x, y) {
  cancelGesture();
  closeSelectionMenu();
  view?.zoom(multiplier, x, y);
}

function buttonZoom(factor) {
  const stage = ui.stage.getBoundingClientRect();
  previewZoom(factor, stage.left + stage.width / 2, stage.top + stage.height / 2);
}

ui['zoom-in'].onclick = () => buttonZoom(1.25);
ui['zoom-out'].onclick = () => buttonZoom(0.8);
ui.stage.addEventListener('wheel', (event) => {
  if (!view || !(event.ctrlKey || event.metaKey)) return;
  event.preventDefault();
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? ui.stage.clientHeight : 1;
  wheelZoom = {
    delta: (wheelZoom?.delta ?? 0) + event.deltaY * unit,
    x: event.clientX,
    y: event.clientY,
  };
  if (zoomFrame) return;
  zoomFrame = requestAnimationFrame(() => {
    const { delta, x, y } = wheelZoom;
    zoomFrame = null;
    wheelZoom = null;
    previewZoom(Math.exp(-Math.max(-180, Math.min(180, delta)) * 0.003), x, y);
  });
}, { passive: false });
for (const button of modes) {
  if (button.dataset.mode === 'annotate') button.onmousedown = (event) => event.preventDefault();
  button.onclick = () => setMode(button.dataset.mode);
}
for (const button of toolMenus) {
  button.onmousedown = (event) => event.preventDefault();
  button.onclick = () => {
    const menu = button.dataset.toolMenu;
    showToolMenu(menu);
    if (menu === 'highlight') setTool('text');
    else if (!byId(button.getAttribute('aria-controls')).querySelector(`[data-tool="${state.tool}"]`)) setTool('select');
  };
}
for (const button of tools) {
  if (button === textHighlight) continue;
  button.onclick = () => {
    if (isShape(button.dataset.tool)) selectAnnotation(null);
    setTool(button.dataset.tool);
  };
}
for (const button of document.querySelectorAll('[data-open]')) button.onclick = () => {
  if (desktop) void desktop.openPdfs().catch((error) => status('无法打开 PDF。' + error.message));
  else ui.file.click();
};
ui.file.onchange = () => openFile(ui.file.files[0]);

document.addEventListener('dragover', (event) => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  ui.stage.classList.add('drop');
});
document.addEventListener('dragleave', (event) => {
  if (!event.relatedTarget) ui.stage.classList.remove('drop');
});
document.addEventListener('drop', (event) => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  ui.stage.classList.remove('drop');
  if (desktop) {
    void desktop.dropPdfs([...event.dataTransfer.files]).then((count) => {
      if (!count) status('请拖入 PDF 文件。');
    }).catch((error) => status('无法打开 PDF。' + error.message));
  } else void openFile(event.dataTransfer.files[0]);
});
window.addEventListener('beforeunload', (event) => {
  if (!state.dirty && !state.ocrJob && !optimizeJob) return;
  event.preventDefault();
  event.returnValue = '';
});
document.addEventListener('keydown', (event) => {
  if (event.defaultPrevented || document.querySelector('dialog[open]') ||
    event.target.closest?.('input, textarea, select, #ai-panel, [contenteditable="true"]')) return;
  if (['Backspace', 'Delete'].includes(event.key) && editableAnnotation(state.selectedAnnotation) && !selectedRange() && !event.repeat) {
    event.preventDefault();
    removeAnnotation(state.selectedAnnotation);
    return;
  }
  if (event.key === 'Escape' && state.selectedAnnotation) selectAnnotation(null);
  if (event.target.closest?.('button')) return;
  if (!desktop && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'o') {
    event.preventDefault();
    ui.file.click();
  } else if (state.source && event.key === 'ArrowLeft') {
    goTo(state.index - 1);
  } else if (state.source && event.key === 'ArrowRight') {
    goTo(state.index + 1);
  }
});
setupPaneResize();
controls();
document.addEventListener('close', () => void openNextSystemFile(), true);
desktop?.pageClipboard.onSize((size) => {
  clipboardSize = size;
  organizer.sync(current()?.number, pageBusy(), clipboardSize);
});
desktop?.onPreferences((panel) => {
  if (document.querySelector('dialog[open]')) return;
  if (panel === 'ai') aiChat.openSettings();
  if (panel === 'pdf') pdfGuide?.show();
});
desktop?.pdfGuide.onOffer(() => {
  guidePending = true;
  void openNextSystemFile();
});
void desktop?.onOpenPdf((file) => {
  systemFiles.push(file);
  void openNextSystemFile();
}).catch(console.error);
