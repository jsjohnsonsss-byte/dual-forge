/**
 * DualForge AI — settings-ui.js
 * «Пульт тонких настроек ИИ» с отдельными профилями для каждого чата:
 * Теоретик, Техник, Прямой режим. Ползунки + независимые тумблеры.
 * Экспорт/импорт базы по выбору пути и AES-GCM шифрование паролем.
 */

import { exportAll, importAll, getGateway, saveGateway, now } from './db.js';
import { PULT_DEFAULTS, isReasoningModel } from './ai.js';

export const SETTINGS_FIELD = 'ui';

export const CHANNEL_KEYS = Object.freeze(['theorist', 'technician', 'direct']);

export const CHANNEL_LABELS = Object.freeze({
  theorist: 'Теоретик',
  technician: 'Техник',
  direct: 'Прямой режим'
});

export const ENCRYPTION = Object.freeze({
  format: 'dualforge-enc',
  version: 1,
  alg: 'AES-GCM',
  kdf: 'PBKDF2-SHA256',
  iterations: 120000,
  saltBytes: 16,
  ivBytes: 12
});

export const SLIDERS = Object.freeze([
  {
    key: 'temperature',
    label: 'Точность / Креативность (Temperature)',
    min: 0,
    max: 1,
    step: 0.1,
    format: (value) => Number(value).toFixed(1)
  },
  {
    key: 'maxTokens',
    label: 'Лимит длины ответа (Max Tokens)',
    min: 2048,
    max: 32768,
    step: 2048,
    format: (value) => String(Math.round(Number(value)))
  },
  {
    key: 'windowSize',
    label: 'Глубина памяти чата (Хвост истории)',
    min: 0,
    max: 10,
    step: 1,
    format: (value) => Math.round(Number(value)) + ' сообщ.'
  }
]);

export const TOGGLES = Object.freeze([
  { key: 'memoryInDirect', label: 'Память в Прямом режиме', hint: 'Подтягивать ARCHITECTURE.md и DEVLOG.md даже 1-в-1. Выключено — работа вслепую как на сайте.' },
  { key: 'sendTemperature', label: 'Передавать Temperature в API', hint: 'Для reasoning-моделей поле вырезается автоматически, чтобы не получить 400.' },
  { key: 'showReasoning', label: 'Показывать мысли модели', hint: 'Выводит reasoning_content отдельным спойлером. Если content пуст, текст всё равно станет ответом.' },
  { key: 'diffGuard', label: 'Мягкий контроль сокращения кода', hint: 'Спрашивает подтверждение, если файл потерял больше половины строк.' },
  { key: 'moduleSizeHint', label: 'Контроль размера модулей', hint: 'Подсказка при превышении 450 строк — модульность держится сама.' },
  { key: 'autoArchTree', label: 'Авто-обновление дерева файлов', hint: 'ARCHITECTURE.md получает свежий список файлов перед коммитом.' },
  { key: 'autoCompactHistory', label: 'Авто-сжатие старого кода', hint: 'Длинные блоки кода вырезаются из старых сообщений истории.' }
]);

export const SETTINGS_DEFAULTS = Object.freeze({
  temperature: 0.7,
  maxTokens: 8192,
  windowSize: 4,
  toggles: Object.freeze({
    memoryInDirect: true,
    sendTemperature: true,
    showReasoning: false,
    diffGuard: true,
    moduleSizeHint: true,
    autoArchTree: true,
    autoCompactHistory: true
  })
});

function clampToSlider(slider, value) {
  const num = Number(value);
  const base = Number.isFinite(num) ? num : slider.min;
  const stepped = Math.round((base - slider.min) / slider.step) * slider.step + slider.min;
  return Math.min(slider.max, Math.max(slider.min, Number(stepped.toFixed(6))));
}

export function normalizeChannelSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const channel = { updatedAt: Number(src.updatedAt) || 0 };
  for (const slider of SLIDERS) {
    const fallback = SETTINGS_DEFAULTS[slider.key];
    channel[slider.key] = clampToSlider(slider, src[slider.key] !== undefined ? src[slider.key] : fallback);
  }
  const toggles = {};
  for (const item of TOGGLES) {
    toggles[item.key] = src.toggles && src.toggles[item.key] !== undefined
      ? Boolean(src.toggles[item.key])
      : SETTINGS_DEFAULTS.toggles[item.key];
  }
  channel.toggles = toggles;
  return channel;
}

