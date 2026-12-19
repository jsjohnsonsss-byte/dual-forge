/**
 * DualForge AI — economy.js
 * Шаблоны AI-площадок, валюты, Блок А (5 ИИ-модулей), Блок Б (4 тарифа),
 * раздельный учёт расходов по 4 режимам и общий итог по проекту.
 */

import { now, getGateway, saveGateway, getProject, accountUsage } from './db.js';
import { estimateRub } from './ai.js';

export const TARIFF_ORDER = Object.freeze(['econom', 'expert', 'pro', 'master']);
export const MODULE_ORDER = Object.freeze(['theorist', 'technician', 'direct', 'router', 'doctor']);
export const MODE_KEYS = Object.freeze(['theorist', 'technician', 'direct', 'doctor']);

export const MODE_LABELS = Object.freeze({
  theorist: 'Теоретик',
  technician: 'Техник',
  direct: 'Прямой режим',
  doctor: 'Доктор'
});

export const TARIFF_LABELS = Object.freeze({
  econom: 'Эконом',
  expert: 'Знаток',
  pro: 'Профи',
  master: 'Мастер'
});

export const MODULE_META = Object.freeze({
  theorist: { id: 'theorist', label: '1. Теоретик', sub: 'идеи и ТЗ' },
  technician: { id: 'technician', label: '2. Техник', sub: 'базовый кодер' },
  direct: { id: 'direct', label: '3. Прямой режим', sub: 'свободный чат' },
  router: { id: 'router', label: '4. Маршрутизатор', sub: 'поиск нужных файлов' },
  doctor: { id: 'doctor', label: '5. Доктор', sub: 'диагностика и лечение ошибок' }
});

export const FALLBACK_MODEL = 'deepseek-v4.1-flash-1017';
export const FALLBACK_PRICING = Object.freeze({ priceIn: 0.4, priceOut: 80 });

export const CURRENCIES = Object.freeze({
  RUB: { code: 'RUB', symbol: '₽', label: 'Рубль', rateToRub: 1, digits: 2 },
  USD: { code: 'USD', symbol: '$', label: 'Доллар', rateToRub: 92, digits: 4 },
  EUR: { code: 'EUR', symbol: '€', label: 'Евро', rateToRub: 100, digits: 4 }
});

export const DEFAULT_TARIFFS = Object.freeze({
  econom: { id: 'econom', label: 'Эконом', model: 'deepseek-v4.1-flash-1017', priceIn: 0.4, priceOut: 80, reserve: 1.15 },
  expert: { id: 'expert', label: 'Знаток', model: 'qwen3-coder-next', priceIn: 1.5, priceOut: 6, reserve: 1.2 },
  pro: { id: 'pro', label: 'Профи', model: 'qwen4-max', priceIn: 10, priceOut: 40, reserve: 1.3 },
  master: { id: 'master', label: 'Мастер', model: 'claude-sonnet-5.5', priceIn: 30, priceOut: 150, reserve: 1.4 }
});

export const DEFAULT_MODULES = Object.freeze({
  theorist: 'deepseek-v4.1-flash-1017',
  technician: 'qwen3-coder-next',
  direct: 'qwen4-max',
  router: 'deepseek-v4.1-flash-1017',
  doctor: 'claude-sonnet-5.5'
});

export const ECONOMY_DEFAULTS = Object.freeze({
  currency: 'RUB',
  rubMode: true,
  rate: { USD: 92, EUR: 100 },
  limitRub: 500,
  warnAt: 0.8,
  templateId: 'aitunnel'
});

