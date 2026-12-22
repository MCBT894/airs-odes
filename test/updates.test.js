import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createUpdates, selectInstaller } from '../desktop/updates.cjs';

const payload = Buffer.from('new installer');
const sha512 = createHash('sha512').update(payload).digest('base64');
function info() {
  return {
    version: '0.9.0', tag: 'v0.9.0', releaseNotes: '<p>更新内容 &amp; 修复</p>',
    files: ['mac-x64.zip', 'mac-arm64.zip', 'linux-x86_64.AppImage', 'win-x64.exe'].map(suffix => ({
      url: 'airs-odes-0.9.0-' + suffix, sha512, size: payload.length,
    })),
  };
}

async function fixture(t, overrides = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'airs-update-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'new');
  await writeFile(path, payload);
  const events = [];
  const prompts = [];
  const actions = [];
  const updater = Object.assign(new EventEmitter(), {
    async checkForUpdates() {
      events.push('check');
      return { isUpdateAvailable: true, updateInfo: info() };
    },
    async downloadUpdate() {
      events.push('download');
      updater.emit('download-progress', { percent: 40, total: 5 * 1048576 });
      return [path];
    },
    getOrCreateDownloadHelper: async () => ({ cacheDir: dir }),
    quitAndInstall() { events.push('install'); },
    closeServerIfExists() { events.push('close'); },
  });
  const check = createUpdates({
    updater, version: '0.8.0', platform: 'win32', arch: 'x64',
    prompt: async (message, detail, buttons) => {
      prompts.push({ message, detail, buttons });
      return actions.shift() ?? buttons.length - 1;
    },
    downloads: () => events.push('open'),
    progress: label => { if (label.includes('40%')) events.push('progress'); },
    reveal: value => { assert.equal(value, path); events.push('reveal'); },
    blocked: () => [], ...overrides,
  });
  return { check, updater, events, prompts, actions, dir, path };
}

test('update selection requires the matching release, platform and SHA-512', () => {
  for (const [os, arch, suffix] of [['darwin', 'arm64', 'mac-arm64.zip'], ['darwin', 'x64', 'mac-x64.zip'],
    ['linux', 'x64', 'linux-x86_64.AppImage'], ['win32', 'x64', 'win-x64.exe']]) {
    const release = info();
    assert.ok(selectInstaller(release, os, arch).url.endsWith(suffix));
    assert.equal(release.files.length, 1);
  }
  for (const change of [{ tag: 'v0.7.0' }, { packages: {} }, { files: [] },
    { files: [{ ...info().files[0], sha512: '' }] },
    { files: [{ ...info().files[0], url: 'https://example.com/airs-odes-0.9.0-mac-x64.zip' }] }]) {
    assert.throws(() => selectInstaller({ ...info(), ...change }, 'darwin', 'x64'));
  }
});

test('silent checks skip current versions and never download without consent', async t => {
  const { check, updater, events, prompts } = await fixture(t);
  assert.equal(updater.allowPrerelease, true);
  assert.equal(updater.autoDownload, false);
  assert.equal(updater.autoInstallOnAppQuit, false);
  assert.equal(updater.allowDowngrade, false);
  assert.equal(updater.disableDifferentialDownload, false);
  await Promise.all([check(), check()]);
  assert.deepEqual(events, ['check']);
  assert.match(prompts[0].detail, /更新内容 & 修复/);
  updater.checkForUpdates = async () => ({ isUpdateAvailable: false });
  await check(true);
  assert.equal(prompts.length, 1);
  await check();
  assert.match(prompts[1].message, /最新版本/);
});

test('deferred update blocks restart across workspaces, then installs without downloading twice', async t => {
  let dirty = true;
  const { check, events, prompts, actions } = await fixture(t, { blocked: () => dirty ? ['draft.pdf'] : [] });
  actions.push(0);
  await check();
  assert.match(prompts.at(-1).detail, /draft.pdf/);
  dirty = false;
  await check();
  assert.deepEqual(events, ['check', 'download', 'progress']);
  actions.push(0);
  await check();
  assert.deepEqual(events, ['check', 'download', 'progress', 'install']);
});

test('edits during the restart prompt and tampered cached installers prevent installation', async t => {
  let reads = 0;
  const { check, events, actions, prompts } = await fixture(t, { blocked: () => ++reads === 1 ? [] : ['busy'] });
  actions.push(0, 0);
  await check();
  assert.match(prompts.at(-1).detail, /busy/);
  assert.ok(!events.includes('install'));
  const second = await fixture(t);
  second.actions.push(0, 1);
  await second.check();
  await writeFile(second.path, 'bad installer');
  second.actions.push(0);
  await second.check();
  assert.ok(!second.events.includes('install'));
  assert.match(second.prompts.at(-1).message, /无法完成更新/);
});

test('ad-hoc Mac preview accepts a ZIP base and reveals the verified download without auto-install', async t => {
  const setup = await fixture(t, {
    platform: 'darwin', isSigned: async () => false, chooseZip: async () => join(setup.dir, 'old.zip'),
  });
  await writeFile(join(setup.dir, 'old.zip'), 'old');
  setup.actions.push(0, 0);
  await setup.check();
  assert.equal(await readFile(join(setup.dir, 'update.zip'), 'utf8'), 'old');
  assert.deepEqual(setup.events, ['check', 'download', 'progress', 'close', 'reveal']);
});

test('signed Mac with cached base offers restart, and check failures retain the download-page option', async t => {
  const { check, dir, actions, events } = await fixture(t, { platform: 'darwin', isSigned: async () => true });
  await writeFile(join(dir, 'update.zip'), 'old');
  actions.push(0, 0);
  await check();
  assert.deepEqual(events, ['check', 'download', 'progress', 'install']);
  const offline = await fixture(t);
  offline.updater.checkForUpdates = async () => { throw new Error('offline'); };
  await offline.check(true);
  assert.equal(offline.prompts.length, 0);
  offline.actions.push(0);
  await offline.check();
  assert.deepEqual(offline.events, ['open']);
});

test('legacy releases without a manifest are display-only', async t => {
  const { updater, check, events, actions, prompts } = await fixture(t, { latestVersion: async () => '0.7.0' });
  updater.checkForUpdates = async () => {
    throw Object.assign(new Error('404'), { code: 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND' });
  };
  updater.currentVersion = { compare: () => 1 };
  await check();
  assert.match(prompts.at(-1).detail, /线上版本 v0.7.0/);
  updater.currentVersion.compare = () => -1;
  actions.push(0);
  await check();
  assert.deepEqual(events, ['open']);
});
