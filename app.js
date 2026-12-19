/**
 * DualForge AI — app.js
 * Главный контроллер: чистый чат с приветственной карточкой,
 * полноэкранный Мастер старта, 5 вкладок и Drawer.
 * Интерфейс привязывается до сети; любое исключение → красный баннер.
 */

import { openDB, listGateways, getGateway, listProjects, getProject } from './db.js';
import { createGithub } from './github.js';
import { createAi } from './ai.js';
import { createDoctor, renderDoctor } from './doctor.js';
import { createEconomy, renderEconomy, formatNumber } from './economy.js';
import { createSettingsController, renderPult } from './settings-ui.js';
import { createChat, renderChat, CHANNELS, CHANNEL_META } from './chat-ui.js';
import { createModals, renderFilesView } from './modals.js';
import { createOnboarding, renderOnboarding, renderKeysView, renderProjectsView } from './onboarding.js';

export const APP_VERSION = '5.1.0';

const ACTIVE_KEY = 'df.active';

const VIEW_TITLES = Object.freeze({
  chat: 'Чат',
  doctor: 'Доктор',
  files: 'Файлы',
  keys: 'Ключи',
  projects: 'Проекты',
  pult: 'Пульт и экономика'
});

export const app = {
  version: APP_VERSION,
  view: 'chat',
  ready: false,
  gatewayId: null,
  projectId: null,
  gateway: null,
  project: null,
  gh: null,
  chat: null,
  doctor: null,
  economy: null,
  settings: null,
  modals: null,
  onboarding: null,
  host: null,
  tariff: 'expert',
  session: { tokens: 0, rub: 0 },
  direct: false
};

const $ = (id) => document.getElementById(id);

const escapeText = (value) => String(value == null ? '' : value)
  .replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

export function notify(text, kind = '') {
  const message = String(text == null ? '' : text);
  try {
    if (window.DFUI && typeof window.DFUI.toast === 'function') window.DFUI.toast(message, kind || undefined);
    else if (typeof console !== 'undefined') console.log('[DualForge]', message);
  } catch (_) { /* тост не роняет приложение */ }
}

export function report(kind, error, meta = '') {
  const text = String((error && error.message) || error || 'неизвестная ошибка');
  try {
    if (typeof window.DFReportError === 'function') window.DFReportError(kind, text, meta);
  } catch (_) { /* баннер сам себя не роняет */ }
  notify(text, 'error');
}