export const PLATFORM_TEMPLATES = Object.freeze({
  aitunnel: {
    id: 'aitunnel', label: 'AITUNNEL', provider: 'aitunnel',
    baseUrl: 'https://api.aitunnel.ru/v1', currency: 'RUB', rubMode: true,
    note: 'Российский шлюз, цены в рублях. Ключ вида sk-... Поддерживает reasoning-модели.',
    models: [
      { id: 'deepseek-v4.1-flash-1017', priceIn: 0.4, priceOut: 80 },
      { id: 'qwen3-coder-next', priceIn: 1.5, priceOut: 6 },
      { id: 'qwen4-max', priceIn: 10, priceOut: 40 },
      { id: 'claude-sonnet-5.5', priceIn: 30, priceOut: 150 }
    ],
    tariffs: {
      econom: { model: 'deepseek-v4.1-flash-1017', priceIn: 0.4, priceOut: 80, reserve: 1.15 },
      expert: { model: 'qwen3-coder-next', priceIn: 1.5, priceOut: 6, reserve: 1.2 },
      pro: { model: 'qwen4-max', priceIn: 10, priceOut: 40, reserve: 1.3 },
      master: { model: 'claude-sonnet-5.5', priceIn: 30, priceOut: 150, reserve: 1.4 }
    },
    modules: {
      theorist: 'deepseek-v4.1-flash-1017', technician: 'qwen3-coder-next',
      direct: 'qwen4-max', router: 'deepseek-v4.1-flash-1017', doctor: 'claude-sonnet-5.5'
    }
  },
  polza: {
    id: 'polza', label: 'Polza AI', provider: 'polza',
    baseUrl: 'https://api.polza.ai/api/v1', currency: 'RUB', rubMode: true,
    note: 'Российская площадка, цены в рублях. Модели с префиксами провайдеров.',
    models: [
      { id: 'deepseek-v3.2', priceIn: 0.6, priceOut: 2.2 },
      { id: 'qwen3-coder-plus', priceIn: 1.2, priceOut: 5 },
      { id: 'gpt-5.1-mini', priceIn: 2, priceOut: 8 },
      { id: 'claude-sonnet-5.5', priceIn: 28, priceOut: 140 }
    ],
    tariffs: {
      econom: { model: 'deepseek-v3.2', priceIn: 0.6, priceOut: 2.2, reserve: 1.15 },
      expert: { model: 'qwen3-coder-plus', priceIn: 1.2, priceOut: 5, reserve: 1.2 },
      pro: { model: 'gpt-5.1-mini', priceIn: 2, priceOut: 8, reserve: 1.25 },
      master: { model: 'claude-sonnet-5.5', priceIn: 28, priceOut: 140, reserve: 1.4 }
    },
    modules: {
      theorist: 'deepseek-v3.2', technician: 'qwen3-coder-plus',
      direct: 'gpt-5.1-mini', router: 'deepseek-v3.2', doctor: 'claude-sonnet-5.5'
    }
  },
  proxyapi: {
    id: 'proxyapi', label: 'ProxyAPI', provider: 'proxyapi',
    baseUrl: 'https://api.proxyapi.ru/openai/v1', currency: 'RUB', rubMode: true,
    note: 'OpenAI-совместимый шлюз в рублях. Подходит для gpt-* и claude-* моделей.',
    models: [
      { id: 'gpt-5.1-mini', priceIn: 1.8, priceOut: 7.2 },
      { id: 'o4-mini', priceIn: 4, priceOut: 16 },
      { id: 'gpt-5.1', priceIn: 10, priceOut: 40 },
      { id: 'claude-sonnet-5.5', priceIn: 30, priceOut: 150 }
    ],
    tariffs: {
      econom: { model: 'gpt-5.1-mini', priceIn: 1.8, priceOut: 7.2, reserve: 1.15 },
      expert: { model: 'o4-mini', priceIn: 4, priceOut: 16, reserve: 1.25 },
      pro: { model: 'gpt-5.1', priceIn: 10, priceOut: 40, reserve: 1.3 },
      master: { model: 'claude-sonnet-5.5', priceIn: 30, priceOut: 150, reserve: 1.4 }
    },
    modules: {
      theorist: 'gpt-5.1-mini', technician: 'o4-mini',
      direct: 'gpt-5.1', router: 'gpt-5.1-mini', doctor: 'claude-sonnet-5.5'
    }
  },
  openrouter: {
    id: 'openrouter', label: 'OpenRouter', provider: 'openrouter',
    baseUrl: 'https://openrouter.ai/api/v1', currency: 'USD', rubMode: false,
    note: 'Цены в долларах, модели с префиксом провайдера: deepseek/..., anthropic/...',
    models: [
      { id: 'deepseek/deepseek-chat-v3.2', priceIn: 0.3, priceOut: 1.2 },
      { id: 'qwen/qwen3-coder-next', priceIn: 0.6, priceOut: 2.4 },
      { id: 'openai/gpt-5.1', priceIn: 2, priceOut: 8 },
      { id: 'anthropic/claude-sonnet-5.5', priceIn: 3, priceOut: 15 }
    ],
    tariffs: {
      econom: { model: 'deepseek/deepseek-chat-v3.2', priceIn: 0.3, priceOut: 1.2, reserve: 1.15 },
      expert: { model: 'qwen/qwen3-coder-next', priceIn: 0.6, priceOut: 2.4, reserve: 1.2 },
      pro: { model: 'openai/gpt-5.1', priceIn: 2, priceOut: 8, reserve: 1.3 },
      master: { model: 'anthropic/claude-sonnet-5.5', priceIn: 3, priceOut: 15, reserve: 1.4 }
    },
    modules: {
      theorist: 'deepseek/deepseek-chat-v3.2', technician: 'qwen/qwen3-coder-next',
      direct: 'openai/gpt-5.1', router: 'deepseek/deepseek-chat-v3.2', doctor: 'anthropic/claude-sonnet-5.5'
    }
  },
  google: {
    id: 'google', label: 'Google AI Studio', provider: 'google',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/', currency: 'USD', rubMode: false,
    note: 'OpenAI-совместимый вход Google. Цены в долларах: gemini-2.5-flash / gemini-2.5-pro.',
    models: [
      { id: 'gemini-2.5-flash', priceIn: 0.3, priceOut: 2.5 },
      { id: 'gemini-2.5-pro', priceIn: 1.25, priceOut: 10 }
    ],
    tariffs: {
      econom: { model: 'gemini-2.5-flash', priceIn: 0.3, priceOut: 2.5, reserve: 1.15 },
      expert: { model: 'gemini-2.5-flash', priceIn: 0.3, priceOut: 2.5, reserve: 1.2 },
      pro: { model: 'gemini-2.5-pro', priceIn: 1.25, priceOut: 10, reserve: 1.25 },
      master: { model: 'gemini-2.5-pro', priceIn: 1.25, priceOut: 10, reserve: 1.4 }
    },
    modules: {
      theorist: 'gemini-2.5-flash', technician: 'gemini-2.5-flash',
      direct: 'gemini-2.5-pro', router: 'gemini-2.5-flash', doctor: 'gemini-2.5-pro'
    }
  },
  custom: {
    id: 'custom', label: 'Свой вариант', provider: 'custom',
    baseUrl: '', currency: 'RUB', rubMode: true,
    note: 'Чистые поля: впиши любой OpenAI-совместимый Base URL, модели и цены вручную.',
    models: [],
    tariffs: {
      econom: { model: '', priceIn: 0, priceOut: 0, reserve: 1.15 },
      expert: { model: '', priceIn: 0, priceOut: 0, reserve: 1.2 },
      pro: { model: '', priceIn: 0, priceOut: 0, reserve: 1.3 },
      master: { model: '', priceIn: 0, priceOut: 0, reserve: 1.4 }
    },
    modules: { theorist: '', technician: '', direct: '', router: '', doctor: '' }
  }
});

export const PLATFORM_KEYS = Object.freeze(Object.keys(PLATFORM_TEMPLATES));
export const PROVIDER_KEYS = PLATFORM_KEYS;

