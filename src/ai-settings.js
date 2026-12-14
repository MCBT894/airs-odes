export const byId = (id) => document.getElementById(id);

export async function desktopValue(pending) {
  const { value, error } = await pending;
  if (error) throw new Error(error);
  return value;
}

export function option(value, label = value) {
  return new Option(label, value);
}

function splitModels(value) {
  return [...new Set(value.split(/[;；\r\n]/u).map((id) => id.trim()).filter(Boolean))];
}

const providerHints = {
  qwen: '使用百炼按量计费 API Key。新工作空间可将地址改为控制台提供的专属接入点。',
  'qwen-token': '使用 Token Plan 专属 API Key 和对应地域的地址。阿里云限制套餐可接入的工具类型，PDF 应用的请求可能被拒绝，请先查看官方说明。',
  'zhipu-coding': '使用 Coding Plan 专属 API Key，请查看智谱对可接入工具的限制。',
  doubao: '模型 ID 可以填写账户中已开通的推理接入点 ID。',
};

export function createAiSettings(api, onUpdate) {
  const dialog = byId('ai-settings');
  const form = byId('ai-provider-form');
  const unavailable = byId('ai-settings-unavailable');
  const picker = byId('ai-provider');
  const key = byId('ai-key');
  const testModel = byId('ai-test-model');
  const discovered = byId('ai-discovered');
  const add = byId('ai-model-add');
  const customModels = byId('ai-custom-models');
  const removeKey = byId('ai-remove-key');
  const endpoint = byId('ai-endpoint');
  const title = byId('ai-provider-name');
  const direct = byId('ai-direct');
  const hint = byId('ai-provider-hint');
  const protocol = byId('ai-protocol');
  const keyToggle = byId('ai-key-toggle');
  const status = byId('ai-settings-status');
  const budget = byId('ai-context-budget');
  const output = byId('ai-output-limit');
  let budgetPreference = {};
  try {
    budgetPreference = JSON.parse(localStorage.getItem('airs-ai-chat-options')) ?? {};
  } catch {}
  if ([...budget.options].some(({ value }) => value === budgetPreference.budget)) budget.value = budgetPreference.budget;
  if ([...output.options].some(({ value }) => value === budgetPreference.output)) output.value = budgetPreference.output;
  function saveBudgets() {
    localStorage.setItem('airs-ai-chat-options', JSON.stringify({ budget: budget.value, output: output.value }));
  }
  budget.onchange = output.onchange = saveBudgets;

  let providers = [];
  let settings = {};
  let provider;
  let keyEdited = false;
  let busy = false;
  let refreshPending = false;

  function setStatus(message, error = false) {
    status.textContent = message;
    status.classList.toggle('ai-error', error);
  }

  function refreshModels() {
    const current = testModel.value;
    const values = [...new Set([...provider.models, ...splitModels(customModels.value)])];
    testModel.replaceChildren(...values.map((id) => option(id)));
    if (values.includes(current)) testModel.value = current;
    if (!values.length) testModel.append(option('', '请先添加模型'));
  }

  function renderProvider(id) {
    provider = providers.find((entry) => entry.id === id);
    const config = settings[id];
    title.value = config.title;
    endpoint.value = config.endpoint;
    protocol.value = config.protocol;
    direct.checked = config.direct;
    customModels.value = config.customModels.join('\n');
    byId('ai-default-models').value = provider.models.join('；');
    byId('ai-default-models').placeholder = '可拉取或手动添加模型';
    byId('ai-provider-docs').hidden = !provider.docs;
    byId('ai-custom-fields').hidden = !provider.custom;
    byId('ai-endpoint-reset').hidden = !provider.endpoint;
    hint.textContent = providerHints[id] ?? '';
    hint.hidden = !hint.textContent;
    keyEdited = false;
    key.type = 'password';
    key.value = '';
    key.placeholder = config.hasKey ? '已保存 · 留空沿用当前 Key' : '输入 API Key（本机服务可留空）';
    keyToggle.textContent = '显示';
    removeKey.checked = false;
    removeKey.disabled = !config.hasKey;
    discovered.replaceChildren();
    discovered.hidden = add.hidden = true;
    testModel.value = '';
    refreshModels();
    setStatus(config.sessionKey ? '系统密钥库不可用，Key 仅在本次应用运行期间保存。' : '');
  }

  async function load() {
    if (!api) throw new Error('AI 对话与 API 设置需要在风雅颂桌面应用中使用。');
    ({ providers, settings } = await desktopValue(api.settings()));
    let group;
    const current = picker.value;
    picker.replaceChildren();
    for (const entry of providers) {
      if (group?.label !== entry.group) {
        group = document.createElement('optgroup');
        group.label = entry.group;
        picker.append(group);
      }
      group.append(option(entry.id, settings[entry.id].title));
    }
    if (Object.hasOwn(settings, current)) picker.value = current;
    renderProvider(picker.value);
    form.hidden = false;
    unavailable.hidden = true;
    byId('ai-chat-settings').hidden = byId('ai-settings-privacy').hidden = false;
    onUpdate(providers, settings);
  }

  function formDraft() {
    return {
      endpoint: endpoint.value, protocol: protocol.value, title: title.value,
      customModels: customModels.value, key: keyEdited ? key.value : '',
      direct: direct.checked, removeKey: removeKey.checked,
    };
  }

  async function action(callback, pending = '') {
    if (busy) return;
    busy = true;
    const fields = [...form.elements].filter((field) => !field.disabled);
    fields.forEach((field) => { field.disabled = true; });
    if (pending) setStatus(pending);
    try {
      await callback();
    } catch (error) {
      setStatus(error.message, true);
    } finally {
      busy = false;
      fields.forEach((field) => { field.disabled = false; });
      removeKey.disabled = !settings[provider.id].hasKey;
    }
  }

  form.onsubmit = (event) => {
    event.preventDefault();
    const draft = formDraft();
    void action(async () => {
      settings[provider.id] = await desktopValue(api.save(provider.id, draft));
      picker.selectedOptions[0].textContent = settings[provider.id].title;
      renderProvider(provider.id);
      onUpdate(providers, settings);
      if (!settings[provider.id].sessionKey) setStatus('设置已保存。');
    }, '正在保存…');
  };
  picker.onchange = () => renderProvider(picker.value);
  key.oninput = () => {
    keyEdited = true;
    if (key.value) removeKey.checked = false;
  };
  keyToggle.onclick = () => {
    if (key.type === 'text') {
      key.type = 'password';
      keyToggle.textContent = '显示';
      if (!keyEdited) key.value = '';
      return;
    }
    void action(async () => {
      if (!keyEdited && !removeKey.checked && settings[provider.id].hasKey) {
        key.value = await desktopValue(api.reveal(provider.id));
      }
      key.type = 'text';
      keyToggle.textContent = '隐藏';
    });
  };
  removeKey.onchange = () => {
    if (!removeKey.checked) return;
    key.value = '';
    keyEdited = false;
  };
  customModels.oninput = refreshModels;
  byId('ai-provider-docs').onclick = () => void action(() => desktopValue(api.docs(provider.id)));
  byId('ai-endpoint-reset').onclick = () => { endpoint.value = provider.endpoint; };
  byId('ai-test').onclick = () => {
    if (!testModel.value) return setStatus('请先添加测试模型。', true);
    const draft = formDraft();
    void action(async () => {
      await desktopValue(api.test(provider.id, draft, testModel.value));
      setStatus('连接成功，模型接受了测试请求。');
    }, '正在测试连接…');
  };
  byId('ai-model-discover').onclick = () => {
    const draft = formDraft();
    void action(async () => {
      const models = await desktopValue(api.models(provider.id, draft));
      discovered.replaceChildren(...models.map((model) => option(model)));
      discovered.hidden = add.hidden = models.length === 0;
      setStatus(models.length ? `获取到 ${models.length} 个模型。选择模型并添加后，点击「保存」。` : '接口未返回可用模型，可手动填写模型 ID。');
    }, '正在获取模型…');
  };
  add.onclick = () => {
    const id = discovered.value;
    if (!id) return;
    if (!provider.models.includes(id)) customModels.value = splitModels(customModels.value + '\n' + id).join('\n');
    refreshModels();
    testModel.value = id;
    setStatus('模型已选中，保存后可在对话中使用。');
  };
  byId('ai-settings-close').onclick = () => { if (!busy) dialog.close(); };
  dialog.oncancel = (event) => { if (busy) event.preventDefault(); };
  function refresh() {
    refreshPending = false;
    void load().catch(console.error);
  }
  dialog.onclose = () => {
    if (refreshPending) refresh();
    else if (provider) renderProvider(provider.id);
  };

  const ready = load().catch((error) => {
    form.hidden = true;
    byId('ai-chat-settings').hidden = byId('ai-settings-privacy').hidden = true;
    unavailable.textContent = error.message;
    unavailable.hidden = false;
    throw error;
  });
  api?.onSettingsChanged(() => {
    if (dialog.open) refreshPending = true;
    else refresh();
  });
  return {
    ready,
    open() { if (!dialog.open) dialog.showModal(); },
    limits: () => ({ budget: Number(budget.value), maxTokens: Number(output.value) }),
  };
}
