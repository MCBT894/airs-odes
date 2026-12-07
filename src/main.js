import './style.css';
import { exportPdf, normalizeRotation } from './pdf-edit.js';
import { loadPdf, paint, recognize } from './pdf-view.js';

const byId = (id) => document.getElementById(id);
const ui = Object.fromEntries([
  'filename', 'dirty', 'file', 'pages', 'page-count', 'stage', 'welcome', 'document', 'paper', 'marks',
  'status', 'page-number', 'previous', 'next', 'save', 'rotate', 'move-up', 'move-down', 'zoom-in',
  'zoom-out', 'fit', 'language', 'recognize', 'ocr-label', 'ocr-result', 'export-text', 'notes',
  'note-dialog', 'note-text', 'releases',
].map((id) => [id, byId(id)]));
const modes = [...document.querySelectorAll('[data-mode]')];
const documentControls = [...document.querySelectorAll('[data-doc]')];
const state = {
  source: null, index: 0, mode: 'read', zoom: null, annotations: [], editing: false,
  ocrBusy: false, saving: false, dirty: false,
};
let canvasTask;
let viewport;
let renderId = 0;
let thumbnailObserver;
let gesture;
let existingNotes = [];

const current = () => state.source?.layout[state.index];
const status = (message) => { ui.status.textContent = message; };
const changes = () => JSON.stringify([state.source.layout, state.annotations]);
const updateDirty = () => { state.dirty = changes() !== state.source.savedState; };

function controls() {
  const count = state.source?.layout.length ?? 0;
  documentControls.forEach((element) => { element.disabled = !count; });
  ui.previous.disabled = !count || state.index === 0;
  ui.next.disabled = !count || state.index === count - 1;
  ui['move-up'].disabled = ui.previous.disabled;
  ui['move-down'].disabled = ui.next.disabled;
  ui.recognize.disabled = !count || state.ocrBusy;
  ui.save.disabled = !count || state.saving;
  ui.dirty.hidden = !state.dirty;
  ui['page-count'].textContent = count;
  ui['page-number'].textContent = count ? (state.index + 1) + ' / ' + count : '— / —';
  ui.welcome.hidden = Boolean(count);
  ui.document.hidden = !count;
}

function setMode(mode) {
  cancelGesture();
  state.mode = mode;
  ui.marks.dataset.mode = mode;
  for (const button of modes) button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
  if (state.source) status({
    read: '阅读模式',
    highlight: '在页面上拖出需要高亮的区域',
    note: '点击页面上的位置添加便签',
  }[mode]);
}

function showText() {
  const text = state.source?.ocr.get(current().number);
  ui['ocr-result'].value = text ?? '';
  for (const id of ['ocr-label', 'ocr-result', 'export-text']) ui[id].hidden = text === undefined;
  ui['export-text'].disabled = !text?.trim();
}

function showNotes() {
  ui.notes.replaceChildren();
  const local = state.annotations.filter((item) => item.pageNumber === current()?.number);
  for (const item of [...local, ...existingNotes]) {
    const row = document.createElement('div');
    row.className = 'note-row';
    const content = document.createElement('p');
    content.textContent = item.text || '区域高亮';
    row.append(content);
    if (item.id) {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = '删除';
      remove.setAttribute('aria-label', '删除' + (item.kind === 'note' ? '便签' : '高亮'));
      remove.onclick = () => {
        state.annotations = state.annotations.filter(({ id }) => id !== item.id);
        updateDirty();
        controls();
        showMarks();
        showNotes();
      };
      row.append(remove);
    }
    ui.notes.append(row);
  }
  if (!ui.notes.childElementCount) {
    const empty = document.createElement('p');
    empty.textContent = state.source ? '本页暂无批注。' : '打开 PDF 后查看本页批注。';
    ui.notes.append(empty);
  }
}

function showMarks() {
  ui.marks.replaceChildren();
  if (!viewport) return;
  for (const mark of state.annotations.filter((item) => item.pageNumber === current().number)) {
    const [left, bottom, right, top] = mark.rect;
    const [x1, y1] = viewport.convertToViewportPoint(left, bottom);
    const [x2, y2] = viewport.convertToViewportPoint(right, top);
    const element = document.createElement('div');
    element.className = 'mark ' + mark.kind;
    if (mark.kind === 'note') {
      element.textContent = '✎';
      element.title = mark.text;
    }
    Object.assign(element.style, {
      left: Math.min(x1, x2) + 'px', top: Math.min(y1, y2) + 'px',
      width: Math.abs(x2 - x1) + 'px', height: Math.abs(y2 - y1) + 'px',
    });
    ui.marks.append(element);
  }
}

