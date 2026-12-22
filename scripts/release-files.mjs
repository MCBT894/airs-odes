import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gunzipSync, inflateRawSync } from 'node:zlib';
import { blake2b } from '@noble/hashes/blake2.js';
import { load } from 'js-yaml';
import { selectInstaller } from '../desktop/updates.cjs';
import pkg from '../package.json' with { type: 'json' };

const platforms = [
  ['latest-mac.yml', 'darwin', ['arm64', 'x64']],
  ['latest.yml', 'win32', ['x64']],
  ['latest-linux.yml', 'linux', ['x64']],
];

function checkBlocks(bytes, mapBytes, name) {
  const map = JSON.parse(mapBytes);
  assert.equal(map.version, '2', name);
  assert.equal(map.files.length, 1, name);
  const [{ name: entry, offset, sizes, checksums }] = map.files;
  assert.equal(entry, 'file', name);
  assert.equal(offset, 0, name);
  assert.equal(sizes.length, checksums.length, name);
  let start = 0;
  for (const [index, size] of sizes.entries()) {
    assert(Number.isSafeInteger(size) && size > 0 && start + size <= bytes.length, name);
    // electron-builder v2 block maps store 18-byte BLAKE2b digests.
    const hash = blake2b(bytes.subarray(start, start + size), { dkLen: 18 });
    assert.equal(Buffer.from(hash).toString('base64'), checksums[index], name + ' block ' + index);
    start += size;
  }
  assert.equal(start, bytes.length, name + ' incomplete block map');
}

export async function verifyPackages(directory, version) {
  assert(/^\d+\.\d+\.\d+$/.test(version), 'Invalid release version');
  const sums = new Map();
  async function read(name) {
    const bytes = await readFile(join(directory, name));
    assert(bytes.length, name + ' is empty');
    sums.set(name, createHash('sha256').update(bytes).digest('hex'));
    return bytes;
  }

  for (const [manifest, platform, arches] of platforms) {
    const info = load((await read(manifest)).toString());
    assert.equal(info.version, version, manifest);
    // Resolve the same files the installed app will use. Never follow a path from YAML directly.
    const installers = arches.map(arch =>
      selectInstaller({ tag: 'v' + version, ...info }, platform, arch).url);
    const expected = [...installers];
    if (platform === 'darwin') expected.push(...installers.map(name => name.replace(/\.zip$/, '.dmg')));
    assert.deepEqual(info.files.map(file => file.url).sort(), expected.sort(), manifest);
    if (info.path) {
      assert(installers.includes(info.path), manifest + ' invalid default installer');
      assert.equal(info.sha512, info.files.find(file => file.url === info.path).sha512, manifest);
    }
    for (const { url, size, sha512, blockMapSize } of info.files) {
      const bytes = await read(url);
      assert.equal(bytes.length, size, url);
      assert.equal(createHash('sha512').update(bytes).digest('base64'), sha512, url);
      if (url.endsWith('.dmg')) continue;
      const limits = { maxOutputLength: 32 * 1024 * 1024 };
      if (platform === 'linux') {
        assert.equal(bytes.readUInt32BE(bytes.length - 4), blockMapSize, url);
        const end = bytes.length - 4 - blockMapSize;
        assert(end > 0 && blockMapSize > 0, url);
        checkBlocks(bytes.subarray(0, end), inflateRawSync(bytes.subarray(end, -4), limits), url);
      } else {
        checkBlocks(bytes, gunzipSync(await read(url + '.blockmap'), limits), url);
      }
    }
  }
  return Array.from(sums.keys()).sort().map(name => sums.get(name) + '  ' + name + '\n').join('');
}

if (import.meta.main) {
  const [directory = 'release', version = pkg.version, destination] = process.argv.slice(2);
  const sums = await verifyPackages(directory, version);
  if (destination) await writeFile(destination, sums);
  else assert.equal(await readFile(join(directory, 'SHA256SUMS.txt'), 'utf8'), sums, 'SHA256SUMS.txt');
  console.log('Verified v' + version + ' installers, update metadata and differential blocks.');
}
