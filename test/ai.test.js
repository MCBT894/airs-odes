import test from 'node:test';
import assert from 'node:assert/strict';
import { collectPdfContext, estimateTokens } from '../src/pdf-context.js';
import providers from '../desktop/ai-providers.cjs';
import http from '../desktop/ai-http.cjs';

test('local PDF retrieval follows edited page order, uses corrected OCR and caps excerpts', async () => {
  let reads = 0;
  const source = {
    layout: [{ number: 2 }, { number: 3 }, { number: 1 }],
    ocr: new Map([[3, { text: '第一份 OCR 文本' }]]),
    pdf: { async getPage(number) {
      reads++;
      return { async getTextContent() {
        const str = number === 1 ? 'unrelated introduction '.repeat(400) : 'The quantum calibration uses a sapphire reference.';
        return { items: [{ str, transform: [10, 0, 0, 10, 0, 0], width: 100, height: 10, hasEOL: true }] };
      } };
    } },
  };
  const input = {
    current: 1, question: 'What does quantum calibration use?', previous: '',
    budget: 120, signal: new AbortController().signal,
  };
  const result = await collectPdfContext(source, { ...input, scope: 'document' });
  assert.match(result.text, /\[第 1 页\]\ns?The quantum calibration/);
  assert.deepEqual(result.pages[0], { page: 1, number: 2 });
  assert.ok(estimateTokens(result.text) <= input.budget);
  assert.equal(reads, 2);

  source.ocr.get(3).text = '第二份 OCR 校订文本';
  const page = await collectPdfContext(source, { ...input, scope: 'range', range: { from: 2, to: 2 } });
  assert.equal(page.text, '[第 2 页]\n第二份 OCR 校订文本');
  await collectPdfContext(source, { ...input, scope: 'document' });
  assert.equal(reads, 2);
});

test('Qwen Token Plan is independent, and each API protocol builds its native request', () => {
  const messages = [{ role: 'system', content: 'system' }, { role: 'user', content: 'user' }];
  const options = { model: 'gpt-6.1-sol', messages, maxTokens: 1000, stream: true };
  const qwen = providers.find(({ id }) => id === 'qwen');
  const plan = providers.find(({ id }) => id === 'qwen-token');
  assert.match(http.buildChat({ ...qwen, key: 'standard' }, options).url, /^https:\/\/dashscope\./);
  assert.match(http.buildChat({ ...plan, key: 'plan' }, options).url, /^https:\/\/token-plan\./);
  assert.notEqual(http.settingsFingerprint(qwen), http.settingsFingerprint(plan));
  const openai = http.buildChat({ ...qwen, key: 'standard' }, options);
  assert.equal(openai.body.max_completion_tokens, 1000);

  const claude = http.buildChat({ protocol: 'anthropic', key: 'claude-key', endpoint: 'https://api.anthropic.com/v1/messages' }, options);
  assert.equal(claude.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(claude.headers['x-api-key'], 'claude-key');
  assert.equal(claude.body.system, 'system');

  const gemini = http.buildChat({ protocol: 'gemini', key: 'gemini-key', endpoint: 'https://generativelanguage.googleapis.com' }, options);
  assert.match(gemini.url, /:streamGenerateContent\?alt=sse$/u);
  assert.ok(!gemini.url.includes('gemini-key'));
  assert.equal(gemini.headers['x-goog-api-key'], 'gemini-key');
});

test('SSE handles split frames, extracts visible text and usage, and redacts keys in errors', async () => {
  const config = { protocol: 'openai', key: 'test-secret', endpoint: 'https://provider.test/v1' };
  const options = { model: 'example', messages: [{ role: 'user', content: 'user' }], maxTokens: 64, stream: true };
  const frames = [
    'data: {"choices":[{"delta":{"reasoning_content":"private reasoning","content":"第',
    '一页"}}]}\r\n\r\n',
    'data: {"choices":[],"usage":{"prompt_tokens":35,"completion_tokens":12}}\n\n',
    'data: [DONE]\n\n',
  ];
  const chunks = [];
  const response = new Response(new ReadableStream({
    start(controller) {
      for (const frame of frames) controller.enqueue(new TextEncoder().encode(frame));
      controller.close();
    },
  }), { headers: { 'Content-Type': 'text/event-stream' } });
  const result = await http.requestChat(async () => response, config, options, new AbortController().signal,
    (text) => chunks.push(text));
  assert.deepEqual(chunks, ['第一页']);
  assert.equal(result.input, 35);
  assert.equal(result.output, 12);
  await assert.rejects(http.requestChat(async () => new Response(JSON.stringify({
    error: { message: 'Rejected test-secret' },
  }), { status: 401 }), config, options, new AbortController().signal), /HTTP 401 · Rejected \[API Key\]/);
});