export function resolveCurrency(code) {
  return CURRENCIES[String(code || 'RUB').toUpperCase()] || CURRENCIES.RUB;
}

export function formatNumber(value, digits = 2) {
  return (Number(value) || 0).toLocaleString('ru-RU', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function platformTemplate(id) {
  return PLATFORM_TEMPLATES[String(id || 'custom')] || PLATFORM_TEMPLATES.custom;
}

export function platformCatalog(id) {
  return platformTemplate(id).models.slice();
}

export function blankModeSpend() {
  return { rub: 0, tokensIn: 0, tokensOut: 0, requests: 0, chats: 0 };
}

export function normalizeModeSpend(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const mode of MODE_KEYS) {
    const item = src[mode] && typeof src[mode] === 'object' ? src[mode] : {};
    out[mode] = {
      rub: Number(item.rub) || 0,
      tokensIn: Number(item.tokensIn) || 0,
      tokensOut: Number(item.tokensOut) || 0,
      requests: Number(item.requests) || 0,
      chats: Number(item.chats) || 0
    };
  }
  return out;
}

export function normalizeModules(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const id of MODULE_ORDER) {
    const item = src[id];
    const value = String(item && typeof item === 'object' ? item.model : (item || '')).trim();
    out[id] = { id, label: MODULE_META[id].label, sub: MODULE_META[id].sub, model: value || FALLBACK_MODEL };
  }
  return out;
}

export function normalizeTariffs(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const id of TARIFF_ORDER) {
    const patch = src[id] && typeof src[id] === 'object' ? src[id] : {};
    const base = DEFAULT_TARIFFS[id];
    const modelRaw = String(patch.model !== undefined ? patch.model : base.model).trim();
    const priceInRaw = Number.isFinite(Number(patch.priceIn)) ? Number(patch.priceIn) : base.priceIn;
    const priceOutRaw = Number.isFinite(Number(patch.priceOut)) ? Number(patch.priceOut) : base.priceOut;
    const reserve = Number(patch.reserve) >= 1 ? Number(patch.reserve) : base.reserve;
    out[id] = {
      id,
      label: TARIFF_LABELS[id],
      model: modelRaw || FALLBACK_MODEL,
      priceIn: modelRaw ? priceInRaw : FALLBACK_PRICING.priceIn,
      priceOut: modelRaw ? priceOutRaw : FALLBACK_PRICING.priceOut,
      reserve
    };
  }
  return out;
}

export function normalizeEconomy(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const currencyCode = String(src.currency || '').toUpperCase();
  return {
    currency: CURRENCIES[currencyCode] ? currencyCode : ECONOMY_DEFAULTS.currency,
    rubMode: src.rubMode !== undefined ? Boolean(src.rubMode) : ECONOMY_DEFAULTS.rubMode,
    rate: {
      USD: Number(src.rate && src.rate.USD) > 0 ? Number(src.rate.USD) : ECONOMY_DEFAULTS.rate.USD,
      EUR: Number(src.rate && src.rate.EUR) > 0 ? Number(src.rate.EUR) : ECONOMY_DEFAULTS.rate.EUR
    },
    limitRub: Number.isFinite(Number(src.limitRub)) && Number(src.limitRub) >= 0 ? Number(src.limitRub) : ECONOMY_DEFAULTS.limitRub,
    warnAt: Number(src.warnAt) > 0 && Number(src.warnAt) <= 1 ? Number(src.warnAt) : ECONOMY_DEFAULTS.warnAt,
    templateId: PLATFORM_TEMPLATES[String(src.templateId || '')] ? String(src.templateId) : ECONOMY_DEFAULTS.templateId,
    tariffs: normalizeTariffs(src.tariffs),
    modules: normalizeModules(src.modules),
    spendModes: normalizeModeSpend(src.spendModes),
    updatedAt: Number(src.updatedAt) || 0
  };
}

export function effectiveTariff(economy, tariffId = 'expert') {
  const eco = economy && economy.tariffs ? economy : normalizeEconomy(economy);
  const id = TARIFF_ORDER.includes(tariffId) ? tariffId : 'expert';
  return eco.tariffs[id];
}

export function effectiveModuleModel(economy, moduleId = 'theorist') {
  const eco = economy && economy.modules ? economy : normalizeEconomy(economy);
  const id = MODULE_ORDER.includes(moduleId) ? moduleId : 'theorist';
  return eco.modules[id].model || FALLBACK_MODEL;
}

export function pricingForModel(economy, model, fallback = FALLBACK_PRICING) {
  const name = String(model || '').trim();
  const keys = [economy && economy.templateId, ...PLATFORM_KEYS].filter(Boolean);
  for (const key of keys) {
    const tpl = PLATFORM_TEMPLATES[key];
    if (!tpl) continue;
    const found = tpl.models.find((item) => item.id === name);
    if (found) return { priceIn: found.priceIn, priceOut: found.priceOut };
  }
  if (economy && economy.tariffs) {
    for (const id of TARIFF_ORDER) {
      const tariff = economy.tariffs[id];
      if (tariff.model === name) return { priceIn: tariff.priceIn, priceOut: tariff.priceOut };
    }
  }
  return { priceIn: Number(fallback.priceIn) || 0, priceOut: Number(fallback.priceOut) || 0 };
}

export function resolveModelFor(options = {}) {
  const eco = normalizeEconomy(options.economy || null);
  const tariffId = TARIFF_ORDER.includes(options.tariffId) ? options.tariffId : 'expert';
  const moduleId = MODULE_ORDER.includes(options.moduleId) ? options.moduleId : 'technician';
  const tariff = eco.tariffs[tariffId];

  if (moduleId === 'technician') {
    return {
      moduleId,
      tariffId,
      model: tariff.model || FALLBACK_MODEL,
      pricing: { priceIn: tariff.priceIn, priceOut: tariff.priceOut },
      source: 'tariff'
    };
  }

  const model = eco.modules[moduleId].model || FALLBACK_MODEL;
  return {
    moduleId,
    tariffId,
    model,
    pricing: pricingForModel(eco, model, { priceIn: tariff.priceIn, priceOut: tariff.priceOut }),
    source: 'module'
  };
}

