const china = '中国';
const global = '国际';
const relay = '聚合与中转';
const custom = '自定义';

const providers = [
  ['openai', global, 'OpenAI', 'https://api.openai.com/v1', ['gpt-6.1-sol', 'gpt-6-astra', 'gpt-6.1-terra', 'gpt-6-luna'], 'https://platform.openai.com/api-keys'],
  ['claude', global, 'Anthropic Claude', 'https://api.anthropic.com/v1', ['claude-sonnet-5', 'claude-opus-5', 'claude-haiku-4-5-20251001'], 'https://console.anthropic.com/settings/keys', 'anthropic'],
  ['gemini', global, 'Google Gemini', 'https://generativelanguage.googleapis.com/v1beta', ['gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-3.5-flash-lite'], 'https://aistudio.google.com/app/apikey', 'gemini'],
  ['xai', global, 'xAI Grok', 'https://api.x.ai/v1', [], 'https://console.x.ai'],
  ['mistral', global, 'Mistral AI', 'https://api.mistral.ai/v1', ['mistral-small-latest', 'mistral-large-latest'], 'https://console.mistral.ai'],
  ['deepseek', china, 'DeepSeek', 'https://api.deepseek.com/v1', ['deepseek-flash', 'deepseek-v4-pro'], 'https://platform.deepseek.com/api_keys'],
  ['qwen', china, 'Qwen · 百炼按量', 'https://dashscope.aliyuncs.com/compatible-mode/v1', ['qwen3.8-flash', 'qwen3.8-max', 'qwen3.7-plus', 'deepseek-v4-flash', 'deepseek-v4-pro', 'kimi-k2.7-code', 'glm-5.2'], 'https://help.aliyun.com/en/model-studio/compatibility-of-openai-with-dashscope'],
  ['qwen-token', china, 'Qwen Token Plan', 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1', ['qwen3.8-flash', 'qwen3.8-max', 'qwen3.7-plus'], 'https://help.aliyun.com/zh/model-studio/other-tools-token-plan'],
  ['kimi', china, '月之暗面 Kimi', 'https://api.moonshot.cn/v1', ['kimi-k3', 'kimi-k2.7-code'], 'https://platform.moonshot.cn/console/api-keys'],
  ['zhipu', china, '智谱 GLM', 'https://open.bigmodel.cn/api/paas/v4', ['glm-5.2', 'glm-5-turbo', 'glm-4.7'], 'https://bigmodel.cn/usercenter/proj-mgmt/apikeys'],
  ['zhipu-coding', china, '智谱 GLM Coding Plan', 'https://open.bigmodel.cn/api/coding/paas/v4', ['GLM-5.2', 'GLM-5-Turbo', 'GLM-4.7'], 'https://docs.bigmodel.cn/cn/coding-plan/quick-start'],
  ['wenxin', china, '百度千帆 · 文心', 'https://qianfan.baidubce.com/v2', ['ernie-5.0', 'ernie-x1.1'], 'https://console.bce.baidu.com/qianfan/'],
  ['doubao', china, '火山方舟 · 豆包', 'https://ark.cn-beijing.volces.com/api/v3', ['doubao-seed-2-1-pro-260915', 'doubao-seed-2-1-lite-260915'], 'https://console.volcengine.com/ark/'],
  ['hunyuan', china, '腾讯混元', 'https://api.hunyuan.cloud.tencent.com/v1', ['hy4', 'hunyuan-lite'], 'https://cloud.tencent.com/document/product/1729/111007'],
  ['minimax', china, 'MiniMax', 'https://api.minimax.chat/v1', ['MiniMax-M3.1-Flash'], 'https://platform.minimaxi.com/user-center/basic-information/interface-key'],
  ['openrouter', relay, 'OpenRouter', 'https://openrouter.ai/api/v1', [], 'https://openrouter.ai/settings/keys'],
  ['siliconflow', relay, '硅基流动', 'https://api.siliconflow.cn/v1', [], 'https://cloud.siliconflow.cn/account/ak'],
  ['chatanywhere', relay, 'ChatAnywhere', 'https://api.chatanywhere.tech/v1', ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini'], 'https://api.chatanywhere.tech/'],
  ['yunwu', relay, '云雾 AI', 'https://yunwu.ai/v1', ['gpt-4o-mini', 'gpt-4o', 'claude-sonnet-4-6'], 'https://yunwu.ai/'],
  ...Array.from({ length: 5 }, (_, index) => [`custom-${index + 1}`, custom, `自定义 ${index + 1}`, '', [], null]),
].map(([id, group, title, endpoint, models, docs, protocol = 'openai']) => ({
  id, group, title, endpoint, models, docs, protocol, custom: group === custom, direct: group === china,
}));

module.exports = providers;
