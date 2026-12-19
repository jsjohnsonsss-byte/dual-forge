/**
 * DualForge AI — net.js
 * Универсальный сетевой адаптер: CapacitorHttp на устройстве, fetch в браузере.
 * Таймаут 180 000 мс, маскировка секретов, авто-повтор на 429/502/503.
 */

export const NET_TIMEOUT_MS = 180000;
export const MAX_ATTEMPTS = 4;
export const RETRY_STATUSES = Object.freeze([429, 502, 503]);

const BASE_BACKOFF_MS = 700;
const MAX_BACKOFF_MS = 20000;

const SECRET_RULES = [
  { re: /\b(sk-[A-Za-z0-9_-]{8,})/g, to: 'sk-***' },
  { re: /\b(ghp_[A-Za-z0-9]{10,})/g, to: 'ghp_***' },
  { re: /\b(github_pat_[A-Za-z0-9_]{10,})/g, to: 'github_pat_***' },
  { re: /\b(gh[ousr]_[A-Za-z0-9]{10,})/g, to: 'gh*_***' },
  { re: /\b(AIza[0-9A-Za-z_-]{20,})/g, to: 'AIza***' },
  { re: /\b(xox[baprs]-[A-Za-z0-9-]{8,})/g, to: 'xox*-***' },
  { re: /(Bearer\s+)[A-Za-z0-9._-]{10,}/gi, to: '$1***' },
  { re: /(api[_-]?key["'\s:=]+)[A-Za-z0-9._-]{8,}/gi, to: '$1***' },
  { re: /(token["'\s:=]+)[A-Za-z0-9._-]{12,}/gi, to: '$1***' }
];

const SECRET_KEYS = /^(authorization|api[-_]?key|apikey|token|access[-_]?token|refresh[-_]?token|secret|password|client[-_]?secret|private[-_]?key)$/i;

export function redactString(value) {
  let out = String(value == null ? '' : value);
  for (const rule of SECRET_RULES) out = out.replace(rule.re, rule.to);
  return out;
}

export function redactSecrets(value, depth = 0) {
  if (value == null || depth > 6) return value;
  if (typeof value === 'string') return redactString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Error) {
    const safe = new Error(redactString(value.message));
    safe.name = value.name;
    return safe;
  }
  if (Array.isArray(value)) return value.map((item) => redactSecrets(item, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = SECRET_KEYS.test(key) && typeof item === 'string' ? '***' : redactSecrets(item, depth + 1);
    }
    return out;
  }
  return value;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms | 0)));

function capacitorGlobal() {
  return typeof globalThis !== 'undefined' ? globalThis.Capacitor : undefined;
}

export function isNative() {
  const cap = capacitorGlobal();
  return !!(cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform());
}

export function nativeHttp() {
  const cap = capacitorGlobal();
  if (!cap || !isNative()) return null;
  const plugins = cap.Plugins || {};
  const http = plugins.CapacitorHttp || globalThis.CapacitorHttp || null;
  return http && typeof http.request === 'function' ? http : null;
}

function normalizeHeaders(source) {
  const out = {};
  if (!source) return out;
  if (typeof Headers !== 'undefined' && source instanceof Headers) {
    source.forEach((value, key) => { out[key] = value; });
    return out;
  }
  if (Array.isArray(source)) {
    for (const pair of source) if (pair && pair.length === 2) out[pair[0]] = String(pair[1]);
    return out;
  }
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined && value !== null) out[key] = String(value);
  }
  return out;
}

function getHeader(headers, name) {
  if (!headers) return null;
  const target = name.toLowerCase();
  for (const key of Object.keys(headers)) if (key.toLowerCase() === target) return headers[key];
  return null;
}

function hasHeader(headers, name) {
  return getHeader(headers, name) !== null;
}

function safeStringify(value) {
  try { return JSON.stringify(value); } catch (_) { return String(value); }
}

function parseRetryAfter(headers) {
  const raw = getHeader(headers, 'retry-after');
  if (!raw) return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(raw);
  return Number.isNaN(date) ? null : Math.max(0, date - Date.now());
}

function backoffDelay(attempt, headers) {
  const retryAfter = parseRetryAfter(headers);
  if (retryAfter !== null) return Math.min(retryAfter, MAX_BACKOFF_MS);
  const base = Math.min(BASE_BACKOFF_MS * Math.pow(2, Math.max(0, attempt - 1)), MAX_BACKOFF_MS);
  return Math.round(base * (0.7 + Math.random() * 0.6));
}

function buildResult(parts) {
  const { ok = false, status = 0, statusText = '', headers = {}, url = '', data = null, started = Date.now(), attempts = 0, native = false, error = null, network = false } = parts;
  const text = data == null ? '' : (typeof data === 'string' ? data : safeStringify(data));
  const result = {
    ok,
    status,
    statusText,
    headers,
    url,
    native,
    attempts,
    network,
    durationMs: Date.now() - started,
    aborted: !!(error && error.aborted),
    error: error ? redactSecrets(error) : null,
    text,
    data
  };
  result.json = () => {
    if (data && typeof data === 'object') return data;
    try {
      return JSON.parse(text);
    } catch (_) {
      throw new Error('Ответ не является JSON: ' + redactString(text.slice(0, 180)));
    }
  };
  return result;
}

async function fetchOnce(url, { method, headers, body, timeoutMs, signal }) {
  if (typeof fetch !== 'function') {
    const error = new Error('fetch недоступен в этом окружении');
    error.aborted = false;
    throw error;
  }
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    const response = await fetch(url, {
      method,
      headers,
      body,
      signal: controller.signal,
      mode: 'cors',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'follow'
    });
    const text = await response.text();
    const responseHeaders = {};
    response.headers.forEach((value, key) => { responseHeaders[key] = value; });
    return {
      ok: response.ok,
      status: response.status,
      statusText: response.statusText || '',
      headers: responseHeaders,
      data: text
    };
  } catch (cause) {
    const error = new Error(timedOut ? `Таймаут запроса ${timeoutMs} мс` : redactString((cause && cause.message) || 'Сетевая ошибка'));
    error.aborted = Boolean(timedOut || (signal && signal.aborted));
    error.network = true;
    throw error;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

async function nativeOnce(http, url, { method, headers, body, timeoutMs }) {
  const payload = {
    url,
    method,
    headers: { ...headers },
    responseType: 'text',
    connectTimeout: Math.min(timeoutMs, 60000),
    readTimeout: timeoutMs,
    shouldEncodeUrlParams: false
  };
  if (body !== undefined && body !== null) {
    if (typeof body === 'string') {
      try { payload.data = JSON.parse(body); } catch (_) { payload.data = body; }
    } else {
      payload.data = body;
    }
  }
  let timer = null;
  try {
    const response = await Promise.race([
      http.request(payload),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          const error = new Error(`Таймаут запроса ${timeoutMs} мс (native)`);
          error.aborted = true;
          reject(error);
        }, timeoutMs + 1500);
      })
    ]);
    const status = Number(response && response.status) || 0;
    return {
      ok: status >= 200 && status < 300,
      status,
      statusText: '',
      headers: normalizeHeaders((response && response.headers) || {}),
      data: response ? response.data : null
    };
  } catch (cause) {
    const error = new Error(redactString((cause && cause.message) || 'Сбой нативного запроса'));
    error.aborted = Boolean(cause && cause.aborted);
    error.network = true;
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * universalFetch — единая точка выхода в сеть для всего приложения.
 * @param {string} url
 * @param {object} init { method, headers, body, json, timeoutMs, maxAttempts, signal, native, label }
 * @returns {Promise<object>} { ok, status, headers, text, data, json(), durationMs, attempts, native, error }
 */
export async function universalFetch(url, init = {}) {
  const started = Date.now();
  if (!url || typeof url !== 'string') {
    return buildResult({ ok: false, url: '', started, error: new Error('universalFetch: требуется URL строкой') });
  }

  const {
    method = 'GET',
    headers = {},
    body = undefined,
    json = undefined,
    timeoutMs = NET_TIMEOUT_MS,
    maxAttempts = MAX_ATTEMPTS,
    signal = null,
    native = undefined,
    label = ''
  } = init;

  const requestHeaders = normalizeHeaders(headers);
  let payload = body;

  if (json !== undefined && json !== null) {
    payload = safeStringify(json);
    if (!hasHeader(requestHeaders, 'content-type')) requestHeaders['Content-Type'] = 'application/json';
  }
  if (!hasHeader(requestHeaders, 'accept')) requestHeaders['Accept'] = 'application/json';
  if (payload !== undefined && payload !== null && payload !== '' && !hasHeader(requestHeaders, 'content-type')) {
    requestHeaders['Content-Type'] = 'application/json';
  }

  const http = native === false ? null : nativeHttp();
  const useNative = Boolean(http);
  const upperMethod = String(method).toUpperCase();
  const retryable = new Set(RETRY_STATUSES);

  let attempt = 0;
  let lastResult = null;
  let lastError = null;

  while (attempt < Math.max(1, maxAttempts)) {
    attempt += 1;
    if (signal && signal.aborted) {
      lastError = Object.assign(new Error('Запрос отменён'), { aborted: true });
      break;
    }
    try {
      const raw = useNative
        ? await nativeOnce(http, url, { method: upperMethod, headers: requestHeaders, body: payload, timeoutMs })
        : await fetchOnce(url, { method: upperMethod, headers: requestHeaders, body: payload, timeoutMs, signal });

      const result = buildResult({ ...raw, url, started, attempts: attempt, native: useNative });
      result.label = label;

      if (result.ok) return result;

      lastResult = result;
      lastError = null;

      if (!retryable.has(result.status) || attempt >= maxAttempts) return result;
      await sleep(backoffDelay(attempt, result.headers));
    } catch (error) {
      lastError = error;
      if (error && error.aborted && signal && signal.aborted) break;
      if (attempt >= maxAttempts) break;
      await sleep(backoffDelay(attempt, null));
    }
  }

  if (lastResult) return { ...lastResult, attempts: attempt };

  return buildResult({
    ok: false,
    url,
    started,
    attempts: attempt,
    native: useNative,
    network: true,
    error: lastError || new Error('Запрос не выполнен')
  });
}

export async function getJSON(url, init = {}) {
  return universalFetch(url, { ...init, method: 'GET' });
}

export async function postJSON(url, json, init = {}) {
  return universalFetch(url, { ...init, method: 'POST', json });
}

export function summarizeResponse(response) {
  if (!response) return 'нет ответа';
  const status = response.status || 0;
  const body = response.text ? redactString(response.text.slice(0, 240)) : '';
  const transport = response.native ? 'native' : 'fetch';
  return `${status || 'нет статуса'} [${transport}] ${body}`.trim();
}

export function ensureOk(response) {
  if (response && response.ok) return response;
  const error = new Error(`HTTP ${response ? response.status : 'network'}: ${summarizeResponse(response)}`);
  error.status = response ? response.status : 0;
  error.response = response || null;
  error.aborted = Boolean(response && response.aborted);
  throw error;
}

export const network = Object.freeze({
  TIMEOUT_MS: NET_TIMEOUT_MS,
  MAX_ATTEMPTS,
  RETRY_STATUSES,
  isNative,
  nativeAvailable: () => Boolean(nativeHttp()),
  redactString,
  redactSecrets
});