export function buildTemplatePatch(templateId = 'aitunnel') {
  const tpl = platformTemplate(templateId);
  const tariffs = {};
  for (const id of TARIFF_ORDER) {
    const row = (tpl.tariffs && tpl.tariffs[id]) || {};
    tariffs[id] = {
      id,
      model: row.model || '',
      priceIn: Number(row.priceIn) || 0,
      priceOut: Number(row.priceOut) || 0,
      reserve: Number(row.reserve) || DEFAULT_TARIFFS[id].reserve
    };
  }
  return {
    templateId: tpl.id,
    gateway: { label: tpl.label, provider: tpl.provider, baseUrl: tpl.baseUrl },
    models: tpl.models.map((item) => ({ id: item.id, priceIn: item.priceIn, priceOut: item.priceOut, enabled: true })),
    economy: {
      templateId: tpl.id,
      currency: tpl.currency,
      rubMode: tpl.rubMode,
      tariffs,
      modules: Object.assign({}, tpl.modules)
    }
  };
}

export function formatMoney(amountRub, options = {}) {
  const meta = resolveCurrency(options.currency || 'RUB');
  const rub = Number(amountRub) || 0;
  const rubMode = options.rubMode !== false;
  const rateValue = Number(options.rate && options.rate[meta.code]) || meta.rateToRub || 1;
  const amount = rubMode || meta.code === 'RUB' ? rub : rub / rateValue;
  const symbol = rubMode ? CURRENCIES.RUB.symbol : meta.symbol;
  return formatNumber(amount, meta.digits) + ' ' + symbol;
}

export function forecastCost(options = {}) {
  const tariff = options.tariff || DEFAULT_TARIFFS[options.tariffId] || DEFAULT_TARIFFS.expert;
  const meta = resolveCurrency(options.currency || 'RUB');
  const rubMode = options.rubMode !== false;
  const reserve = Math.max(1, Number(tariff.reserve) || 1);
  const inTok = Math.max(0, Math.round(Number(options.tokensIn) || 0));
  const outTok = Math.max(0, Math.round(Number(options.tokensOut) || 0));
  const base = estimateRub(
    { prompt_tokens: inTok, completion_tokens: outTok },
    { in: Number(tariff.priceIn) || 0, out: Number(tariff.priceOut) || 0 }
  );
  const amount = Number((base * reserve).toFixed(6));
  const rateValue = Number(options.rate && options.rate[meta.code]) || meta.rateToRub || 1;
  const rub = rubMode || meta.code === 'RUB' ? amount : Number((amount * rateValue).toFixed(6));
  const symbol = rubMode ? CURRENCIES.RUB.symbol : meta.symbol;
  return {
    tariffId: tariff.id || '',
    model: tariff.model || FALLBACK_MODEL,
    tokens: { in: inTok, out: outTok },
    base,
    reserve,
    amount,
    rub,
    symbol,
    text: 'вход ' + inTok + ' · выход ' + outTok + ' · ≈ ' + formatNumber(amount, meta.digits) + ' ' + symbol + ' (запас ×' + reserve + ')'
  };
}

export function spendSummary(project, options = {}) {
  const spend = (project && project.spend) || {};
  const total = Number(spend.total) || 0;
  const doctor = Number(spend.doctor) || 0;
  const limit = Number(options.limitRub) || 0;
  const warnAt = Number(options.warnAt) || ECONOMY_DEFAULTS.warnAt;
  const ratio = limit > 0 ? total / limit : 0;
  const level = limit > 0 && total >= limit ? 'over' : (limit > 0 && ratio >= warnAt ? 'warn' : 'ok');
  const money = (value) => formatMoney(value, options);
  return {
    total,
    doctor,
    other: Number((total - doctor).toFixed(6)),
    requests: Number(spend.requests) || 0,
    tokensIn: Number(spend.tokensIn) || 0,
    tokensOut: Number(spend.tokensOut) || 0,
    limit,
    ratio: Number(ratio.toFixed(4)),
    level,
    totalText: money(total),
    doctorText: money(doctor),
    limitText: limit ? money(limit) : 'без лимита'
  };
}

export function findEmptyModels(economy) {
  const list = [];
  const eco = economy && typeof economy === 'object' ? economy : {};
  for (const id of MODULE_ORDER) {
    const item = eco.modules && eco.modules[id];
    const value = item && typeof item === 'object' ? item.model : item;
    if (!String(value || '').trim()) list.push('модуль ' + MODULE_META[id].label);
  }
  for (const id of TARIFF_ORDER) {
    const item = eco.tariffs && eco.tariffs[id];
    if (!String((item && item.model) || '').trim()) list.push('тариф ' + TARIFF_LABELS[id]);
  }
  return list;
}

