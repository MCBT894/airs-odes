export function setupPaneResize() {
  const workbench = document.querySelector('.workbench');
  const sides = [document.getElementById('shelf'), document.getElementById('inspector')];
  const stage = document.getElementById('stage');
  const handles = [...workbench.querySelectorAll('.pane-separator')];
  const names = ['left', 'right', 'reader'];
  const measurements = names.map((name) => {
    const probe = document.createElement('span');
    probe.className = 'pane-limit';
    probe.setAttribute('aria-hidden', 'true');
    probe.style.width = `var(--${name}-min)`;
    return workbench.appendChild(probe);
  });
  let drag;

  function limits(index) {
    const width = sides[index].getBoundingClientRect().width;
    const min = measurements[index].getBoundingClientRect().width;
    const spare = stage.getBoundingClientRect().width - measurements[2].getBoundingClientRect().width;
    return { width, min, max: Math.max(min, width + spare) };
  }

  function updateAria() {
    for (const [index, handle] of handles.entries()) {
      if (!handle.getClientRects().length) continue;
      const { width, min, max } = limits(index);
      handle.setAttribute('aria-valuemin', Math.round(min));
      handle.setAttribute('aria-valuemax', Math.round(max));
      handle.setAttribute('aria-valuenow', Math.round(width));
      handle.setAttribute('aria-valuetext', Math.round(width) + ' 像素');
    }
  }

  function resize(index, width) {
    const { min, max } = limits(index);
    workbench.style.setProperty(`--${names[index]}-size`, Math.round(Math.max(min, Math.min(max, width))) + 'px');
  }

  for (const [index, handle] of handles.entries()) {
    const direction = index === 0 ? 1 : -1;
    handle.onpointerdown = (event) => {
      if (event.button !== 0 || drag) return;
      drag = { id: event.pointerId, x: event.clientX, width: limits(index).width };
      handle.setPointerCapture(event.pointerId);
      workbench.classList.add('resizing');
    };
    handle.onpointermove = (event) => {
      if (drag?.id === event.pointerId) resize(index, drag.width + direction * (event.clientX - drag.x));
    };
    handle.onlostpointercapture = () => {
      drag = undefined;
      workbench.classList.remove('resizing');
    };
    handle.ondblclick = () => workbench.style.removeProperty(`--${names[index]}-size`);
    handle.onkeydown = (event) => {
      const { width, min, max } = limits(index);
      const step = (event.shiftKey ? 40 : 12) * direction;
      const target = { ArrowLeft: width - step, ArrowRight: width + step, Home: min, End: max }[event.key];
      if (target === undefined) return;
      event.preventDefault();
      resize(index, target);
    };
  }
  const observer = new ResizeObserver(updateAria);
  [...sides, stage].forEach((pane) => observer.observe(pane));
}