function readActive() {
  try {
    const raw = localStorage.getItem(ACTIVE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch (_) {
    return {};
  }
}

function writeActive(patch = {}) {
  try {
    const next = Object.assign({}, readActive(), patch);
    localStorage.setItem(ACTIVE_KEY, JSON.stringify(next));
    return next;
  } catch (_) {
    return patch;
  }
}

/* ---------- ХОСТ ВКЛАДОК ---------- */

function ensureHost() {
  if (app.host && document.body.contains(app.host)) return app.host;
  const host = document.createElement('section');
  host.id = 'dfViewHost';
  host.style.cssText = 'flex:1 1 auto;min-height:0;overflow-y:auto;padding:8px;display:flex;flex-direction:column;gap:8px';
  host.hidden = true;
  host.innerHTML = '<div class="panel__row" style="display:flex;align-items:center;gap:8px">'
    + '<button class="ghost-btn" type="button" id="dfBackToChat">← В чат</button>'
    + '<span class="hdr-sub" id="dfViewTitle"></span></div>'
    + '<div id="dfViewBody" style="flex:1 1 auto;min-height:0;display:flex;flex-direction:column;gap:8px"></div>';
  const anchor = $('composer') || $('tabbar') || document.body;
  anchor.parentNode.insertBefore(host, anchor);
  const back = $('dfBackToChat');
  if (back) back.addEventListener('click', () => showView('chat'));
  app.host = host;
  return host;
}

/* ---------- МАСТЕР СТАРТА: ПОЛНОЭКРАННЫЙ ОВЕРЛЕЙ ---------- */

function ensureCuratorOverlay() {
  let overlay = document.getElementById('dfCuratorOverlay');
  if (overlay) return overlay;
  const legacy = document.getElementById('dfCuratorHost');
  if (legacy) {
    legacy.id = 'dfCuratorOverlay';
    legacy.className = 'curator-overlay';
    legacy.hidden = true;
    legacy.setAttribute('role', 'dialog');
    legacy.setAttribute('aria-modal', 'true');
    return legacy;
  }
  overlay = document.createElement('div');
  overlay.id = 'dfCuratorOverlay';
  overlay.className = 'curator-overlay';
  overlay.hidden = true;
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  document.body.appendChild(overlay);
  return overlay;
}

function ensureOnboarding() {
  if (app.onboarding) return app.onboarding;
  app.onboarding = createOnboarding({
    eco: () => app.economy,
    onNotice: notify,
    onEvent: () => {}
  });
  return app.onboarding;
}

function renderCurator() {
  const overlay = ensureCuratorOverlay();
  const onboarding = ensureOnboarding();
  overlay.hidden = false;
  overlay.classList.add('is-open');
  document.body.classList.add('no-scroll');
  renderOnboarding(overlay, onboarding, {
    eco: app.economy,
    onNotice: notify,
    onClose: closeCurator,
    onDone: async (result) => {
      try {
        const done = result || {};
        if (done.gatewayId) {
          app.gatewayId = done.gatewayId;
          writeActive({ gatewayId: done.gatewayId });
        }
        if (done.projectId) {
          app.projectId = done.projectId;
          writeActive({ projectId: done.projectId });
        }
        await reloadContext();
        closeCurator();
        showView(app.projectId ? 'chat' : 'projects');
        notify(app.projectId ? 'Проект готов — можно писать ТЗ' : 'Мастер старта закрыт', 'ok');
      } catch (error) {
        report('curator', error, 'done');
      }
    }
  });
  return overlay;
}

export function openCurator() {
  try {
    renderCurator();
    return true;
  } catch (error) {
    report('curator', error, 'open');
    return false;
  }
}

export function closeCurator() {
  const overlay = document.getElementById('dfCuratorOverlay');
  if (overlay) {
    overlay.hidden = true;
    overlay.classList.remove('is-open');
  }
  document.body.classList.remove('no-scroll');
  return true;
}

export function isCuratorOpen() {
  const overlay = document.getElementById('dfCuratorOverlay');
  return Boolean(overlay && !overlay.hidden);
}

/* ---------- ВКЛАДКИ ---------- */

export function showView(view) {
  if (view === 'curator') {
    openCurator();
    return app.view;
  }

  const name = VIEW_TITLES[view] ? view : 'chat';
  app.view = name;

  const host = ensureHost();
  const chatMode = name === 'chat';

  ['chatFeed', 'composer', 'roomSwitch'].forEach((id) => {
    const element = $(id);
    if (element) element.hidden = !chatMode;
  });

  host.hidden = chatMode;
  document.body.setAttribute('data-view', name);

  document.querySelectorAll('.tab').forEach((tab) => {
    const on = tab.getAttribute('data-view') === name;
    tab.classList.toggle('is-active', on);
    tab.setAttribute('aria-selected', on ? 'true' : 'false');
  });

  const title = $('dfViewTitle');
  if (title) title.textContent = VIEW_TITLES[name] || '';

  renderCurrentView();
  if (chatMode) updateForecast();
  return name;
}

/* ---------- КОНТЕКСТ ---------- */

function pickGithubToken(gateway) {
  const github = (gateway && gateway.github) || {};
  const tokens = Array.isArray(github.tokens) ? github.tokens : [];
  const chosen = tokens.find((item) => item.id === github.defaultTokenId) || tokens[0];
  return chosen && chosen.token ? String(chosen.token) : '';
}

function projectModel() {
  const models = (app.gateway && app.gateway.models) || [];
  const active = models.find((model) => model && model.id && model.enabled !== false);
  if (active) return String(active.id);
  return app.gateway ? String(app.gateway.model || '') : '';
}

function modelForChannel(channel) {
  if (!app.economy || typeof app.economy.resolveModel !== 'function') return projectModel();
  const moduleId = channel === 'technician' ? 'technician' : (channel === 'direct' ? 'direct' : 'theorist');
  const resolved = app.economy.resolveModel(moduleId, app.tariff);
  return resolved && resolved.model ? resolved.model : projectModel();
}

function buildGithub() {
  const project = app.project;
  const token = pickGithubToken(app.gateway);
  if (!project || !token || !project.repoOwner || !project.repoName) return null;
  return createGithub({
    token,
    owner: project.repoOwner,
    repo: project.repoName,
    branch: project.branch || 'main'
  });
}

function buildAi() {
  if (!app.gateway) return null;
  const overrides = app.settings && typeof app.settings.overridesFor === 'function'
    ? app.settings.overridesFor(modelForChannel('doctor'))
    : null;
  return createAi({
    provider: app.gateway.provider,
    baseUrl: app.gateway.baseUrl,
    apiKey: app.gateway.apiKey,
    model: modelForChannel('doctor'),
    pult: overrides ? overrides.pult : undefined
  });
}

function rebuildModules() {
  app.settings = createSettingsController({ gatewayId: app.gatewayId, onEvent: () => {} });
  app.economy = createEconomy({ gatewayId: app.gatewayId, projectId: app.projectId, onEvent: () => {} });
  app.chat = createChat({
    gh: app.gh,
    gatewayId: app.gatewayId,
    projectId: app.projectId,
    settings: app.settings,
    economy: app.economy,
    onEvent: onModuleEvent,
    onNotice: notify
  });
  app.doctor = createDoctor({
    gh: app.gh,
    ai: buildAi(),
    project: Object.assign({}, app.project, { model: modelForChannel('doctor') }),
    onEvent: () => {}
  });
  app.modals = createModals({
    gh: app.gh,
    project: app.project,
    ui: window.DFUI || null,
    onNotice: notify,
    onAfterChange: () => renderCurrentView()
  });
  ensureOnboarding();
  if (app.chat && typeof app.chat.setTariff === 'function') app.chat.setTariff(app.tariff);
}

function onModuleEvent(type, payload) {
  if (type === 'chat:failed') notify('Запрос не прошёл — подробности в красном баннере', 'error');
  if (type === 'chat:answer' && payload && payload.note) notify('Готово: ' + payload.note, 'ok');
}

export async function reloadContext() {
  app.gateway = app.gatewayId ? await getGateway(app.gatewayId) : null;
  app.project = app.projectId ? await getProject(app.projectId) : null;
  app.gh = buildGithub();
  rebuildModules();

  if (app.settings && typeof app.settings.load === 'function') {
    await app.settings.load().catch((error) => report('settings', error, 'load'));
  }
  if (app.economy && typeof app.economy.load === 'function') {
    await app.economy.load().catch((error) => report('economy', error, 'load'));
  }
  if (app.chat && typeof app.chat.load === 'function') {
    await app.chat.load().catch((error) => report('chat', error, 'load'));
  }
  if (window.DFUI && typeof window.DFUI.setSubtitle === 'function') {
    window.DFUI.setSubtitle(app.project ? app.project.name : 'проект не выбран');
  }
  updateForecast();
  return { gateway: app.gateway, project: app.project };
}

export async function setActiveGateway(id) {
  app.gatewayId = id || null;
  writeActive({ gatewayId: app.gatewayId });
  const projects = await listProjects().catch(() => []);
  const linked = projects.find((project) => project.gatewayId === id);
  if (linked) {
    app.projectId = linked.id;
    writeActive({ projectId: app.projectId });
  }
  await reloadContext();
  showView(app.projectId ? 'chat' : 'projects');
  return app.gatewayId;
}

export async function setActiveProject(id) {
  app.projectId = id || null;
  writeActive({ projectId: app.projectId });
  await reloadContext();
  showView('chat');
  return app.projectId;
}

/* ---------- ЧАТ ---------- */

function welcomeCardHtml() {
  return '<div class="welcome-wrap">'
    + '<section class="welcome-card">'
    + '<div class="welcome-card__icon" aria-hidden="true">🚀</div>'
    + '<h2 class="welcome-card__title">DualForge AI</h2>'
    + '<p class="welcome-card__text">Пять шагов: шлюз, GitHub, память, идея и первый коммит.</p>'
    + '<button class="send-btn welcome-card__btn" type="button" data-df-welcome="curator">🚀 Запустить Мастер старта</button>'
    + '<p class="welcome-card__hint">Или открой ☰ — там первый пункт «Мастер старта (Путеводитель)».</p>'
    + '</section></div>';
}

function renderChatPane() {
  const feed = $('chatFeed');
  if (!feed) return;

  if (!app.chat) {
    feed.innerHTML = '<div class="feed-note">Чат ещё не готов: проверь шлюз в «Ключи» и открой Мастер старта.</div>';
    return;
  }

  const channel = CHANNELS.includes(app.chat.state.room) ? app.chat.state.room : 'theorist';
  const messages = (app.chat.state.messages && app.chat.state.messages[channel]) || [];

  if (!messages.length) {
    feed.innerHTML = welcomeCardHtml();
    return;
  }

  renderChat(feed, app.chat, { ui: window.DFUI || null, onNotice: notify });
}

function bindWelcome() {
  const feed = $('chatFeed');
  if (!feed || feed.__dfWelcomeBound) return;
  feed.__dfWelcomeBound = true;
  feed.addEventListener('click', (event) => {
    const target = event.target;
    if (!target || !target.closest) return;
    const btn = target.closest('[data-df-welcome]');
    if (!btn) return;
    openCurator();
  });
}

function updateForecast(tokensIn = 900, tokensOut = 700) {
  if (!window.DFUI || typeof window.DFUI.setForecast !== 'function') return;
  if (!app.economy || typeof app.economy.forecast !== 'function') return;
  try {
    const forecast = app.economy.forecast({ tariffId: app.tariff, tokensIn, tokensOut });
    const html = '<span class="price-forecast__model">модель: ' + escapeText(forecast.model || '—') + '</span>'
      + '<span class="price-forecast__dot">·</span>'
      + '<span class="price-forecast__tokens">~' + formatNumber(forecast.tokens.in, 0)
      + ' / ' + formatNumber(forecast.tokens.out, 0) + ' ток</span>'
      + '<span class="price-forecast__dot">·</span>'
      + '<span class="price-forecast__rub">≈ ' + formatNumber(forecast.amount, 2) + ' ' + (forecast.symbol || '₽') + '</span>';
    window.DFUI.setForecast(html);
  } catch (error) {
    report('forecast', error, 'update');
  }
}

function renderCurrentView() {
  if (app.view === 'chat') {
    renderChatPane();
    bindWelcome();
    return;
  }

  const host = ensureHost();
  const body = $('dfViewBody');
  if (!body || !host) return;
  body.innerHTML = '';

  const box = () => {
    const element = document.createElement('div');
    element.style.cssText = 'display:flex;flex-direction:column;gap:8px;width:100%';
    body.appendChild(element);
    return element;
  };

  try {
    if (app.view === 'doctor') {
      const target = box();
      if (!app.doctor) {
        target.innerHTML = '<div class="feed-note">Доктор ждёт GitHub-доступ: добавь токен в «Ключи».</div>';
        return;
      }
      renderDoctor(target, app.doctor, { onNotice: notify });
    } else if (app.view === 'files') {
      const target = box();
      if (!app.modals) {
        target.innerHTML = '<div class="feed-note">Файлы недоступны: нет GitHub-доступа.</div>';
        return;
      }
      renderFilesView(target, app.modals);
      app.modals.sync().catch(() => null);
    } else if (app.view === 'keys') {
      renderKeysView(box(), {
        onNotice: notify,
        onActiveGateway: setActiveGateway,
        getActiveGatewayId: () => app.gatewayId,
        economy: app.economy,
        onOpenCurator: () => openCurator(),
        onChanged: async () => {
          await reloadContext();
          showView('keys');
        }
      });
    } else if (app.view === 'projects') {
      renderProjectsView(box(), {
        onNotice: notify,
        onActiveProject: setActiveProject,
        getActiveProjectId: () => app.projectId,
        onOpenCurator: () => openCurator(),
        gatewayId: app.gatewayId
      });
    } else if (app.view === 'pult') {
      const economyBox = box();
      const pultBox = box();
      if (app.economy) renderEconomy(economyBox, app.economy, { onNotice: notify, showTemplates: true });
      else economyBox.innerHTML = '<div class="feed-note">Экономика появится после создания шлюза.</div>';
      if (app.settings) renderPult(pultBox, app.settings, { onNotice: notify });
      else pultBox.innerHTML = '<div class="feed-note">Пульт ИИ недоступен без шлюза.</div>';
    }
  } catch (error) {
    report('view', error, app.view);
  }
}

async function handleSend(text) {
  const prompt = String(text == null ? '' : text);
  if (!prompt.trim()) {
    notify('Пустой запрос — напиши задачу');
    return;
  }
  if (app.view !== 'chat') showView('chat');
  if (!app.gateway) {
    notify('Сначала добавь AI-шлюз — открою «Ключи»');
    showView('keys');
    return;
  }
  if (!app.projectId) {
    notify('Сначала создай проект: открою Мастера старта');
    openCurator();
    return;
  }
  if (!app.chat) {
    notify('Чат не инициализирован — открою Мастера старта');
    openCurator();
    return;
  }

  const channel = CHANNELS.includes(app.chat.state.room) ? app.chat.state.room : 'theorist';
  if (channel === 'technician' && !app.gh) {
    notify('GitHub не подключён — добавь токен в «Ключи», иначе коммита не будет');
  }

  const input = $('promptInput');
  try {
    if (window.DFUI && window.DFUI.setBusy) window.DFUI.setBusy(true);
    const result = await app.chat.send(prompt, { channel, model: modelForChannel(channel) });
    if (input) {
      input.value = '';
      input.dispatchEvent(new Event('input'));
    }
    const usage = result.usage || {};
    app.session.tokens += (Number(usage.prompt_tokens) || 0) + (Number(usage.completion_tokens) || 0);
    app.session.rub += Number(result.costRub) || 0;
    if (window.DFUI && window.DFUI.setMeter) window.DFUI.setMeter(app.session.tokens, app.session.rub);
    if (result.files && result.files.length) notify('Файлов в ответе: ' + result.files.length, 'ok');
  } catch (error) {
    report('chat', error, 'send');
  } finally {
    if (window.DFUI && window.DFUI.setBusy) window.DFUI.setBusy(false);
    renderCurrentView();
    updateForecast();
  }
}

function handleRoom(room) {
  if (!app.chat) return;
  if (app.view !== 'chat') showView('chat');
  const channel = CHANNELS.includes(room) ? room : 'theorist';
  app.direct = channel === 'direct';
  app.chat.setRoom(channel);
  updateForecast();
  renderCurrentView();
}

function handleDirect(on) {
  if (!app.chat) {
    if (on) openCurator();
    return;
  }
  app.direct = Boolean(on);
  app.chat.setRoom(app.direct ? 'direct' : 'theorist');
  if (app.direct) notify(CHANNEL_META.direct.hint);
  renderCurrentView();
  updateForecast();
}

function handleTariff(tariffId) {
  app.tariff = String(tariffId || 'expert');
  if (app.chat && typeof app.chat.setTariff === 'function') app.chat.setTariff(app.tariff);
  updateForecast();
  if (app.view === 'chat' && app.economy) {
    const resolved = app.economy.resolveModel('technician', app.tariff);
    notify('Техник будет писать на ' + resolved.model);
  }
}

async function openAttachDialog() {
  if (!app.chat) {
    notify('Сначала открой чат');
    return;
  }
  const body = '<label class="field"><span class="field__label">Пути файлов в репозитории</span>'
    + '<input id="dfAttachPaths" type="text" spellcheck="false" placeholder="js/app.js, index.html, styles.css"></label>'
    + '<p class="modal-text">Несколько путей через запятую. Файлы прикрепятся к текущему сообщению поверх памяти комнаты.</p>';
  window.DFUI.openModal('Прикрепить файлы', body, [{
    label: 'Прикрепить',
    primary: true,
    close: false,
    onClick: async () => {
      const input = document.getElementById('dfAttachPaths');
      const paths = String(input ? input.value : '').split(',').map((item) => item.trim()).filter(Boolean);
      if (!paths.length) {
        notify('Укажи хотя бы один путь');
        return;
      }
      try {
        const added = await app.chat.attach(paths);
        notify('Прикреплено: ' + added.length, 'ok');
        window.DFUI.closeModal();
        renderCurrentView();
      } catch (error) {
        report('files', error, 'attach');
      }
    }
  }]);
}

async function handleAction(action) {
  try {
    if (action === 'memory') {
      if (!app.modals) {
        notify('Память недоступна: добавь GitHub-токен в «Ключи»');
        return;
      }
      await app.modals.openMemory();
    } else if (action === 'pages') {
      const owner = app.project ? app.project.repoOwner : '';
      const repo = app.project ? app.project.repoName : '';
      const url = (app.project && app.project.pagesUrl) || (owner && repo ? 'https://' + owner + '.github.io/' + repo + '/' : '');
      const body = url
        ? '<p class="modal-text">Живая ссылка проекта:</p><pre>' + escapeText(url) + '</pre>'
        : '<p class="modal-text">GitHub Pages ещё не настроен: привяжи репозиторий в «Проекты».</p>';
      window.DFUI.openModal('GitHub Pages', body, [{ label: 'Закрыть', close: true }]);
    } else if (action === 'compact') {
      if (!app.chat) return;
      const result = await app.chat.compact();
      notify(result.compacted ? 'История сжата: убрано ' + result.removed : 'Сжимать нечего');
      renderCurrentView();
    } else if (action === 'files') {
      await openAttachDialog();
    }
  } catch (error) {
    report('action', error, String(action));
  }
}

async function handleDrawer(target) {
  try {
    if (target === 'curator') {
      openCurator();
    } else if (target === 'pult') {
      showView('pult');
    } else if (target === 'snapshots') {
      if (!app.modals) {
        notify('История версий недоступна без GitHub-доступа');
        return;
      }
      await app.modals.openSnapshots((snapshotId) => (app.chat ? app.chat.rollback(snapshotId) : null));
    } else if (target === 'about') {
      window.DFUI.openModal('О сборке', '<p class="modal-text">DualForge AI · v' + APP_VERSION
        + '<br>Модули: db, net, github, ai, parser, doctor, economy, settings-ui, chat-ui, modals, onboarding, app.'
        + '<br>APK собирается в GitHub Actions (assembleDebug) и лежит в Artifacts.'
        + '<br>Ключи и токены маскируются перед любым логированием.</p>', [{ label: 'Закрыть', close: true }]);
    } else {
      showView(target);
    }
  } catch (error) {
    report('drawer', error, String(target));
  }
}

export function bindUi() {
  const handlers = [
    ['df:send', (event) => handleSend(event.detail && event.detail.text)],
    ['df:stop', () => { if (app.chat) app.chat.stop(); }],
    ['df:room', (event) => handleRoom(event.detail && event.detail.room)],
    ['df:direct', (event) => handleDirect(event.detail && event.detail.direct)],
    ['df:tariff', (event) => handleTariff(event.detail && event.detail.tariff)],
    ['df:action', (event) => handleAction(event.detail && event.detail.action)],
    ['df:files', () => openAttachDialog()],
    ['df:drawer', (event) => handleDrawer(event.detail && event.detail.target)]
  ];

  for (const group of handlers) {
    const name = group[0];
    const handler = group[1];
    document.addEventListener(name, (event) => {
      try {
        const result = handler(event);
        if (result && typeof result.catch === 'function') result.catch((error) => report(name, error, 'handler'));
      } catch (error) {
        report(name, error, 'handler');
      }
    });
  }

  document.addEventListener('df:navigate', (event) => {
    const view = event.detail && event.detail.view;
    if (view && view !== app.view) showView(view);
  });

  if (!window.DFUI) {
    document.querySelectorAll('.tab').forEach((tab) => {
      tab.addEventListener('click', () => showView(tab.getAttribute('data-view')));
    });
    document.querySelectorAll('.drawer__item').forEach((item) => {
      item.addEventListener('click', () => handleDrawer(item.getAttribute('data-drawer')));
    });
  }

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (isCuratorOpen()) {
      closeCurator();
      return;
    }
    const modal = $('modalRoot');
    const drawer = $('drawer');
    if (modal && !modal.hidden) return;
    if (drawer && drawer.classList.contains('is-open')) return;
    if (app.view !== 'chat') showView('chat');
  });

  window.DF_APP_READY = true;
  app.ready = true;
  return app;
}