export function createEconomy(deps = {}) {
  const { gatewayId = null, projectId = null, onEvent = () => {} } = deps;
  const state = {
    gatewayId,
    projectId,
    economy: normalizeEconomy(null),
    project: null,
    spend: { total: 0, doctor: 0, requests: 0, tokensIn: 0, tokensOut: 0 },
    loaded: false,
    substitutes: []
  };

  const moneyOptions = () => ({
    currency: state.economy.currency,
    rate: state.economy.rate,
    rubMode: state.economy.rubMode
  });

  function modeSummary(modeId) {
    const mode = MODE_KEYS.includes(modeId) ? modeId : 'theorist';
    const item = state.economy.spendModes[mode] || blankModeSpend();
    const tokens = (Number(item.tokensIn) || 0) + (Number(item.tokensOut) || 0);
    const raw = mode === 'doctor'
      ? Number((state.project && state.project.spend && state.project.spend.doctor) || item.rub) || item.rub
      : item.rub;
    return {
      mode,
      label: MODE_LABELS[mode],
      rub: Number(item.rub) || 0,
      projectRub: Number(raw) || 0,
      rubText: formatMoney(item.rub, moneyOptions()),
      tokens,
      tokensIn: Number(item.tokensIn) || 0,
      tokensOut: Number(item.tokensOut) || 0,
      requests: Number(item.requests) || 0,
      chats: Number(item.chats) || 0
    };
  }

  function projectTotal() {
    const spend = state.project && state.project.spend ? state.project.spend : state.spend;
    const total = Number(spend && spend.total) || 0;
    const modesSum = MODE_KEYS.reduce((acc, mode) => acc + (Number(state.economy.spendModes[mode].rub) || 0), 0);
    const rub = Math.max(total, Number(modesSum.toFixed(6)));
    return {
      rub,
      rubText: formatMoney(rub, moneyOptions()),
      doctor: Number(spend && spend.doctor) || 0,
      requests: Number(spend && spend.requests) || 0,
      modes: MODE_KEYS.map((mode) => modeSummary(mode))
    };
  }

  function getState() {
    return {
      loaded: state.loaded,
      gatewayId: state.gatewayId,
      projectId: state.projectId,
      economy: state.economy,
      spend: state.spend,
      substitutes: state.substitutes.slice(),
      template: platformTemplate(state.economy.templateId),
      modes: MODE_KEYS.map((mode) => modeSummary(mode)),
      total: projectTotal(),
      summary: spendSummary(state.project, {
        limitRub: state.economy.limitRub,
        warnAt: state.economy.warnAt,
        currency: state.economy.currency,
        rate: state.economy.rate,
        rubMode: state.economy.rubMode
      })
    };
  }

  const emit = (type, payload = {}) => onEvent(type, Object.assign({}, payload, { state: getState() }));

  async function load() {
    const gateway = state.gatewayId ? await getGateway(state.gatewayId) : null;
    state.economy = normalizeEconomy(gateway ? gateway.economy : null);
    state.project = state.projectId ? await getProject(state.projectId) : null;
    state.spend = (state.project && state.project.spend) || { total: 0, doctor: 0, requests: 0, tokensIn: 0, tokensOut: 0 };
    state.loaded = true;
    emit('economy:loaded');
    return getState();
  }

  async function persist() {
    const empties = findEmptyModels(state.economy);
    state.economy = normalizeEconomy(state.economy);
    state.economy.updatedAt = now();
    state.substitutes = empties;
    if (state.gatewayId) await saveGateway({ id: state.gatewayId, economy: state.economy });
    emit('economy:saved', { note: empties.length ? 'подставлено: ' + empties.join(', ') : '' });
    return getState();
  }

  async function persistQuiet() {
    try {
      if (state.gatewayId) await saveGateway({ id: state.gatewayId, economy: state.economy });
    } catch (_) { /* счётчики не должны ломать чат */ }
  }

  function setCurrency(code) {
    state.economy.currency = resolveCurrency(code).code;
    emit('economy:currency');
    return state.economy.currency;
  }

  function setRubMode(on) {
    state.economy.rubMode = Boolean(on);
    emit('economy:rubmode');
    return state.economy.rubMode;
  }

  function setRate(code, value) {
    const meta = resolveCurrency(code);
    const amount = Number(value);
    if (Number.isFinite(amount) && amount > 0) state.economy.rate[meta.code] = amount;
    emit('economy:rate');
    return state.economy.rate;
  }

  function setLimit(value) {
    const amount = Number(value);
    if (Number.isFinite(amount) && amount >= 0) state.economy.limitRub = amount;
    emit('economy:limit');
    return state.economy.limitRub;
  }

  function updateTariff(id, patch = {}) {
    if (!TARIFF_ORDER.includes(id)) throw new Error('economy: неизвестный тариф ' + id);
    const next = Object.assign({}, state.economy.tariffs[id]);
    if (patch.model !== undefined) next.model = String(patch.model);
    if (patch.priceIn !== undefined) next.priceIn = Number(patch.priceIn) || 0;
    if (patch.priceOut !== undefined) next.priceOut = Number(patch.priceOut) || 0;
    if (patch.reserve !== undefined && Number(patch.reserve) >= 1) next.reserve = Number(patch.reserve);
    state.economy.tariffs[id] = next;
    emit('economy:tariff', { note: id });
    return next;
  }

  function setModule(moduleId, model) {
    if (!MODULE_ORDER.includes(moduleId)) throw new Error('economy: неизвестный модуль ' + moduleId);
    const next = Object.assign({}, state.economy.modules[moduleId]);
    next.model = String(model || '');
    state.economy.modules[moduleId] = next;
    emit('economy:module', { note: moduleId });
    return next;
  }

  async function applyTemplateToGateway(templateId) {
    const patch = buildTemplatePatch(templateId);
    state.economy = normalizeEconomy(Object.assign({}, state.economy, patch.economy));
    if (state.gatewayId) {
      await saveGateway({
        id: state.gatewayId,
        provider: patch.gateway.provider,
        baseUrl: patch.gateway.baseUrl,
        models: patch.models
      });
    }
    await persist();
    emit('economy:template', { note: patch.templateId });
    return patch;
  }

  async function applyRecommendations(providerId = 'aitunnel', options = {}) {
    if (!options || options.confirmed !== true) {
      return { applied: false, reason: 'explicit-confirmation-required', tariffs: state.economy.tariffs };
    }
    const patch = await applyTemplateToGateway(providerId);
    return { applied: true, provider: patch.templateId, tariffs: state.economy.tariffs };
  }

  function forecast(options = {}) {
    return forecastCost({
      tariff: effectiveTariff(state.economy, options.tariffId || 'expert'),
      tariffId: options.tariffId || 'expert',
      tokensIn: options.tokensIn,
      tokensOut: options.tokensOut,
      currency: state.economy.currency,
      rate: state.economy.rate,
      rubMode: state.economy.rubMode
    });
  }

  async function record(rub, kind = 'total', usage = {}) {
    const amount = Number(rub) || 0;
    const tokensIn = Number(usage.tokensIn ?? usage.prompt_tokens) || 0;
    const tokensOut = Number(usage.tokensOut ?? usage.completion_tokens) || 0;
    const requests = Number(usage.requests) || 1;
    const mode = MODE_KEYS.includes(kind) ? kind : null;

    if (mode) {
      const current = state.economy.spendModes[mode] || blankModeSpend();
      state.economy.spendModes[mode] = {
        rub: Number((current.rub + amount).toFixed(6)),
        tokensIn: current.tokensIn + tokensIn,
        tokensOut: current.tokensOut + tokensOut,
        requests: current.requests + requests,
        chats: current.chats
      };
      await persistQuiet();
    }

    if (state.projectId) {
      const project = await accountUsage(state.projectId, {
        rub: amount,
        kind: mode === 'doctor' ? 'doctor' : 'total',
        requests,
        tokensIn,
        tokensOut
      }).catch(() => null);
      if (project) {
        state.project = project;
        state.spend = project.spend || state.spend;
      }
    }

    emit('economy:spend', { note: (mode || 'total') + ':' + amount });
    return { mode: modeSummary(mode || 'theorist'), total: projectTotal() };
  }

  async function noteChat(modeId) {
    const mode = MODE_KEYS.includes(modeId) ? modeId : 'theorist';
    const current = state.economy.spendModes[mode] || blankModeSpend();
    state.economy.spendModes[mode] = { ...current, chats: current.chats + 1 };
    await persistQuiet();
    emit('economy:chat', { note: mode });
    return state.economy.spendModes[mode];
  }

  function resolveModel(moduleId = 'technician', tariffId = 'expert') {
    return resolveModelFor({ economy: state.economy, moduleId, tariffId });
  }

  return {
    state,
    getState,
    load,
    persist,
    setCurrency,
    setRubMode,
    setRate,
    setLimit,
    updateTariff,
    setModule,
    applyTemplateToGateway,
    applyRecommendations,
    forecast,
    record,
    noteChat,
    modeSummary,
    projectTotal,
    resolveModel,
    summary: () => getState().summary
  };
}

