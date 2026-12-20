import { fitPage, orient } from './page-size.js';
import { buildTextLayer, paint } from './pdf-view.js';
import { normalizeRotation } from './pdf-edit.js';
import { createAnnotationLayer } from './annotation-layer.js';

export function createContinuousView(stage, container, source, firstPage, options) {
  const byNumber = new Map();
  const nearby = new Set();
  const mounted = new Set();
  const measured = new Map();
  const first = firstPage.getViewport({ scale: 1 });
  let ordered = [];
  let scale;
  let fitWidth = !options.initialScale;
  let timer;
  let resizeFrame;
  let scrollFrame;
  let measureFrame;
  let scrollTarget;
  let navigation = 0;
  let disposed = false;

  function makeFrame(number) {
    const paper = document.createElement('section');
    paper.className = 'paper';
    paper.dataset.page = number;
    const content = paper.appendChild(document.createElement('div'));
    content.className = 'paper-content';
    const text = content.appendChild(document.createElement('div'));
    text.className = 'textLayer';
    const marks = content.appendChild(document.createElement('div'));
    marks.className = 'marks';
    const frame = { number, paper, content, text, marks, page: number === 1 ? firstPage : null };
    byNumber.set(number, frame);
    observer.observe(paper);
    return frame;
  }

  function dimensions(frame) {
    const rotation = frame.rotation ?? 0;
    const natural = frame.page?.getViewport({ scale: 1, rotation: normalizeRotation(frame.page.rotate + rotation) }) ?? first;
    const sheet = frame.size ? orient(frame.size, (frame.page?.rotate ?? 0) + rotation) : natural;
    frame.fit = fitPage(natural, sheet);
    frame.naturalWidth = sheet.width;
    frame.paper.style.setProperty('--page-width', sheet.width + 'px');
    frame.paper.style.setProperty('--page-height', sheet.height + 'px');
    frame.content.style.left = 'calc(' + frame.fit.x + 'px * var(--document-scale))';
    frame.content.style.top = 'calc(' + frame.fit.y + 'px * var(--document-scale))';
  }

  function pageAt(y) {
    let low = 0;
    let high = ordered.length - 1;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      const { paper } = ordered[middle];
      const next = ordered[middle + 1].paper.offsetTop;
      if (y < (paper.offsetTop + paper.offsetHeight + next) / 2) high = middle;
      else low = middle + 1;
    }
    return ordered[low];
  }

  function anchor(x, y) {
    const box = stage.getBoundingClientRect();
    const frame = pageAt(stage.scrollTop + (y ?? box.top + box.height / 2) - box.top);
    if (!frame) return null;
    const rect = frame.paper.getBoundingClientRect();
    const clientX = x ?? box.left + box.width / 2;
    const clientY = y ?? box.top + box.height / 2;
    return { frame, clientX, clientY, x: (clientX - rect.left) / rect.width, y: (clientY - rect.top) / rect.height };
  }

  function restore(position) {
    if (!position || disposed) return;
    const rect = position.frame.paper.getBoundingClientRect();
    stage.scrollBy(rect.left + rect.width * position.x - position.clientX,
      rect.top + rect.height * position.y - position.clientY);
    if (scrollTarget !== undefined) scrollTarget = stage.scrollTop;
  }

  function load(frame) {
    if (frame.page) return Promise.resolve(frame.page);
    frame.loading ??= source.pdf.getPage(frame.number).then((page) => {
      if (disposed || frame.page) return page;
      const position = anchor();
      frame.page = page;
      dimensions(frame);
      restoreLayout(position);
      return page;
    });
    return frame.loading;
  }

  function refreshMarks(number) {
    const frame = byNumber.get(number);
    if (!frame?.viewport) return;
    createAnnotationLayer(frame.marks, options.annotations(number), frame.viewport, options.selected());
  }

  function refreshText(number) {
    const frame = byNumber.get(number);
    if (!frame?.viewport) return;
    frame.textTask?.cancel();
    frame.text.replaceChildren();
    const task = buildTextLayer(frame.page, frame.viewport, frame.text, source.ocr.get(number));
    frame.textTask = task;
    void task.render().catch((error) => {
      if (!disposed && frame.textTask === task && error.name !== 'AbortException') console.error('PDF text layer:', error);
    });
  }

  function unmount(frame) {
    frame.render = null;
    frame.canvasTask?.cancel();
    frame.canvasTask = null;
    frame.textTask?.cancel();
    frame.textTask = null;
    frame.canvas?.remove();
    frame.canvas = null;
    frame.viewport = null;
    frame.text.replaceChildren();
    frame.marks.replaceChildren();
  }

  function render(frame) {
    if (frame.render?.scale === scale || frame.viewport?.scale === scale * frame.fit.scale && !frame.invalid) return;
    if (frame.viewport && options.keep(frame)) return;
    frame.canvasTask?.cancel();
    const request = { scale, rotation: frame.rotation };
    frame.render = request;
    void load(frame).then(async (page) => {
      if (frame.render !== request || disposed) return;
      const canvas = document.createElement('canvas');
      const result = paint(page, canvas, request.scale * frame.fit.scale, request.rotation, {
        pixelRatio: Math.min(window.devicePixelRatio || 1, 2), annotations: true,
      });
      frame.canvasTask = result.task;
      await Promise.all([result.task.promise, options.loadAnnotations(frame.number)]);
      if (frame.render !== request || disposed || frame.viewport && options.keep(frame)) return;
      frame.canvas?.remove();
      frame.canvas = canvas;
      frame.viewport = result.viewport;
      frame.invalid = false;
      frame.content.prepend(canvas);
      frame.content.style.width = result.viewport.width + 'px';
      frame.content.style.height = result.viewport.height + 'px';
      frame.content.style.setProperty('--rendered-scale', request.scale);
      options.applyTool(frame);
      refreshText(frame.number);
      refreshMarks(frame.number);
    }).catch((error) => {
      if (frame.render === request && !disposed && error.name !== 'RenderingCancelledException') options.error(frame.number, error);
    }).finally(() => {
      if (frame.render === request) {
        frame.render = null;
        frame.canvasTask = null;
      }
    });
  }

  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const frame = byNumber.get(Number(entry.target.dataset.page));
      if (frame?.paper !== entry.target) continue;
      if (entry.isIntersecting) {
        nearby.add(frame);
        mounted.add(frame);
        render(frame);
      } else {
        nearby.delete(frame);
        if (!options.keep(frame)) {
          unmount(frame);
          mounted.delete(frame);
        }
      }
    }
  }, { root: stage, rootMargin: '480px 0px' });

  function refresh() {
    for (const frame of nearby) render(frame);
    for (const frame of mounted) {
      if (!nearby.has(frame) && !options.keep(frame)) unmount(frame);
      if (!frame.viewport && !frame.render) mounted.delete(frame);
    }
  }

  function setLayout(layout) {
    let position = anchor();
    const included = new Set(layout.map(({ number }) => number));
    for (const [number, frame] of byNumber) {
      if (included.has(number)) continue;
      observer.unobserve(frame.paper);
      unmount(frame);
      nearby.delete(frame);
      mounted.delete(frame);
      measured.delete(frame);
      byNumber.delete(number);
      if (position?.frame === frame) position = null;
    }
    ordered = layout.map(({ number, rotation, size }, index) => {
      const frame = byNumber.get(number) ?? makeFrame(number);
      if (frame.rotation !== rotation || frame.size !== size) {
        frame.size = size;
        frame.rotation = rotation;
        unmount(frame);
        dimensions(frame);
      }
      frame.index = index;
      frame.paper.setAttribute('aria-label', '第 ' + (index + 1) + ' 页');
      return frame;
    });
    const fragment = document.createDocumentFragment();
    for (const { paper } of ordered) fragment.append(paper);
    container.replaceChildren(fragment);
    restoreLayout(position);
    refresh();
  }

  function setScale(next, position) {
    if (next === scale) return;
    scale = next;
    container.style.setProperty('--document-scale', scale);
    restore(position);
    clearTimeout(timer);
    timer = setTimeout(refresh, 120);
  }

  function widthScale() {
    const width = ordered.reduce((widest, frame) => Math.max(widest, frame.naturalWidth), 0);
    return Math.max(0.1, (stage.clientWidth - 68) / width);
  }

  function restoreLayout(position) {
    const next = fitWidth ? widthScale() : scale;
    if (next !== scale) setScale(next, position);
    else restore(position);
  }

  function fit() {
    fitWidth = true;
    restoreLayout(anchor());
    options.zoom(null);
  }

  const resize = new ResizeObserver(() => {
    if (!fitWidth || disposed) return;
    cancelAnimationFrame(resizeFrame);
    resizeFrame = requestAnimationFrame(() => {
      if (fitWidth && !disposed) restoreLayout(anchor());
    });
  });

  function scroll() {
    if (scrollTarget === stage.scrollTop) return;
    scrollTarget = undefined;
    navigation++;
    cancelAnimationFrame(scrollFrame);
    scrollFrame = requestAnimationFrame(() => {
      if (scrollTarget !== undefined) return;
      const center = stage.scrollTop + stage.clientHeight / 2;
      if (stage.scrollTop <= 1) options.active(0);
      else if (stage.scrollTop + stage.clientHeight >= stage.scrollHeight - 1) options.active(ordered.length - 1);
      else options.active(pageAt(center).index);
    });
  }

  async function goTo(index, { point, center = false } = {}) {
    const frame = ordered[index];
    if (!frame) return;
    const request = ++navigation;
    cancelAnimationFrame(scrollFrame);
    scrollTarget = stage.scrollTop;
    options.active(index);
    function jump(viewport) {
      if (disposed || request !== navigation) return;
      const stageBox = stage.getBoundingClientRect();
      const paper = frame.paper.getBoundingClientRect();
      const [x0, y0] = viewport?.convertToPdfPoint(0, 0) ?? [];
      const [x, y] = point && viewport ? viewport.convertToViewportPoint(point[0] ?? x0, point[1] ?? y0) : [0, 0];
      stage.scrollBy(paper.left - stageBox.left + x + (point ? frame.fit.x * scale : 0) - (center ? stageBox.width / 2 : 34),
        paper.top - stageBox.top + y + (point ? frame.fit.y * scale : 0) - (center ? stageBox.height / 2 : 30));
      scrollTarget = stage.scrollTop;
      mounted.add(frame);
      render(frame);
    }
    if (!point) {
      jump();
    } else {
      try {
        const page = await load(frame);
        jump(page.getViewport({ scale: scale * frame.fit.scale, rotation: normalizeRotation(page.rotate + frame.rotation) }));
      } catch (error) {
        if (!disposed && request === navigation) options.error(frame.number, error);
      }
    }
  }

  if (options.initialScale) setScale(options.initialScale);
  setLayout(source.layout);
  if (fitWidth) fit();
  else options.zoom(scale);
  resize.observe(stage);
  stage.addEventListener('scroll', scroll, { passive: true });

  return {
    frameAt(node) {
      const element = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
      return byNumber.get(Number(element?.closest('.paper')?.dataset.page));
    },
    get frames() { return ordered; },
    get customScale() { return fitWidth ? undefined : scale; },
    fit, goTo, refresh, refreshMarks, refreshText, setLayout,
    measure(page) {
      const frame = byNumber.get(page.pageNumber);
      if (!frame || frame.page || disposed) return;
      measured.set(frame, page);
      if (measureFrame) return;
      measureFrame = requestAnimationFrame(() => {
        measureFrame = null;
        const position = anchor();
        for (const [item, value] of measured) {
          item.page = value;
          dimensions(item);
        }
        measured.clear();
        restoreLayout(position);
      });
    },
    repaint(number) {
      const frame = byNumber.get(number);
      if (!frame?.viewport && !frame?.render) return;
      frame.render = null;
      frame.invalid = true;
      render(frame);
    },
    zoom(multiplier, x, y) {
      fitWidth = false;
      setScale(Math.max(0.15, Math.min(4, scale * multiplier)), anchor(x, y));
      options.zoom(scale);
    },
    destroy() {
      disposed = true;
      clearTimeout(timer);
      cancelAnimationFrame(resizeFrame);
      cancelAnimationFrame(scrollFrame);
      cancelAnimationFrame(measureFrame);
      stage.removeEventListener('scroll', scroll);
      observer.disconnect();
      for (const frame of byNumber.values()) unmount(frame);
    },
  };
}
