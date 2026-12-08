import { findOutline, moveOutline } from './outline-model.js';

export function createOutlinePanel(element, { navigate, changed, announce }) {
  let entries = [];
  let active;
  let dragged;
  let indicator;
  const collapsed = new Set();

  function clearIndicator() {
    indicator?.removeAttribute('data-drop');
    indicator = null;
  }

  function focus(id) {
    for (const button of element.querySelectorAll('.outline-link')) {
      if (button.dataset.id === id) {
        button.focus({ preventScroll: true });
        return;
      }
    }
  }

  function move(id, target, placement) {
    if (!moveOutline(entries, id, target, placement)) return;
    if (placement === 'inside') collapsed.delete(target);
    changed();
    render();
    focus(id);
  }

  function handleKeys(event, item) {
    if (!event.altKey || !event.key.startsWith('Arrow')) return;
    const location = findOutline(entries, item.id);
    const previous = location.items[location.index - 1];
    const next = location.items[location.index + 1];
    const actions = {
      ArrowUp: [previous?.id, 'before'],
      ArrowDown: [next?.id, 'after'],
      ArrowRight: [previous?.id, 'inside'],
      ArrowLeft: [location.parent?.id, 'after'],
    };
    const [target, placement] = actions[event.key] ?? [];
    if (!placement) return;
    event.preventDefault();
    event.stopPropagation();
    if (target) move(item.id, target, placement);
  }

  function rowFor(item, depth) {
    const row = document.createElement('li');
    row.className = 'outline-row';
    row.style.setProperty('--depth', Math.min(depth, 12));
    row.draggable = true;
    const discloser = document.createElement('button');
    discloser.type = 'button';
    discloser.className = 'outline-toggle';
    const closed = collapsed.has(item.id);
    discloser.textContent = item.children.length ? (closed ? '›' : '⌄') : '·';
    discloser.disabled = !item.children.length;
    discloser.setAttribute('aria-label', (closed ? '展开 ' : '折叠 ') + item.title);
    if (item.children.length) discloser.setAttribute('aria-expanded', String(!closed));
    discloser.onclick = () => {
      if (closed) collapsed.delete(item.id);
      else collapsed.add(item.id);
      render();
      focus(item.id);
    };
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'outline-link';
    button.dataset.id = item.id;
    button.textContent = item.title;
    button.title = item.title;
    if (active === item.id) button.setAttribute('aria-current', 'location');
    button.onclick = () => {
      active = item.id;
      element.querySelector('[aria-current]')?.removeAttribute('aria-current');
      button.setAttribute('aria-current', 'location');
      navigate(item.target);
    };
    button.onkeydown = (event) => handleKeys(event, item);
    row.append(discloser, button);
    row.ondragstart = (event) => {
      dragged = item.id;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', item.title);
      element.classList.add('is-dragging');
    };
    row.ondragend = () => {
      dragged = null;
      clearIndicator();
      element.classList.remove('is-dragging');
    };
    row.ondragover = (event) => {
      const source = dragged && findOutline(entries, dragged);
      if (!source || dragged === item.id || findOutline(source.item.children, item.id)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      const rect = row.getBoundingClientRect();
      const position = (event.clientY - rect.top) / rect.height;
      clearIndicator();
      indicator = row;
      row.dataset.drop = position < 0.28 ? 'before' : position > 0.72 ? 'after' : 'inside';
    };
    row.ondrop = (event) => {
      event.preventDefault();
      if (dragged && indicator === row) move(dragged, item.id, row.dataset.drop);
      dragged = null;
      clearIndicator();
      element.classList.remove('is-dragging');
    };
    return row;
  }

  function render() {
    const list = document.createElement('ul');
    list.className = 'outline-list';
    function append(items, depth) {
      for (const item of items) {
        list.append(rowFor(item, depth));
        if (!collapsed.has(item.id)) append(item.children, depth + 1);
      }
    }
    append(entries, 0);
    const empty = document.createElement('p');
    empty.className = 'outline-empty';
    empty.textContent = '选中文本并右键添加大纲条目。';
    const rootDrop = document.createElement('div');
    rootDrop.className = 'outline-root-drop';
    rootDrop.textContent = '拖到这里移至顶层末尾';
    rootDrop.ondragover = (event) => {
      if (!dragged) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      clearIndicator();
      indicator = rootDrop;
      rootDrop.dataset.drop = 'inside';
    };
    rootDrop.ondrop = (event) => {
      event.preventDefault();
      if (dragged) move(dragged, null, 'after');
      dragged = null;
      clearIndicator();
      element.classList.remove('is-dragging');
    };
    element.replaceChildren(entries.length ? list : empty, rootDrop);
  }

  return {
    load(items) {
      entries = items;
      active = null;
      collapsed.clear();
      function capture(items) {
        for (const item of items) {
          if (!item.expanded) collapsed.add(item.id);
          capture(item.children);
        }
      }
      capture(entries);
      render();
    },
    added(item) {
      active = item.id;
      render();
      focus(item.id);
      element.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
      announce('已添加到大纲');
    },
  };
}