export function normalizeSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const hasChannels = src.channels && typeof src.channels === 'object';
  const channels = {};
  for (const key of CHANNEL_KEYS) {
    const source = hasChannels ? src.channels[key] : src;
    channels[key] = normalizeChannelSettings(source);
  }
  const active = CHANNEL_KEYS.includes(src.active) ? src.active : 'technician';
  return { channels, active, updatedAt: Number(src.updatedAt) || 0 };
}

export function buildRequestOverrides(channelSettings, model = '') {
  const cfg = normalizeChannelSettings(channelSettings);
  const reasoning = isReasoningModel(model);
  const pult = {
    ...PULT_DEFAULTS,
    temperature: cfg.temperature,
    maxTokens: cfg.maxTokens,
    windowSize: cfg.windowSize,
    streaming: false
  };
  return {
    pult,
    settings: cfg,
    reasoning,
    dropTemperature: reasoning || cfg.toggles.sendTemperature === false,
    showReasoning: cfg.toggles.showReasoning,
    memoryInDirect: cfg.toggles.memoryInDirect,
    diffGuard: cfg.toggles.diffGuard,
    moduleSizeHint: cfg.toggles.moduleSizeHint,
    autoArchTree: cfg.toggles.autoArchTree,
    autoCompactHistory: cfg.toggles.autoCompactHistory
  };
}

export function sanitizeRequestBody(body, overrides = {}) {
  const next = { ...(body || {}) };
  if (overrides && overrides.dropTemperature) delete next.temperature;
  return next;
}

export function applySettingsToAi(ai, channelSettings, model = '') {
  if (!ai || typeof ai.configure !== 'function') return null;
  const overrides = buildRequestOverrides(channelSettings, model);
  ai.configure({ pult: overrides.pult });
  if (ai.state) {
    ai.state.dropTemperature = overrides.dropTemperature;
    ai.state.showReasoning = overrides.showReasoning;
    ai.state.settings = overrides.settings;
  }
  return overrides;
}

export function createSettingsController(deps = {}) {
  const { gatewayId = null, onEvent = () => {} } = deps;
  const state = {
    gatewayId,
    settings: normalizeSettings(null),
    dirty: false,
    savedAt: 0
  };

  function channelOf(key) {
    return CHANNEL_KEYS.includes(key) ? key : state.settings.active;
  }

  function getState() {
    const active = state.settings.active;
    return {
      gatewayId: state.gatewayId,
      settings: state.settings,
      channel: active,
      active: state.settings.channels[active],
      channels: CHANNEL_KEYS.map((key) => ({
        key,
        label: CHANNEL_LABELS[key],
        settings: state.settings.channels[key]
      })),
      dirty: state.dirty,
      savedAt: state.savedAt
    };
  }

  const emit = (type, payload = {}) => onEvent(type, { ...payload, state: getState() });

  async function load() {
    const gateway = state.gatewayId ? await getGateway(state.gatewayId) : null;
    state.settings = normalizeSettings(gateway ? gateway[SETTINGS_FIELD] : null);
    state.dirty = false;
    emit('settings:loaded');
    return getState();
  }

  async function save() {
    if (!state.gatewayId) return getState();
    state.settings.updatedAt = now();
    await saveGateway({ id: state.gatewayId, [SETTINGS_FIELD]: state.settings });
    state.dirty = false;
    state.savedAt = state.settings.updatedAt;
    emit('settings:saved');
    return getState();
  }

  function setChannel(key) {
    const channel = channelOf(key);
    state.settings.active = channel;
    emit('settings:channel', { note: channel });
    return channel;
  }

  function setSlider(keyName, value, channelKey = null) {
    const slider = SLIDERS.find((item) => item.key === keyName);
    if (!slider) throw new Error('settings: неизвестный ползунок ' + keyName);
    const channel = channelOf(channelKey || state.settings.active);
    state.settings.channels[channel][keyName] = clampToSlider(slider, value);
    state.settings.channels[channel].updatedAt = now();
    state.dirty = true;
    emit('settings:slider', { note: channel + ':' + keyName });
    return state.settings.channels[channel][keyName];
  }

  function toggle(keyName, on, channelKey = null) {
    if (!TOGGLES.some((item) => item.key === keyName)) {
      throw new Error('settings: неизвестный тумблер ' + keyName);
    }
    const channel = channelOf(channelKey || state.settings.active);
    state.settings.channels[channel].toggles[keyName] = Boolean(on);
    state.settings.channels[channel].updatedAt = now();
    state.dirty = true;
    emit('settings:toggle', { note: channel + ':' + keyName });
    return state.settings.channels[channel].toggles[keyName];
  }

  function resetToggles(channelKey = null) {
    const channel = channelOf(channelKey || state.settings.active);
    state.settings.channels[channel].toggles = { ...SETTINGS_DEFAULTS.toggles };
    state.dirty = true;
    emit('settings:reset', { note: channel });
    return state.settings.channels[channel].toggles;
  }

  function overridesFor(model = '', channelKey = null) {
    const channel = channelOf(channelKey || state.settings.active);
    return buildRequestOverrides(state.settings.channels[channel], model);
  }

  return {
    state,
    getState,
    load,
    save,
    setChannel,
    setSlider,
    toggle,
    resetToggles,
    overridesFor,
    channelSettings: (key) => state.settings.channels[channelOf(key)]
  };
}

