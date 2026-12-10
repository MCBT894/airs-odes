const { execFile } = require('node:child_process');
const { mkdir, writeFile } = require('node:fs/promises');
const { isAbsolute, join, resolve } = require('node:path');
const { fileURLToPath } = require('node:url');

function pdfPaths(args, cwd = process.cwd()) {
  const files = new Set();
  for (const arg of args) {
    if (typeof arg !== 'string' || arg.startsWith('-')) continue;
    try {
      const file = arg.startsWith('file:') ? fileURLToPath(arg) : arg;
      if (/\.pdf$/iu.test(file) && !file.includes('\0') && (isAbsolute(file) || !/^[\w+.-]+:/u.test(file))) {
        files.add(resolve(cwd, file));
      }
    } catch {
      // Ignore malformed file URLs supplied by a launcher.
    }
  }
  return [...files];
}

function appImageDesktopEntry(executable) {
  if (!isAbsolute(executable) || /[\u0000-\u001f]/u.test(executable)) throw new Error('AppImage 路径无效。');
  const escaped = executable.replace(/[%\\`"$]/gu, (character) => {
    if (character === '%') return '%%';
    return '\\' + character;
  });
  // Desktop entry value escaping is applied before the Exec field is unquoted.
  return [
    '[Desktop Entry]', 'Type=Application', 'Name=Airs & Odes', 'Name[zh_CN]=风雅颂',
    'Exec="' + escaped.replaceAll('\\', '\\\\') + '" %f',
    'Icon=application-pdf', 'Terminal=false', 'MimeType=application/pdf;', 'Categories=Office;Viewer;', '',
  ].join('\n');
}

async function registerLinuxAppImage(app) {
  const home = process.env.XDG_DATA_HOME;
  const data = home && isAbsolute(home) ? home : join(app.getPath('home'), '.local', 'share');
  const folder = join(data, 'applications');
  const entry = appImageDesktopEntry(process.env.APPIMAGE);
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'io.github.mcbt894.airsodes.desktop'), entry, 'utf8');
  await new Promise((done) => execFile('update-desktop-database', [folder], { timeout: 5000 }, () => done()));
}

async function guideAction(window) {
  const { app, dialog, shell } = require('electron');
  if (process.platform === 'win32') {
    await shell.openExternal('ms-settings:defaultapps');
    return '';
  }
  if (process.platform === 'darwin') {
    const { canceled, filePaths } = await dialog.showOpenDialog(window, {
      title: '选择要在访达中显示的 PDF',
      buttonLabel: '在访达中显示',
      properties: ['openFile'],
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    });
    if (!canceled) shell.showItemInFolder(filePaths[0]);
    return '';
  }
  if (process.platform === 'linux') {
    if (!process.env.APPIMAGE) return '请从 AppImage 启动风雅颂后再注册。';
    await registerLinuxAppImage(app);
    return '已注册到应用列表。接下来请在文件管理器里为 PDF 选择默认应用。';
  }
  return '';
}

module.exports = { pdfPaths, appImageDesktopEntry, guideAction };
