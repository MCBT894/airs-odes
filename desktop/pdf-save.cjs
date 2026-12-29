const { randomUUID } = require('node:crypto');
const { access, constants, lstat, open, realpath, rename, unlink } = require('node:fs/promises');
const { dirname, join } = require('node:path');

const writing = new Set();
const inspect = path => lstat(path, { bigint: true });

async function pdfTarget(file) {
  const path = await realpath(file);
  const version = await inspect(path);
  if (!version.isFile()) throw new Error('无法读取 PDF 文件。');
  return { path, version };
}

async function saveOriginal(target, bytes) {
  if (!target || !(bytes instanceof Uint8Array) || bytes.length > 512 * 1024 * 1024 ||
      Buffer.from(bytes.subarray(0, 1024)).indexOf('%PDF-') < 0) {
    throw new Error('无效的 PDF 或文件超过 512 MB。');
  }
  const { path, version } = target;
  if (writing.has(path)) throw new Error('此文件正在保存，请稍后重试。');
  writing.add(path);
  const temp = join(dirname(path), '.' + randomUUID() + '.tmp');
  let created = false;
  try {
    await access(path, constants.W_OK);
    const handle = await open(temp, 'wx', 0o600);
    created = true;
    try {
      await handle.writeFile(bytes);
      await handle.chmod(Number(version.mode & 0o777n));
      await handle.sync();
    } finally {
      await handle.close();
    }
    const next = await inspect(temp);
    const current = await inspect(path);
    if (['dev', 'ino', 'size', 'mtimeNs'].some(key => version[key] !== current[key])) {
      throw new Error('原文件已被其他程序或标签页修改。');
    }
    await rename(temp, path);
    created = false;
    target.version = next;
  } finally {
    writing.delete(path);
    if (created) await unlink(temp).catch(console.error);
  }
}

module.exports = { pdfTarget, saveOriginal };