/* ---------- ШИФРОВАНИЕ И ОБМЕН ---------- */

function bytesToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 0x8000)));
  }
  return btoa(binary);
}

function base64ToBytes(value) {
  const binary = atob(String(value || ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function deriveKey(password, salt, usage) {
  const material = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(String(password)),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: ENCRYPTION.iterations, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    [usage]
  );
}

export async function encryptPayload(payload, password) {
  if (!password) throw new Error('Шифрование: нужен пароль');
  if (!crypto || !crypto.subtle) throw new Error('Шифрование недоступно в этом WebView');
  const salt = crypto.getRandomValues(new Uint8Array(ENCRYPTION.saltBytes));
  const iv = crypto.getRandomValues(new Uint8Array(ENCRYPTION.ivBytes));
  const key = await deriveKey(password, salt, 'encrypt');
  const data = new TextEncoder().encode(JSON.stringify(payload));
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data);
  return JSON.stringify({
    format: ENCRYPTION.format,
    version: ENCRYPTION.version,
    alg: ENCRYPTION.alg,
    kdf: ENCRYPTION.kdf,
    iterations: ENCRYPTION.iterations,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    data: bytesToBase64(new Uint8Array(cipher))
  });
}

export async function decryptPayload(text, password) {
  if (!password) throw new Error('Расшифровка: нужен пароль');
  const head = JSON.parse(String(text || ''));
  if (!head || head.format !== ENCRYPTION.format) throw new Error('Расшифровка: неизвестный формат файла');
  const salt = base64ToBytes(head.salt);
  const iv = base64ToBytes(head.iv);
  const key = await deriveKey(password, salt, 'decrypt');
  const buffer = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, base64ToBytes(head.data));
  return JSON.parse(new TextDecoder().decode(buffer));
}

export function suggestedFileName(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0');
  return 'dualforge-backup-' + date.getFullYear() + pad(date.getMonth() + 1) + pad(date.getDate())
    + '-' + pad(date.getHours()) + pad(date.getMinutes()) + '.json';
}

export async function exportDatabase(options = {}) {
  const { password = '', fileName = suggestedFileName(), onNotice = () => {} } = options;
  const dump = await exportAll();
  const json = password ? await encryptPayload(dump, password) : JSON.stringify(dump, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const base = { bytes: blob.size, encrypted: Boolean(password), fileName };

  if (typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function') {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: fileName,
        types: [{ description: 'DualForge backup', accept: { 'application/json': ['.json'] } }]
      });
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      const path = handle.name || fileName;
      onNotice('Сохранено: ' + path);
      return { ...base, saved: true, via: 'file-picker', path };
    } catch (error) {
      if (error && error.name === 'AbortError') return { ...base, saved: false, via: 'canceled' };
      onNotice('Системный диалог недоступен — пробую поделиться файлом');
    }
  }

  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function' && typeof File === 'function') {
    try {
      const file = new File([blob], fileName, { type: 'application/json' });
      const shareData = { files: [file], title: 'DualForge backup' };
      if (!navigator.canShare || navigator.canShare(shareData)) {
        await navigator.share(shareData);
        return { ...base, saved: true, via: 'share', path: fileName };
      }
    } catch (error) {
      if (error && error.name === 'AbortError') return { ...base, saved: false, via: 'canceled' };
    }
  }

  if (typeof document !== 'undefined') {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    return { ...base, saved: true, via: 'download', path: fileName };
  }
  return { ...base, saved: false, via: 'unsupported' };
}

