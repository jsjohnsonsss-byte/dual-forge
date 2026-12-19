/**
 * DualForge AI — economy.js
 * Бюджет и валюты: RUB/USD/EUR, ручной курс, режим «Цены в рублях»,
 * 4 полностью редактируемых тарифа, pre-flight прогноз и учёт фактических трат.
 */

import { now, getGateway, saveGateway, getProject, accountUsage } from './db.js';
import { estimateRub } from './ai.js';

export const TARIFF_ORDER = Object.freeze(['econom', 'expert', 'pro', 'master']);

export const CURRENCIES = Object.freeze({
  RUB: { code: 'RUB', symbol: '₽', label: 'Рубль', rateToRub: 1, digits: 2 },
  USD: { code: 'USD', symbol: '$', label: 'Доллар', rateToRub: 92, digits: 4 },
  EUR: { code: 'EUR', symbol: '€', label: 'Евро', rateToRub: 100, digits: 4 }
});

export const DEFAULT_TARIFFS = Object.freeze({
  econom: { id: 'econom', label: 'Эконом', model: 'gpt-4o-mini', priceIn: 0.6, priceOut: 2.4, reserve: 1.2, provider: 'aitunnel' },
  expert: { id: 'expert', label: 'Знаток', model: 'gpt-4.1-mini', priceIn: 2, priceOut: 8, reserve: 1.25, provider: 'aitunnel' },
  pro: { id: 'pro', label: 'Профи', model: 'gpt-4.1', priceIn: 8, priceOut: 32, reserve: 1.3, provider: 'aitunnel' },
  master: { id: 'master', label: 'Мастер', model: 'claude-sonnet-4-20250514', priceIn: 24, priceOut: 120, reserve: 1.4, provider: 'aitunnel' }
});

export const ECONOMY_DEFAULTS = Object.freeze({
  currency: 'RUB',
  rubMode: true,
  rate: { USD: 92, EUR: 100 },
  limitRub: 500,
  warnAt: 0.8
});

const PRICE_TABLE = {
  aitunnel: { currency: 'RUB', rubMode: true, rows: ['gpt-4o-mini|0.6|2.4', 'gpt-4.1-mini|2|8', 'gpt-4.1|8|32', 'claude-sonnet-4-20250514|24|120'] },
  polza: { currency: 'RUB', rubMode: true, rows: ['gpt-4o-mini|0.7|2.8', 'gpt-4.1-mini|2.2|8.8', 'gpt-4.1|9|36', 'claude-sonnet-4-20250514|26|130'] },
  proxyapi: { currency: 'RUB', rubMode: true, rows: ['gpt-4o-mini|0.9|3.6', 'gpt-4.1-mini|2.6|10.4', 'gpt-4.1|10|40', 'claude-sonnet-4-20250514|30|150'] },
  openrouter: { currency: 'USD', rubMode: false, rows: ['openai/gpt-4o-mini|0.15|0.6', 'openai/gpt-4.1-mini|0.4|1.6', 'openai/gpt-4.1|2|8', 'anthropic/claude-sonnet-4|3|15'] },
  google: { currency: 'USD', rubMode: false, rows: ['gemini-2.0-flash|0.1|0.4', 'gemini-1.5-pro|1.25|5', 'gemini-2.5-pro|1.25|10', 'gemini-2.5-pro-deep|2|12'] },
  custom: { currency: 'RUB', rubMode: true, rows: ['model-econom|1|2', 'model-expert|2|4', 'model-pro|4|8', 'model-master|8|16'] }
};

export const PROVIDER_KEYS = Object.freeze(Object.keys(PRICE_TABLE));

export function resolveCurrency(code) {
  return CURRENCIES[String(code || 'RUB').toUpperCase()] || CURRENCIES.RUB;
}

