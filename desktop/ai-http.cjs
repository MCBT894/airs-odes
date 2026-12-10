const { createHash } = require('node:crypto');

function apiBase(endpoint, protocol) {
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    throw new Error('请输入完整的 API 地址。');
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!(url.protocol === 'https:' || (url.protocol === 'http:' && loopback)) ||
      url.username || url.password || url.search || url.hash) {
    throw new Error('API 地址须使用 HTTPS，本机服务可使用 HTTP。请单独填写 API Key。');
  }
  let path = url.pathname.replace(/\/+$/, '').replace(/\/(?:chat\/completions|messages|models(?:\/[^/]+:(?:streamGenerateContent|generateContent))?)$/i, '');
  if (!path) path = protocol === 'gemini' ? '/v1beta' : '/v1';
  if (protocol === 'anthropic' && !/\/v\d+$/i.test(path)) path += '/v1';
  return url.origin + path;
}

function credentials(config) {
  const { key, protocol } = config;
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(config.endpoint).hostname);
  if (!key && !local) throw new Error('请填写 API Key。');
  if (key && /[^\x21-\x7e]/u.test(key)) throw new Error('API Key 中包含空白或非 ASCII 字符。');
  if (protocol === 'anthropic') return { 'x-api-key': key, 'anthropic-version': '2023-06-01' };
  if (protocol === 'gemini') return { 'x-goog-api-key': key };
  return key ? { Authorization: 'Bearer ' + key } : {};
}