const esc = (value) => String(value == null ? '' : value)
  .replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

export function renderTemplatePicker(root, eco, options = {}) {
  if (!root) throw new Error('renderTemplatePicker: нужен корневой элемент');
  const { onNotice = () => {}, onApply = null } = options;

  const draw = () => {
    const shell = eco.getState();
    const current = shell.template;
    const choices = PLATFORM_KEYS.map((key) => {
      const tpl = PLATFORM_TEMPLATES[key];
      return '<option value="' + esc(tpl.id) + '"' + (shell.economy.templateId === tpl.id ? ' selected' : '') + '>' + esc(tpl.label) + '</option>';
    }).join('');

    const models = current.models.length
      ? current.models.map((item) =>
        '<span class="chip">' + esc(item.id) + ' · ' + esc(item.priceIn) + ' / ' + esc(item.priceOut) + '</span>'
      ).join('')
      : '<span class="chip">модели не заданы — впиши вручную</span>';

    root.innerHTML = '<section class="template-bar">'
      + '<div class="template-bar__head"><b>Быстрый выбор площадки</b>'
      + '<span class="template-bar__badge">' + esc(current.label) + '</span></div>'
      + '<label class="field"><span class="field__label">Шаблон AI-площадки</span>'
      + '<select id="dfTemplateSelect">' + choices + '</select></label>'
      + '<p class="template-bar__hint">' + esc(current.note) + '</p>'
      + '<div class="template-bar__row">'
      + '<button class="ghost-btn" type="button" data-act="apply-template">Подставить шаблон в поля</button>'
      + '<span class="template-bar__url">' + esc(current.baseUrl || 'свой URL — заполни вручную') + '</span>'
      + '</div>'
      + '<div class="template-bar__models">' + models + '</div>'
      + '<p class="template-bar__hint">Подстановка срабатывает только по нажатию. Дальше любое поле можно править руками — сохранение ничего не перезапишет.</p>'
      + '</section>';
  };

  if (!root.__dfTemplateBound) {
    root.__dfTemplateBound = true;
    root.addEventListener('click', async (event) => {
      const target = event.target;
      if (!target || !target.closest) return;
      const btn = target.closest('[data-act="apply-template"]');
      if (!btn) return;
      const select = root.querySelector('#dfTemplateSelect');
      const templateId = select ? select.value : 'aitunnel';
      btn.disabled = true;
      try {
        if (typeof onApply === 'function') await onApply(templateId);
        else await eco.applyTemplateToGateway(templateId);
        onNotice('Шаблон применён: ' + platformTemplate(templateId).label, 'ok');
        draw();
      } catch (error) {
        onNotice(String((error && error.message) || error), 'error');
      } finally {
        btn.disabled = false;
      }
    });
  }

  draw();
  return { redraw: draw, template: () => eco.getState().template };
}