export async function hydrate() {
  const active = readActive();
  try {
    await openDB();
  } catch (error) {
    report('db', error, 'openDB');
  }

  let gateways = [];
  let projects = [];
  try { gateways = await listGateways(); } catch (error) { report('db', error, 'listGateways'); }
  try { projects = await listProjects(); } catch (error) { report('db', error, 'listProjects'); }

  const gateway = gateways.find((item) => item.id === active.gatewayId) || gateways[0] || null;
  const project = projects.find((item) => item.id === active.projectId)
    || projects.find((item) => gateway && item.gatewayId === gateway.id)
    || projects[0]
    || null;

  app.gatewayId = gateway ? gateway.id : null;
  app.projectId = project ? project.id : null;
  writeActive({ gatewayId: app.gatewayId, projectId: app.projectId });

  await reloadContext().catch((error) => report('context', error, 'reload'));

  if (!gateway) {
    showView('keys');
    notify('Начни с «Ключей»: выбери площадку и вставь ключ');
  } else if (!project) {
    showView('chat');
    notify('Мастер старта подскажет шаги: GitHub, память, идея');
  } else {
    showView('chat');
  }

  return { gateways: gateways.length, projects: projects.length };
}

export function boot() {
  try {
    bindUi();
  } catch (error) {
    report('boot', error, 'bindUi');
  }
  try {
    ensureHost();
    ensureCuratorOverlay();
    bindWelcome();
  } catch (error) {
    report('boot', error, 'host');
  }
  hydrate().catch((error) => report('boot', error, 'hydrate'));
  return app;
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => boot(), { once: true });
} else {
  boot();
}

export default app;