function buildChat(config, { model, messages, maxTokens, stream }) {
  const base = apiBase(config.endpoint, config.protocol);
  const headers = { ...credentials(config), 'Content-Type': 'application/json' };
  const system = messages.filter(({ role }) => role === 'system').map(({ content }) => content).join('\n\n');
  const turns = messages.filter(({ role }) => role !== 'system');
  let url;
  let body;
  if (config.protocol === 'anthropic') {
    url = base + '/messages';
    body = { model, messages: turns, max_tokens: maxTokens, stream };
    if (system) body.system = system;
  } else if (config.protocol === 'gemini') {
    const id = encodeURIComponent(model.replace(/^models\//, ''));
    url = base + '/models/' + id + (stream ? ':streamGenerateContent?alt=sse' : ':generateContent');
    body = {
      contents: turns.map(({ role, content }) => ({ role: role === 'assistant' ? 'model' : 'user', parts: [{ text: content }] })),
      generationConfig: { maxOutputTokens: maxTokens },
    };
    if (system) body.systemInstruction = { parts: [{ text: system }] };
  } else {
    url = base + '/chat/completions';
    const limit = /^(?:gpt-[56](?:[.\-]|$)|o[134](?:-|$))/i.test(model) ? 'max_completion_tokens' : 'max_tokens';
    body = { model, messages, [limit]: maxTokens, stream };
    if (stream && new URL(base).hostname === 'api.openai.com') body.stream_options = { include_usage: true };
  }
  return { url, headers, body };
}

function safeError(value, key) {
  const message = typeof value === 'string' ? value : '';
  return (key ? message.replaceAll(key, '[API Key]') : message).replace(/\s+/gu, ' ').trim().slice(0, 360);
}

async function checked(response, key) {
  if (response.ok) return response;
  const body = await response.text();
  let detail;
  try {
    const parsed = JSON.parse(body);
    detail = parsed.error?.message ?? parsed.message ?? parsed.error;
  } catch {
    detail = response.statusText;
  }
  const hint = ({ 401: '请检查 API Key 与接入点。', 403: '请检查账号权限或套餐限制。',
    404: '请检查 API 地址与模型 ID。', 429: '请检查速率限制与账户额度。' })[response.status];
  throw new Error(`HTTP ${response.status} · ${[safeError(detail, key), hint].filter(Boolean).join(' ')}`);
}

async function* serverEvents(body) {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let data = [];
  let ended = false;
  try {
    while (!ended) {
      const result = await reader.read();
      ended = result.done;
      buffer += result.value ?? '';
      if (buffer.length > 2_000_000) throw new Error('模型流返回了过大的数据块。');
      const lines = buffer.split('\n');
      buffer = ended ? '' : lines.pop();
      if (ended) lines.push('');
      for (const raw of lines) {
        const line = raw.replace(/\r$/, '');
        if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
        if (line !== '' || !data.length) continue;
        const payload = data.join('\n');
        data = [];
        if (payload === '[DONE]') return;
        try {
          yield JSON.parse(payload);
        } catch {
          throw new Error('模型服务返回了无法读取的流式数据。');
        }
      }
    }
  } finally {
    if (!ended) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function unpack(protocol, json) {
  if (protocol === 'anthropic') {
    const usage = json.usage ?? json.message?.usage;
    return {
      text: json.delta?.text ?? json.content?.filter((part) => part.type === 'text').map(({ text }) => text).join(''),
      input: usage ? (usage.input_tokens != null ?
        usage.input_tokens + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) : undefined) : undefined,
      output: usage?.output_tokens,
      reason: json.delta?.stop_reason ?? json.stop_reason,
    };
  }
  if (protocol === 'gemini') {
    const candidate = json.candidates?.[0];
    const usage = json.usageMetadata;
    return {
      text: candidate?.content?.parts?.filter((part) => !part.thought).map(({ text }) => text ?? '').join(''),
      input: usage?.promptTokenCount,
      output: usage ? (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0) : undefined,
      reason: candidate?.finishReason ?? json.promptFeedback?.blockReason,
    };
  }
  const choice = json.choices?.[0];
  const content = choice?.delta?.content ?? choice?.message?.content;
  return {
    text: Array.isArray(content) ? content.map((part) => part.text ?? '').join('') : content,
    input: json.usage?.prompt_tokens,
    output: json.usage?.completion_tokens,
    reason: choice?.finish_reason,
  };
}

async function requestChat(fetch, config, options, signal, onText = () => {}) {
  const { url, headers, body } = buildChat(config, options);
  const response = await checked(await fetch(url, {
    method: 'POST', headers, body: JSON.stringify(body), signal, redirect: 'error', credentials: 'omit', cache: 'no-store',
  }), config.key);
  let length = 0;
  let input;
  let output;
  let reason;
  function consume(json) {
    if (json.error || json.type === 'error') {
      throw new Error(safeError(json.error?.message ?? json.error, config.key) || '模型服务返回了错误。');
    }
    const result = unpack(config.protocol, json);
    input = result.input ?? input;
    output = result.output ?? output;
    reason = result.reason ?? reason;
    if (typeof result.text === 'string' && result.text) {
      length += result.text.length;
      if (length > 160_000) throw new Error('模型回复超过本地显示上限。');
      onText(result.text);
    }
  }
  if (response.headers.get('content-type')?.includes('text/event-stream') && response.body) {
    for await (const event of serverEvents(response.body)) consume(event);
  } else {
    consume(await response.json());
  }
  if (!length && options.stream) throw new Error(reason ? `模型未返回正文（${reason}）。请更换模型或提高输出上限。` : '模型未返回正文。');
  if (!length && !reason) throw new Error('接口响应中没有模型回复。请检查 API 地址和协议。');
  return { input, output, reason };
}

async function listModels(fetch, config, signal) {
  const url = new URL(apiBase(config.endpoint, config.protocol) + '/models');
  const headers = credentials(config);
  const ids = new Set();
  for (let page = 0; page < 8; page++) {
    const response = await checked(await fetch(url.href, { headers, signal, redirect: 'error', credentials: 'omit', cache: 'no-store' }), config.key);
    const json = await response.json();
    if (config.protocol === 'gemini') {
      if (!Array.isArray(json.models)) throw new Error('接口未返回模型列表，可手动填写模型 ID。');
      for (const model of json.models) {
        if (model.supportedGenerationMethods?.includes('generateContent') && typeof model.name === 'string') {
          ids.add(model.name.replace(/^models\//, ''));
        }
      }
      if (!json.nextPageToken) break;
      url.searchParams.set('pageToken', json.nextPageToken);
    } else {
      if (!Array.isArray(json.data)) throw new Error('接口未返回模型列表，可手动填写模型 ID。');
      for (const model of json.data) {
        if (typeof model.id === 'string' && (!model.domain || ['LLM', 'VLM'].includes(model.domain))) ids.add(model.id);
      }
      if (config.protocol !== 'anthropic' || !json.has_more || !json.last_id) break;
      url.searchParams.set('after_id', json.last_id);
    }
  }
  return [...ids].filter((id) => id.length <= 180).sort((a, b) => a.localeCompare(b)).slice(0, 1000);
}

function settingsFingerprint(config) {
  return createHash('sha256').update(apiBase(config.endpoint, config.protocol) + '\0' + config.protocol).digest('hex');
}

module.exports = { apiBase, buildChat, listModels, requestChat, settingsFingerprint };
