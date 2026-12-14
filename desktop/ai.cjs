const { app, ipcMain, safeStorage, session, shell } = require('electron');
const { mkdir, readFile, rename, writeFile } = require('node:fs/promises');
const { join } = require('node:path');
const providers = require('./ai-providers.cjs');
const { apiBase, listModels, requestChat, settingsFingerprint } = require('./ai-http.cjs');

const catalog = new Map(providers.map((provider) => [provider.id, provider]));
const transientKeys = new Map();
const protocols = new Set(['openai', 'anthropic', 'gemini']);
let storePromise;
let writes = Promise.resolve();
let networks;

function storePath() {
  return join(app.getPath('userData'), 'ai-providers.json');
}

function storedProviders() {
  storePromise ??= readFile(storePath(), 'utf8').then(JSON.parse).catch((error) => {
    if (error.code === 'ENOENT') return {};
    throw new Error('无法读取本机 AI 设置。');
  });
  return storePromise;
}

function providerFor(id) {
  const provider = catalog.get(id);
  if (!provider) throw new Error('找不到所选供应商。');
  return provider;
}

function merged(provider, saved) {
  return {
    endpoint: provider.endpoint, protocol: provider.protocol, direct: provider.direct,
    customModels: [], title: provider.title, ...saved,
  };
}

function description(provider, saved) {
  const { endpoint, protocol, direct, customModels, title } = merged(provider, saved);
  return { endpoint, protocol, direct, customModels, title,
    hasKey: Boolean(saved?.encryptedKey || transientKeys.has(provider.id)),
    sessionKey: transientKeys.has(provider.id) };
}

async function secret(id, saved) {
  if (transientKeys.has(id)) return transientKeys.get(id);
  if (!saved?.encryptedKey) return '';
  const result = await safeStorage.decryptStringAsync(Buffer.from(saved.encryptedKey, 'base64')).catch(() => null);
  if (!result?.result) {
    throw new Error('系统暂时无法解锁此 API Key，请重新输入并保存。');
  }
  return result.result;
}

function parseModels(models) {
  if (typeof models !== 'string' || models.length > 20000) throw new Error('模型列表过长。');
  const ids = [...new Set(models.split(/[;；\r\n]/u).map((id) => id.trim()).filter(Boolean))];
  if (ids.length > 100 || ids.some((id) => id.length > 180 || /\s/u.test(id))) {
    throw new Error('最多可添加 100 个模型，模型 ID 不能包含空格。');
  }
  return ids;
}

async function configureRequest(id, draft) {
  const provider = providerFor(id);
  const saved = (await storedProviders())[id];
  const previous = merged(provider, saved);
  const config = draft ? {
    title: provider.custom ? draft.title?.trim().slice(0, 60) || provider.title : provider.title,
    protocol: provider.custom ? draft.protocol : provider.protocol,
    endpoint: draft.endpoint?.trim(),
    direct: draft.direct === true,
    customModels: parseModels(draft.customModels),
  } : previous;
  if (!protocols.has(config.protocol) || !config.endpoint || config.endpoint.length > 500) throw new Error('请输入 API 地址并选择有效协议。');
  config.endpoint = apiBase(config.endpoint, config.protocol);
  if (['qwen', 'qwen-token'].includes(id)) {
    const host = new URL(config.endpoint).hostname;
    if ((id === 'qwen-token' && /(?:^|\.)dashscope(?:-intl)?\.aliyuncs\.com$/i.test(host)) ||
        (id === 'qwen' && host.startsWith('token-plan.'))) {
      throw new Error('接入点与当前 Qwen 计费方案不匹配。');
    }
  }
  const key = draft?.key?.trim();
  if (key && (key.length > 4096 || /[^\x21-\x7e]/u.test(key))) throw new Error('API Key 格式无效。');
  const hadKey = Boolean(saved?.encryptedKey || transientKeys.has(id));
  if (draft && !key && !draft.removeKey && hadKey && settingsFingerprint(config) !== settingsFingerprint(previous)) {
    throw new Error('API 地址或协议已变更，请为新接入点重新输入 API Key，或选择移除原密钥。');
  }
  return { provider, saved, config, key };
}