export function readTextFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('Не удалось прочитать файл'));
    reader.readAsText(file);
  });
}

export async function pickBackupFile() {
  if (typeof window !== 'undefined' && typeof window.showOpenFilePicker === 'function') {
    const [handle] = await window.showOpenFilePicker({
      multiple: false,
      types: [{ description: 'DualForge backup', accept: { 'application/json': ['.json', '.txt'] } }]
    });
    const file = await handle.getFile();
    return { name: handle.name || file.name, text: await readTextFile(file) };
  }
  if (typeof document === 'undefined') throw new Error('Выбор файла недоступен в этом окружении');
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.addEventListener('change', async () => {
      const file = input.files && input.files[0];
      if (!file) { reject(new Error('Файл не выбран')); return; }
      resolve({ name: file.name, text: await readTextFile(file) });
    });
    input.click();
  });
}

export async function importDatabase(options = {}) {
  const { text = '', password = '', merge = true } = options;
  const raw = String(text || '').trim();
  if (!raw) throw new Error('Импорт: пустой файл');
  const head = JSON.parse(raw);
  let dump = head;
  let encrypted = false;
  if (head && head.format === ENCRYPTION.format) {
    if (!password) throw new Error('Импорт: файл зашифрован, введи пароль');
    dump = await decryptPayload(raw, password);
    encrypted = true;
  }
  const written = await importAll(dump, { merge });
  return { encrypted, merge, written };
}

/* ---------- РЕНДЕР ПУЛЬТА ---------- */

const esc = (value) => String(value == null ? '' : value)
  .replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

