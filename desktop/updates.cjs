const { createHash } = require('node:crypto');
const { createReadStream, existsSync, constants } = require('node:fs');
const { mkdir, copyFile } = require('node:fs/promises');
const { join, resolve } = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

function selectInstaller(info, platform, arch) {
  const suffix = {
    darwin: 'mac-' + arch + '.zip',
    win32: 'win-x64.exe',
    linux: 'linux-x86_64.AppImage',
  }[platform];
  const { version, tag } = info;
  if (!suffix || !/^\d+\.\d+\.\d+$/.test(version) || tag !== 'v' + version || info.packages) {
    throw new Error('Unexpected release metadata');
  }
  const name = 'airs-odes-' + version + '-' + suffix;
  const file = info.files?.find(item => item.url === name);
  if (!file || !Number.isSafeInteger(file.size) || file.size <= 0 || !/^[A-Za-z0-9+/]{86}==$/.test(file.sha512)) {
    throw new Error('Missing installer or checksum for ' + name);
  }
  // Keep the download and the size displayed in the prompt on the same architecture.
  info.files = [file];
  return file;
}

function releaseNotes(notes) {
  if (typeof notes !== 'string') return '';
  return notes.replace(/<\/(?:p|li|h\d)>|<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/\n\s*\n/g, '\n')
    .split('Full Changelog')[0].trim().slice(0, 600);
}

async function verifyFile(path, file) {
  // Recheck the actual file after a deferred restart, including in-process cache hits.
  const hash = createHash('sha512');
  let size = 0;
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk);
    size += chunk.length;
  }
  if (size !== file.size || hash.digest('base64') !== file.sha512) throw new Error('Update checksum mismatch');
}

async function developerSigned() {
  try {
    const requirement = 'anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists' +
      ' and certificate leaf[field.1.2.840.113635.100.6.1.13] exists';
    await promisify(execFile)('/usr/bin/codesign', ['--verify', '-R=' + requirement, resolve(process.resourcesPath, '../..')]);
    return true;
  } catch {
    return false;
  }
}

