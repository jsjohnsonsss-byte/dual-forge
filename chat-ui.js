/**
 * DualForge AI — chat-ui.js
 * Изолированные комнаты: Теоретик / Техник / Прямой режим.
 * Свой API-маршрут у каждого канала, отдельная история, сжатие, вложения, предпросмотр и откат.
 */

import {
  now, uid, getGateway, saveGateway, getProject, listSessions, createSession,
  getSession, appendMessage, patchSession, pushSnapshot, getSnapshot
} from './db.js';
import { createAi, slimHistory, stripCodeForHistory, pickContextFiles, TZ_MARKER } from './ai.js';
import { parseResponse, evaluateFiles, extractRequirements, formatGuardReport, normalizePath } from './parser.js';

export const CHANNELS = Object.freeze(['theorist', 'technician', 'direct']);

export const CHANNEL_META = Object.freeze({
  theorist: { id: 'theorist', label: 'Теоретик', sub: 'идеи · ТЗ', role: 'theorist', title: 'Идеи и ТЗ', hint: 'Опиши идею — Теоретик соберёт ТЗ и передаст его Технику.' },
  technician: { id: 'technician', label: 'Техник', sub: 'код · коммиты', role: 'technician', title: 'Код и архитектура', hint: 'Задача, файлы, готовый код и коммит в GitHub.' },
  direct: { id: 'direct', label: 'Прямой режим', sub: '1-в-1', role: 'technician', title: 'Прямой режим', hint: 'Работа без помощников: запрос уходит выбранной модели напрямую.' }
});

export const CHAT_DEFAULTS = Object.freeze({
  contextFiles: 3,
  historyChars: 5000,
  guard: { targetMin: 150, targetMax: 450, warnMax: 650, minKeepRatio: 0.55, minLinesForReduction: 80 }
});

export function blankChannelRoute(channel) {
  return { channel, useProject: true, provider: '', baseUrl: '', apiKey: '', model: '' };
}

export function normalizeChannelRoutes(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const channel of CHANNELS) {
    const item = src[channel] && typeof src[channel] === 'object' ? src[channel] : {};
    out[channel] = {
      channel,
      useProject: item.useProject !== undefined ? Boolean(item.useProject) : true,
      provider: item.provider ? String(item.provider) : '',
      baseUrl: item.baseUrl ? String(item.baseUrl).replace(/\/+$/, '') : '',
      apiKey: item.apiKey ? String(item.apiKey) : '',
      model: item.model ? String(item.model) : ''
    };
  }
  return out;
}

export function pickGatewayModel(gateway) {
  const models = gateway && Array.isArray(gateway.models) ? gateway.models : [];
  const active = models.find((model) => model && model.id && model.enabled !== false);
  if (active) return active.id;
  return models[0] && models[0].id ? String(models[0].id) : '';
}

export function resolveChannelRoute(gateway, channel, fallbackModel = '') {
  const routes = normalizeChannelRoutes(gateway && gateway.routes);
  const route = routes[channel] || blankChannelRoute(channel);
  const baseUrl = String((gateway && gateway.baseUrl) || 'https://api.aitunnel.ru/v1').replace(/\/+$/, '');
  const defaults = {
    provider: (gateway && gateway.provider) || 'aitunnel',
    baseUrl,
    apiKey: (gateway && gateway.apiKey) || '',
    model: String(fallbackModel || pickGatewayModel(gateway) || '').trim()
  };
  if (route.useProject) return { ...defaults, channel, source: 'project' };
  return {
    channel,
    source: 'channel',
    provider: route.provider || defaults.provider,
    baseUrl: route.baseUrl || defaults.baseUrl,
    apiKey: route.apiKey || defaults.apiKey,
    model: route.model || defaults.model
  };
}

export function channelOfSession(session) {
  if (!session) return 'theorist';
  const channel = session.channel || session.role || 'theorist';
  return CHANNELS.includes(channel) ? channel : 'theorist';
}

const approxTokens = (text) => Math.ceil(String(text || '').length / 3.3);
const escapeHtml = (value) => String(value == null ? '' : value)
  .replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

