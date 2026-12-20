import { fitPage, majority, measurePages, orient, paperSizes, ptPerMm, sizeChanges } from './page-size.js';

function describe(size) {
  const mm = value => Number((value / ptPerMm).toFixed(2));
  return mm(size.width) + ' × ' + mm(size.height) + ' 毫米';
}

export async function showSizeDialog(source, index, selected, scope, selectPages, apply) {
  const rows = await measurePages(source.bytes, source.layout);
  const dialog = document.getElementById('size-dialog');
  const form = dialog.querySelector('form');
  const fields = form.elements;
  const submit = form.querySelector('#size-apply');
  const output = form.querySelector('output');
  const sheet = form.querySelector('.size-sheet');
  const current = rows[index].current;
  if (!fields.preset.querySelector('optgroup')) {
    const group = document.createElement('optgroup');
    group.label = '常用纸型';
    for (const [name, [w, h]] of Object.entries(paperSizes)) {
      group.append(new Option(name + '　' + w + ' × ' + h + ' 毫米', name));
    }
    fields.preset.append(group);
  }
  form.reset();
  fields.scope.value = scope;
  if (scope === 'current' || scope === 'selected' && selected.size === 1) fields.preset.value = 'A4';
  fields.scope.querySelector('[value="selected"]').disabled = !selected.size;
  fields.reference.max = rows.length;
  fields.reference.value = index + 1;
  fields.width.value = (current.width / ptPerMm).toFixed(2);
  fields.height.value = (current.height / ptPerMm).toFixed(2);
  fields.range.value = String(index + 1);
  let changes;

  function toggle(id, visible) {
    const section = form.querySelector('#size-' + id);
    section.hidden = !visible;
    for (const field of section.querySelectorAll('input, select')) field.disabled = !visible;
  }

  function preview() {
    const scope = fields.scope.value;
    const preset = fields.preset.value;
    const paper = paperSizes[preset];
    toggle('range', scope === 'range');
    toggle('reference', preset === 'reference');
    toggle('custom', preset === 'custom');
    toggle('direction', Boolean(paper));
    form.querySelector('h2').textContent = scope === 'all' ? '统一所有页面' : '设置页面尺寸';
    const subset = scope === 'all' ? rows : scope === 'current' ? [rows[index]]
      : scope === 'selected' ? rows.filter(row => selected.has(row.number))
        : scope === 'range' ? selectPages(fields.range.value, rows)
          : rows.filter((_, i) => i % 2 === Number(scope === 'even'));
    changes = new Map();
    submit.disabled = true;
    sheet.hidden = true;
    if (!subset.length) {
      output.textContent = '请选择有效的页面范围（1–' + rows.length + '）。';
      return;
    }
    let target;
    let detail = '';
    if (preset === 'auto') {
      const mode = majority(subset);
      target = mode.size;
      detail = '范围内 ' + mode.count + ' / ' + subset.length + ' 页采用此尺寸' + (mode.tied ? '，并列时取最早出现的尺寸' : '');
    } else if (preset === 'reference') {
      target = rows[fields.reference.valueAsNumber - 1]?.current;
    } else if (preset === 'custom') {
      const width = fields.width.valueAsNumber;
      const height = fields.height.valueAsNumber;
      if ([width, height].every(v => v >= 1 && v <= 5080)) target = { width: width * ptPerMm, height: height * ptPerMm };
    } else if (paper) {
      target = orient({ width: paper[0] * ptPerMm, height: paper[1] * ptPerMm }, fields.direction.value === 'landscape' ? 90 : 0);
    }
    if (preset === 'reset') {
      for (const row of subset) {
        if (resized.has(row.number)) changes.set(row.number, undefined);
      }
    } else if (target) {
      changes = sizeChanges(subset, target, Boolean(paper) && fields.direction.value === 'keep');
    } else {
      output.textContent = preset === 'custom' ? '宽和高应在 1–5080 毫米之间。' : '请输入有效的参考页码。';
      return;
    }
    const example = subset.find(row => changes.has(row.number)) ?? subset[0];
    const next = changes.has(example.number) ? orient(changes.get(example.number) ?? example.original, example.angle) : example.current;
    const ratio = Math.min(76 / next.width, 84 / next.height);
    const fit = fitPage(orient(example.original, example.angle), next);
    sheet.hidden = false;
    sheet.style.width = next.width * ratio + 'px';
    sheet.style.height = next.height * ratio + 'px';
    sheet.firstElementChild.style.width = (next.width - fit.x * 2) * ratio + 'px';
    sheet.firstElementChild.style.height = (next.height - fit.y * 2) * ratio + 'px';
    const number = positions.get(example.number);
    output.textContent = [detail, '第 ' + number + ' 页 · ' + describe(example.current),
      changes.size ? '调整为 ' + describe(next) + '，共修改 ' + changes.size + ' 页' : '尺寸已一致，无需调整。'].filter(Boolean).join('\n');
    submit.disabled = !changes.size;
  }

  const positions = new Map(rows.map((row, i) => [row.number, i + 1]));
  const resized = new Set(source.layout.filter(page => page.size).map(page => page.number));
  form.oninput = preview;
  form.onsubmit = event => {
    event.preventDefault();
    if (!changes.size) return;
    dialog.close();
    apply(changes);
  };
  form.querySelector('#size-cancel').onclick = () => dialog.close();
  dialog.onclose = () => { form.oninput = form.onsubmit = dialog.onclose = null; };
  preview();
  dialog.showModal();
}
