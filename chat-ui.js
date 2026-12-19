/**
 * DualForge AI — chat-ui.js
 * Липкая панель управления чатом и памятью, плавающие кнопки ↑/↓,
 * статус-бар с таймером прямо над полем ввода, мини-лог сводки ответа Техника,
 * предпросмотр коммита строго внутри чата Техника.
 */

import {
  now, uid, getGateway, saveGateway, getProject, listSessions, createSession,
  getSession, appendMessage, patchSession, pushSnapshot, getSnapshot
} from './db.js';
import { createAi, slimHistory, stripCodeForHistory, pickContextFiles, TZ_MARKER } from './ai.js';
import {
  parseResponse, evaluateFiles, extractRequirements, formatGuardReport,
  normalizePath, filesSummary, countLines
} from './parser.js';

export const CHANNELS = Object.freeze(['theorist', 'technician', 'direct', 'doctor']);

export const CHANNEL_META = Object.freeze({
  theorist: { id: 'theorist', label: 'Теоретик', sub: 'идеи · ТЗ', role: 'theorist', title: 'Идеи и ТЗ', hint: 'Опиши идею — Теоретик соберёт ТЗ и передаст его Технику.' },
  technician: { id: 'technician', label: 'Техник', sub: 'код · коммиты', role: 'technician', title: 'Код и архитектура', hint: 'Задача, файлы, готовый код и коммит в GitHub.' },
  direct: { id: 'direct', label: 'Прямой режим', sub: '1-в-1', role: 'technician', title: 'Прямой режим', hint: 'Запрос уходит выбранной модели без помощников и маршрутизатора.' },
  doctor: { id: 'doctor', label: 'Доктор', sub: 'лечение ошибок', role: 'technician', title: 'Доктор ошибок', hint: 'Диагностика и лечение: улики из GitHub и правки одним коммитом.' }
});

export const CHAT_DEFAULTS = Object.freeze({
  contextFiles: 3,
  historyChars: 5000,
  guard: { targetMin: 150, targetMax: 450, warnMax: 650, minKeepRatio: 0.55, minLinesForReduction: 80 }
});

export const PROGRESS_STAGES = Object.freeze({
  memory: 'Читаю карту проекта',
  generate: 'Генерация ответа',
  parse: 'Разбор файлов'
});

const APPROX = (text) => Math.ceil(String(text || '').length / 3.3);

const escapeHtml = (value) => String(value == null ? '' : value)
  .replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

const numFmt = (value, digits = 0) => (Number(value) || 0)
  .toLocaleString('ru-RU', { minimumFractionDigits: digits, maximumFractionDigits: digits });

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

export async function copyText(text) {
  const value = String(text == null ? '' : text);
  if (!value) return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch (_) { /* Android WebView часто отказывает */ }
  try {
    if (typeof document === 'undefined') return false;
    const area = document.createElement('textarea');
    area.value = value;
    area.setAttribute('readonly', 'readonly');
    area.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;padding:0;border:0;z-index:-1';
    document.body.appendChild(area);
    area.focus();
    area.select();
    if (typeof area.setSelectionRange === 'function') area.setSelectionRange(0, value.length);
    const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
    if (area.parentNode) area.parentNode.removeChild(area);
    return Boolean(ok);
  } catch (_) {
    return false;
  }
}

/* ---------- ЧАТ-КОНТРОЛЛЕР ---------- */

