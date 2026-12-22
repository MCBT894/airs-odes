import './tabs.css';

const api = window.airsTabs;
const strip = document.querySelector('.tabs');
const detach = document.getElementById('detach-window');
let active;
let drag;

const updateProgress = document.getElementById('update-progress');
api.onUpdateProgress(label => {
  updateProgress.textContent = label;
  updateProgress.hidden = !label;
});

api.onTabs(({ tabs, selected }) => {
  const focused = document.activeElement?.closest('[data-id]');
  const focusedClose = focused?.querySelector('.tab-close') === document.activeElement;
  const focusedId = Number(focused?.dataset.id);
  active = selected;
  detach.disabled = !tabs.find(({ id }) => id === active)?.name;
  strip.replaceChildren(...tabs.map(({ id, name, dirty }) => {
    const item = document.createElement('div');
    item.className = 'tab-item';
    item.dataset.id = id;
    const label = name || 'PDF 工作台';
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.className = 'tab';
    tab.role = 'tab';
    tab.setAttribute('aria-selected', String(id === active));
    tab.tabIndex = id === active ? 0 : -1;
    tab.textContent = (dirty ? '● ' : '') + label;
    tab.title = dirty ? label + '（未导出改动）' : label;
    tab.onclick = () => void api.select(id);
    tab.onpointerdown = (event) => {
      if (!name || event.button !== 0) return;
      drag = { id, pointer: event.pointerId, x: event.clientX, y: event.clientY };
      strip.setPointerCapture(event.pointerId);
    };
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'tab-close';
    close.textContent = '×';
    close.setAttribute('aria-label', '关闭 ' + label);
    close.onclick = () => void api.close(id);
    item.append(tab, close);
    return item;
  }));
  const selectedTab = strip.querySelector(`[data-id="${active}"] .tab`);
  selectedTab?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  if (focused) {
    const target = strip.querySelector(`[data-id="${focusedId}"] ${focusedClose ? '.tab-close' : '.tab'}`);
    (target ?? selectedTab)?.focus({ preventScroll: true });
  }
});

function outside(x, y) {
  const { right, bottom } = document.body.getBoundingClientRect();
  return x < -12 || x > right + 12 || y < -12 || y > bottom + 22;
}

function cancelDrag() {
  drag = undefined;
  document.body.classList.remove('detaching');
}

strip.onpointermove = (event) => {
  if (drag?.pointer !== event.pointerId) return;
  document.body.classList.toggle('detaching', outside(event.clientX, event.clientY));
};
strip.onpointerup = (event) => {
  if (drag?.pointer !== event.pointerId) return;
  const { id, x, y } = drag;
  cancelDrag();
  const distance = Math.hypot(event.clientX - x, event.clientY - y);
  if (distance >= 24 && outside(event.clientX, event.clientY)) void api.detach(id, true);
  else if (distance < 12) void api.select(id);
};
strip.onlostpointercapture = cancelDrag;
strip.onpointercancel = cancelDrag;
strip.onkeydown = (event) => {
  if (event.key === 'Escape') cancelDrag();
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  const tabs = [...strip.querySelectorAll('.tab')];
  const index = tabs.indexOf(event.target);
  if (index < 0) return;
  event.preventDefault();
  const next = { ArrowLeft: (index + tabs.length - 1) % tabs.length, ArrowRight: (index + 1) % tabs.length,
    Home: 0, End: tabs.length - 1 }[event.key];
  tabs[next].focus();
  void api.select(Number(tabs[next].parentElement.dataset.id), true);
};

detach.onclick = () => void api.detach(active, false);
document.getElementById('new-window').onclick = () => void api.newWindow();