export function formatMessageHtml(text) {
  const src = String(text || '');
  const parts = [];
  const re = /(`{3,}|~{3,})([^\n]*)\n([\s\S]*?)\1/g;
  const plain = (value) => escapeHtml(value).replace(/\n/g, '<br>');
  let last = 0;
  let match = re.exec(src);
  while (match) {
    parts.push(plain(src.slice(last, match.index)));
    const header = String(match[2] || '').trim();
    const label = header || 'код';
    const lines = String(match[3] || '').split('\n').length;
    parts.push(
      '<details class="code-spoiler"><summary>' + escapeHtml(label) + ' · ' + lines + ' стр.</summary><pre>'
      + escapeHtml(match[3]) + '</pre></details>'
    );
    last = match.index + match[0].length;
    match = re.exec(src);
  }
  parts.push(plain(src.slice(last)));
  return parts.join('');
}

export function createChat(deps = {}) {
  const {
    gh = null, gatewayId = null, projectId = null,
    settings = null, economy = null, onEvent = () => {}, onNotice = () => {}
  } = deps;

  const state = {
    room: 'theorist', tariff: 'expert',
    gateway: null, project: null,
    routes: normalizeChannelRoutes(null),
    sessions: { theorist: null, technician: null, direct: null },
    messages: { theorist: [], technician: [], direct: [] },
    attachments: [], busy: false, client: null,
    guard: null, preview: [], parsed: null, lastCommit: null, lastError: null
  };

  function getState() {
    return {
      room: state.room, tariff: state.tariff, busy: state.busy,
      rooms: CHANNELS.map((channel) => ({
        channel,
        label: CHANNEL_META[channel].label,
        count: state.messages[channel].length,
        sessionId: state.sessions[channel] ? state.sessions[channel].id : null
      })),
      routes: state.routes,
      attachments: state.attachments.map((file) => ({ path: file.path, size: file.size })),
      preview: state.preview.map((file) => file.path),
      guard: state.guard, lastCommit: state.lastCommit, lastError: state.lastError
    };
  }

  const emit = (type, payload = {}) => onEvent(type, { ...payload, state: getState() });

  function overridesFor(model) {
    if (settings && typeof settings.overridesFor === 'function') return settings.overridesFor(model || '');
    return null;
  }

  async function load() {
    state.gateway = gatewayId ? await getGateway(gatewayId) : null;
    state.project = projectId ? await getProject(projectId) : null;
    state.routes = normalizeChannelRoutes(state.gateway && state.gateway.routes);
    const rows = state.projectId ? await listSessions(projectId) : [];
    for (const channel of CHANNELS) {
      const found = (rows || []).find((session) => channelOfSession(session) === channel && (session.channel === channel || !session.channel))
        || (rows || []).find((session) => channelOfSession(session) === channel);
      state.sessions[channel] = found || null;
      state.messages[channel] = found && Array.isArray(found.messages) ? found.messages.slice() : [];
    }
    emit('chat:loaded');
    return getState();
  }

  async function ensureSession(channel, create = true) {
    if (!CHANNELS.includes(channel)) throw new Error('chat: неизвестный канал ' + channel);
    if (state.sessions[channel]) return state.sessions[channel];
    if (!create) return null;
    if (!projectId) throw new Error('chat: сначала выбери проект');
    const meta = CHANNEL_META[channel];
    const created = await createSession({ projectId, role: meta.role, title: meta.title });
    const patched = await patchSession(created.id, { channel, route: blankChannelRoute(channel) });
    const session = patched || created;
    state.sessions[channel] = session;
    state.messages[channel] = [];
    return session;
  }

  function setRoom(channel) {
    if (!CHANNELS.includes(channel)) return state.room;
    state.room = channel;
    emit('chat:room');
    return state.room;
  }

  function setTariff(tariffId) {
    state.tariff = String(tariffId || 'expert');
    emit('chat:tariff');
    return state.tariff;
  }

  async function setRoute(channel, patch = {}) {
    if (!CHANNELS.includes(channel)) throw new Error('chat: неизвестный канал ' + channel);
    const next = normalizeChannelRoutes(state.routes);
    next[channel] = { ...next[channel], ...patch, channel };
    state.routes = next;
    if (gatewayId) {
      const saved = await saveGateway({ id: gatewayId, routes: next });
      state.gateway = saved || state.gateway;
    }
    emit('chat:route', { note: channel });
    return next[channel];
  }

  async function attach(paths = []) {
    if (!gh) throw new Error('chat: GitHub не подключён');
    const list = (Array.isArray(paths) ? paths : [paths]).map(normalizePath).filter(Boolean);
    for (const path of list) {
      if (state.attachments.some((file) => file.path === path)) continue;
      const file = await gh.getFile(path).catch(() => null);
      if (!file) { onNotice('Файл не найден: ' + path, 'error'); continue; }
      state.attachments.push({ path, content: file.content || '', size: file.size || 0 });
    }
    emit('chat:attachments');
    return state.attachments.map((file) => file.path);
  }

  function detach(path) {
    state.attachments = state.attachments.filter((file) => file.path !== path);
    emit('chat:attachments');
    return state.attachments.map((file) => file.path);
  }

  function clearAttachments() {
    state.attachments = [];
    emit('chat:attachments');
    return [];
  }

  async function send(text, options = {}) {
    const channel = CHANNELS.includes(options.channel) ? options.channel : state.room;
    const prompt = String(text == null ? '' : text).trim();
    if (!prompt) throw new Error('chat: пустой запрос');
    if (state.busy) throw new Error('chat: дождись ответа или нажми Стоп');

    const session = await ensureSession(channel);
    const route = resolveChannelRoute(state.gateway, channel, options.model);
    if (!route.baseUrl) throw new Error('chat: не задан Base URL шлюза');
    if (!route.model) throw new Error('chat: не выбрана модель — укажи её в Пульте ИИ или в маршруте канала');

    const overrides = overridesFor(route.model);
    const attachments = state.attachments.slice();
    const userRecord = {
      id: uid('msg'), role: 'user', content: prompt, at: now(),
      meta: { channel, attachments: attachments.map((file) => file.path) }
    };
    await appendMessage(session.id, { role: 'user', content: prompt, meta: userRecord.meta });
    state.messages[channel].push(userRecord);
    clearAttachments();

    state.busy = true;
    state.lastError = null;
    state.guard = null;
    state.preview = [];
    emit('chat:started', { channel });

    try {
      let memory = {};
      const wantMemory = channel === 'direct' ? Boolean(overrides && overrides.memoryInDirect) : true;
      if (gh && wantMemory) memory = (await gh.getMemoryFiles().catch(() => ({ files: {} }))).files || {};

      let fileList = [];
      const contextFiles = {};
      if (channel === 'technician' && gh) {
        fileList = await gh.listAllPaths().catch(() => []);
        const picked = pickContextFiles({
          request: prompt, paths: fileList,
          manual: attachments.map((file) => file.path),
          limit: CHAT_DEFAULTS.contextFiles
        });
        for (const path of picked) {
          const file = await gh.getFile(path).catch(() => null);
          if (file && typeof file.content === 'string') contextFiles[path] = file.content;
        }
      }
      for (const file of attachments) contextFiles[file.path] = file.content;

      let finalPrompt = prompt;
      if (channel === 'direct' && wantMemory && memory['ARCHITECTURE.md']) {
        finalPrompt = 'Карта проекта (ARCHITECTURE.md):\n' + String(memory['ARCHITECTURE.md']).slice(0, 4000) + '\n\n' + prompt;
      }
      if (channel === 'theorist' && memory['ARCHITECTURE.md']) {
        memory = { 'ARCHITECTURE.md': memory['ARCHITECTURE.md'], '.ai-rules.md': memory['.ai-rules.md'] || '' };
      }

      const eco = economy && typeof economy.getState === 'function' ? economy.getState() : null;
      const tariff = eco ? eco.economy.tariffs[state.tariff] : null;
      const pricing = tariff ? { in: tariff.priceIn, out: tariff.priceOut } : undefined;
      const forecast = economy && typeof economy.forecast === 'function'
        ? economy.forecast({ tariffId: state.tariff, tokensIn: approxTokens(finalPrompt) + 900, tokensOut: 700 })
        : null;
      emit('chat:forecast', { forecast });

      const client = createAi({
        provider: route.provider, baseUrl: route.baseUrl, apiKey: route.apiKey,
        model: route.model, tariff: state.tariff, pricing,
        pult: overrides ? overrides.pult : undefined
      });
      state.client = client;

      const history = slimHistory(state.messages[channel].slice(0, -1), overrides ? overrides.pult.windowSize : 4,
        { maxChars: CHAT_DEFAULTS.historyChars });

      const answer = await client.chat({
        role: channel === 'theorist' ? 'theorist' : 'technician',
        directMode: channel === 'direct',
        model: route.model,
        history,
        prompt: finalPrompt,
        memory,
        files: contextFiles,
        fileList,
        maxTokens: overrides ? overrides.pult.maxTokens : null
      });

      const parsed = parseResponse(answer.text);
      let guard = null;
      if (channel === 'technician' && parsed.files.length) {
        guard = evaluateFiles(parsed.files, contextFiles, CHAT_DEFAULTS.guard);
      }

      const assistantRecord = {
        id: uid('msg'), role: 'assistant', content: answer.text, at: now(),
        meta: {
          channel, model: answer.model, usage: answer.usage, costRub: answer.costRub,
          reasoning: answer.reasoning || '', files: parsed.files.map((file) => file.path),
          guard: guard ? { status: guard.status, reduction: guard.reduction, issues: guard.issues } : null,
          hasRequirements: Boolean(parsed.requirements)
        }
      };
      await appendMessage(session.id, { role: 'assistant', content: answer.text, meta: assistantRecord.meta });
      state.messages[channel].push(assistantRecord);
      state.parsed = parsed;
      state.preview = parsed.files;
      state.guard = guard;

      if (economy && typeof economy.record === 'function') {
        await economy.record(answer.costRub, 'total').catch(() => null);
      }

      emit('chat:answer', { note: parsed.commitMessage || '' });
      return {
        ok: true, channel, text: answer.text, files: parsed.files,
        guard, requirements: parsed.requirements, costRub: answer.costRub, usage: answer.usage
      };
    } catch (error) {
      state.lastError = String((error && error.message) || error);
      emit('chat:failed', { note: state.lastError });
      throw error;
    } finally {
      state.busy = false;
      emit('chat:idle');
    }
  }

  function stop() {
    if (state.client && typeof state.client.abort === 'function') state.client.abort();
    state.busy = false;
    emit('chat:stopped');
    return true;
  }

  async function compact(channel = state.room) {
    const session = await ensureSession(channel, false);
    const messages = state.messages[channel] || [];
    if (!session || messages.length <= 2) return { compacted: false, kept: messages.length };
    const keep = messages.slice(-2);
    const old = messages.slice(0, -2);
    const lines = [];
    for (const message of old) {
      const stripped = stripCodeForHistory(String(message.content || ''), { minLines: 12, keepLines: 4 });
      const cut = stripped.split('\n').map((line) => line.trim()).filter(Boolean).slice(0, 5).join(' ');
      if (cut) lines.push((message.role === 'user' ? 'Запрос' : 'Ответ') + ': ' + cut.slice(0, 260));
    }
    const resume = {
      id: uid('msg'), role: 'assistant', at: now(),
      content: 'Резюме предыдущей переписки (длинный код убран):\n' + lines.slice(-12).join('\n'),
      meta: { channel, compacted: true, removed: old.length }
    };
    const next = [resume, ...keep];
    await patchSession(session.id, { messages: next });
    state.messages[channel] = next;
    state.sessions[channel] = { ...session, messages: next };
    emit('chat:compacted', { note: channel });
    return { compacted: true, removed: old.length, kept: next.length };
  }

  async function clearRoom(channel = state.room) {
    const session = await ensureSession(channel, false);
    if (session) await patchSession(session.id, { messages: [] });
    state.messages[channel] = [];
    if (channel === state.room) { state.guard = null; state.preview = []; }
    emit('chat:cleared', { note: channel });
    return { cleared: true, channel };
  }

  async function editMessage(messageId, newText) {
    const channel = state.room;
    const messages = state.messages[channel] || [];
    const index = messages.findIndex((message) => message.id === messageId);
    if (index < 0) throw new Error('chat: сообщение не найдено');
    if (messages[index].role !== 'user') throw new Error('chat: править можно только свой запрос');
    const session = await ensureSession(channel);
    const next = messages.slice(0, index);
    await patchSession(session.id, { messages: next });
    state.messages[channel] = next;
    return send(newText, { channel });
  }

  async function retry() {
    const channel = state.room;
    const messages = state.messages[channel] || [];
    let lastUser = -1;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].role === 'user') { lastUser = i; break; }
    }
    if (lastUser < 0) throw new Error('chat: нет запроса для повтора');
    const text = messages[lastUser].content;
    const session = await ensureSession(channel);
    const next = messages.slice(0, lastUser);
    await patchSession(session.id, { messages: next });
    state.messages[channel] = next;
    return send(text, { channel });
  }

  function passTzToTechnician() {
    const messages = state.messages.theorist || [];
    const last = [...messages].reverse().find((message) => message.role === 'assistant');
    if (!last) throw new Error('chat: Теоретик ещё не ответил');
    const requirement = extractRequirements(last.content) || (TZ_MARKER + '\n' + last.content.slice(0, 4000));
    setRoom('technician');
    return { prompt: 'Выполни ТЗ Теоретика:\n\n' + requirement, channel: 'technician' };
  }

  async function commit(options = {}) {
    if (!gh) throw new Error('chat: GitHub не подключён');
    if (!state.preview.length) throw new Error('chat: нет файлов для коммита');
    const decision = options.decision || null;
    if (state.guard && state.guard.status === 'warn' && !decision) {
      emit('chat:guard', { note: formatGuardReport(state.guard) });
      return { applied: false, needsConfirmation: true, guard: state.guard, files: state.preview.map((f) => f.path) };
    }
    if (decision === 'restore') {
      emit('chat:commit-rejected');
      return { applied: false, reason: 'restore-requested' };
    }

    const entries = state.preview
      .filter((file) => file && file.path)
      .map((file) => ({ path: normalizePath(file.path), content: file.content }));
    const message = (state.parsed && state.parsed.commitMessage) || 'DualForge: обновление файлов';

    const snapshotFiles = {};
    for (const entry of entries) {
      const current = await gh.getFile(entry.path).catch(() => null);
      if (current) snapshotFiles[entry.path] = current.content;
    }
    if (Object.keys(snapshotFiles).length && projectId) {
      await pushSnapshot({ projectId, label: 'перед коммитом', files: snapshotFiles }).catch(() => null);
    }

    const result = await gh.commitEntries(entries, message);
    state.lastCommit = result;
    const overrides = overridesFor(options.model || '');
    if (overrides && overrides.autoArchTree) await gh.updateArchitecture({ commit: true }).catch(() => null);
    state.preview = [];
    state.guard = null;
    emit('chat:committed', { note: message });
    return { applied: true, commit: result, files: entries.map((entry) => entry.path) };
  }

  async function rollback(snapshotId) {
    if (!gh) throw new Error('chat: GitHub не подключён');
    const snapshot = await getSnapshot(snapshotId);
    if (!snapshot) throw new Error('chat: снапшот не найден');
    const entries = Object.entries(snapshot.files || {}).map(([path, content]) => ({ path, content }));
    if (!entries.length) throw new Error('chat: снапшот пуст');
    const result = await gh.commitEntries(entries, 'DualForge: откат к снапшоту ' + (snapshot.label || snapshot.id));
    emit('chat:rolled-back', { note: snapshot.id });
    return result;
  }

  return {
    state, getState, load, setRoom, setTariff,
    setRoute, resolveRoute: (channel) => resolveChannelRoute(state.gateway, channel || state.room),
    attach, detach, clearAttachments,
    ensureSession, send, stop, compact, clearRoom, retry, editMessage,
    passTzToTechnician, commit, rollback
  };
}

export function renderChat(root, chat, options = {}) {
  if (!root) throw new Error('renderChat: нужен корневой элемент');
  const { ui = null, onNotice = () => {} } = options;
  const dialogs = ui || (typeof window !== 'undefined' ? window.DFUI : null);

  const draw = () => {
    const state = chat.getState();
    const channel = state.room;
    const meta = CHANNEL_META[channel];
    const messages = chat.state.messages[channel] || [];

    const head = '<div class="chat-room-head"><b>' + escapeHtml(meta.label) + '</b>'
      + '<span class="chat-room-sub">' + escapeHtml(meta.sub) + ' · сообщений ' + messages.length + '</span></div>';

    const body = messages.length
      ? messages.map((message) => {
        const isUser = message.role === 'user';
        const says = isUser ? 'Ты' : (message.meta && message.meta.model ? message.meta.model : 'ИИ');
        const files = message.meta && Array.isArray(message.meta.files) && message.meta.files.length
          ? '<div class="msg__files">' + message.meta.files.map((path) => '<code>' + escapeHtml(path) + '</code>').join(' ') + '</div>'
          : '';
        const reasoning = message.meta && message.meta.reasoning
          ? '<details class="spoiler" data-reasoning><summary>внутренние мысли</summary><pre>' + escapeHtml(message.meta.reasoning) + '</pre></details>'
          : '';
        const actions = isUser
          ? '<button class="ghost-btn" type="button" data-act="edit" data-id="' + escapeHtml(message.id) + '">Изменить</button>'
            + '<button class="ghost-btn" type="button" data-act="copy" data-id="' + escapeHtml(message.id) + '">Копировать</button>'
          : '<button class="ghost-btn" type="button" data-act="copy" data-id="' + escapeHtml(message.id) + '">Копировать</button>'
            + '<button class="ghost-btn" type="button" data-act="retry">Повторить</button>';
        return '<article class="msg msg--' + (isUser ? 'user' : 'ai') + ' msg--' + channel + '" data-msg="' + escapeHtml(message.id) + '">'
          + '<span class="msg__role">' + escapeHtml(says) + '</span>'
          + '<div class="msg__bubble">' + formatMessageHtml(message.content) + files + reasoning + '</div>'
          + '<div class="msg__actions">' + actions + '</div></article>';
      }).join('')
      : '<div class="feed-note">' + escapeHtml(meta.hint) + '</div>';

    const attachments = state.attachments.length
      ? '<div class="chat-attach">' + state.attachments.map((file) =>
        '<button class="chip" type="button" data-detach="' + escapeHtml(file.path) + '">' + escapeHtml(file.path) + ' ✕</button>'
      ).join('') + '</div>'
      : '';

    const preview = state.preview.length
      ? '<div class="chat-preview"><b>Предпросмотр изменений</b><div class="chat-preview__list">'
        + state.preview.map((file) => '<code>' + escapeHtml(file.path) + '</code>').join(' ') + '</div>'
        + (state.guard && state.guard.status === 'warn'
          ? '<p class="chat-guard">' + escapeHtml(formatGuardReport(state.guard)) + '</p>'
            + '<div class="chat-preview__row">'
            + '<button class="ghost-btn" type="button" data-act="commit" data-decision="confirm">Подтвердить сокращение (рефакторинг)</button>'
            + '<button class="ghost-btn" type="button" data-act="commit" data-decision="restore">Вернуть полный код без сокращений</button></div>'
          : '<div class="chat-preview__row"><button class="send-btn" type="button" data-act="commit">Запушить в GitHub</button></div>')
        + '</div>'
      : '';

    const tzButton = channel === 'theorist' && messages.some((message) => message.role === 'assistant')
      ? '<div class="chat-preview__row"><button class="send-btn" type="button" data-act="pass-tz">Передать ТЗ Технику ➔</button></div>'
      : '';

    const route = chat.resolveRoute(channel);
    const footer = '<div class="chat-route">маршрут: ' + escapeHtml(route.source === 'channel' ? 'свой канал' : 'общий проект')
      + ' · ' + escapeHtml(route.model || 'модель не задана') + '</div>';

    root.innerHTML = head + body + attachments + tzButton + preview + footer;
  };

  if (!root.__dfChatBound) {
    root.__dfChatBound = true;
    root.addEventListener('click', async (event) => {
      const target = event.target;
      if (!target || !target.closest) return;
      const detachBtn = target.closest('[data-detach]');
      if (detachBtn) { chat.detach(detachBtn.getAttribute('data-detach')); draw(); return; }
      const btn = target.closest('[data-act]');
      if (!btn) return;
      const act = btn.getAttribute('data-act');
      const id = btn.getAttribute('data-id');
      const decision = btn.getAttribute('data-decision');
      const channel = chat.getState().room;
      const messages = chat.state.messages[channel] || [];
      btn.disabled = true;
      try {
        if (act === 'copy') {
          const message = messages.find((item) => item.id === id);
          if (message && navigator.clipboard) await navigator.clipboard.writeText(message.content);
          onNotice('Скопировано');
        } else if (act === 'retry') {
          await chat.retry();
        } else if (act === 'edit') {
          const message = messages.find((item) => item.id === id);
          if (!message) return;
          const body = '<label class="pult-row__label">Правка запроса</label>'
            + '<textarea id="chatEditText" class="doctor__textarea" rows="8">' + escapeHtml(message.content) + '</textarea>';
          dialogs.openModal('Изменить и отправить', body, [{
            label: 'Переотправить', primary: true, close: false,
            onClick: async () => {
              const area = document.getElementById('chatEditText');
              const text = area ? area.value : '';
              if (dialogs && dialogs.closeModal) dialogs.closeModal();
              await chat.editMessage(id, text);
              draw();
            }
          }]);
        } else if (act === 'commit') {
          const res = await chat.commit({ decision });
          onNotice(res.applied ? 'Запушено: ' + res.files.length + ' файл(ов)' : 'Нужно подтверждение Diff Guard');
        } else if (act === 'pass-tz') {
          const res = chat.passTzToTechnician();
          const input = document.getElementById('promptInput');
          if (input) { input.value = res.prompt; input.dispatchEvent(new Event('input')); }
          onNotice('ТЗ перенесено в комнату Техника');
        }
      } catch (error) {
        onNotice(String((error && error.message) || error), 'error');
      } finally {
        btn.disabled = false;
        draw();
      }
    });
  }

  draw();
  return { redraw: draw, chat };
}
