import './style.css';
import { exportPdf, normalizeRotation } from './pdf-edit.js';
import { buildTextLayer, loadPdf, paint } from './pdf-view.js';
import { runOcr } from './ocr-queue.js';
import { createOutlinePanel } from './outline-panel.js';
import { destinationPoint, readPdfOutline } from './pdf-outline.js';
import { createMarkdown } from './markdown.js';
import { annotationLabel, createAnnotationLayer, drawingGroup, drawMark, readAnnotations } from './annotation-layer.js';
import ocrFontUrl from './assets/ocr-glyphless.ttf?url&no-inline';

const byId = (id) => document.getElementById(id);
const ui = Object.fromEntries([
  'filename', 'dirty', 'file', 'pages', 'page-count', 'stage', 'welcome', 'document', 'paper', 'marks',
  'status', 'page-number', 'previous', 'next', 'save', 'rotate', 'move-up', 'move-down', 'zoom-in',
  'zoom-out', 'fit', 'language', 'recognize', 'ocr-label', 'ocr-result', 'export-text', 'notes',
  'note-dialog', 'note-text', 'releases', 'text-layer', 'annotation-tools', 'recognize-all', 'export-md',
  'ocr-dialog', 'ocr-dialog-title', 'ocr-progress', 'ocr-progress-state', 'ocr-progress-details',
  'ocr-progress-errors', 'cancel-ocr', 'close-ocr', 'paper-content', 'pages-tab', 'outline-tab',
  'outline-panel', 'selection-menu', 'add-outline', 'notes-tab', 'ocr-tab', 'ocr-panel',
].map((id) => [id, byId(id)]));
const modes = [...document.querySelectorAll('[data-mode]')];
const tools = [...document.querySelectorAll('[data-tool]')];
const textHighlight = tools.find((button) => button.dataset.tool === 'text');
const documentControls = [...document.querySelectorAll('[data-doc]')];
const state = {
  source: null, index: 0, mode: 'read', tool: 'select', zoom: null, annotations: [], selectedAnnotation: null, editing: false,
  ocrJob: null, saving: false, dirty: false, ocrRevision: 0,
};
let canvasTask;
let textLayer;
let displayedPage;
let viewport;
let renderId = 0;
let thumbnailObserver;
let gesture;
let pendingAnnotation;
let zoomTimer;
let zoomFrame;
let wheelZoom;

const current = () => state.source?.layout[state.index];
const status = (message) => { ui.status.textContent = message; };
const changes = () => JSON.stringify([state.source.layout, state.annotations, state.ocrRevision, state.source.outlineRevision]);
const updateDirty = () => { state.dirty = changes() !== state.source.savedState; };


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
  ui['move-up'].disabled = ui.previous.disabled;
  ui['move-down'].disabled = ui.next.disabled;
  for (const id of ['recognize', 'recognize-all', 'language', 'save', 'export-md']) {
    ui[id].disabled = !count || Boolean(state.ocrJob) || state.saving;
  }
  updateSelection();
  ui.dirty.hidden = !state.dirty;
  ui['page-count'].textContent = count;
  ui['page-number'].textContent = count ? (state.index + 1) + ' / ' + count : '— / —';
  ui.welcome.hidden = Boolean(count);
  ui.document.hidden = !count;
}

function setMode(mode) {
  state.mode = mode;
  const annotate = mode === 'annotate';
  ui['annotation-tools'].hidden = !annotate;
  for (const button of modes) {
    button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
    if (button.dataset.mode === 'annotate') button.setAttribute('aria-expanded', String(annotate));
  }
  if (annotate) showInspector('notes');
  setTool('select');
}

