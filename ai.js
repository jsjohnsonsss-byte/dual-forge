/**
 * DualForge AI — ai.js
 * Мульти-провайдерный шлюз Chat Completions: Теоретик, Техник, Прямой режим, Доктор.
 * Если модель вернула пустой content, но текст в reasoning_content — он становится ответом.
 */

import { universalFetch, redactSecrets } from './net.js';

export const AITUNNEL_BASE = 'https://api.aitunnel.ru/v1';
export const TZ_MARKER = '=== ТЗ ДЛЯ ТЕХНИКА ===';
export const FILE_FENCE = '`'.repeat(4);
export const REASONING_MARKERS = Object.freeze(['flash-1017', 'r1', 'reasoner', 'o1', 'o3', 'o4', 'thinking']);

export const PROVIDER_PRESETS = Object.freeze({
  aitunnel: { id: 'aitunnel', label: 'AITUNNEL', baseUrl: AITUNNEL_BASE, model: 'deepseek-v4.1-flash-1017', pricing: { in: 0.4, out: 80 } },
  polza: { id: 'polza', label: 'Polza AI', baseUrl: 'https://api.polza.ai/api/v1', model: 'deepseek-v3.2', pricing: { in: 0.6, out: 2.2 } },
  proxyapi: { id: 'proxyapi', label: 'ProxyAPI', baseUrl: 'https://api.proxyapi.ru/openai/v1', model: 'gpt-5.1-mini', pricing: { in: 1.8, out: 7.2 } },
  openrouter: { id: 'openrouter', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'deepseek/deepseek-chat-v3.2', pricing: { in: 0.3, out: 1.2 } },
  google: { id: 'google', label: 'Google AI Studio', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/', model: 'gemini-2.5-flash', pricing: { in: 0.3, out: 2.5 } },
  custom: { id: 'custom', label: 'Custom', baseUrl: '', model: '', pricing: { in: 2.0, out: 8.0 } }
});

export const TARIFF_PRESETS = Object.freeze({
  econom: { id: 'econom', label: 'Эконом', model: 'deepseek-v4.1-flash-1017', pricing: { in: 0.4, out: 80 } },
  expert: { id: 'expert', label: 'Знаток', model: 'qwen3-coder-next', pricing: { in: 1.5, out: 6 } },
  pro: { id: 'pro', label: 'Профи', model: 'qwen4-max', pricing: { in: 10, out: 40 } },
  master: { id: 'master', label: 'Мастер', model: 'claude-sonnet-5.5', pricing: { in: 30, out: 150 } }
});

export const PULT_DEFAULTS = Object.freeze({
  temperature: 0.7, topP: 0.95, maxTokens: 4096,
  frequencyPenalty: 0, presencePenalty: 0,
  windowSize: 4, reasoning: 'auto', streaming: false
});

const trim = (text, max) => {
  const value = String(text || '');
  return value.length > max ? `${value.slice(0, max)}\n… (обрезано)` : value;
};

export function isReasoningModel(modelId) {
  const name = String(modelId || '').toLowerCase();
  return REASONING_MARKERS.some((marker) => name.includes(marker));
}

export function resolveProvider(provider) {
  if (provider && typeof provider === 'object') return { ...PROVIDER_PRESETS.custom, ...provider };
  const key = String(provider || 'aitunnel').toLowerCase();
  return PROVIDER_PRESETS[key] || { ...PROVIDER_PRESETS.aitunnel, id: key || 'custom' };
}

export function resolveModelId({ userModel, tariff, provider }) {
  const explicit = String(userModel || '').trim();
  if (explicit) return explicit;
  const fromTariff = TARIFF_PRESETS[tariff];
  if (fromTariff && fromTariff.model) return fromTariff.model;
  const preset = resolveProvider(provider);
  return preset.model || '';
}

export function estimateRub(usage = {}, pricing = null) {
  const inTok = Number(usage.prompt_tokens ?? usage.tokensIn ?? 0) || 0;
  const outTok = Number(usage.completion_tokens ?? usage.tokensOut ?? 0) || 0;
  const price = pricing || { in: 2, out: 8 };
  return Number(((inTok / 1e6) * Number(price.in || 0) + (outTok / 1e6) * Number(price.out || 0)).toFixed(6));
}

export function stripCodeForHistory(text, { minLines = 12, keepLines = 6 } = {}) {
  const src = String(text || '');
  return src.replace(/(`{3,}|~{3,})([^\n]*)\n([\s\S]*?)\1/g, (full, fence, header, body) => {
    const lines = String(body).split('\n');
    if (lines.length < minLines) return full;
    const kept = lines.slice(0, keepLines).join('\n');
    return `${fence}${header}\n${kept}\n… [вырезано ${lines.length - keepLines} строк кода]\n${fence}`;
  });
}

export function slimHistory(history, windowSize = 4, { maxChars = 6000 } = {}) {
  const list = (Array.isArray(history) ? history : [])
    .filter((message) => message && message.role && typeof message.content === 'string');
  const keep = Math.max(1, Math.floor(Number(windowSize) || 1));
  const recent = list.slice(-keep).map((message) => ({ role: message.role, content: message.content.slice(0, maxChars * 2) }));
  const older = list.slice(0, Math.max(0, list.length - keep)).slice(-keep * 3)
    .map((message) => ({ role: message.role, content: stripCodeForHistory(message.content).slice(0, maxChars) }));
  return [...older, ...recent];
}

export function pickContextFiles({ request = '', paths = [], manual = [], limit = 3 } = {}) {
  const wanted = new Set((manual || []).filter(Boolean));
  const text = String(request || '').toLowerCase();
  const scored = [];

  for (const raw of paths || []) {
    const path = String(raw || '');
    if (!path) continue;
    if (wanted.has(path)) { scored.push({ path, score: 1000 }); continue; }
    const base = path.split('/').pop().toLowerCase();
    const stem = base.replace(/\.[a-z0-9]+$/, '');
    let score = 0;
    if (base && text.includes(base)) score += 80;
    if (stem.length > 2 && text.includes(stem)) score += 50;
    if (/^index\.html$/.test(base) && /(html|интерфейс|разметк|экран|верстк)/.test(text)) score += 40;
    if (/^app\.js$/.test(base)) score += 35;
    if (/^styles?\.css$/.test(base) && /(css|стил|тема|темн)/.test(text)) score += 40;
    if (/^(db|net|ai|parser|github|chat-ui)\.js$/.test(base)) score += 15;
    if (score > 0) scored.push({ path, score });
  }

  if (!scored.length) {
    for (const path of paths || []) {
      if (/(^|\/)(index\.html|app\.js|styles\.css|main\.js)$/.test(String(path))) scored.push({ path: String(path), score: 10 });
    }
  }

  return scored.sort((a, b) => b.score - a.score).slice(0, Math.max(1, limit)).map((item) => item.path);
}

function langOf(path) {
  const ext = String(path || '').split('.').pop().toLowerCase();
  const map = { mjs: 'js', cjs: 'js', jsx: 'jsx', ts: 'ts', tsx: 'tsx', htm: 'html', yml: 'yaml', kt: 'kotlin', sh: 'bash' };
  return map[ext] || ext || 'text';
}

function theoristPrompt({ memory, fileList, extra }) {
  const arch = trim(memory && memory['ARCHITECTURE.md'], 4000);
  const rules = trim(memory && memory['.ai-rules.md'], 2000);
  return [
    'Ты — Теоретик проекта DualForge AI: архитектор идей и постановщик задач.',
    'Среда: автономная мобильная студия разработки на смартфоне (HTML5, CSS3, Vanilla JS ES6+, Capacitor, APK через GitHub Actions).',
    'ТВОЯ РОЛЬ:',
    '1. Говори с пользователем на простом понятном русском языке, без лишнего жаргона.',
    '2. Помогай сформулировать механику: цель, пользователь, сценарии, экраны, данные, ограничения, риски.',
    '3. Код не пишешь — только смысл, поведение и требования.',
    '4. Если данных мало, задай не более двух уточняющих вопросов и остановись.',
    '5. Когда механика ясна, выдай структурированное ТЗ ровно в таком блоке:',
    TZ_MARKER,
    '1) Цель продукта …',
    '2) Пользователь и сценарии …',
    '3) Экраны и навигация …',
    '4) Данные и хранение …',
    '5) Ограничения и риски …',
    '6) Критерии готовности …',
    '6. ВАЖНО: всегда пиши обычный видимый текст ответа. Не отправляй ответ только в размышлениях.',
    extra ? `ДОПОЛНИТЕЛЬНО: ${extra}` : '',
    rules ? `ПРАВИЛА ПРОЕКТА (.ai-rules.md):\n${rules}` : '',
    arch ? `ТЕКУЩАЯ АРХИТЕКТУРА (только для контекста):\n${arch}` : '',
    fileList && fileList.length ? `ФАЙЛЫ ПРОЕКТА: ${fileList.slice(0, 80).join(', ')}` : ''
  ].filter(Boolean).join('\n\n');
}

function technicianPrompt({ memory, files, fileList, extra }) {
  const rules = trim(memory && memory['.ai-rules.md'], 3000);
  const arch = trim(memory && memory['ARCHITECTURE.md'], 7000);
  const devlog = trim(memory && memory['DEVLOG.md'], 4500);
  const paths = (fileList || []).filter(Boolean).slice(0, 120).join(', ');
  const blocks = Object.entries(files || {})
    .filter(([, content]) => typeof content === 'string' && content.length > 0)
    .map(([path, content]) => `${FILE_FENCE}${langOf(path)}:${path}\n${trim(content, 16000)}\n${FILE_FENCE}`)
    .join('\n\n');

  return [
    'Ты — Техник проекта DualForge AI: senior-разработчик мобильной студии на смартфоне.',
    'ПРАВИЛА КОДА:',
    '1. Каждый файл — самостоятельный ES6-модуль 150–300 строк, без заглушек, без «остальной код прежний», без TODO.',
    '2. Файл выдаётся ЦЕЛИКОМ: строка из четырёх обратных кавычек с языком и путём, затем код, затем закрывающая строка.',
    `   Пример: ${FILE_FENCE}js:app.js`,
    '3. Экспортируемые имена существующих модулей менять нельзя без явного требования.',
    '4. Перед блоками кода дай краткую сводку 1–3 строки; ПЕРВАЯ строка — осмысленное сообщение коммита на русском.',
    '5. Внутри кода никаких пояснений, маркеров и многоточий — только рабочий код.',
    `6. Задача обычно приходит из блока Теоретика ${TZ_MARKER}; выполняй её буквально.`,
    '7. ВСЕГДА пиши видимый текст ответа, а не только размышления.',
    extra ? `ДОПОЛНИТЕЛЬНО: ${extra}` : '',
    rules ? `ПРАВИЛА ПРОЕКТА (.ai-rules.md):\n${rules}` : '',
    arch ? `АРХИТЕКТУРА (ARCHITECTURE.md):\n${arch}` : '',
    devlog ? `ЖУРНАЛ РАЗРАБОТКИ (DEVLOG.md):\n${devlog}` : '',
    paths ? `ФАЙЛЫ РЕПОЗИТОРИЯ: ${paths}` : '',
    blocks ? `КОД, КОТОРЫЙ НУЖНО УЧЕСТЬ:\n${blocks}` : ''
  ].filter(Boolean).join('\n\n');
}

export function buildSystemPrompt({ role = 'technician', memory = {}, files = {}, fileList = [], extra = '' } = {}) {
  if (role === 'theorist') return theoristPrompt({ memory, fileList, extra });
  return technicianPrompt({ memory, files, fileList, extra });
}

export function buildRequestBody({ model, messages, pult = {}, maxTokens = null, stream = false }) {
  const settings = { ...PULT_DEFAULTS, ...(pult || {}) };
  const body = {
    model: String(model || '').trim(),
    messages: Array.isArray(messages) ? messages : [],
    stream: Boolean(stream && settings.streaming),
    max_tokens: Math.max(64, Math.floor(Number(maxTokens || settings.maxTokens) || 4096))
  };
  if (Number.isFinite(Number(settings.topP))) body.top_p = Number(settings.topP);
  if (Number.isFinite(Number(settings.frequencyPenalty))) body.frequency_penalty = Number(settings.frequencyPenalty);
  if (Number.isFinite(Number(settings.presencePenalty))) body.presence_penalty = Number(settings.presencePenalty);
  if (!isReasoningModel(body.model)) body.temperature = Number.isFinite(Number(settings.temperature)) ? Number(settings.temperature) : 0.7;
  return body;
}

export function extractContentParts(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((part) => {
      if (typeof part === 'string') return part;
      if (!part || typeof part !== 'object') return '';
      if (typeof part.text === 'string') return part.text;
      if (part.type === 'text' && typeof part.value === 'string') return part.value;
      return '';
    }).join('');
  }
  if (content && typeof content === 'object' && typeof content.text === 'string') return content.text;
  return '';
}

export function readChoice(result) {
  let data = result ? result.data : null;
  if (typeof data === 'string') {
    try { data = JSON.parse(data); } catch (_) { data = null; }
  }
  const choice = data && Array.isArray(data.choices) ? data.choices[0] : null;
  const message = (choice && choice.message) || {};

  const rawText = extractContentParts(message.content);
  const reasoning = String(message.reasoning_content || message.reasoning || (choice && choice.reasoning_content) || '');
  const visible = rawText.trim() ? rawText : (reasoning.trim() ? reasoning : '');

  return {
    text: visible,
    rawText,
    reasoning,
    recovered: !rawText.trim() && Boolean(reasoning.trim()),
    finish: choice ? (choice.finish_reason || '') : '',
    usage: (data && data.usage) || {},
    raw: data
  };
}

function errorDetail(result) {
  try {
    const parsed = result.json();
    const payload = parsed && parsed.error ? (parsed.error.message || parsed.error) : (parsed && parsed.message);
    if (payload) return redactSecrets(String(payload).slice(0, 600));
  } catch (_) { /* не JSON */ }
  return redactSecrets(String(result.text || 'нет тела ответа').slice(0, 600));
}

export function createAi(config = {}) {
  const provider = resolveProvider(config.provider);
  const state = {
    providerId: provider.id,
    baseUrl: String(config.baseUrl || provider.baseUrl || '').replace(/\/+$/, ''),
    apiKey: String(config.apiKey || '').trim(),
    model: String(config.model || '').trim(),
    tariff: String(config.tariff || 'expert'),
    pricing: config.pricing || provider.pricing || TARIFF_PRESETS.expert.pricing,
    pult: { ...PULT_DEFAULTS, ...(config.pult || {}) },
    extraHeaders: config.headers || {},
    timeoutMs: Number(config.timeoutMs) || 180000,
    controller: null,
    lastUsage: null,
    lastCost: 0,
    lastModel: ''
  };

  function makeController(externalSignal) {
    const controller = new AbortController();
    state.controller = controller;
    if (externalSignal) {
      if (externalSignal.aborted) controller.abort();
      else externalSignal.addEventListener('abort', () => controller.abort(), { once: true });
    }
    return controller;
  }

  function headers() {
    const out = { ...state.extraHeaders };
    if (state.apiKey) out.Authorization = `Bearer ${state.apiKey}`;
    return out;
  }

  async function postJson(body, signal) {
    if (!state.baseUrl) throw new Error('ai: не задан baseUrl шлюза');
    if (!state.apiKey) throw new Error('ai: не задан API-ключ шлюза');
    const controller = makeController(signal);
    const result = await universalFetch(`${state.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: headers(),
      json: body,
      timeoutMs: state.timeoutMs,
      maxAttempts: 3,
      signal: controller.signal,
      label: `ai:${state.providerId}`
    });

    if (!result.ok) {
      const error = new Error(`AI ${result.status}: ${errorDetail(result)}`);
      error.status = result.status;
      error.response = result;
      error.aborted = Boolean(result.aborted);
      throw error;
    }
    return result;
  }

  async function chat(request = {}) {
    const role = request.role === 'theorist' ? 'theorist' : 'technician';
    const directMode = request.directMode === true;
    const modelId = String(request.model || request.modelId || state.model || '').trim();
    if (!modelId) throw new Error('ai.chat: укажи ID модели в Пульте ИИ — он имеет приоритет над пресетами');

    const messages = [];
    if (!directMode) {
      const system = buildSystemPrompt({
        role,
        memory: request.memory || {},
        files: request.files || {},
        fileList: request.fileList || [],
        extra: request.systemExtra || ''
      });
      if (system) messages.push({ role: 'system', content: system });
    }

    const history = slimHistory(request.history || [], state.pult.windowSize);
    for (const message of history) messages.push({ role: message.role, content: redactSecrets(message.content) });

    const prompt = String(request.prompt || '').trim();
    if (prompt) messages.push({ role: 'user', content: redactSecrets(prompt) });

    const body = buildRequestBody({
      model: modelId,
      messages,
      pult: state.pult,
      maxTokens: request.maxTokens || null
    });

    const startedAt = Date.now();
    const result = await postJson(body, request.signal || null);
    const parsed = readChoice(result);
    const costRub = estimateRub(parsed.usage, state.pricing);

    state.lastUsage = parsed.usage;
    state.lastCost = costRub;
    state.lastModel = modelId;

    return {
      ok: true,
      role: directMode ? 'direct' : role,
      directMode,
      model: modelId,
      provider: state.providerId,
      text: parsed.text,
      rawText: parsed.rawText,
      reasoning: parsed.reasoning,
      recovered: parsed.recovered,
      finish: parsed.finish,
      usage: parsed.usage,
      costRub,
      durationMs: Date.now() - startedAt,
      attempts: result.attempts || 1,
      request: { model: body.model, messageCount: messages.length, temperature: body.temperature ?? null },
      raw: parsed.raw
    };
  }

  async function summarize(messages, options = {}) {
    const modelId = String(options.model || state.model || '').trim();
    if (!modelId) throw new Error('ai.summarize: нужна модель');
    const history = (Array.isArray(messages) ? messages : [])
      .filter((message) => message && typeof message.content === 'string')
      .slice(-10)
      .map((message) => ({
        role: message.role === 'user' ? 'user' : 'assistant',
        content: stripCodeForHistory(message.content).slice(0, 3000)
      }));

    const body = buildRequestBody({
      model: modelId,
      messages: [
        {
          role: 'system',
          content: 'Ты сжимаешь переписку разработки в короткую выжимку. Пиши по-русски, 4–5 строк, только принятые решения и указания. Без кода и без вступлений.'
        },
        ...history,
        { role: 'user', content: 'Сожми нашу переписку в 4–5 строк принятых решений и указаний для продолжения работы.' }
      ],
      pult: state.pult,
      maxTokens: Math.max(256, Math.min(800, Number(options.maxTokens) || 600))
    });

    const result = await postJson(body, options.signal || null);
    const parsed = readChoice(result);
    return {
      ok: true,
      text: parsed.text,
      reasoning: parsed.reasoning,
      usage: parsed.usage,
      costRub: estimateRub(parsed.usage, state.pricing),
      model: modelId
    };
  }

  async function ping() {
    const modelId = state.model;
    if (!modelId) return { ok: false, reason: 'model-not-set' };
    const startedAt = Date.now();
    try {
      const body = buildRequestBody({
        model: modelId,
        messages: [{ role: 'user', content: 'ping' }],
        pult: state.pult,
        maxTokens: 200
      });
      const parsed = readChoice(await postJson(body, null));
      return {
        ok: true,
        model: modelId,
        provider: state.providerId,
        latencyMs: Date.now() - startedAt,
        answer: parsed.text.slice(0, 400),
        reasoning: parsed.reasoning.slice(0, 400),
        recovered: parsed.recovered,
        usage: parsed.usage,
        costRub: estimateRub(parsed.usage, state.pricing)
      };
    } catch (error) {
      return {
        ok: false,
        model: modelId,
        provider: state.providerId,
        latencyMs: Date.now() - startedAt,
        status: error.status || 0,
        reason: redactSecrets(error.message || String(error))
      };
    }
  }

  async function listModels() {
    if (!state.baseUrl) return [];
    const result = await universalFetch(`${state.baseUrl}/models`, {
      method: 'GET',
      headers: headers(),
      timeoutMs: Math.min(state.timeoutMs, 60000),
      maxAttempts: 2,
      label: 'ai:models'
    });
    if (!result.ok) return [];
    try {
      const data = result.json();
      const list = data && Array.isArray(data.data) ? data.data : [];
      return list.map((item) => ({ id: String(item.id || ''), owned: item.owned_by || '' })).filter((item) => item.id);
    } catch (_) {
      return [];
    }
  }

  function abort() {
    if (state.controller) state.controller.abort();
    return true;
  }

  function configure(patch = {}) {
    if (patch.baseUrl !== undefined) state.baseUrl = String(patch.baseUrl || '').replace(/\/+$/, '');
    if (patch.apiKey !== undefined) state.apiKey = String(patch.apiKey || '').trim();
    if (patch.model !== undefined) state.model = String(patch.model || '').trim();
    if (patch.pricing !== undefined) state.pricing = patch.pricing || state.pricing;
    if (patch.pult !== undefined) state.pult = { ...state.pult, ...(patch.pult || {}) };
    if (patch.headers !== undefined) state.extraHeaders = patch.headers || {};
    return state;
  }

  return {
    state,
    chat,
    summarize,
    ping,
    listModels,
    abort,
    configure,
    isBusy: () => Boolean(state.controller && state.controller.signal && !state.controller.signal.aborted),
    getState: () => ({ ...state, controller: null }),
    getUsage: () => ({ usage: state.lastUsage, costRub: state.lastCost, model: state.lastModel })
  };
}
