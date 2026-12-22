import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { deflateRawSync, gzipSync } from 'node:zlib';
import { blake2b } from '@noble/hashes/blake2.js';
import { dump } from 'js-yaml';
import { verifyPackages } from '../scripts/release-files.mjs';
import { localAssets, publish } from '../scripts/publish-preview.mjs';

const version = '1.2.3';
const tag = 'v' + version;
const commit = 'a'.repeat(40);
const prefix = 'airs-odes-' + version + '-';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'airs-release-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (name, data) => writeFileSync(join(dir, name), data);
  function installer(suffix) {
    const url = prefix + suffix;
    const chunks = [Buffer.from('header'), Buffer.from(suffix)];
    const blockMap = JSON.stringify({ version: '2', files: [{
      name: 'file', offset: 0, sizes: chunks.map(chunk => chunk.length),
      checksums: chunks.map(chunk => Buffer.from(blake2b(chunk, { dkLen: 18 })).toString('base64')),
    }] });
    const file = { url };
    if (url.endsWith('.AppImage')) {
      const blocks = deflateRawSync(blockMap);
      const length = Buffer.alloc(4);
      file.blockMapSize = blocks.length;
      length.writeUInt32BE(blocks.length);
      chunks.push(blocks, length);
    } else if (!url.endsWith('.dmg')) {
      write(url + '.blockmap', gzipSync(blockMap));
    }
    const bytes = Buffer.concat(chunks);
    write(url, bytes);
    return { ...file, size: bytes.length, sha512: createHash('sha512').update(bytes).digest('base64') };
  }
  const mac = ['mac-arm64.zip', 'mac-x64.zip', 'mac-arm64.dmg', 'mac-x64.dmg'].map(installer);
  const win = [installer('win-x64.exe')];
  const linux = [installer('linux-x86_64.AppImage')];
  function manifest(name, files) {
    write(name, dump({ version, files, path: files[0].url, sha512: files[0].sha512 }));
  }
  manifest('latest-mac.yml', mac);
  manifest('latest.yml', win);
  manifest('latest-linux.yml', linux);
  return { dir, write, manifest, mac, win, linux };
}

test('release verification checks both Mac architectures, Windows and embedded Linux blocks', async t => {
  const { dir, write, manifest, linux, win, mac } = fixture(t);
  const check = () => verifyPackages(dir, version);
  const sums = await check();
  write('SHA256SUMS.txt', sums);
  assert.equal(localAssets(dir, tag).size, 13);
  assert.throws(() => localAssets(dir, 'v1.2.4'), /Unexpected file/);
  await assert.rejects(verifyPackages(dir, '1.2.4'), /latest-mac/);
  manifest('latest-mac.yml', [mac[0], mac[2]]);
  await assert.rejects(check(), /mac-x64/);
  manifest('latest-mac.yml', mac);
  manifest('latest-linux.yml', [{ ...linux[0], blockMapSize: 1 }]);
  await assert.rejects(check(), /AppImage/);
  manifest('latest-linux.yml', linux);
  write(win[0].url, Buffer.alloc(win[0].size));
  await assert.rejects(check(), /win-x64/);
  assert.throws(() => localAssets(dir, tag), /win-x64/);
});

test('missing or incorrect differential block maps prevent publication', async t => {
  const { dir, mac, write } = fixture(t);
  const name = mac[0].url + '.blockmap';
  const wrong = readFileSync(join(dir, mac[1].url + '.blockmap'));
  rmSync(join(dir, name));
  await assert.rejects(verifyPackages(dir, version), /ENOENT/);
  write(name, wrong);
  await assert.rejects(verifyPackages(dir, version), /block 1/);
});

async function preview(t) {
  const { dir, write } = fixture(t);
  write('SHA256SUMS.txt', await verifyPackages(dir, version));
  const assets = localAssets(dir, tag);
  const state = { head: commit, uploads: [], published: 0 };
  function run(command, action, ...args) {
    const draft = state.release;
    if (command === 'api') {
      if (action.endsWith('/commits/refs/tags/' + tag)) return state.head;
      assert(action.endsWith('/releases/42'));
      if (args.includes('PATCH')) {
        assert(args.includes('draft=false') && args.includes('prerelease=true'));
        state.published++;
        draft.draft = false;
      }
      return JSON.stringify(draft);
    }
    assert.equal(command, 'release');
    if (action === 'list') return JSON.stringify(draft ? [{ tagName: tag, isDraft: draft.draft }] : []);
    assert.equal(args[0], tag);
    if (action === 'create') {
      assert(!draft && args.includes('--draft') && args.includes('--prerelease') && args.includes('--verify-tag'));
      state.release = { id: 42, tag_name: tag, draft: true, prerelease: true, html_url: 'preview',
        body: args[args.indexOf('--notes') + 1], assets: [] };
    } else if (action === 'view') {
      return String(draft.id);
    } else {
      assert.equal(action, 'upload');
      assert(!args.includes('--clobber'));
      for (const file of args.slice(1, args.indexOf('--repo'))) {
        const name = basename(file);
        state.uploads.push(name);
        draft.assets.push({ name, state: 'uploaded', digest: 'sha256:' + assets.get(name) });
        state.afterUpload?.(draft);
      }
    }
  }
  return { state, start: () => publish(dir, tag, commit, run) };
}

test('a retry resumes the same draft and never replaces a published version', async t => {
  const { state, start } = await preview(t);
  state.afterUpload = () => { throw new Error('disconnected'); };
  assert.throws(start, /disconnected/);
  assert.equal(state.published, 0);
  state.afterUpload = null;
  assert.equal(start(), 'preview');
  assert.equal(state.uploads.length, 13);
  assert.equal(new Set(state.uploads).size, 13);
  assert.throws(start, /already published/);
  assert.equal(state.published, 1);
});

test('refuse remote digest mismatches, unrelated drafts and tags moved during upload', async t => {
  const { state, start } = await preview(t);
  state.afterUpload = draft => { draft.assets[0].digest = 'sha256:wrong'; };
  assert.throws(start, /SHA256SUMS/);
  state.release.body = 'manual draft';
  assert.throws(start, /unrelated draft/);
  assert.equal(state.published, 0);
  const moved = await preview(t);
  moved.state.afterUpload = () => { moved.state.head = 'b'.repeat(40); };
  assert.throws(moved.start, /Tag moved/);
  assert.equal(moved.state.published, 0);
});