export function renderEconomy(root, eco, options = {}) {
  if (!root) throw new Error('renderEconomy: нужен корневой элемент');
  const { onNotice = () => {}, showTemplates = false, activeMode = 'technician' } = options;
  const preview = { tariffId: 'expert', tokensIn: 900, tokensOut: 700, html: '' };

  const draw = () => {
    const shell = eco.getState();
    const e = shell.economy;
    const meta = resolveCurrency(e.currency);
    const symbol = e.rubMode ? CURRENCIES.RUB.symbol : meta.symbol;

    const currencyButtons = Object.values(CURRENCIES).map((item) =>
      '<button class="ghost-btn' + (e.currency === item.code ? ' is-active' : '') + '" type="button" data-currency="' + item.code + '">'
      + esc(item.symbol + ' ' + item.label) + '</button>'
    ).join('');

    const modules = MODULE_ORDER.map((id) => {
      const item = e.modules[id];
      return '<div class="module-row" data-module="' + id + '">'
        + '<div class="module-row__text"><b>' + esc(item.label) + '</b><span>' + esc(item.sub) + '</span></div>'
        + '<label class="field"><span class="field__label">ID модели</span>'
        + '<input type="text" spellcheck="false" data-field="model" value="' + esc(item.model) + '"></label>'
        + '</div>';
    }).join('');

    const tariffs = TARIFF_ORDER.map((id) => {
      const item = e.tariffs[id];
      return '<article class="tariff-card" data-tariff="' + id + '">'
        + '<header class="tariff-card__head"><b>' + esc(item.label) + '</b><span class="tariff-card__badge">тариф</span></header>'
        + '<label class="field"><span class="field__label">ID модели</span>'
        + '<input type="text" spellcheck="false" data-field="model" value="' + esc(item.model) + '"></label>'
        + '<label class="field"><span class="field__label">Цена входа за 1M, ' + esc(symbol) + '</span>'
        + '<input type="number" min="0" step="0.01" data-field="priceIn" value="' + esc(item.priceIn) + '"></label>'
        + '<label class="field"><span class="field__label">Цена выхода за 1M, ' + esc(symbol) + '</span>'
        + '<input type="number" min="0" step="0.01" data-field="priceOut" value="' + esc(item.priceOut) + '"></label>'
        + '<label class="field"><span class="field__label">Коэффициент запаса</span>'
        + '<input type="number" min="1" max="3" step="0.05" data-field="reserve" value="' + esc(item.reserve) + '"></label>'
        + '</article>';
    }).join('');

    const modes = MODE_KEYS.map((mode) => {
      const item = shell.modes.find((entry) => entry.mode === mode) || mockMode(mode);
      const isActive = mode === activeMode;
      return '<div class="mode-row" data-mode-row="' + mode + '" style="display:flex;flex-direction:column;gap:2px;padding:9px 10px;border-radius:10px;'
        + 'background:' + (isActive ? 'rgba(91,140,255,.10)' : '#161C26') + ';border:1px solid ' + (isActive ? 'rgba(91,140,255,.42)' : '#18202C') + '">'
        + '<b style="font-size:12.5px;color:' + (isActive ? '#8FB0FF' : '#E9EFF8') + '">' + esc(MODE_LABELS[mode]) + (isActive ? ' · активный' : '') + '</b>'
        + '<span style="font:11px/1.45 ui-monospace,monospace;color:#9BA8BC">'
        + 'токены: ' + formatNumber(item.tokens, 0) + ' (вход ' + formatNumber(item.tokensIn, 0) + ' / выход ' + formatNumber(item.tokensOut, 0) + ')'
        + ' · ' + esc(item.rubText) + ' · запросов: ' + formatNumber(item.requests, 0) + ' · чатов: ' + formatNumber(item.chats, 0)
        + '</span></div>';
    }).join('');

    const forecastChoices = TARIFF_ORDER.map((id) =>
      '<option value="' + id + '"' + (preview.tariffId === id ? ' selected' : '') + '>' + esc(e.tariffs[id].label) + '</option>'
    ).join('');

    const current = eco.forecast(preview);
    if (!preview.html) preview.html = current.text;

    const substitutes = shell.substitutes && shell.substitutes.length
      ? '<p class="panel__hint">Пустые строки заменены на ' + esc(FALLBACK_MODEL) + ' (' + esc(FALLBACK_PRICING.priceIn) + ' / ' + esc(FALLBACK_PRICING.priceOut) + '): ' + esc(shell.substitutes.join(', ')) + '</p>'
      : '<p class="panel__hint">Пустое поле модели не блокирует сохранение — подставится ' + esc(FALLBACK_MODEL) + ' (' + esc(FALLBACK_PRICING.priceIn) + ' / ' + esc(FALLBACK_PRICING.priceOut) + ').</p>';

    root.innerHTML = '<section class="economy">'
      + '<header class="economy__head"><h2>Экономика, модули и тарифы</h2>'
      + '<span class="economy__badge economy__badge--' + esc(shell.summary.level) + '">' + esc(shell.summary.level) + '</span></header>'
      + (showTemplates ? '<div id="dfEcoTemplates"></div>' : '')
      + '<div class="panel" style="border-color:rgba(91,140,255,.35)">'
      + '<div class="panel__head"><h3 class="panel__title">Расход по режимам</h3>'
      + '<span class="economy__badge">Всего по проекту: ' + esc(shell.total.rubText) + '</span></div>'
      + '<div style="display:flex;flex-direction:column;gap:6px">' + modes + '</div></div>'
      + '<div class="economy__currency">' + currencyButtons + '</div>'
      + '<div class="form-grid form-grid--two">'
      + '<label class="field"><span class="field__label">Курс USD к ₽</span>'
      + '<input type="number" min="1" step="0.5" id="ecoRateUSD" value="' + esc(e.rate.USD) + '"></label>'
      + '<label class="field"><span class="field__label">Курс EUR к ₽</span>'
      + '<input type="number" min="1" step="0.5" id="ecoRateEUR" value="' + esc(e.rate.EUR) + '"></label>'
      + '<label class="field"><span class="field__label">Предупреждающий лимит, ₽</span>'
      + '<input type="number" min="0" step="50" id="ecoLimit" value="' + esc(e.limitRub) + '"></label>'
      + '</div>'
      + '<div class="economy__row"><button class="ghost-btn" type="button" data-act="rubmode">Цены в рублях: ' + (e.rubMode ? 'вкл' : 'выкл') + '</button>'
      + '<span class="economy__hint">' + esc(meta.label) + ' · символ ' + esc(symbol) + '</span></div>'
      + '<div class="panel"><div class="panel__head"><h3 class="panel__title">Блок А — 5 ИИ-модулей</h3>'
      + '<span class="keys-view__badge">своя строка каждому</span></div>'
      + '<div class="modules-block">' + modules + '</div></div>'
      + '<div class="panel"><div class="panel__head"><h3 class="panel__title">Блок Б — 4 тарифа</h3>'
      + '<span class="keys-view__badge">полностью редактируемые</span></div>'
      + '<div class="tariff-grid">' + tariffs + '</div>'
      + substitutes + '</div>'
      + '<div class="economy__forecast">'
      + '<label class="field" style="flex:0 0 120px"><span class="field__label">Тариф прогноза</span>'
      + '<select id="ecoForecastTariff">' + forecastChoices + '</select></label>'
      + '<label class="field" style="flex:0 0 100px"><span class="field__label">Вход, ток</span>'
      + '<input type="number" min="0" step="50" id="ecoIn" value="' + esc(preview.tokensIn) + '"></label>'
      + '<label class="field" style="flex:0 0 100px"><span class="field__label">Выход, ток</span>'
      + '<input type="number" min="0" step="50" id="ecoOut" value="' + esc(preview.tokensOut) + '"></label>'
      + '<b id="ecoForecast">' + esc(preview.html) + '</b></div>'
      + '<div class="economy__spend">Всего потрачено: ' + esc(shell.summary.totalText)
      + ' · Из них на лечение ошибок: ' + esc(shell.summary.doctorText)
      + ' · Лимит: ' + esc(shell.summary.limitText) + '</div>'
      + '<div class="economy__row">'
      + '<button class="ghost-btn" type="button" data-act="recommend">Подставить рекомендации под шлюз</button>'
      + '<button class="send-btn" type="button" data-act="save">Сохранить модули и тарифы</button>'
      + '<span class="economy__hint">сохранение не перезаписывает ручные правки</span>'
      + '</div>'
      + '</section>';

    if (showTemplates) {
      const host = root.querySelector('#dfEcoTemplates');
      if (host) renderTemplatePicker(host, eco, { onNotice });
    }
  };

  const mockMode = (mode) => ({
    mode,
    label: MODE_LABELS[mode],
    rub: 0,
    rubText: formatNumber(0, 2) + ' ' + CURRENCIES.RUB.symbol,
    tokens: 0,
    tokensIn: 0,
    tokensOut: 0,
    requests: 0,
    chats: 0
  });

  if (!root.__dfEconomyBound) {
    root.__dfEconomyBound = true;

    root.addEventListener('click', async (event) => {
      const target = event.target;
      if (!target || !target.closest) return;
      const currencyBtn = target.closest('[data-currency]');
      if (currencyBtn) {
        eco.setCurrency(currencyBtn.getAttribute('data-currency'));
        await eco.persist();
        draw();
        return;
      }
      const btn = target.closest('[data-act]');
      if (!btn) return;
      const act = btn.getAttribute('data-act');
      btn.disabled = true;
      try {
        if (act === 'rubmode') {
          eco.setRubMode(!eco.getState().economy.rubMode);
          await eco.persist();
          draw();
        } else if (act === 'recommend') {
          const templateId = eco.getState().economy.templateId;
          await eco.applyTemplateToGateway(templateId);
          onNotice('Рекомендации применены: ' + platformTemplate(templateId).label, 'ok');
          draw();
        } else if (act === 'save') {
          const result = await eco.persist();
          onNotice(result.substitutes.length ? 'Сохранено, пустые поля заменены' : 'Модули и тарифы сохранены', 'ok');
          draw();
        }
      } catch (error) {
        onNotice(String((error && error.message) || error), 'error');
      } finally {
        btn.disabled = false;
      }
    });

    root.addEventListener('change', async (event) => {
      const target = event.target;
      if (!target || !target.getAttribute) return;
      const field = target.getAttribute('data-field');
      const card = target.closest ? target.closest('[data-tariff]') : null;
      const moduleRow = target.closest ? target.closest('[data-module]') : null;
      try {
        if (field && card) {
          eco.updateTariff(card.getAttribute('data-tariff'), { [field]: target.value });
          await eco.persist();
          draw();
          return;
        }
        if (field && moduleRow) {
          eco.setModule(moduleRow.getAttribute('data-module'), target.value);
          await eco.persist();
          draw();
          return;
        }
        if (target.id === 'ecoRateUSD') { eco.setRate('USD', target.value); await eco.persist(); draw(); return; }
        if (target.id === 'ecoRateEUR') { eco.setRate('EUR', target.value); await eco.persist(); draw(); return; }
        if (target.id === 'ecoLimit') { eco.setLimit(target.value); await eco.persist(); draw(); return; }
        if (target.id === 'ecoForecastTariff') { preview.tariffId = target.value; preview.html = ''; draw(); return; }
      } catch (error) {
        onNotice(String((error && error.message) || error), 'error');
      }
    });

    root.addEventListener('input', (event) => {
      const target = event.target;
      if (!target) return;
      if (target.id === 'ecoIn') preview.tokensIn = Number(target.value) || 0;
      else if (target.id === 'ecoOut') preview.tokensOut = Number(target.value) || 0;
      else return;
      const out = root.querySelector('#ecoForecast');
      if (out) out.textContent = eco.forecast(preview).text;
    });
  }

  draw();
  return { redraw: draw, economy: eco, preview };
}
