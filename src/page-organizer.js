import { observePagePreviews } from './pdf-view.js';

export function createPageOrganizer(panel, { navigate, move, perform }) {
  const list = panel.querySelector('.organizer-pages');
  const summary = panel.querySelector('.organizer-summary');
  const buttons = [...panel.querySelectorAll('[data-page-action]')];
  const rows = new Map();
  const selected = new Set();
  let source;
  let observer;
  let current;
  let anchor;
  let busy;
  let copiedCount;
  let dragged;
  let indicator;
  let needsReveal = true;

  function update() {
    const count = selected.size;
    summary.textContent = '已选 ' + count + ' / ' + rows.size + ' 页';
    for (const button of buttons) {
      const action = button.dataset.pageAction;
      if (action === 'all') button.textContent = count === rows.size ? '取消全选' : '全选';
      button.disabled = busy || !rows.size || (action === 'paste' ? !copiedCount :
        !['all', 'blank', 'insert'].includes(action) && (!count || action === 'remove' && count === rows.size));
    }
    for (const [number, { row, preview, checkbox }] of rows) {
      const checked = selected.has(number);
      row.classList.toggle('selected', checked);
      preview.setAttribute('aria-pressed', String(checked));
      checkbox.checked = checked;
      preview.draggable = !busy;
      checkbox.disabled = busy;
    }
  }

  function select(number, { extend = false, toggle = false } = {}) {
    if (busy) return;
    const numbers = [...rows.keys()];
    const start = numbers.indexOf(anchor);
    const end = numbers.indexOf(number);
    if (!toggle) selected.clear();
    if (extend && start >= 0) {
      for (const value of numbers.slice(Math.min(start, end), Math.max(start, end) + 1)) selected.add(value);
    } else {
      if (toggle && selected.has(number)) selected.delete(number);
      else selected.add(number);
      anchor = number;
    }
    update();
  }

  function run(action, { toggleAll = true } = {}) {
    if (buttons.find((button) => button.dataset.pageAction === action)?.disabled) return;
    if (action === 'all') {
      if (toggleAll && selected.size === rows.size) selected.clear();
      else for (const number of rows.keys()) selected.add(number);
      anchor = null;
      update();
    } else {
      void perform(action, [...rows.keys()].filter((number) => selected.has(number)));
    }
  }

  for (const button of buttons) button.onclick = () => run(button.dataset.pageAction);
  panel.addEventListener('keydown', (event) => {
    const key = event.key.toLowerCase();
    const modifier = event.metaKey || event.ctrlKey;
    const action = modifier ? ({ a: 'all', c: 'copy', d: 'duplicate', v: 'paste' })[key]
      : ['delete', 'backspace'].includes(key) ? 'remove' : undefined;
    if (action) {
      event.preventDefault();
      if (!event.repeat) run(action, { toggleAll: false });
    }
  });

  function clearDrop() {
    indicator?.removeAttribute('data-drop');
    indicator = null;
  }

  function dropTarget(event) {
    const row = event.target.closest('.organizer-page') ?? list.lastElementChild;
    const box = row.getBoundingClientRect();
    return { row, after: event.clientY >= box.top + box.height / 2 };
  }

  list.addEventListener('dragover', (event) => {
    if (!dragged || busy) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const { row, after } = dropTarget(event);
    clearDrop();
    indicator = row;
    row.dataset.drop = after ? 'after' : 'before';
  });
  list.addEventListener('dragleave', (event) => {
    if (!list.contains(event.relatedTarget)) clearDrop();
  });
  list.addEventListener('drop', (event) => {
    if (!dragged || busy) return;
    event.preventDefault();
    const { row, after } = dropTarget(event);
    const numbers = dragged;
    dragged = null;
    clearDrop();
    move(numbers, Number(row.dataset.page), after);
  });
  list.addEventListener('dragend', () => {
    dragged = null;
    clearDrop();
  });

  function activate(number, reveal = false) {
    if (current === number && !reveal) return;
    rows.get(current)?.preview.removeAttribute('aria-current');
    current = number;
    const entry = rows.get(number);
    entry?.preview.setAttribute('aria-current', 'page');
    if (!panel.hidden) entry?.row.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function rebuild(nextSource, active, selection) {
    observer?.disconnect();
    dragged = null;
    clearDrop();
    const focused = document.activeElement?.closest('.organizer-page');
    const focusNumber = Number(focused?.dataset.page);
    const focusCheckbox = focused && document.activeElement.type === 'checkbox';
    const scroll = list.scrollTop;
    if (source !== nextSource || selection) {
      selected.clear();
      for (const number of selection ?? []) selected.add(number);
      anchor = selection?.[0];
    }
    source = nextSource;
    rows.clear();
    const fragment = document.createDocumentFragment();
    const { layout } = source;
    observer = observePagePreviews(list, source, 52, 64);
    for (const [index, { number, rotation }] of layout.entries()) {
      const row = document.createElement('li');
      row.className = 'organizer-page';
      row.dataset.page = number;
      row.dataset.rotation = rotation;
      const label = '第 ' + (index + 1) + ' 页';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.setAttribute('aria-label', '选择' + label);
      checkbox.onclick = (event) => select(number, { toggle: !event.shiftKey, extend: event.shiftKey });
      const preview = document.createElement('button');
      preview.type = 'button';
      const image = document.createElement('span');
      image.className = 'organizer-preview';
      const canvas = document.createElement('canvas');
      canvas.setAttribute('aria-hidden', 'true');
      image.append(canvas);
      preview.append(image, label);
      preview.onclick = (event) => {
        if (event.shiftKey || event.metaKey || event.ctrlKey) {
          select(number, { extend: event.shiftKey, toggle: event.metaKey || event.ctrlKey });
        } else {
          select(number);
          navigate(index);
        }
      };
      preview.ondragstart = (event) => {
        if (busy) {
          event.preventDefault();
          return;
        }
        if (!selected.has(number)) select(number);
        dragged = layout.filter((page) => selected.has(page.number)).map((page) => page.number);
        event.dataTransfer.setData('application/x-airs-pages', String(number));
        event.dataTransfer.effectAllowed = 'move';
      };
      row.append(checkbox, preview);
      rows.set(number, { row, preview, checkbox });
      fragment.append(row);
      observer.observe(row);
    }
    for (const number of selected) if (!rows.has(number)) selected.delete(number);
    list.replaceChildren(fragment);
    list.scrollTop = scroll;
    update();
    activate(active, true);
    needsReveal = panel.hidden;
    if (focused) {
      const entry = rows.get(focusNumber) ?? rows.get(active);
      (focusCheckbox ? entry?.checkbox : entry?.preview)?.focus({ preventScroll: true });
    }
  }

  return {
    clear() {
      observer?.disconnect();
      rows.clear();
      selected.clear();
      source = anchor = null;
      list.replaceChildren();
    },
    selected: () => [...selected],
    rebuild,
    show(nextSource, active) {
      if (source !== nextSource) rebuild(nextSource, active);
      else if (needsReveal) activate(active, true);
      needsReveal = false;
    },
    sync(active, isBusy, clipboardSize) {
      if (busy !== isBusy || copiedCount !== clipboardSize) {
        busy = isBusy;
        copiedCount = clipboardSize;
        update();
      }
      if (panel.hidden) needsReveal = true;
      else activate(active);
    },
  };
}