export function renderPult(root, controller, options = {}) {
  if (!root) throw new Error('renderPult: нужен корневой элемент');
  const { onNotice = () => {}, compact = false } = options;

  const draw = () => {
    const shell = controller.getState();
    const activeKey = shell.channel;
    const active = shell.active;

    const tabs = CHANNEL_KEYS.map((key) => {
      const on = key === activeKey;
      return '<button class="pult-tab' + (on ? ' is-active' : '') + '" type="button" data-pult-channel="' + key + '">'
        + esc(CHANNEL_LABELS[key]) + '</button>';
    }).join('');

    const sliders = SLIDERS.map((slider) => {
      const value = active[slider.key];
      const percent = ((value - slider.min) / (slider.max - slider.min)) * 100;
      return '<div class="pult-row">'
        + '<div class="pult-row__head">'
        + '<span class="pult-row__label">' + esc(slider.label) + '</span>'
        + '<span class="pult-row__value" data-pult-out="' + slider.key + '">' + esc(slider.format(value)) + '</span>'
        + '</div>'
        + '<input class="pult-slider" type="range" min="' + slider.min + '" max="' + slider.max + '" step="' + slider.step
        + '" value="' + esc(value) + '" data-pult-slider="' + slider.key + '" style="--fill:' + percent + '%">'
        + '</div>';
    }).join('');

    const toggles = TOGGLES.map((item) => {
      const on = Boolean(active.toggles[item.key]);
      return '<div class="pult-toggle" data-pult-row="' + item.key + '">'
        + '<div class="pult-toggle__text">'
        + '<span class="pult-toggle__label">' + esc(item.label) + '</span>'
        + '<span class="pult-toggle__hint">' + esc(item.hint) + '</span>'
        + '</div>'
        + '<button class="mode-toggle" type="button" role="switch" aria-checked="' + on + '" data-pult-toggle="' + item.key + '">'
        + '<span class="mode-toggle__track' + (on ? ' is-on' : '') + '"><span class="mode-toggle__knob"></span></span>'
        + '<span class="pult-toggle__state">' + (on ? 'ON' : 'OFF') + '</span>'
        + '</button></div>';
    }).join('');

    const backup = compact ? '' : '<div class="pult__backup">'
      + '<label for="pultPassword">Пароль шифрования (необязательно)</label>'
      + '<input id="pultPassword" type="password" autocomplete="new-password" placeholder="AES-GCM, PBKDF2">'
      + '<div class="pult__row">'
      + '<button class="ghost-btn" type="button" data-pult-act="export">Экспорт базы по пути</button>'
      + '<button class="ghost-btn" type="button" data-pult-act="import">Импорт базы из файла</button>'
      + '</div></div>';

    root.innerHTML = '<section class="pult-section">'
      + '<div class="pult-section__head">'
      + '<h3 class="pult-section__title">🎛 Пульт тонких настроек ИИ</h3>'
      + '<span class="pult__badge">' + (shell.dirty ? 'есть несохранённое' : 'сохранено') + '</span>'
      + '</div>'
      + '<p class="panel__hint">Настройки применяются отдельно к выбранному чату. Техник берёт свои, Теоретик свои, Прямой режим свои.</p>'
      + '<div class="pult-tabs">' + tabs + '</div>'
      + sliders
      + '<div class="pult__toggles">' + toggles + '</div>'
      + '<div class="pult__row">'
      + '<button class="ghost-btn" type="button" data-pult-act="defaults">Вернуть тумблеры к умолчаниям</button>'
      + '<button class="send-btn" type="button" data-pult-act="save">Сохранить пульт</button>'
      + '</div>'
      + backup
      + '</section>';
  };

  if (!root.__dfPultBound) {
    root.__dfPultBound = true;

    root.addEventListener('input', (event) => {
      const target = event.target;
      if (!target || !target.closest) return;
      const slider = target.closest('[data-pult-slider]');
      if (!slider) return;
      const key = slider.getAttribute('data-pult-slider');
      const value = controller.setSlider(key, Number(slider.value));
      const meta = SLIDERS.find((item) => item.key === key);
      const out = root.querySelector('[data-pult-out="' + key + '"]');
      if (out && meta) out.textContent = meta.format(value);
      const percent = meta ? ((value - meta.min) / (meta.max - meta.min)) * 100 : 0;
      slider.style.setProperty('--fill', percent + '%');
    });

    root.addEventListener('change', async (event) => {
      if (event.target && event.target.closest && event.target.closest('[data-pult-slider]')) {
        try {
          await controller.save();
          draw();
        } catch (error) {
          onNotice(String((error && error.message) || error), 'error');
        }
      }
    });

    root.addEventListener('click', async (event) => {
      const target = event.target;
      if (!target || !target.closest) return;

      const channelBtn = target.closest('[data-pult-channel]');
      if (channelBtn) {
        controller.setChannel(channelBtn.getAttribute('data-pult-channel'));
        draw();
        return;
      }

      const toggleBtn = target.closest('[data-pult-toggle]');
      if (toggleBtn) {
        const key = toggleBtn.getAttribute('data-pult-toggle');
        const current = controller.getState().active.toggles[key];
        toggleBtn.disabled = true;
        try {
          controller.toggle(key, !current);
          await controller.save();
          draw();
        } catch (error) {
          onNotice(String((error && error.message) || error), 'error');
        } finally {
          toggleBtn.disabled = false;
        }
        return;
      }

      const actionBtn = target.closest('[data-pult-act]');
      if (!actionBtn) return;
      const act = actionBtn.getAttribute('data-pult-act');
      const passwordInput = root.querySelector('#pultPassword');
      const password = passwordInput ? passwordInput.value : '';
      actionBtn.disabled = true;
      try {
        if (act === 'save') {
          await controller.save();
          onNotice('Пульт сохранён для «' + CHANNEL_LABELS[controller.getState().channel] + '»', 'ok');
          draw();
        } else if (act === 'defaults') {
          controller.resetToggles();
          await controller.save();
          onNotice('Тумблеры вернулись к умолчаниям', 'ok');
          draw();
        } else if (act === 'export') {
          const result = await exportDatabase({ password, onNotice });
          onNotice(result.saved ? 'Экспорт: ' + (result.path || result.via) : 'Экспорт отменён');
        } else if (act === 'import') {
          const picked = await pickBackupFile();
          const result = await importDatabase({ text: picked.text, password, merge: true });
          onNotice('Импорт: ' + picked.name + ' · ' + JSON.stringify(result.written));
        }
      } catch (error) {
        onNotice(String((error && error.message) || error), 'error');
      } finally {
        actionBtn.disabled = false;
      }
    });
  }

  draw();
  return { redraw: draw, controller };
}
