const guides = {
  darwin: {
    action: '在访达中选择 PDF…',
    steps: [
      '先将风雅颂拖入「应用程序」并从那里打开。',
      '在访达选中任意 PDF，按 Command-I 打开「显示简介」。',
      '在「打开方式」选择 Airs & Odes，点击「全部更改」，并确认。',
    ],
  },
  win32: {
    action: '打开默认应用设置',
    steps: [
      '打开 Windows「设置」→「应用」→「默认应用」。',
      '搜索 .pdf，点击当前的默认应用。',
      '选择 Airs & Odes 并确认。也可在资源管理器右键 PDF，选择「打开方式」后点击「始终」。',
    ],
  },
  linux: {
    action: '注册到应用列表',
    steps: [
      '先将 AppImage 放在要长期保留的位置，再将风雅颂注册到应用列表。',
      '在文件管理器中右键任意 PDF，打开「属性」或「打开方式」。',
      '选择风雅颂（Airs & Odes），将它设为 PDF 的默认应用。',
    ],
  },
};

export function setupPdfGuide(desktop) {
  const api = desktop?.pdfGuide;
  const guide = guides[api?.platform];
  if (!guide) return;
  const dialog = document.getElementById('pdf-guide');
  const steps = document.getElementById('pdf-guide-steps');
  const status = document.getElementById('pdf-guide-status');
  const action = document.getElementById('pdf-guide-action');
  const close = document.getElementById('pdf-guide-close');
  const seenKey = 'airs-default-pdf-guide-shown';
  function show(suggestion = false) {
    if (dialog.open) return;
    status.hidden = true;
    close.textContent = suggestion ? '稍后' : '关闭';
    dialog.showModal();
    try { localStorage.setItem(seenKey, '1'); } catch {}
  }
  for (const step of guide.steps) {
    const item = document.createElement('li');
    item.textContent = step;
    steps.append(item);
  }
  for (const button of document.querySelectorAll('[data-pdf-guide]')) {
    button.hidden = false;
    button.onclick = () => show();
  }
  action.textContent = guide.action;
  action.onclick = async () => {
    action.disabled = true;
    try {
      status.textContent = await api.action();
    } catch {
      status.textContent = '无法完成这一步。仍可按上面的步骤在系统中设置。';
    } finally {
      status.hidden = !status.textContent;
      action.disabled = false;
    }
  };
  close.onclick = () => dialog.close();
  function suggest() {
    try { if (localStorage.getItem(seenKey)) return; } catch {}
    show(true);
  }
  return { show, suggest };
}