// Older previews have no latest*.yml. Only use the release list for display,
// never as a substitute for the updater's download manifest.
async function publishedVersion() {
  const response = await require('electron').net.fetch('https://api.github.com/repos/MCBT894/airs-odes/releases', {
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw new Error('Release list unavailable');
  const releases = await response.json();
  const latest = releases.find(item => !item.draft && /^v\d+\.\d+\.\d+$/.test(item.tag_name));
  return latest?.tag_name.slice(1);
}

function createUpdates({ updater, version, platform, arch, prompt, progress, blocked, downloads, reveal,
  isSigned = developerSigned, chooseZip, latestVersion = publishedVersion }) {
  updater.allowPrerelease = true;
  updater.allowDowngrade = false;
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.disableDifferentialDownload = false;
  updater.disableWebInstaller = true;

  let pending;
  let running = false;
  let manual = false;
  let installing = false;
  const mac = platform === 'darwin';

  updater.on('download-progress', ({ percent, total }) => {
    const value = Math.max(0, Math.min(100, Math.floor(percent)));
    progress('正在下载更新 ' + value + '% · ' + (total / 1048576).toFixed(1) + ' MiB', value / 100);
  });
  updater.on('error', () => {
    // Check and download errors reject their promises. Native installation errors arrive separately.
    if (!installing) return;
    installing = false;
    progress('');
    void failure('无法安装更新');
  });

  async function failure(message) {
    if (await prompt(message, '请检查网络连接后重试，或前往 GitHub 下载完整安装包。', ['打开下载页', '关闭']) === 0) {
      downloads();
    }
  }

  async function finish() {
    const { file, path, manualInstall, target } = pending;
    const message = '风雅颂 v' + target + ' 已下载';
    if (manualInstall) {
      const answer = await prompt(message, '此 Mac 预览版需要手动安装。请先导出改动并退出风雅颂，然后解压 ZIP，将应用拖到「应用程序」替换旧版。',
        ['在访达中显示', '稍后']);
      if (answer === 0) {
        await verifyFile(path, file);
        reveal(path);
      }
      return;
    }
    const documents = blocked();
    if (documents.length) {
      await prompt('暂时无法重启', '请先导出未保存的改动，等待文档操作完成，再从「帮助 → 检查更新」继续安装。\n\n' +
        documents.join('\n'), ['知道了']);
      return;
    }
    if (await prompt(message, '将关闭所有窗口并重启应用。选择「稍后」可从「帮助 → 检查更新」继续安装。',
      ['重启并安装', '稍后']) !== 0) return;
    await verifyFile(path, file);
    if (blocked().length) return finish();
    installing = true;
    progress('正在安装更新…');
    updater.quitAndInstall();
  }

  return async function check(automatic = false) {
    if (installing) return;
    if (!automatic) manual = true;
    if (running || (automatic && pending)) return;
    running = true;
    try {
      if (pending) return await finish();
      if (manual) progress('正在检查更新…');
      const result = await updater.checkForUpdates().catch(error => {
        if (error.code !== 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND') throw error;
        return null;
      });
      progress('');
      if (!result) {
        if (!manual) return;
        const latest = await latestVersion();
        if (!latest) throw new Error('No releases');
        if (updater.currentVersion.compare(latest) >= 0) {
          await prompt('已是最新版本', '当前版本 v' + version + ' · 线上版本 v' + latest, ['好']);
        } else if (await prompt('发现新版本 v' + latest, '暂时无法在应用内下载此版本，可从 GitHub 获取安装包。',
          ['打开下载页', '稍后']) === 0) downloads();
        return;
      }
      if (!result.isUpdateAvailable) {
        if (manual) await prompt('已是最新版本', '风雅颂 v' + version, ['好']);
        return;
      }
      const info = result.updateInfo;
      const file = selectInstaller(info, platform, arch);
      const manualInstall = mac && !await isSigned();
      // electron-updater 6 uses this cached archive as the base for Mac deltas.
      const base = mac && join((await updater.getOrCreateDownloadHelper()).cacheDir, 'update.zip');
      const seed = base && !existsSync(base);
      const detail = [
        '当前版本 v' + version + ' · 完整包 ' + (file.size / 1048576).toFixed(1) + ' MiB',
        releaseNotes(info.releaseNotes),
        seed ? '尚无旧版缓存。可选择当前版本的原始 ZIP 尝试增量下载，或直接下载完整包。'
          : '优先下载变化的部分。无法增量下载时会自动下载完整包。',
        manualInstall ? '此 Mac 预览版下载后需手动替换应用。' : '下载后由你决定何时重启安装。',
      ].filter(Boolean).join('\n\n');
      const buttons = seed ? ['选择旧版 ZIP 并更新…', '下载完整包', '稍后'] : ['立即更新', '稍后'];
      const choice = await prompt('发现新版本 v' + info.version, detail, buttons);
      if (choice === buttons.length - 1) return;
      manual = true;
      if (seed && choice === 0) {
        const zip = await chooseZip(version);
        if (!zip) return;
        const { cacheDir } = await updater.getOrCreateDownloadHelper();
        await mkdir(cacheDir, { recursive: true });
        await copyFile(zip, base, constants.COPYFILE_EXCL);
      }
      progress('正在准备更新…');
      const [path] = await updater.downloadUpdate(result.cancellationToken);
      if (manualInstall) updater.closeServerIfExists();
      progress('');
      pending = { file, path, target: info.version, manualInstall };
      await finish();
    } catch (error) {
      console.warn('Update failed', error.message);
      installing = false;
      pending = undefined;
      if (manual) await failure('无法完成更新');
    } finally {
      if (!installing) progress('');
      running = false;
      manual = false;
    }
  };
}

module.exports = { createUpdates, selectInstaller };
