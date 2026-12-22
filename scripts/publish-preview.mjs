import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export function localAssets(directory, tag) {
  assert(/^v\d+\.\d+\.\d+$/.test(tag), 'Expected vMAJOR.MINOR.PATCH');
  const name = 'SHA256SUMS.txt';
  const sums = readFileSync(join(directory, name));
  const assets = new Map([[name, sha256(sums)]]);
  const prefix = 'airs-odes-' + tag.slice(1) + '-';
  const expected = new Set([
    'latest.yml', 'latest-mac.yml', 'latest-linux.yml',
    prefix + 'linux-x86_64.AppImage', prefix + 'win-x64.exe', prefix + 'win-x64.exe.blockmap',
    ...['arm64', 'x64'].flatMap(arch =>
      ['dmg', 'zip', 'zip.blockmap'].map(ext => prefix + 'mac-' + arch + '.' + ext)),
  ]);
  for (const line of sums.toString().trimEnd().split('\n')) {
    const match = /^([a-f0-9]{64})  ([a-zA-Z0-9][a-zA-Z0-9._-]*)$/.exec(line);
    assert(match, 'Malformed checksum entry');
    const [, hash, file] = match;
    assert(expected.delete(file), 'Unexpected file ' + file);
    assert.equal(sha256(readFileSync(join(directory, file))), hash, file);
    assets.set(file, hash);
  }
  assert.equal(expected.size, 0, 'Missing files ' + [...expected].join(', '));
  return assets;
}

export function missingAssets(assets, remote) {
  const missing = new Map(assets);
  for (const { name, state, digest } of remote) {
    assert(missing.has(name), 'Unexpected asset ' + name);
    assert.equal(state, 'uploaded', name);
    assert.equal(digest, 'sha256:' + missing.get(name), name);
    missing.delete(name);
  }
  return [...missing.keys()];
}

function gh(...args) {
  return execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
}

export function publish(directory, tag, commit, run = gh) {
  const repo = process.env.GITHUB_REPOSITORY || 'MCBT894/airs-odes';
  assert(/^[0-9a-f]{40}$/.test(commit), 'Missing build commit');
  const assets = localAssets(directory, tag);
  const api = (path, ...args) => run('api', 'repos/' + repo + '/' + path, ...args);
  const release = (...args) => run('release', ...args, '--repo', repo);
  const checkTag = () => assert.equal(api('commits/refs/tags/' + tag, '--jq', '.sha'), commit, 'Tag moved');
  const marker = '<!-- airs-preview ' + commit + ' ' + assets.get('SHA256SUMS.txt') + ' -->';
  const read = () => {
    const id = release('view', tag, '--json', 'databaseId', '--jq', '.databaseId');
    const draft = JSON.parse(api('releases/' + id));
    assert(draft.tag_name === tag && draft.prerelease && draft.draft && draft.body?.includes(marker),
      'Refusing to change an existing release or an unrelated draft');
    return draft;
  };

  checkTag();
  const releases = JSON.parse(release('list', '--limit', '100', '--json', 'tagName,isDraft'));
  const existing = releases.find(item => item.tagName === tag);
  if (existing && !existing.isDraft) throw new Error(tag + ' is already published');
  if (!existing) {
    const path = join('docs', 'releases', tag + '.md');
    const highlights = existsSync(path) ? readFileSync(path, 'utf8').trim() : '';
    const warning = '风雅颂预览版。macOS 安装包尚未进行 Developer ID 签名和公证，Windows 安装包尚未进行 Authenticode 签名。';
    const notes = [highlights, warning, marker].filter(Boolean).join('\n\n');
    release('create', tag, '--verify-tag', '--draft', '--prerelease', '--title', tag,
      '--generate-notes', '--notes', notes);
  }
  const draft = read();
  const missing = missingAssets(assets, draft.assets);
  if (missing.length) release('upload', tag, ...missing.map(name => join(directory, name)));
  const uploaded = read();
  assert.equal(uploaded.id, draft.id);
  assert.deepEqual(missingAssets(assets, uploaded.assets), []);
  checkTag();
  const result = JSON.parse(api('releases/' + draft.id, '--method', 'PATCH', '-F', 'draft=false', '-F', 'prerelease=true'));
  assert(!result.draft && result.prerelease && result.tag_name === tag);
  assert.deepEqual(missingAssets(assets, result.assets), []);
  return result.html_url;
}

if (import.meta.main) console.log(publish(...process.argv.slice(2)));
