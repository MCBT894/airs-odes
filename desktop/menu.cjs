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
      { label: '保存', accelerator: 'CommandOrControl+S', click: () => actions.page('save') },
      separator,
      { label: '关闭标签页', accelerator: 'CommandOrControl+W', click: actions.closeTab },
      { label: '关闭窗口', accelerator: 'CommandOrControl+Shift+W', click: actions.closeWindow },
      ...(mac ? [] : [separator, { label: '设置', submenu: settings }, separator, { role: 'quit', label: '退出' }]),
    ] },
    { role: 'editMenu', label: '编辑', submenu: [
      { role: 'undo' }, { role: 'redo' }, separator,
      { role: 'cut' }, { role: 'copy' }, { role: 'paste' },
      ...(mac ? [{ role: 'pasteAndMatchStyle' }] : []),
      { role: 'delete' }, { role: 'selectAll' }, separator,
      { label: '尺寸', submenu: [
        { label: '统一所有页面…', click: () => actions.page('size') },
        { label: '设置当前页尺寸…', click: () => actions.page('current') },
        { label: '恢复所有页面原尺寸', click: () => actions.page('reset') },
      ] },
      { label: '整理页面', click: () => actions.page('organize') },
      { label: 'PDF 优化', submenu: [
        { label: '扫描件清理…', click: () => actions.page('clean-scan') },
        { label: '切页重排…', click: () => actions.page('split-spreads') },
      ] },
      { label: '撤销页面操作', click: () => actions.page('undo') },
      { label: '重做页面操作', click: () => actions.page('redo') },
      ...(mac ? [separator, { label: '语音', submenu: [{ role: 'startSpeaking' }, { role: 'stopSpeaking' }] }] : []),
    ] },
    { role: 'windowMenu', label: '窗口', submenu: [
      { role: 'minimize' }, { role: 'zoom' }, ...(mac ? [{ role: 'front' }] : []),
    ] },
    { role: 'help', label: '帮助', submenu: [
      { label: '检查更新…', click: () => actions.checkUpdates() },
      { label: '版本与下载…', click: actions.downloads },
      ...(mac ? [] : [separator, about]),
    ] },
  ];
}

module.exports = { applicationMenu };
