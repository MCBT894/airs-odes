import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationMenu } from '../desktop/menu.cjs';

for (const platform of ['darwin', 'win32', 'linux']) {
  test(platform + ' routes preferences and downloads through the native menus', () => {
    const calls = [];
    const menu = applicationMenu(platform, {
      preferences: (panel) => calls.push(panel),
      checkUpdates: () => calls.push('check'),
      downloads: () => calls.push('downloads'),
    });
    const app = menu.find(item => item.role === 'appMenu');
    const file = menu.find(item => item.label === '文件');
    const settings = file.submenu.find(item => item.label === '设置');
    assert.equal(Boolean(app), platform === 'darwin');
    assert.equal(Boolean(settings), platform !== 'darwin');
    const items = (app ?? settings).submenu;
    const ai = items.find(item => item.label === 'AI 设置…');
    assert.equal(ai.accelerator, 'CommandOrControl+,');
    ai.click();
    items.find(item => item.label === '默认 PDF 阅读器…').click();
    const help = menu.find(item => item.role === 'help');
    help.submenu.find(item => item.label === '检查更新…').click();
    help.submenu.find(item => item.label === '版本与下载…').click();
    assert.ok((app ?? help).submenu.some(item => item.role === 'about'));
    assert.deepEqual(calls, ['ai', 'pdf', 'check', 'downloads']);
  });
}

test('Edit > Size routes page commands alongside native text editing', () => {
  for (const platform of ['darwin', 'win32', 'linux']) {
    const calls = [];
    const menu = applicationMenu(platform, { page: action => calls.push(action) });
    const edit = menu.find(item => item.label === '编辑').submenu;
    assert.ok(edit.some(item => item.role === 'paste'));
    const sizes = edit.find(item => item.label === '尺寸').submenu;
    sizes.find(item => item.label === '统一所有页面…').click();
    assert.deepEqual(calls, ['size']);
  }
});

test('Edit > PDF optimization dispatches both export modes on every platform', () => {
  for (const platform of ['darwin', 'win32', 'linux']) {
    const calls = [];
    const menu = applicationMenu(platform, { page: action => calls.push(action) });
    const edit = menu.find(item => item.label === '编辑').submenu;
    const optimize = edit.find(item => item.label === 'PDF 优化').submenu;
    optimize.find(item => item.label === '扫描件清理…').click();
    optimize.find(item => item.label === '切页重排…').click();
    assert.deepEqual(calls, ['clean-scan', 'split-spreads']);
  }
});
