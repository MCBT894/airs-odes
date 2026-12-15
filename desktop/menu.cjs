function applicationMenu(platform, actions) {
  const mac = platform === 'darwin';
  const separator = { type: 'separator' };
  const about = { role: 'about', label: '关于风雅颂' };
  const settings = [
    { label: 'AI 设置…', accelerator: 'CommandOrControl+,', click: () => actions.preferences('ai') },
    { label: '默认 PDF 阅读器…', click: () => actions.preferences('pdf') },
  ];
  return [
    ...(mac ? [{ role: 'appMenu', submenu: [
      about, separator, ...settings, separator,
      { role: 'services' }, separator,
      { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, separator,
      { role: 'quit' },
    ] }] : []),
    { label: '文件', submenu: [
      { label: '新建窗口', accelerator: 'CommandOrControl+N', click: actions.create },
      { label: '打开 PDF…', accelerator: 'CommandOrControl+O', click: actions.open },
      separator,
      { label: '关闭标签页', accelerator: 'CommandOrControl+W', click: actions.closeTab },
      { label: '关闭窗口', accelerator: 'CommandOrControl+Shift+W', click: actions.closeWindow },
      ...(mac ? [] : [separator, { label: '设置', submenu: settings }, separator, { role: 'quit', label: '退出' }]),
    ] },
    { role: 'editMenu', label: '编辑' },
    { role: 'windowMenu', label: '窗口', submenu: [
      { role: 'minimize' }, { role: 'zoom' }, ...(mac ? [{ role: 'front' }] : []),
    ] },
    { role: 'help', label: '帮助', submenu: [
      { label: '版本与下载…', click: actions.downloads },
      ...(mac ? [] : [separator, about]),
    ] },
  ];
}

module.exports = { applicationMenu };