async function renderPage() {
  if (!state.source) return;
  const id = ++renderId;
  const source = state.source;
  const { number, rotation } = current();
  cancelGesture();
  canvasTask?.cancel();
  viewport = null;
  existingNotes = [];
  ui.marks.replaceChildren();
  ui.paper.querySelector('canvas')?.remove();
  showNotes();
  showText();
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
    ui.paper.prepend(canvas);
    ui.fit.textContent = state.zoom ? Math.round(state.zoom * 100) + '%' : '适合页面';
    canvasTask = result.task;
    await result.task.promise;
    if (id !== renderId) return;
    viewport = result.viewport;
    showMarks();
    const annotations = await page.getAnnotations();
    if (id !== renderId) return;
    existingNotes = annotations.filter((item) => item.subtype === 'Highlight' || item.subtype === 'Text')
      .map((item) => ({ text: item.contentsObj?.str || (item.subtype === 'Text' ? '便签' : '区域高亮') }));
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

function goTo(index) {
  if (!state.source || index < 0 || index >= state.source.layout.length) return;
  state.index = index;
  selectThumbnail();
  controls();
  ui.stage.scrollTo(0, 0);
  void renderPage();
}

async function openFile(file) {
  if (!file || state.editing || state.saving) return;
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
      layout: Array.from({ length: pdf.numPages }, (_, index) => ({ number: index + 1, rotation: 0 })),
    };
    state.index = 0;
    state.annotations = [];
    state.zoom = null;
    state.source.savedState = changes();
    state.source.originalState = state.source.savedState;
    updateDirty();
    ui.filename.textContent = file.name;
    document.title = file.name + ' · 风雅颂';
    setMode('read');
    controls();
    buildPageList();
    goTo(0);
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
  const rect = ui.marks.getBoundingClientRect();
  return [
    Math.max(0, Math.min(rect.width, event.clientX - rect.left)),
    Math.max(0, Math.min(rect.height, event.clientY - rect.top)),
  ];
}

function pdfRect(view, [x1, y1], [x2, y2]) {
  const [a, b] = view.convertToPdfPoint(x1, y1);
  const [c, d] = view.convertToPdfPoint(x2, y2);
  return [Math.min(a, c), Math.min(b, d), Math.max(a, c), Math.max(b, d)];
}

function cancelGesture() {
  gesture?.preview.remove();
  gesture = null;
}

function addMark(kind, rect, text = '') {
  state.annotations.push({ id: crypto.randomUUID(), pageNumber: current().number, kind, rect, text });
  updateDirty();
  controls();
  showMarks();
  showNotes();
  status(kind === 'note' ? '已添加便签' : '已添加区域高亮');
}

ui.marks.onpointerdown = (event) => {
  if (!viewport || state.mode === 'read' || event.button !== 0 || gesture) return;
  const from = localPoint(event);
  if (state.mode === 'note') {
    const size = Math.min(23 * viewport.scale, viewport.width, viewport.height);
    const x = Math.min(from[0], viewport.width - size);
    const y = Math.min(from[1], viewport.height - size);
    const rect = pdfRect(viewport, [x, y], [x + size, y + size]);
    const noteDialog = ui['note-dialog'];
    noteDialog.returnValue = 'cancel';
    ui['note-text'].value = '';
    noteDialog.onclose = () => {
      const text = ui['note-text'].value.trim();
      if (noteDialog.returnValue === 'save' && text) addMark('note', rect, text);
    };
    noteDialog.showModal();
    return;
  }
  ui.marks.setPointerCapture(event.pointerId);
  const preview = document.createElement('div');
  preview.className = 'mark highlight';
  ui.marks.append(preview);
  gesture = { from, preview, pointerId: event.pointerId };
};
document.addEventListener('pointermove', (event) => {
  if (gesture?.pointerId !== event.pointerId) return;
  const [x, y] = localPoint(event);
  const [left, top] = gesture.from;
  Object.assign(gesture.preview.style, {
    left: Math.min(left, x) + 'px', top: Math.min(top, y) + 'px',
    width: Math.abs(left - x) + 'px', height: Math.abs(top - y) + 'px',
  });
});
document.addEventListener('pointerup', (event) => {
  if (gesture?.pointerId !== event.pointerId) return;
  const [x, y] = localPoint(event);
  const [left, top] = gesture.from;
  cancelGesture();
  if (Math.abs(left - x) >= 4 && Math.abs(top - y) >= 4) {
    addMark('highlight', pdfRect(viewport, [left, top], [x, y]));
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
    const contents = snapshot === source.originalState ? source.bytes : await exportPdf(source.bytes, layout, annotations);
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

ui.recognize.onclick = async () => {
  const source = state.source;
  const { number, rotation } = current();
  state.ocrBusy = true;
  controls();
  status('正在准备 OCR');
  try {
    const page = await source.pdf.getPage(number);
    const text = await recognize(page, rotation, ui.language.value, ({ progress, status: phase }) => {
      if (state.source === source && phase === 'recognizing text') {
        status('正在识别 · ' + Math.round(progress * 100) + '%');
      }
    });
    if (text) source.ocr.set(number, text);
    if (state.source === source) {
      showText();
      status(text ? '文字识别完成' : '当前页未识别到文字');
    }
  } catch (error) {
    if (state.source === source) status('OCR 失败。' + (error.message || String(error)));
  } finally {
    state.ocrBusy = false;
    controls();
  }
};

ui['ocr-result'].oninput = () => {
  const text = ui['ocr-result'].value;
  state.source.ocr.set(current().number, text);
  ui['export-text'].disabled = !text.trim();
};

ui['export-text'].onclick = async () => {
  const contents = state.source.ocr.get(current().number);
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
ui.fit.onclick = () => { state.zoom = null; void renderPage(); };
function zoom(multiplier) {
  state.zoom = Math.max(0.15, Math.min(4, (viewport?.scale ?? state.zoom ?? 1) * multiplier));
  void renderPage();
}
ui['zoom-in'].onclick = () => zoom(1.25);
ui['zoom-out'].onclick = () => zoom(0.8);
for (const button of modes) button.onclick = () => setMode(button.dataset.mode);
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
  if (!state.dirty) return;
  event.preventDefault();
  event.returnValue = '';
});
document.addEventListener('keydown', (event) => {
  if (ui['note-dialog'].open || /^(BUTTON|INPUT|SELECT|TEXTAREA)$/.test(event.target.tagName)) return;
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
new ResizeObserver(() => {
  if (!state.source || state.zoom) return;
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(renderPage, 120);
}).observe(ui.stage);
controls();