function setTool(tool) {
  cancelGesture();
  state.tool = tool;
  ui.marks.dataset.tool = state.mode === 'read' ? 'read' : tool;
  ui.marks.classList.toggle('drawing', !['read', 'select', 'text'].includes(ui.marks.dataset.tool));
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
  const notes = panel === 'notes';
  ui.notes.hidden = !notes;
  ui['ocr-panel'].hidden = notes;
  ui['notes-tab'].setAttribute('aria-pressed', String(notes));
  ui['ocr-tab'].setAttribute('aria-pressed', String(!notes));
}

ui['notes-tab'].onclick = () => showInspector('notes');
ui['ocr-tab'].onclick = () => showInspector('ocr');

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
    const items = [...(local.get(number) ?? []), ...(source.pdfAnnotations.get(number) ?? [])];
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
      if (!item.imported) {
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.textContent = '删除';
        remove.setAttribute('aria-label', '删除' + annotationLabel(item));
        remove.onclick = () => {
          state.annotations = state.annotations.filter(({ id }) => id !== item.id);
          if (state.selectedAnnotation === item) state.selectedAnnotation = null;
          updateDirty();
          controls();
          showMarks();
          showNotes();
        };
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

function showMarks() {
  if (!viewport) return;
  createAnnotationLayer(ui.marks, pageAnnotations(), viewport);
  updateAnnotationSelection();
}

function pageAnnotations() {
  const number = current().number;
  return [...(state.source.pdfAnnotations.get(number) ?? []),
    ...state.annotations.filter((item) => item.pageNumber === number)];
}

function annotationElement(container, id) {
  return container.querySelector(`[data-annotation-id="${CSS.escape(id)}"]`);
}

function updateAnnotationSelection() {
  const selected = state.selectedAnnotation?.id;
  for (const container of [ui.marks, ui.notes]) {
    for (const element of container.querySelectorAll('[data-annotation-id]')) {
      element.setAttribute('aria-pressed', String(element.dataset.annotationId === selected));
    }
  }
}

function selectAnnotation(item, { locate = false } = {}) {
  state.selectedAnnotation = item;
  updateAnnotationSelection();
  if (!locate) {
    showInspector('notes');
    annotationElement(ui.notes, item.id)?.scrollIntoView({ block: 'nearest' });
    return;
  }
  const index = state.source.layout.findIndex(({ number }) => number === item.pageNumber);
  pendingAnnotation = item;
  if (index !== state.index) goTo(index);
  else locateAnnotation();
}

function locateAnnotation() {
  const item = pendingAnnotation;
  if (!viewport || !item || item.pageNumber !== current().number) return;
  pendingAnnotation = null;
  const quad = item.quads?.[0];
  const [x1, y1, x2, y2] = quad ? [...quad.slice(0, 2), ...quad.slice(6, 8)] : item.rect;
  const point = viewport.convertToViewportPoint((x1 + x2) / 2, (y1 + y2) / 2);
  const paper = ui.paper.getBoundingClientRect();
  const stage = ui.stage.getBoundingClientRect();
  ui.stage.scrollBy(paper.left + point[0] * paper.width / viewport.width - stage.left - stage.width / 2,
    paper.top + point[1] * paper.height / viewport.height - stage.top - stage.height / 2);
}

function loadPageAnnotations(source, number) {
  if (!source.annotationLoads.has(number)) {
    const task = source.pdf.getPage(number).then(readAnnotations).then((items) => {
      source.pdfAnnotations.set(number, items);
    }).catch(() => { source.annotationReadFailed = true; });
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

async function renderText(id = renderId) {
  textLayer?.cancel();
  ui['text-layer'].replaceChildren();
  if (!viewport || !displayedPage) return;
  const layer = buildTextLayer(displayedPage, viewport, ui['text-layer'], state.source.ocr.get(current().number));
  textLayer = layer;
  try {
    await layer.render();
  } catch (error) {
    if (id === renderId && layer === textLayer) console.error('PDF text layer:', error);
  }
  updateSelection();
}

function selectedRange() {
  const selection = document.getSelection();
  if (!viewport || selection?.isCollapsed || !selection?.rangeCount) return null;
  const range = selection.getRangeAt(0);
  const layer = ui['text-layer'];
  return layer.contains(range.startContainer) && layer.contains(range.endContainer) ? range : null;
}

function selectedQuads(range) {
  const { bounds: paper, toPdf } = pageCoordinates();
  const quads = [];
  for (const rect of range.getClientRects()) {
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
  return quads;
}

function updateSelection() {
  textHighlight.classList.toggle('selection-ready', state.mode === 'annotate' && Boolean(selectedRange()));
}

document.addEventListener('selectionchange', () => {
  updateSelection();
  if (fitResizePending && !selectedRange()) scheduleFitResize();
});
textHighlight.onmousedown = (event) => event.preventDefault();
textHighlight.onclick = () => {
  const range = selectedRange();
  const text = range?.toString().trim();
  setTool('text');
  if (!text) return;
  const quads = selectedQuads(range);
  if (!quads.length) return;
  const rect = [Infinity, Infinity, -Infinity, -Infinity];
  for (const quad of quads) {
    for (let i = 0; i < quad.length; i += 2) {
      rect[0] = Math.min(rect[0], quad[i]);
      rect[1] = Math.min(rect[1], quad[i + 1]);
      rect[2] = Math.max(rect[2], quad[i]);
      rect[3] = Math.max(rect[3], quad[i + 1]);
    }
  }
  addMark('text', rect, { text, quads });
  document.getSelection().removeAllRanges();
  status('已高亮所选文字');
};

function pageCoordinates() {
  const bounds = ui.paper.getBoundingClientRect();
  const rx = viewport.width / bounds.width;
  const ry = viewport.height / bounds.height;
  return { bounds, rx, ry, toPdf: (x, y) => viewport.convertToPdfPoint(x * rx, y * ry) };
}

let outlineFromSelection;
function closeSelectionMenu() {
  ui['selection-menu'].hidden = true;
  outlineFromSelection = null;
}

ui.stage.addEventListener('contextmenu', (event) => {
  const range = selectedRange();
  const title = range?.toString().trim().replace(/\s+/gu, ' ');
  if (!title || !ui.paper.contains(event.target) || state.mode !== 'read') return;
  const quads = selectedQuads(range);
  if (!quads.length) return;
  event.preventDefault();
  outlineFromSelection = { source: state.source, title, target: { pageNumber: current().number, point: quads[0].slice(0, 2) } };
  const menu = ui['selection-menu'];
  menu.hidden = false;
  menu.style.left = Math.max(0, Math.min(event.clientX, window.innerWidth - menu.offsetWidth - 5)) + 'px';
  menu.style.top = Math.max(0, Math.min(event.clientY, window.innerHeight - menu.offsetHeight - 5)) + 'px';
  ui['add-outline'].focus({ preventScroll: true });
});

document.addEventListener('pointerdown', (event) => {
  if (!ui['selection-menu'].contains(event.target)) closeSelectionMenu();
});
ui.stage.addEventListener('scroll', closeSelectionMenu, { passive: true });
ui['selection-menu'].addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closeSelectionMenu();
});
ui['add-outline'].onclick = async () => {
  const selection = outlineFromSelection;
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

function sizePaper(width, height) {
  ui.paper.style.width = width + 'px';
  ui.paper.style.height = height + 'px';
}

function scrollToDestination(point) {
  if (!point) return;
  const topLeft = viewport.convertToPdfPoint(0, 0);
  const position = viewport.convertToViewportPoint(point[0] ?? topLeft[0], point[1] ?? topLeft[1]);
  const stage = ui.stage.getBoundingClientRect();
  const paper = ui.paper.getBoundingClientRect();
  ui.stage.scrollBy(paper.left + position[0] - stage.left - 34, paper.top + position[1] - stage.top - 36);
}

async function renderPage({ keepVisible = false, destination } = {}) {
  if (!state.source) return;
  const id = ++renderId;
  const source = state.source;
  const { number, rotation } = current();
  cancelGesture();
  canvasTask?.cancel();
  if (!keepVisible) {
    textLayer?.cancel();
    textLayer = null;
    ui['text-layer'].replaceChildren();
    viewport = null;
    displayedPage = null;
    updateSelection();
    ui.marks.replaceChildren();
    ui['paper-content'].querySelector('canvas')?.remove();
    ui['paper-content'].style.transform = '';
    showText();
  }
  try {
    const page = await source.pdf.getPage(number);
    if (id !== renderId) return;
    const natural = page.getViewport({ scale: 1, rotation: normalizeRotation(page.rotate + rotation) });
    const fit = Math.max(0.1, Math.min(
      (ui.stage.clientWidth - 68) / natural.width, (ui.stage.clientHeight - 60) / natural.height,
    ));
    const canvas = document.createElement('canvas');
    const result = paint(page, canvas, state.zoom ?? fit, rotation, {
      pixelRatio: Math.min(window.devicePixelRatio || 1, 2), annotations: true,
    });
    if (!keepVisible) sizePaper(result.viewport.width, result.viewport.height);
    ui.fit.textContent = state.zoom ? Math.round(state.zoom * 100) + '%' : '适合页面';
    canvasTask = result.task;
    await Promise.all([result.task.promise, loadPageAnnotations(source, number)]);
    if (id !== renderId) return;
    if (keepVisible && !state.zoom && selectedRange()) {
      fitResizePending = true;
      return;
    }
    cancelGesture();
    viewport = result.viewport;
    displayedPage = page;
    const content = ui['paper-content'];
    content.querySelector('canvas')?.remove();
    content.prepend(canvas);
    content.style.width = viewport.width + 'px';
    content.style.height = viewport.height + 'px';
    content.style.transform = '';
    sizePaper(viewport.width, viewport.height);
    void renderText(id);
    showMarks();
    scrollToDestination(destination);
    locateAnnotation();
    showNotes();
  } catch (error) {
    if (id === renderId) status('页面渲染失败。' + error.message);
  }
}

function buildPageList() {
  thumbnailObserver?.disconnect();
  ui.pages.replaceChildren();
  const source = state.source;
  thumbnailObserver = new IntersectionObserver((entries, observer) => {
    if (source !== state.source) return;
    for (const entry of entries) {
      if (!entry.isIntersecting || !entry.target.isConnected) continue;
      observer.unobserve(entry.target);
      const canvas = entry.target.querySelector('canvas');
      const { number, rotation } = source.layout[Number(entry.target.dataset.index)];
      source.pdf.getPage(number).then((page) => {
        if (!canvas.isConnected) return;
        const effective = normalizeRotation(page.rotate + rotation);
        const natural = page.getViewport({ scale: 1, rotation: effective });
        return paint(page, canvas, Math.min(87 / natural.width, 107 / natural.height), rotation,
          { pixelRatio: Math.min(window.devicePixelRatio || 1, 2) }).task.promise;
      }).catch(() => canvas.remove());
    }
  }, { root: ui.pages });
  source.layout.forEach((_, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'thumbnail';
    button.dataset.index = index;
    button.setAttribute('aria-label', '第 ' + (index + 1) + ' 页');
    const preview = document.createElement('div');
    preview.append(document.createElement('canvas'));
    const number = document.createElement('span');
    number.textContent = index + 1;
    button.append(preview, number);
    button.onclick = () => goTo(index);
    ui.pages.append(button);
    thumbnailObserver.observe(button);
  });
  selectThumbnail();
}

function selectThumbnail() {
  for (const button of ui.pages.querySelectorAll('button')) {
    if (Number(button.dataset.index) === state.index) {
      button.setAttribute('aria-current', 'page');
    } else {
      button.removeAttribute('aria-current');
    }
  }
}

function goTo(index, destination) {
  if (!state.source || index < 0 || index >= state.source.layout.length) return;
  stopZoom();
  closeSelectionMenu();
  state.index = index;
  if (pendingAnnotation?.pageNumber !== current().number) pendingAnnotation = null;
  selectThumbnail();
  controls();
  ui.stage.scrollTo(0, 0);
  void renderPage({ destination });
}

async function openFile(file) {
  if (!file || state.editing || state.saving || state.ocrJob) return;
  if (state.dirty && !window.confirm('另开文档会舍弃尚未导出的改动。继续打开？')) return;
  state.editing = true;
  let task;
  status('正在读取 ' + file.name);
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    task = loadPdf(bytes);
    const pdf = await task.promise;
    if (!pdf.numPages) throw new Error('文档没有页面');
    const previous = state.source;
    state.source = {
      bytes, pdf, task, name: file.name, ocr: new Map(),
      outline: null, outlineLoad: null, outlineRevision: 0,
      pdfAnnotations: new Map(), annotationLoads: new Map(), annotationsLoading: true,
      layout: Array.from({ length: pdf.numPages }, (_, index) => ({ number: index + 1, rotation: 0 })),
    };
    state.index = 0;
    state.annotations = [];
    state.selectedAnnotation = null;
    pendingAnnotation = null;
    state.ocrRevision = 0;
    state.zoom = null;
    state.source.savedState = changes();
    state.source.originalState = state.source.savedState;
    updateDirty();
    ui.filename.textContent = file.name;
    document.title = file.name + ' · 风雅颂';
    outlinePanel.load([]);
    showSidebar('pages');
    showInspector('notes');
    showNotes();
    setMode('read');
    controls();
    buildPageList();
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
  }
}

function editPage(direction) {
  const layout = state.source.layout;
  if (direction === 0) {
    current().rotation = (current().rotation + 90) % 360;
  } else {
    const next = state.index + direction;
    if (next < 0 || next >= layout.length) return;
    [layout[state.index], layout[next]] = [layout[next], layout[state.index]];
    state.index = next;
  }
  updateDirty();
  buildPageList();
  goTo(state.index);
  status(direction === 0 ? '已旋转当前页' : '已调整页面顺序');
}

function localPoint(event) {
  const { bounds, rx, ry } = pageCoordinates();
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
  const { preview, pointerId } = gesture;
  gesture = null;
  preview.remove();
  if (ui.marks.hasPointerCapture(pointerId)) ui.marks.releasePointerCapture(pointerId);
}

function addMark(kind, rect, details = {}) {
  const item = { id: crypto.randomUUID(), pageNumber: current().number, kind, rect, ...details };
  state.annotations.push(item);
  updateDirty();
  controls();
  showMarks();
  showNotes();
  selectAnnotation(item);
  status('已添加' + annotationLabel(item));
}

ui.paper.addEventListener('click', (event) => {
  const clicked = event.target.closest('[data-annotation-id]');
  if (!viewport || (!clicked && (selectedRange() || ui.marks.classList.contains('drawing')))) return;
  ui.marks.classList.add('hit-testing');
  const hits = new Set(document.elementsFromPoint(event.clientX, event.clientY)
    .map((element) => element.closest('[data-annotation-id]')?.dataset.annotationId)
    .filter(Boolean));
  ui.marks.classList.remove('hit-testing');
  const ids = [...hits];
  if (!ids.length) return;
  const index = ids.indexOf(state.selectedAnnotation?.id);
  const item = pageAnnotations().find(({ id }) => id === ids[(index + 1) % ids.length]);
  if (item) selectAnnotation(item);
});

ui.marks.addEventListener('keydown', (event) => {
  if (!['Enter', ' '].includes(event.key)) return;
  const item = pageAnnotations().find(({ id }) => id === event.target.dataset.annotationId);
  if (!item) return;
  event.preventDefault();
  selectAnnotation(item);
});

ui.marks.onpointerdown = (event) => {
  if (!viewport || !ui.marks.classList.contains('drawing') || event.button !== 0 || gesture ||
    event.target.closest('[data-annotation-id]')) return;
  document.getSelection().removeAllRanges();
  const from = localPoint(event);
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
      if (noteDialog.returnValue === 'save' && text) addMark('note', rect, { text });
    };
    noteDialog.showModal();
    return;
  }
  ui.marks.setPointerCapture(event.pointerId);
  const preview = drawingGroup(kind);
  ui.marks.querySelector('svg').append(preview);
  gesture = { kind, from, preview, pointerId: event.pointerId };
};
document.addEventListener('pointermove', (event) => {
  if (gesture?.pointerId !== event.pointerId) return;
  drawMark(gesture.preview, gesture.kind, gesture.from, localPoint(event));
});
document.addEventListener('pointerup', (event) => {
  if (gesture?.pointerId !== event.pointerId) return;
  const to = localPoint(event);
  const { kind, from } = gesture;
  cancelGesture();
  const dx = Math.abs(from[0] - to[0]);
  const dy = Math.abs(from[1] - to[1]);
  const rect = pdfRect(viewport, from, to);
  if (kind === 'line' ? Math.hypot(dx, dy) < 4 : dx < 4 || dy < 4) return;
  if (kind === 'line') {
    const line = [...viewport.convertToPdfPoint(...from), ...viewport.convertToPdfPoint(...to)];
    addMark(kind, rect, { line });
  } else {
    addMark(kind, rect);
  }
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

ui.save.onclick = async () => {
  const source = state.source;
  state.saving = true;
  controls();
  try {
    const snapshot = changes();
    const layout = structuredClone(source.layout);
    const annotations = structuredClone(state.annotations);
    const ocr = structuredClone(new Map([...source.ocr].filter(([, result]) => !result.native && result.text.trim())));
    const outline = source.outlineRevision ? structuredClone(source.outline) : undefined;
    const fontBytes = ocr.size ? new Uint8Array(await (await fetch(ocrFontUrl)).arrayBuffer()) : undefined;
    const contents = snapshot === source.originalState ? source.bytes
      : await exportPdf(source.bytes, layout, annotations, ocr, fontBytes, outline);
    const name = source.name.replace(/\.pdf$/i, '') + ' - 风雅颂.pdf';
    if (window.airsDesktop) {
      if (await window.airsDesktop.exportFile(name, contents, 'pdf')) {
        source.savedState = snapshot;
        updateDirty();
        status('已保存 PDF 副本');
      }
    } else {
      download(contents, 'application/pdf', name);
      status('已请求下载 PDF 副本');
    }
  } catch (error) {
    status('无法导出 PDF。' + error.message);
  } finally {
    state.saving = false;
    controls();
  }
};

function replaceOcrResult(source, number, result) {
  const previous = source.ocr.get(number);
  source.ocr.set(number, result);
  if ((!result.native && result.text) || (previous && !previous.native && previous.text)) {
    state.ocrRevision++;
    updateDirty();
    ui.dirty.hidden = !state.dirty;
  }
}

async function recognizePages(all, { exportMarkdown = false } = {}) {
  const source = state.source;
  if (!source || state.ocrJob || state.saving) return null;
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
    void renderText();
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
ui['ocr-result'].onchange = () => { void renderText(); };

ui['export-md'].onclick = async () => {
  const source = state.source;
  if (!source || state.saving || state.ocrJob) return;
  const report = await recognizePages(true, { exportMarkdown: true });
  if (!report || report.failed.length) return;
  state.saving = true;
  controls();
  try {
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

ui.releases.onclick = () => {
  if (window.airsDesktop) {
    void window.airsDesktop.openReleases().catch(() => status('无法打开下载页。'));
  } else {
    window.open('https://github.com/MCBT894/airs-odes/releases', '_blank', 'noopener,noreferrer');
  }
};
ui.previous.onclick = () => goTo(state.index - 1);
ui.next.onclick = () => goTo(state.index + 1);
ui.rotate.onclick = () => editPage(0);
ui['move-up'].onclick = () => editPage(-1);
ui['move-down'].onclick = () => editPage(1);
function stopZoom() {
  clearTimeout(zoomTimer);
  cancelAnimationFrame(zoomFrame);
  zoomFrame = null;
  wheelZoom = null;
}

ui.fit.onclick = () => {
  stopZoom();
  state.zoom = null;
  ui.stage.scrollTo(0, 0);
  void renderPage();
};

function previewZoom(multiplier, x, y) {
  if (!viewport) return;
  const previous = state.zoom ?? viewport.scale;
  const next = Math.max(0.15, Math.min(4, previous * multiplier));
  if (next === previous) return;
  const paper = ui.paper.getBoundingClientRect();
  const anchorX = Math.max(paper.left, Math.min(paper.right, x));
  const anchorY = Math.max(paper.top, Math.min(paper.bottom, y));
  const fractionX = (anchorX - paper.left) / paper.width;
  const fractionY = (anchorY - paper.top) / paper.height;
  state.zoom = next;
  renderId++;
  canvasTask?.cancel();
  closeSelectionMenu();
  const factor = next / viewport.scale;
  ui['paper-content'].style.transform = 'scale(' + factor + ')';
  sizePaper(viewport.width * factor, viewport.height * factor);
  const nextPaper = ui.paper.getBoundingClientRect();
  ui.stage.scrollBy(nextPaper.left + nextPaper.width * fractionX - anchorX,
    nextPaper.top + nextPaper.height * fractionY - anchorY);
  ui.fit.textContent = Math.round(next * 100) + '%';
  clearTimeout(zoomTimer);
  zoomTimer = setTimeout(() => { void renderPage({ keepVisible: true }); }, 125);
}

function buttonZoom(factor) {
  const stage = ui.stage.getBoundingClientRect();
  previewZoom(factor, stage.left + stage.width / 2, stage.top + stage.height / 2);
}

ui['zoom-in'].onclick = () => buttonZoom(1.25);
ui['zoom-out'].onclick = () => buttonZoom(0.8);
ui.stage.addEventListener('wheel', (event) => {
  if (!viewport || !(event.ctrlKey || event.metaKey)) return;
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
for (const button of tools) {
  if (button !== textHighlight) button.onclick = () => setTool(button.dataset.tool);
}
for (const button of document.querySelectorAll('[data-open]')) button.onclick = () => ui.file.click();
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
  void openFile(event.dataTransfer.files[0]);
});
window.addEventListener('beforeunload', (event) => {
  if (!state.dirty && !state.ocrJob) return;
  event.preventDefault();
  event.returnValue = '';
});
document.addEventListener('keydown', (event) => {
  if (ui['note-dialog'].open || ui['ocr-dialog'].open || /^(BUTTON|INPUT|SELECT|TEXTAREA)$/.test(event.target.tagName)) return;
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'o') {
    event.preventDefault();
    ui.file.click();
  } else if (state.source && event.key === 'ArrowLeft') {
    goTo(state.index - 1);
  } else if (state.source && event.key === 'ArrowRight') {
    goTo(state.index + 1);
  }
});
let resizeTimer;
let fitResizePending = false;
function scheduleFitResize() {
  if (!state.source || state.zoom) return;
  clearTimeout(resizeTimer);
  fitResizePending = true;
  resizeTimer = setTimeout(() => {
    if (selectedRange()) return;
    fitResizePending = false;
    if (!state.zoom) void renderPage({ keepVisible: true });
  }, 120);
}
new ResizeObserver(scheduleFitResize).observe(ui.stage);
controls();