async function persist(id, draft) {
  const { provider, saved, config, key } = await configureRequest(id, draft);
  const state = await storedProviders();
  const next = { ...config };
  let sessionKey = transientKeys.get(id);
  if (key) {
    const secure = await safeStorage.isAsyncEncryptionAvailable().catch(() => false) &&
      (process.platform !== 'linux' || !['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend()));
    const encrypted = secure ? await safeStorage.encryptStringAsync(key).catch(() => null) : null;
    if (encrypted) next.encryptedKey = encrypted.toString('base64');
    sessionKey = encrypted ? undefined : key;
  } else if (draft.removeKey) {
    sessionKey = undefined;
  } else if (saved?.encryptedKey) {
    next.encryptedKey = saved.encryptedKey;
  }
  const snapshot = { ...state, [id]: next };
  const path = storePath();
  await mkdir(app.getPath('userData'), { recursive: true });
  await writeFile(path + '.tmp', JSON.stringify(snapshot, null, 2), { mode: 0o600 });
  await rename(path + '.tmp', path);
  storePromise = Promise.resolve(snapshot);
  if (sessionKey) transientKeys.set(id, sessionKey);
  else transientKeys.delete(id);
  return description(provider, next);
}

async function requestConfig(id, draft) {
  const { config, saved, key } = await configureRequest(id, draft);
  return { ...config, key: key || (draft?.removeKey ? '' : await secret(id, saved)) };
}

async function fetchFor(direct) {
  networks ??= {
    proxy: session.fromPartition('ai-system-proxy', { cache: false }),
    direct: session.fromPartition('ai-direct', { cache: false }),
  };
  if (!direct) return networks.proxy.fetch.bind(networks.proxy);
  networks.ready ??= networks.direct.setProxy({ mode: 'direct' });
  await networks.ready;
  return networks.direct.fetch.bind(networks.direct);
}

function modelId(model) {
  if (typeof model !== 'string' || !model || model.length > 180 || /\s/u.test(model)) throw new Error('请选择或填写有效的模型 ID。');
  return model;
}

function registerAi(assertReader, settingsChanged) {
  const active = new Map();
  function handle(channel, fn) {
    ipcMain.handle('airs:ai:' + channel, async (event, ...args) => {
      assertReader(event);
      try {
        return { value: await fn(event, ...args) };
      } catch (error) {
        const network = error.message?.match(/net::(ERR_[A-Z_]+)/u)?.[1];
        return { error: network ? `网络请求失败（${network}）。请检查 API 地址和代理设置。`
          : error.name === 'TimeoutError' ? '模型服务响应超时。' : error.message };
      }
    });
  }

  handle('settings', async () => {
    const state = await storedProviders();
    return { providers, settings: Object.fromEntries(providers.map((provider) =>
      [provider.id, description(provider, state[provider.id])])) };
  });
  handle('save', (event, id, draft) => {
    const senderId = event.sender.id;
    const result = writes.then(() => persist(id, draft)).then((saved) => {
      settingsChanged(senderId);
      return saved;
    });
    writes = result.catch(() => {});
    return result;
  });
  handle('reveal', async (_event, id) => {
    providerFor(id);
    return secret(id, (await storedProviders())[id]);
  });
  handle('docs', (_event, id) => {
    const { docs } = providerFor(id);
    if (docs) return shell.openExternal(docs);
  });
  handle('models', async (_event, id, draft) => {
    const config = await requestConfig(id, draft);
    return listModels(await fetchFor(config.direct), config, AbortSignal.timeout(20000));
  });
  handle('test', async (_event, id, draft, model) => {
    const config = await requestConfig(id, draft);
    return requestChat(await fetchFor(config.direct), config, {
      model: modelId(model), messages: [{ role: 'user', content: 'Reply with OK.' }],
      maxTokens: 64, stream: false,
    }, AbortSignal.timeout(30000));
  });

  handle('chat', async (event, { id, provider, model, messages, maxTokens }) => {
    if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/u.test(id) ||
        !Array.isArray(messages) || messages.length > 18 || messages.at(-1)?.role !== 'user' ||
        messages.some(({ role, content }) => !['system', 'assistant', 'user'].includes(role) || typeof content !== 'string') ||
        messages.reduce((total, { content }) => total + content.length, 0) > 60000 ||
        !Number.isInteger(maxTokens) || maxTokens < 64 || maxTokens > 8192) {
      throw new Error('无效的 AI 对话请求。');
    }
    const token = event.sender.id + ':' + id;
    if (active.has(token)) throw new Error('此对话请求正在进行。');
    const controller = new AbortController();
    const cancel = () => controller.abort();
    active.set(token, cancel);
    event.sender.once('destroyed', cancel);
    try {
      const config = await requestConfig(provider);
      return await requestChat(await fetchFor(config.direct), config, {
        model: modelId(model), messages, maxTokens, stream: true,
      }, AbortSignal.any([controller.signal, AbortSignal.timeout(180000)]), (text) => {
        if (!event.sender.isDestroyed() && !controller.signal.aborted) event.sender.send('airs:ai:delta', id, text);
      });
    } catch (error) {
      if (controller.signal.aborted) return { stopped: true };
      throw error;
    } finally {
      event.sender.removeListener('destroyed', cancel);
      active.delete(token);
    }
  });
  handle('stop', (event, id) => active.get(event.sender.id + ':' + id)?.());
}

module.exports = { registerAi };