export function createChat(deps = {}) {
  const {
    gh = null, gatewayId = null, projectId = null,
    settings = null, economy = null, onEvent = () => {}, onNotice = () => {}
  } = deps;

  const state = {
    room: 'theorist',
    tariff: 'expert',
    gateway: null,
    project: null,
    routes: normalizeChannelRoutes(null),
    branches: { theorist: [], technician: [], direct: [], doctor: [] },
    sessions: { theorist: null, technician: null, direct: null, doctor: null },
    messages: { theorist: [], technician: [], direct: [], doctor: [] },
    attachments: [],
    busy: false,
    client: null,
    guard: null,
    preview: [],
    parsed: null,
    lastCommit: null,
    lastError: null,
    progress: { active: false, stage: '', startedAt: 0 },
    lastCost: 0
  };

  const currentSession = () => state.sessions[state.room] || null;

  function chatStats(channel = state.room) {
    const session = state.sessions[channel];
    const tokens = session && session.tokens
      ? (Number(session.tokens.in) || 0) + (Number(session.tokens.out) || 0)
      : 0;
    return {
      chatTokens: tokens,
      chatRub: session ? Number(session.cost) || 0 : 0,
      requests: session ? Number(session.requests) || 0 : 0
    };
  }

  function modeStats(channel = state.room) {
    if (!economy || typeof economy.modeSummary !== 'function') {
      return { tokens: 0, rub: 0, rubText: '0,00 ₽', requests: 0, chats: 0 };
    }
    return economy.modeSummary(channel);
  }

  function projectTotal() {
    if (economy && typeof economy.projectTotal === 'function') return economy.projectTotal();
    return { rub: 0, rubText: '0,00 ₽' };
  }

  function getStats(channel = state.room) {
    return {
      channel,
      chat: chatStats(channel),
      mode: modeStats(channel),
      project: projectTotal(),
      queue: state.messages[channel] ? state.messages[channel].length : 0
    };
  }

  function getState() {
    return {
      room: state.room,
      tariff: state.tariff,
      busy: state.busy,
      rooms: CHANNELS.map((channel) => ({
        channel,
        label: CHANNEL_META[channel].label,
        count: state.messages[channel] ? state.messages[channel].length : 0,
        sessionId: state.sessions[channel] ? state.sessions[channel].id : null
      })),
      branches: (state.branches[state.room] || []).map((branch) => ({
        id: branch.id,
        title: branch.title || CHANNEL_META[state.room].title,
        mode: branch.mode || 'main',
        updatedAt: branch.updatedAt || 0,
        messages: Array.isArray(branch.messages) ? branch.messages.length : 0
      })),
      activeBranchId: currentSession() ? currentSession().id : null,
      routes: state.routes,
      attachments: state.attachments.map((file) => ({ path: file.path, size: file.size })),
      preview: state.preview.map((file) => file.path),
      guard: state.guard,
      lastCommit: state.lastCommit,
      lastError: state.lastError,
      progress: { ...state.progress },
      stats: getStats()
    };
  }

  const emit = (type, payload = {}) => onEvent(type, { ...payload, state: getState() });

  function overridesFor(model) {
    if (settings && typeof settings.overridesFor === 'function') return settings.overridesFor(model || '');
    return null;
  }

  function setProgress(active, stage = '') {
    if (active) {
      state.progress = {
        active: true,
        stage,
        startedAt: state.progress.active && state.progress.startedAt ? state.progress.startedAt : Date.now()
      };
    } else {
      state.progress = { active: false, stage: '', startedAt: 0 };
    }
    emit('chat:progress');
  }

  async function load() {
    state.gateway = gatewayId ? await getGateway(gatewayId) : null;
    state.project = projectId ? await getProject(projectId) : null;
    state.routes = normalizeChannelRoutes(state.gateway && state.gateway.routes);

    const rows = projectId ? await listSessions(projectId) : [];
    for (const channel of CHANNELS) {
      const list = (rows || [])
        .filter((session) => channelOfSession(session) === channel)
        .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      state.branches[channel] = list;
      const active = list[0] || null;
      state.sessions[channel] = active;
      state.messages[channel] = active && Array.isArray(active.messages) ? active.messages.slice() : [];
    }
    emit('chat:loaded');
    return getState();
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

  async function ensureSession(channel, create = true) {
    if (!CHANNELS.includes(channel)) throw new Error('chat: неизвестный канал ' + channel);
    if (state.sessions[channel]) return state.sessions[channel];
    if (!create) return null;
    if (!projectId) throw new Error('chat: сначала выбери проект');
    const meta = CHANNEL_META[channel];
    const created = await createSession({ projectId, role: meta.role, title: meta.title });
    const patched = await patchSession(created.id, { channel, mode: 'main' });
    const session = patched || created;
    state.sessions[channel] = session;
    state.messages[channel] = Array.isArray(session.messages) ? session.messages.slice() : [];
    state.branches[channel] = [session, ...(state.branches[channel] || [])];
    return session;
  }

  function listBranches(channel = state.room) {
    return (state.branches[channel] || []).map((branch) => ({
      id: branch.id,
      title: branch.title || CHANNEL_META[channel].title,
      mode: branch.mode || 'main',
      updatedAt: branch.updatedAt || 0,
      messages: Array.isArray(branch.messages) ? branch.messages.length : 0
    }));
  }

  async function switchBranch(channel, sessionId) {
    const ch = CHANNELS.includes(channel) ? channel : state.room;
    const list = state.branches[ch] || [];
    const target = list.find((branch) => branch.id === sessionId) || (sessionId ? await getSession(sessionId) : null);
    if (!target) throw new Error('chat: ветка не найдена');
    state.sessions[ch] = target;
    state.messages[ch] = Array.isArray(target.messages) ? target.messages.slice() : [];
    state.room = ch;
    state.guard = null;
    state.preview = [];
    emit('chat:branch', { note: target.id });
    return target;
  }

  async function summarizeBranch(channel, session) {
    const messages = session && Array.isArray(session.messages) ? session.messages : (state.messages[channel] || []);
    if (!messages.length) return '';

    const route = resolveChannelRoute(state.gateway, channel);
    const overrides = overridesFor(route.model);
    try {
      const client = createAi({
        provider: route.provider,
        baseUrl: route.baseUrl,
        apiKey: route.apiKey,
        model: route.model,
        tariff: state.tariff,
        pult: overrides ? overrides.pult : undefined
      });
      const result = await client.summarize(messages.slice(-10), { maxTokens: 600 });
      if (result && result.text) {
        if (economy && typeof economy.record === 'function') {
          await economy.record(result.costRub, channel, {
            prompt_tokens: result.usage && result.usage.prompt_tokens,
            completion_tokens: result.usage && result.usage.completion_tokens
          }).catch(() => null);
        }
        return 'Выжимка прошлого чата:\n' + result.text.trim();
      }
    } catch (error) {
      state.lastError = String((error && error.message) || error);
    }

    const lines = [];
    for (const message of messages.slice(-8)) {
      const stripped = stripCodeForHistory(String(message.content || ''), { minLines: 10, keepLines: 3 });
      const line = stripped.split('\n').map((item) => item.trim()).filter(Boolean)[0];
      if (line) lines.push((message.role === 'user' ? '• Запрос: ' : '• Решение: ') + line.slice(0, 200));
    }
    return lines.length ? 'Выжимка прошлого чата:\n' + lines.slice(-5).join('\n') : '';
  }

  async function newChat(channel = state.room, options = {}) {
    const ch = CHANNELS.includes(channel) ? channel : 'theorist';
    const mode = options.mode === 'summary' ? 'summary' : 'clean';
    if (!projectId) throw new Error('chat: сначала выбери проект');

    const previous = state.sessions[ch];
    let carry = '';
    if (mode === 'summary') {
      setProgress(true, 'Сжимаю прошлый чат');
      try {
        carry = await summarizeBranch(ch, previous);
      } finally {
        setProgress(false);
      }
    }

    const meta = CHANNEL_META[ch];
    const created = await createSession({
      projectId,
      role: meta.role,
      title: meta.title + (mode === 'summary' ? ' · выжимка' : ' · чистый лист')
    });
    const patched = await patchSession(created.id, {
      channel: ch,
      mode,
      cost: 0,
      tokens: { in: 0, out: 0 },
      requests: 0
    });
    const session = patched || created;
    const starter = [];

    if (carry) {
      const note = {
        id: uid('msg'),
        role: 'assistant',
        content: carry,
        at: now(),
        meta: { channel: ch, starter: true, mode }
      };
      await appendMessage(session.id, { role: 'assistant', content: carry, meta: note.meta });
      starter.push(note);
    }

    session.messages = starter;
    state.sessions[ch] = session;
    state.messages[ch] = starter.slice();
    state.branches[ch] = [session, ...(state.branches[ch] || []).filter((branch) => branch.id !== session.id)];
    state.room = ch;
    state.guard = null;
    state.preview = [];

    if (economy && typeof economy.noteChat === 'function') await economy.noteChat(ch).catch(() => null);

    if (carry && options.writeDevlog && gh) {
      try {
        const current = await gh.getFile('DEVLOG.md');
        const body = (current ? current.content : '# DEVLOG.md\n')
          + '\n\n## Выжимка ' + new Date().toLocaleString('ru-RU') + '\n\n' + carry + '\n';
        await gh.commitEntries([{ path: 'DEVLOG.md', content: body }], 'DualForge: выжимка чата в DEVLOG');
      } catch (_) { /* журнал не критичен */ }
    }

    emit('chat:new', { note: ch + ':' + mode });
    return { session, mode, carry };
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

  async function appendExternal(channel, role, content, meta = {}) {
    const ch = CHANNELS.includes(channel) ? channel : 'doctor';
    const session = await ensureSession(ch);
    const record = {
      id: uid('msg'),
      role: role === 'user' ? 'user' : 'assistant',
      content: String(content || ''),
      at: now(),
      meta: { channel: ch, ...meta }
    };
    await appendMessage(session.id, { role: record.role, content: record.content, meta: record.meta });
    state.messages[ch].push(record);
    emit('chat:external', { note: ch });
    return record;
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
      id: uid('msg'),
      role: 'user',
      content: prompt,
      at: now(),
      meta: { channel, attachments: attachments.map((file) => file.path) }
    };
    await appendMessage(session.id, { role: 'user', content: prompt, meta: userRecord.meta });
    state.messages[channel].push(userRecord);
    clearAttachments();

    state.busy = true;
    state.lastError = null;
    state.guard = null;
    state.preview = [];
    setProgress(true, PROGRESS_STAGES.memory);
    emit('chat:started', { channel });

    try {
      let memory = {};
      const wantMemory = channel === 'direct' ? Boolean(overrides && overrides.memoryInDirect) : true;
      if (gh && wantMemory) {
        memory = (await gh.getMemoryFiles().catch(() => ({ files: {} }))).files || {};
      }

      let fileList = [];
      const contextFiles = {};
      if ((channel === 'technician' || channel === 'doctor') && gh) {
        fileList = await gh.listAllPaths().catch(() => []);
        const picked = pickContextFiles({
          request: prompt,
          paths: fileList,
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

      const forecast = economy && typeof economy.forecast === 'function'
        ? economy.forecast({ tariffId: state.tariff, tokensIn: APPROX(finalPrompt) + 900, tokensOut: 700 })
        : null;
      emit('chat:forecast', { forecast });

      const client = createAi({
        provider: route.provider,
        baseUrl: route.baseUrl,
        apiKey: route.apiKey,
        model: route.model,
        tariff: state.tariff,
        pult: overrides ? overrides.pult : undefined
      });
      state.client = client;

      const history = slimHistory(
        state.messages[channel].slice(0, -1),
        overrides ? overrides.pult.windowSize : 4,
        { maxChars: CHAT_DEFAULTS.historyChars }
      );

      setProgress(true, PROGRESS_STAGES.generate);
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

      setProgress(true, PROGRESS_STAGES.parse);
      const parsed = parseResponse(answer.text);
      const summary = filesSummary(parsed.files);
      let guard = null;
      if (channel === 'technician' && parsed.files.length) {
        guard = evaluateFiles(parsed.files, contextFiles, CHAT_DEFAULTS.guard);
      }

      const assistantRecord = {
        id: uid('msg'),
        role: 'assistant',
        content: answer.text,
        at: now(),
        meta: {
          channel,
          model: answer.model,
          usage: answer.usage,
          costRub: answer.costRub,
          reasoning: answer.reasoning || '',
          reasoningChars: (answer.reasoning || '').length,
          recovered: Boolean(answer.recovered),
          files: parsed.files.map((file) => file.path),
          fileCount: summary.count,
          totalLines: summary.lines,
          guard: guard ? { status: guard.status, reduction: guard.reduction, issues: guard.issues } : null,
          hasRequirements: Boolean(parsed.requirements)
        }
      };
      await appendMessage(session.id, { role: 'assistant', content: answer.text, meta: assistantRecord.meta });
      state.messages[channel].push(assistantRecord);
      state.parsed = parsed;
      state.preview = channel === 'technician' ? parsed.files : [];
      state.guard = channel === 'technician' ? guard : null;
      state.lastCost = Number(answer.costRub) || 0;

      const usage = answer.usage || {};
      const tokensIn = (Number(session.tokens && session.tokens.in) || 0) + (Number(usage.prompt_tokens) || 0);
      const tokensOut = (Number(session.tokens && session.tokens.out) || 0) + (Number(usage.completion_tokens) || 0);
      const sessionCost = Number(((Number(session.cost) || 0) + (Number(answer.costRub) || 0)).toFixed(6));
      const requests = (Number(session.requests) || 0) + 1;
      const patched = await patchSession(session.id, { tokens: { in: tokensIn, out: tokensOut }, cost: sessionCost, requests });
      if (patched) {
        state.sessions[channel] = patched;
        const index = (state.branches[channel] || []).findIndex((branch) => branch.id === patched.id);
        if (index >= 0) state.branches[channel][index] = patched;
      }

      if (economy && typeof economy.record === 'function') {
        await economy.record(answer.costRub, channel, {
          prompt_tokens: usage.prompt_tokens,
          completion_tokens: usage.completion_tokens,
          requests: 1
        }).catch(() => null);
      }

      emit('chat:answer', { note: parsed.commitMessage || '' });
      return {
        ok: true,
        channel,
        text: answer.text,
        files: parsed.files,
        fileNames: summary.names,
        guard,
        requirements: parsed.requirements,
        costRub: answer.costRub,
        usage: answer.usage
      };
    } catch (error) {
      state.lastError = String((error && error.message) || error);
      emit('chat:failed', { note: state.lastError });
      throw error;
    } finally {
      state.busy = false;
      setProgress(false);
      emit('chat:idle');
    }
  }

  function stop() {
    if (state.client && typeof state.client.abort === 'function') state.client.abort();
    state.busy = false;
    setProgress(false);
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
      id: uid('msg'),
      role: 'assistant',
      at: now(),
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
    if (channel === state.room) {
      state.guard = null;
      state.preview = [];
    }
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

  function passTzToTechnician(messageId = null) {
    const messages = state.messages.theorist || [];
    let message = null;
    if (messageId) message = messages.find((item) => item.id === messageId) || null;
    if (!message) {
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        if (messages[i].role === 'assistant') { message = messages[i]; break; }
      }
    }
    if (!message) throw new Error('chat: Теоретик ещё не ответил');

    const requirement = extractRequirements(message.content);
    const prompt = requirement
      ? 'Выполни ТЗ Теоретика:\n\n' + requirement
      : 'Выполни задачу по идее Теоретика:\n\n' + String(message.content || '').trim();

    state.room = 'technician';
    emit('chat:room');
    return { prompt, channel: 'technician', sourceId: message.id };
  }

  async function commit(options = {}) {
    if (!gh) throw new Error('chat: GitHub не подключён');
    if (!state.preview.length) throw new Error('chat: нет файлов для коммита');
    const decision = options.decision || null;
    if (state.guard && state.guard.status === 'warn' && !decision) {
      emit('chat:guard', { note: formatGuardReport(state.guard) });
      return { applied: false, needsConfirmation: true, guard: state.guard, files: state.preview.map((file) => file.path) };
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
    state,
    getState,
    getStats,
    load,
    setRoom,
    setTariff,
    setRoute,
    resolveRoute: (channel) => resolveChannelRoute(state.gateway, channel || state.room),
    listBranches,
    switchBranch,
    newChat,
    summarizeBranch,
    attach,
    detach,
    clearAttachments,
    ensureSession,
    appendExternal,
    send,
    stop,
    compact,
    clearRoom,
    retry,
    editMessage,
    passTzToTechnician,
    commit,
    rollback
  };
}

/* ---------- СТАТУС-БАР НАД ВВОДОМ ---------- */

export function renderChatStatus(host, chat) {
  if (!host) return () => {};
  host.hidden = false;

  const stopTicker = () => {
    if (host.__dfTicker) {
      clearInterval(host.__dfTicker);
      host.__dfTicker = null;
    }
  };

  const draw = () => {
    const state = chat && typeof chat.getState === 'function' ? chat.getState() : null;
    if (!state || !state.progress || !state.progress.active) {
      stopTicker();
      host.innerHTML = '';
      host.classList.remove('chat-status--active');
      return;
    }
    host.classList.add('chat-status--active');
    const stage = state.progress.stage || PROGRESS_STAGES.generate;
    host.innerHTML = '<div class="chat-status__row">'
      + '<span class="chat-status__spin" aria-hidden="true"></span>'
      + '<span class="chat-status__stage">⏳ ' + escapeHtml(stage) + '…</span>'
      + '<span class="chat-status__sec" data-df-status-sec>0с</span>'
      + '</div>';

    const startedAt = state.progress.startedAt || Date.now();
    stopTicker();
    const tick = () => {
      const node = host.querySelector('[data-df-status-sec]');
      if (!node) { stopTicker(); return; }
      node.textContent = Math.max(0, Math.floor((Date.now() - startedAt) / 1000)) + 'с';
    };
    tick();
    host.__dfTicker = setInterval(tick, 250);
  };

  draw();
  return draw;
}

/* ---------- РЕНДЕР ЧАТА ---------- */

export function renderChat(root, chat, options = {}) {
  if (!root) throw new Error('renderChat: нужен корневой элемент');
  const { ui = null, onNotice = () => {}, onPasteToComposer = null, onOpenMemory = null, statusHost = null } = options;
  const dialogs = ui || (typeof window !== 'undefined' ? window.DFUI : null);

  if (root.__dfProgressTimer) {
    clearInterval(root.__dfProgressTimer);
    root.__dfProgressTimer = null;
  }

  const numerate = (value) => numFmt(value, 0);
  const money = (value) => numFmt(value, 2) + ' ₽';

  const draw = () => {
    const shell = chat.getState();
    const channel = shell.room;
    const meta = CHANNEL_META[channel];
    const messages = chat.state.messages[channel] || [];
    const stats = shell.stats;

    const branchOptions = shell.branches.length
      ? shell.branches.map((branch) => {
        const title = branch.title || meta.title;
        const mark = branch.mode === 'summary' ? ' · выжимка' : (branch.mode === 'clean' ? ' · чистый' : '');
        return '<option value="' + escapeHtml(branch.id) + '"' + (branch.id === shell.activeBranchId ? ' selected' : '') + '>'
          + escapeHtml(title) + escapeHtml(mark) + ' (' + numerate(branch.messages || 0) + ')</option>';
      }).join('')
      : '<option value="">веток пока нет</option>';

    const toolbar = '<div class="chat-toolbar" data-df-toolbar>'
      + '<div class="chat-toolbar__row">'
      + '<select class="chat-toolbar__branch" data-df-branch aria-label="Ветка чата">' + branchOptions + '</select>'
      + '<button class="chat-toolbar__new" type="button" data-df-newchat>+ Новый чат</button>'
      + '<button class="chat-toolbar__icon" type="button" data-df-pult aria-label="Пульт тонких настроек ИИ" title="Пульт тонких настроек ИИ">🎛</button>'
      + '</div>'
      + '<div class="chat-toolbar__row chat-toolbar__row--mem">'
      + '<button class="chat-toolbar__chip" type="button" data-df-memory="ARCHITECTURE.md">🧠 ARCHITECTURE.md</button>'
      + '<button class="chat-toolbar__chip" type="button" data-df-memory="DEVLOG.md">📓 DEVLOG.md</button>'
      + '<button class="chat-toolbar__chip" type="button" data-df-memory=".ai-rules.md">📌 .ai-rules.md</button>'
      + '</div>'
      + '<div class="chat-toolbar__stats">'
      + '<span>Чат: ' + numerate(stats.chat.chatTokens) + ' ток · ' + money(stats.chat.chatRub) + '</span>'
      + '<span class="chat-toolbar__mode">' + escapeHtml(meta.label) + ': ' + numerate(stats.mode.tokens)
      + ' ток · ' + escapeHtml(stats.mode.rubText || money(stats.mode.rub)) + '</span>'
      + '<span class="chat-toolbar__total">Всего по проекту: ' + escapeHtml(stats.project.rubText || money(stats.project.rub)) + '</span>'
      + '</div>'
      + '</div>';

    const body = messages.length
      ? messages.map((message) => {
        const isUser = message.role === 'user';
        const says = isUser ? 'Ты' : (message.meta && message.meta.model ? message.meta.model : 'ИИ');
        const metaObj = message.meta || {};
        const fileList = Array.isArray(metaObj.files) ? metaObj.files : [];
        const files = fileList.length
          ? '<div class="msg__files">' + fileList.map((path) => '<code>' + escapeHtml(path) + '</code>').join(' ') + '</div>'
          : '';
        const reasoning = metaObj.reasoning
          ? '<details class="spoiler" data-reasoning><summary>внутренние мысли</summary><pre>' + escapeHtml(metaObj.reasoning) + '</pre></details>'
          : '';
        const techPlate = !isUser && channel === 'technician' && (fileList.length || metaObj.reasoningChars)
          ? '<div class="tech-summary">'
            + '<span>📦 Файлов в ответе: ' + fileList.length
            + (fileList.length ? ' (' + escapeHtml(fileList.map((path) => path.split('/').pop()).join(', ')) + ')' : '')
            + '</span>'
            + '<span>Мыслей: ' + numerate(metaObj.reasoningChars || (metaObj.reasoning ? metaObj.reasoning.length : 0)) + ' симв.</span>'
            + '</div>'
          : '';
        const tzButton = !isUser && channel === 'theorist'
          ? '<button class="ghost-btn" type="button" data-act="pass-tz" data-id="' + escapeHtml(message.id) + '">Передать ТЗ Технику ➔</button>'
          : '';
        const actions = isUser
          ? '<button class="ghost-btn" type="button" data-act="edit" data-id="' + escapeHtml(message.id) + '">Изменить</button>'
            + '<button class="ghost-btn" type="button" data-act="copy" data-id="' + escapeHtml(message.id) + '">Копировать</button>'
          : '<button class="ghost-btn" type="button" data-act="copy" data-id="' + escapeHtml(message.id) + '">Копировать</button>'
            + '<button class="ghost-btn" type="button" data-act="retry">Повторить</button>'
            + tzButton;
        return '<article class="msg msg--' + (isUser ? 'user' : 'ai') + ' msg--' + channel + '" data-msg="' + escapeHtml(message.id) + '">'
          + '<span class="msg__role">' + escapeHtml(says) + '</span>'
          + '<div class="msg__bubble">' + formatMessageHtml(message.content) + techPlate + files + reasoning + '</div>'
          + '<div class="msg__actions">' + actions + '</div></article>';
      }).join('')
      : '<div class="feed-note">' + escapeHtml(meta.hint) + '</div>';

    const attachments = shell.attachments.length
      ? '<div class="chat-attach">' + shell.attachments.map((file) =>
        '<button class="chip" type="button" data-detach="' + escapeHtml(file.path) + '">' + escapeHtml(file.path) + ' ✕</button>'
      ).join('') + '</div>'
      : '';

    const preview = channel === 'technician' && shell.preview.length
      ? '<div class="chat-preview"><b>Предпросмотр изменений</b><div class="chat-preview__list">'
        + shell.preview.map((path) => '<code>' + escapeHtml(path) + '</code>').join(' ') + '</div>'
        + (shell.guard && shell.guard.status === 'warn'
          ? '<p class="chat-guard">' + escapeHtml(formatGuardReport(shell.guard)) + '</p>'
            + '<div class="chat-preview__row">'
            + '<button class="ghost-btn" type="button" data-act="commit" data-decision="confirm">Подтвердить сокращение (рефакторинг)</button>'
            + '<button class="ghost-btn" type="button" data-act="commit" data-decision="restore">Вернуть полный код без сокращений</button></div>'
          : '<div class="chat-preview__row"><button class="send-btn" type="button" data-act="commit">Запушить в GitHub</button></div>')
        + '</div>'
      : '';

    const route = chat.resolveRoute(channel);
    const footer = '<div class="chat-route">маршрут: '
      + escapeHtml(route.source === 'channel' ? 'свой канал' : 'общий проект')
      + ' · ' + escapeHtml(route.model || 'модель не задана') + '</div>';

    const floats = '<div class="chat-float" data-df-float hidden>'
      + '<button class="chat-float__btn" type="button" data-df-scroll="top" aria-label="В самый верх">↑</button>'
      + '<button class="chat-float__btn" type="button" data-df-scroll="bottom" aria-label="В самый низ">↓</button>'
      + '</div>';

    root.innerHTML = toolbar + body + attachments + preview + footer + floats;

    if (statusHost) renderChatStatus(statusHost, chat);
    updateFloats();
  };

  const updateFloats = () => {
    const box = root.querySelector('[data-df-float]');
    if (!box) return;
    const long = root.scrollHeight > root.clientHeight + 240;
    box.hidden = !long;
  };

  if (!root.__dfChatBound) {
    root.__dfChatBound = true;

    root.addEventListener('scroll', () => {
      const box = root.querySelector('[data-df-float]');
      if (!box) return;
      const long = root.scrollHeight > root.clientHeight + 240;
      box.hidden = !long;
    }, { passive: true });

    root.addEventListener('click', async (event) => {
      const target = event.target;
      if (!target || !target.closest) return;

      const scrollBtn = target.closest('[data-df-scroll]');
      if (scrollBtn) {
        const where = scrollBtn.getAttribute('data-df-scroll');
        root.scrollTo({ top: where === 'top' ? 0 : root.scrollHeight, behavior: 'smooth' });
        return;
      }

      const detachBtn = target.closest('[data-detach]');
      if (detachBtn) {
        chat.detach(detachBtn.getAttribute('data-detach'));
        draw();
        return;
      }

      if (target.closest('[data-df-newchat]')) {
        openNewChatDialog(chat, dialogs, onNotice, draw);
        return;
      }

      if (target.closest('[data-df-pult]')) {
        document.dispatchEvent(new CustomEvent('df:action', { detail: { action: 'pult' } }));
        return;
      }

      const memBtn = target.closest('[data-df-memory]');
      if (memBtn) {
        const file = memBtn.getAttribute('data-df-memory');
        if (typeof onOpenMemory === 'function') onOpenMemory(file);
        else document.dispatchEvent(new CustomEvent('df:action', { detail: { action: 'memory', file } }));
        return;
      }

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
          if (message) {
            const ok = await copyText(message.content);
            onNotice(ok ? 'Скопировано' : 'Копирование не удалось', ok ? 'ok' : 'error');
          }
        } else if (act === 'retry') {
          await chat.retry();
        } else if (act === 'pass-tz') {
          const result = chat.passTzToTechnician(id);
          if (typeof onPasteToComposer === 'function') onPasteToComposer(result.prompt);
          else {
            const input = document.getElementById('promptInput');
            if (input) {
              input.value = result.prompt;
              input.dispatchEvent(new Event('input'));
              input.focus();
            }
          }
          onNotice('ТЗ вставлено в поле ввода — проверьте и нажмите Отправить', 'ok');
        } else if (act === 'edit') {
          const message = messages.find((item) => item.id === id);
          if (!message) return;
          const body = '<label class="field"><span class="field__label">Правка запроса</span>'
            + '<textarea id="chatEditText" class="doctor__textarea" rows="8">' + escapeHtml(message.content) + '</textarea></label>';
          dialogs.openModal('Изменить и отправить', body, [{
            label: 'Переотправить',
            primary: true,
            close: false,
            onClick: async () => {
              const area = document.getElementById('chatEditText');
              const value = area ? area.value : '';
              if (dialogs && dialogs.closeModal) dialogs.closeModal();
              await chat.editMessage(id, value);
              draw();
            }
          }]);
        } else if (act === 'commit') {
          const result = await chat.commit({ decision });
          onNotice(result.applied ? 'Запушено: ' + result.files.length + ' файл(ов)' : 'Нужно подтверждение Diff Guard');
        }
      } catch (error) {
        onNotice(String((error && error.message) || error), 'error');
      } finally {
        btn.disabled = false;
        draw();
      }
    });

    root.addEventListener('change', async (event) => {
      const target = event.target;
      if (!target || !target.getAttribute) return;
      if (target.getAttribute('data-df-branch') === null) return;
      try {
        await chat.switchBranch(chat.getState().room, target.value);
        draw();
      } catch (error) {
        onNotice(String((error && error.message) || error), 'error');
      }
    });
  }

  draw();
  return { redraw: draw, chat };
}

function openNewChatDialog(chat, dialogs, onNotice, redraw) {
  const shell = chat.getState();
  const channel = shell.room;
  const label = CHANNEL_META[channel].label;
  const body = '<p class="modal-text">Новая независимая ветка в режиме «' + escapeHtml(label) + '».</p>'
    + '<div style="display:flex;flex-direction:column;gap:10px">'
    + '<div class="panel" style="padding:10px;background:#161C26;border:1px solid #222C3A;border-radius:10px">'
    + '<b style="font-size:13px">1. С чистого листа (только по .md памяти)</b>'
    + '<p class="panel__hint" style="margin:0">Пустая ветка без старой переписки: помощник опирается только на ARCHITECTURE.md, DEVLOG.md и .ai-rules.md.</p>'
    + '<button class="send-btn" type="button" data-newchat-mode="clean" style="margin-top:8px">Создать пустую ветку</button>'
    + '</div>'
    + '<div class="panel" style="padding:10px;background:#161C26;border:1px solid #222C3A;border-radius:10px">'
    + '<b style="font-size:13px">2. С переносом выжимки итогов</b>'
    + '<p class="panel__hint" style="margin:0">Один микро-запрос сожмёт прошлый диалог в 4–5 строк принятых решений и положит их стартовой заметкой нового чата.</p>'
    + '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px">'
    + '<button class="ghost-btn" type="button" data-newchat-mode="summary">С выжимкой</button>'
    + '<button class="ghost-btn" type="button" data-newchat-mode="summary-devlog">С выжимкой + DEVLOG.md</button>'
    + '</div></div></div>';

  dialogs.openModal('+ Новый чат · ' + label, body, [{ label: 'Отмена', close: true }]);

  const modal = document.getElementById('modalBody');
  if (!modal || modal.__dfNewChatBound) return;
  modal.__dfNewChatBound = true;

  modal.addEventListener('click', async (event) => {
    const btn = event.target && event.target.closest ? event.target.closest('[data-newchat-mode]') : null;
    if (!btn) return;
    const mode = btn.getAttribute('data-newchat-mode');
    btn.disabled = true;
    try {
      const result = await chat.newChat(channel, {
        mode: mode === 'clean' ? 'clean' : 'summary',
        writeDevlog: mode === 'summary-devlog'
      });
      dialogs.closeModal();
      onNotice(result.mode === 'summary' ? 'Новый чат с выжимкой создан' : 'Новый чистый чат создан', 'ok');
      redraw();
    } catch (error) {
      onNotice(String((error && error.message) || error), 'error');
    } finally {
      btn.disabled = false;
    }
  });
}

export { countLines, filesSummary };