export function formatNumber(value, digits = 2) {
  return (Number(value) || 0).toLocaleString('ru-RU', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function recommendedTariffs(providerId = 'aitunnel', reserve = 1.25) {
  const preset = PRICE_TABLE[String(providerId || 'aitunnel').toLowerCase()] || PRICE_TABLE.custom;
  const out = { currency: preset.currency, rubMode: preset.rubMode, tariffs: {} };
  TARIFF_ORDER.forEach((id, index) => {
    const row = String(preset.rows[index] || preset.rows[0]).split('|');
    out.tariffs[id] = { id, model: row[0], priceIn: Number(row[1]) || 0, priceOut: Number(row[2]) || 0, reserve, provider: providerId };
  });
  return out;
}

export function normalizeTariffs(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const id of TARIFF_ORDER) {
    const base = DEFAULT_TARIFFS[id];
    const patch = src[id] && typeof src[id] === 'object' ? src[id] : {};
    out[id] = {
      id,
      label: patch.label ? String(patch.label) : base.label,
      model: patch.model !== undefined && String(patch.model).length ? String(patch.model) : base.model,
      priceIn: Number.isFinite(Number(patch.priceIn)) ? Number(patch.priceIn) : base.priceIn,
      priceOut: Number.isFinite(Number(patch.priceOut)) ? Number(patch.priceOut) : base.priceOut,
      reserve: Number.isFinite(Number(patch.reserve)) && Number(patch.reserve) >= 1 ? Number(patch.reserve) : base.reserve,
      provider: patch.provider ? String(patch.provider) : base.provider
    };
  }
  return out;
}

export function normalizeEconomy(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const currency = CURRENCIES[String(src.currency || '').toUpperCase()] ? String(src.currency).toUpperCase() : ECONOMY_DEFAULTS.currency;
  return {
    currency,
    rubMode: src.rubMode !== undefined ? Boolean(src.rubMode) : ECONOMY_DEFAULTS.rubMode,
    rate: {
      USD: Number(src.rate && src.rate.USD) > 0 ? Number(src.rate.USD) : ECONOMY_DEFAULTS.rate.USD,
      EUR: Number(src.rate && src.rate.EUR) > 0 ? Number(src.rate.EUR) : ECONOMY_DEFAULTS.rate.EUR
    },
    limitRub: Number.isFinite(Number(src.limitRub)) ? Number(src.limitRub) : ECONOMY_DEFAULTS.limitRub,
    warnAt: Number(src.warnAt) > 0 && Number(src.warnAt) <= 1 ? Number(src.warnAt) : ECONOMY_DEFAULTS.warnAt,
    tariffs: normalizeTariffs(src.tariffs),
    updatedAt: Number(src.updatedAt) || 0
  };
}

export function formatMoney(amountRub, options = {}) {
  const { currency = 'RUB', rate = {}, rubMode = true } = options;
  const meta = resolveCurrency(currency);
  const rub = Number(amountRub) || 0;
  const rateValue = Number(rate && rate[meta.code]) || meta.rateToRub || 1;
  const amount = rubMode || meta.code === 'RUB' ? rub : rub / rateValue;
  const symbol = rubMode ? CURRENCIES.RUB.symbol : meta.symbol;
  const digits = rubMode || meta.code === 'RUB' ? meta.digits : meta.digits;
  return formatNumber(amount, digits) + ' ' + symbol;
}

export function forecastCost({ tariff, tokensIn = 0, tokensOut = 0, currency = 'RUB', rate = {}, rubMode = true } = {}) {
  const meta = resolveCurrency(currency);
  const price = {
    in: Number(tariff && tariff.priceIn) || 0,
    out: Number(tariff && tariff.priceOut) || 0
  };
  const reserve = Math.max(1, Number(tariff && tariff.reserve) || 1);
  const inTok = Math.max(0, Math.round(Number(tokensIn) || 0));
  const outTok = Math.max(0, Math.round(Number(tokensOut) || 0));
  const base = estimateRub({ prompt_tokens: inTok, completion_tokens: outTok }, price);
  const amount = Number((base * reserve).toFixed(6));
  const rateValue = Number(rate && rate[meta.code]) || meta.rateToRub || 1;
  const rub = rubMode || meta.code === 'RUB' ? amount : Number((amount * rateValue).toFixed(6));
  const symbol = rubMode ? CURRENCIES.RUB.symbol : meta.symbol;
  return {
    tariffId: (tariff && tariff.id) || '',
    model: (tariff && tariff.model) || '',
    tokens: { in: inTok, out: outTok },
    base, reserve, amount, rub,
    symbol,
    text: formatNumber(amount, CURRENCIES.RUB.digits) + ' ' + symbol + ' (запас ×' + reserve + ')'
  };
}

export function spendSummary(project, options = {}) {
  const { limitRub = 0, warnAt = ECONOMY_DEFAULTS.warnAt, currency = 'RUB', rate = {}, rubMode = true } = options;
  const spend = (project && project.spend) || {};
  const total = Number(spend.total) || 0;
  const doctor = Number(spend.doctor) || 0;
  const limit = Number(limitRub) || 0;
  const ratio = limit > 0 ? total / limit : 0;
  const level = limit > 0 && total >= limit ? 'over' : limit > 0 && ratio >= warnAt ? 'warn' : 'ok';
  const money = (value) => formatMoney(value, { currency, rate, rubMode });
  return {
    total, doctor, other: Number((total - doctor).toFixed(6)),
    requests: Number(spend.requests) || 0,
    tokensIn: Number(spend.tokensIn) || 0,
    tokensOut: Number(spend.tokensOut) || 0,
    limit, ratio: Number(ratio.toFixed(4)), level,
    totalText: money(total),
    doctorText: money(doctor),
    limitText: limit ? money(limit) : 'без лимита'
  };
}

export function createEconomy(deps = {}) {
  const { gatewayId = null, projectId = null, onEvent = () => {} } = deps;
  const state = {
    gatewayId, projectId,
    economy: normalizeEconomy(null),
    project: null,
    spend: { total: 0, doctor: 0, requests: 0, tokensIn: 0, tokensOut: 0 },
    loaded: false
  };

  function getState() {
    return {
      loaded: state.loaded,
      gatewayId: state.gatewayId,
      projectId: state.projectId,
      economy: state.economy,
      spend: state.spend,
      summary: spendSummary(state.project, {
        limitRub: state.economy.limitRub,
        warnAt: state.economy.warnAt,
        currency: state.economy.currency,
        rate: state.economy.rate,
        rubMode: state.economy.rubMode
      })
    };
  }

  const emit = (type, payload = {}) => onEvent(type, { ...payload, state: getState() });

  async function load() {
    const gateway = state.gatewayId ? await getGateway(state.gatewayId) : null;
    state.economy = normalizeEconomy(gateway ? gateway.economy : null);
    state.project = state.projectId ? await getProject(state.projectId) : null;
    state.spend = (state.project && state.project.spend) || { total: 0, doctor: 0, requests: 0, tokensIn: 0, tokensOut: 0 };
    state.loaded = true;
    return getState();
  }

  async function persist() {
    state.economy.updatedAt = now();
    if (state.gatewayId) await saveGateway({ id: state.gatewayId, economy: state.economy });
    emit('economy:saved');
    return getState();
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
    const num = Number(value);
    if (Number.isFinite(num) && num > 0) state.economy.rate[meta.code] = num;
    emit('economy:rate');
    return state.economy.rate;
  }

  function setLimit(value) {
    const num = Number(value);
    state.economy.limitRub = Number.isFinite(num) && num >= 0 ? num : state.economy.limitRub;
    emit('economy:limit');
    return state.economy.limitRub;
  }

  function updateTariff(id, patch = {}) {
    if (!TARIFF_ORDER.includes(id)) throw new Error('economy: неизвестный тариф ' + id);
    const next = { ...state.economy.tariffs[id] };
    for (const key of ['model', 'label', 'provider']) {
      if (patch[key] !== undefined && String(patch[key]).length) next[key] = String(patch[key]);
    }
    for (const key of ['priceIn', 'priceOut', 'reserve']) {
      if (patch[key] !== undefined && Number.isFinite(Number(patch[key]))) next[key] = Number(patch[key]);
    }
    state.economy.tariffs[id] = next;
    emit('economy:tariff', { note: id });
    return next;
  }

  function applyRecommendations(providerId = 'aitunnel', options = {}) {
    if (options.confirmed !== true) {
      return { applied: false, reason: 'explicit-confirmation-required', tariffs: state.economy.tariffs };
    }
    const suggested = recommendedTariffs(providerId);
    for (const id of TARIFF_ORDER) {
      const current = state.economy.tariffs[id];
      const next = suggested.tariffs[id];
      state.economy.tariffs[id] = {
        ...current,
        model: next.model,
        priceIn: next.priceIn,
        priceOut: next.priceOut,
        provider: next.provider
      };
    }
    state.economy.currency = suggested.currency;
    state.economy.rubMode = suggested.rubMode;
    emit('economy:recommendations', { note: providerId });
    return { applied: true, provider: providerId, tariffs: state.economy.tariffs };
  }

  function forecast({ tariffId = 'expert', tokensIn = 0, tokensOut = 0 } = {}) {
    const id = TARIFF_ORDER.includes(tariffId) ? tariffId : 'expert';
    return forecastCost({
      tariff: state.economy.tariffs[id],
      tokensIn,
      tokensOut,
      currency: state.economy.currency,
      rate: state.economy.rate,
      rubMode: state.economy.rubMode
    });
  }

  async function record(rub, kind = 'total') {
    if (!state.projectId) return null;
    const project = await accountUsage(state.projectId, { rub: Number(rub) || 0, kind, requests: 1 });
    if (project) {
      state.project = project;
      state.spend = project.spend || state.spend;
    }
    emit('economy:spend', { note: String(rub) });
    return state.spend;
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
    applyRecommendations,
    forecast,
    record,
    summary: () => getState().summary
  };
}

export function renderEconomy(root, eco, options = {}) {
  if (!root) throw new Error('renderEconomy: нужен корневой элемент');
  const { providers = PROVIDER_KEYS, onNotice = () => {} } = options;
  const esc = (value) => String(value == null ? '' : value)
    .replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  const preview = { tariffId: 'expert', tokensIn: 900, tokensOut: 700 };

  const draw = () => {
    const s = eco.getState();
    const e = s.economy;
    const money = (value) => formatMoney(value, { currency: e.currency, rate: e.rate, rubMode: e.rubMode });

    const currencyButtons = Object.values(CURRENCIES).map((meta) =>
      '<button type="button" class="ghost-btn' + (e.currency === meta.code ? ' is-active' : '') + '" data-currency="' + meta.code + '">'
      + esc(meta.symbol + ' ' + meta.label) + '</button>'
    ).join('');

    const tariffCards = TARIFF_ORDER.map((id) => {
      const t = e.tariffs[id];
      return '<article class="tariff-card" data-tariff="' + id + '">'
        + '<h4>' + esc(t.label) + '</h4>'
        + '<label>ID модели<input type="text" spellcheck="false" data-field="model" value="' + esc(t.model) + '"></label>'
        + '<label>Вход за 1M<input type="number" min="0" step="0.01" data-field="priceIn" value="' + esc(t.priceIn) + '"></label>'
        + '<label>Выход за 1M<input type="number" min="0" step="0.01" data-field="priceOut" value="' + esc(t.priceOut) + '"></label>'
        + '<label>Запас ×<input type="number" min="1" max="3" step="0.05" data-field="reserve" value="' + esc(t.reserve) + '"></label>'
        + '</article>';
    }).join('');

    const providerOptions = providers.map((key) =>
      '<option value="' + esc(key) + '">' + esc(key) + '</option>'
    ).join('');

    const forecastOptions = TARIFF_ORDER.map((id) =>
      '<option value="' + id + '"' + (preview.tariffId === id ? ' selected' : '') + '>' + esc(e.tariffs[id].label) + '</option>'
    ).join('');

    const forecast = eco.forecast(preview);

    root.innerHTML = '<section class="economy">'
      + '<header class="economy__head"><h2>Экономика</h2><span class="economy__badge economy__badge--' + esc(s.summary.level) + '">' + esc(s.summary.level) + '</span></header>'
      + '<div class="economy__row">' + currencyButtons + '</div>'
      + '<div class="economy__row"><button class="ghost-btn" type="button" data-act="rubmode">Цены в рублях: ' + (e.rubMode ? 'вкл' : 'выкл') + '</button>'
      + '<span class="economy__hint">$ ' + esc(e.rate.USD) + ' · € ' + esc(e.rate.EUR) + '</span></div>'
      + '<div class="economy__row">'
      + '<label>Курс USD<input id="ecoRateUSD" type="number" min="1" step="0.5" value="' + esc(e.rate.USD) + '"></label>'
      + '<label>Курс EUR<input id="ecoRateEUR" type="number" min="1" step="0.5" value="' + esc(e.rate.EUR) + '"></label>'
      + '<label>Лимит, ₽<input id="ecoLimit" type="number" min="0" step="50" value="' + esc(e.limitRub) + '"></label>'
      + '</div>'
      + '<div class="economy__row"><select id="ecoProvider">' + providerOptions + '</select>'
      + '<button class="ghost-btn" type="button" data-act="recommend">Подставить рекомендации под шлюз</button></div>'
      + '<div class="tariff-grid">' + tariffCards + '</div>'
      + '<div class="economy__forecast"><select id="ecoForecastTariff">' + forecastOptions + '</select>'
      + '<label>Вход<input id="ecoIn" type="number" min="0" step="50" value="' + preview.tokensIn + '"></label>'
      + '<label>Выход<input id="ecoOut" type="number" min="0" step="50" value="' + preview.tokensOut + '"></label>'
      + '<b id="ecoForecast">' + esc(forecast.text) + '</b></div>'
      + '<div class="economy__spend">Всего потрачено: ' + esc(s.summary.totalText)
      + ' · Из них на лечение ошибок: ' + esc(s.summary.doctorText)
      + ' · Лимит: ' + esc(s.summary.limitText) + '</div>'
      + '<div class="economy__row"><button class="send-btn" type="button" data-act="save">Сохранить экономику</button>'
      + '<span class="economy__hint">полный объём трат: ' + esc(money(s.summary.total)) + '</span></div>'
      + '</section>';
  };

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
    try {
      if (act === 'rubmode') {
        eco.setRubMode(!eco.getState().economy.rubMode);
        await eco.persist();
        draw();
      } else if (act === 'recommend') {
        const select = root.querySelector('#ecoProvider');
        const provider = select ? select.value : 'aitunnel';
        const res = eco.applyRecommendations(provider, { confirmed: true });
        await eco.persist();
        onNotice(res.applied ? 'Рекомендации подставлены: ' + provider : 'Рекомендации не применены');
        draw();
      } else if (act === 'save') {
        await eco.persist();
        onNotice('Экономика сохранена');
      }
    } catch (error) {
      onNotice(String((error && error.message) || error), 'error');
    }
  });

  root.addEventListener('change', async (event) => {
    const target = event.target;
    if (!target) return;
    const field = target.getAttribute ? target.getAttribute('data-field') : null;
    const card = target.closest ? target.closest('[data-tariff]') : null;
    try {
      if (field && card) {
        eco.updateTariff(card.getAttribute('data-tariff'), { [field]: target.value });
        await eco.persist();
        draw();
        return;
      }
      if (target.id === 'ecoRateUSD') { eco.setRate('USD', target.value); await eco.persist(); draw(); return; }
      if (target.id === 'ecoRateEUR') { eco.setRate('EUR', target.value); await eco.persist(); draw(); return; }
      if (target.id === 'ecoLimit') { eco.setLimit(target.value); await eco.persist(); draw(); return; }
      if (target.id === 'ecoForecastTariff') { preview.tariffId = target.value; draw(); return; }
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

  draw();
  return { redraw: draw, economy: eco, preview };
}
