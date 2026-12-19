/**
 * DualForge AI — app.js
 * Главный контроллер: 5 вкладок, Drawer, события UI-шелла, безопасная инициализация.
 * Сначала привязка интерфейса, только потом сеть и IndexedDB.
 */

import { openDB, listGateways, getGateway, saveGateway, listProjects, getProject, saveProject } from './db.js';
import { createGithub } from './github.js';
import { createAi } from './ai.js';
import { createDoctor, renderDoctor } from './doctor.js';
import { createEconomy, renderEconomy } from './economy.js';
import { createSettingsController, renderPult } from './settings-ui.js';
import { createChat, renderChat, CHANNELS, CHANNEL_META } from './chat-ui.js';
import { createModals, renderFilesView } from './modals.js';
import { createOnboarding, renderOnboarding, renderKeysView, renderProjectsView } from './onboarding.js';

export const APP_VERSION = '4.0.0';
const ACTIVE_KEY = 'df.active';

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
  session: { tokens: 0, rub: 0 },
  direct: false
};

const $ = (id) => document.getElementById(id);

export function notify(text, kind = '') {
  const message = String(text == null ? '' : text);
  try {
    if (window.DFUI && typeof window.DFUI.toast === 'function') window.DFUI.toast(message, kind || undefined);
    else if (typeof console !== 'undefined') console.log('[DualForge]', message);
  } catch (_) { /* UI не должен падать из-за тоста */ }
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
  } catch (_) { return {}; }
}

function writeActive(patch = {}) {
  try {
    const next = { ...readActive(), ...patch };
    localStorage.setItem(ACTIVE_KEY, JSON.stringify(next));
    return next;
  } catch (_) { return patch; }
}

function ensureHost() {
  if (app.host && document.body.contains(app.host)) return app.host;
  const host = document.createElement('section');
  host.id = 'dfViewHost';
  host.style.cssText = 'flex:1 1 auto;min-height:0;overflow-y:auto;padding:8px;display:flex;flex-direction:column;gap:8px';
  host.hidden = true;
  host.innerHTML = '<div style="display:flex;align-items:center;gap:8px">'
    + '<button class="ghost-btn" type="button" id="dfBackToChat">← В чат</button>'
    + '<span class="hdr-sub" id="dfViewTitle"></span></div>'
    + '<div id="dfViewBody" style="flex:1 1 auto;min-height:0"></div>';
  const anchor = $('composer') || $('tabbar') || document.body;
  anchor.parentNode.insertBefore(host, anchor);
  const back = $('dfBackToChat');
  if (back) back.addEventListener('click', () => showView('chat'));
  app.host = host;
  return host;
}

const VIEW_TITLES = { chat: 'Чат', doctor: 'Доктор', files: 'Файлы', keys: 'Ключи', projects: 'Проекты', pult: 'Пульт ИИ' };

export function showView(view) {
  const name = VIEW_TITLES[view] ? view : 'chat';
  app.view = name;
  const host = ensureHost();
  const chatMode = name === 'chat';
  ['chatFeed', 'composer', 'roomSwitch'].forEach((id) => {
    const el = $(id);
    if (el) el.hidden = !chatMode;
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
  return name;
}

function pickGithubToken(gateway) {
  const github = (gateway && gateway.github) || {};
  const tokens = Array.isArray(github.tokens) ? github.tokens : [];
  const chosen = tokens.find((item) => item.id === github.defaultTokenId) || tokens[0];
  return chosen && chosen.token ? String(chosen.token) : '';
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

function buildAi(model = '') {
  if (!app.gateway) return null;
  const overrides = app.settings && typeof app.settings.overridesFor === 'function'
    ? app.settings.overridesFor(model || projectModel())
    : null;
  const owner = app.project || {};
  return createAi({
    provider: app.gateway.provider,
    baseUrl: app.gateway.baseUrl,
    apiKey: app.gateway.apiKey,
    model: model || projectModel(),
    pult: overrides ? overrides.pult : undefined,
    pricing: owner.pricing || undefined
  });
}

function projectModel() {
  const models = (app.gateway && app.gateway.models) || [];
  const active = models.find((model) => model && model.id && model.enabled !== false);
  return active ? active.id : (app.gateway ? String(app.gateway.model || '') : '');
}

function rebuildModules() {
  app.settings = createSettingsController({
    gatewayId: app.gatewayId,
    onEvent: (type) => { if (type === 'settings:saved') notify('Пульт сохранён'); }
  });
  app.economy = createEconomy({ gatewayId: app.gatewayId, projectId: app.projectId, onEvent: () => {} });
  app.chat = createChat({
    gh: app.gh, gatewayId: app.gatewayId, projectId: app.projectId,
    settings: app.settings, economy: app.economy,
    onEvent: onModuleEvent, onNotice: notify
  });
  app.doctor = createDoctor({ gh: app.gh, ai: buildAi(), project: Object.assign({}, app.project, { model: projectModel() }), onEvent: () => {} });
  app.modals = createModals({
    gh: app.gh, project: app.project, ui: window.DFUI || null,
    onNotice: notify, onAfterChange: () => renderCurrentView()
  });
  app.onboarding = createOnboarding({ onNotice: notify, onEvent: () => {} });
}

function onModuleEvent(type) {
  if (type === 'chat:failed') notify('Ошибка запроса — смотри красный баннер', 'error');
}

export async function reloadContext() {
  app.gateway = app.gatewayId ? await getGateway(app.gatewayId) : null;
  app.project = app.projectId ? await getProject(app.projectId) : null;
  app.gh = buildGithub();
  rebuildModules();
  if (app.settings && typeof app.settings.load === 'function') await app.settings.load().catch((error) => report('settings', error, 'load'));
  if (app.economy && typeof app.economy.load === 'function') await app.economy.load().catch((error) => report('economy', error, 'load'));
  if (app.chat && typeof app.chat.load === 'function') await app.chat.load().catch((error) => report('chat', error, 'load'));
  if (window.DFUI && typeof window.DFUI.setSubtitle === 'function') {
    window.DFUI.setSubtitle(app.project ? app.project.name : 'проект не выбран');
  }
  return { gateway: app.gateway, project: app.project };
}

export async function setActiveGateway(id) {
  app.gatewayId = id || null;
  writeActive({ gatewayId: app.gatewayId });
  const projects = await listProjects().catch(() => []);
  const linked = projects.find((project) => project.gatewayId === id);
  if (linked) app.projectId = linked.id;
  writeActive({ projectId: app.projectId });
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

function renderCurrentView() {
  if (app.view === 'chat') {
    const feed = $('chatFeed');
    if (!feed) return;
    if (!app.chat) {
      feed.innerHTML = '<div class="feed-note">Чат ещё не готов. Проверь ключ и проект.</div>';
      return;
    }
    renderChat(feed, app.chat, { ui: window.DFUI || null, onNotice: notify });
    return;
  }

  const host = ensureHost();
  const body = $('dfViewBody');
  if (!body) return;
  body.innerHTML = '';

  const box = (styles = '') => {
    const el = document.createElement('div');
    if (styles) el.style.cssText = styles;
    body.appendChild(el);
    return el;
  };

  try {
    if (app.view === 'doctor') {
      const target = box();
      if (!app.doctor) { target.innerHTML = '<div class="feed-note">Доктор недоступен: подключи GitHub-репозиторий и ключ.</div>'; return; }
      renderDoctor(target, app.doctor, { onNotice: notify });
    } else if (app.view === 'files') {
      const target = box();
      if (!app.modals) { target.innerHTML = '<div class="feed-note">Файлы недоступны: нет GitHub-доступа.</div>'; return; }
      renderFilesView(target, app.modals);
      app.modals.sync().catch((error) => report('files', error, 'sync'));
    } else if (app.view === 'keys') {
      renderKeysView(box(), { onNotice: notify, onActiveGateway: setActiveGateway, getActiveGatewayId: () => app.gatewayId });
    } else if (app.view === 'projects') {
      renderProjectsView(box(), { onNotice: notify, onActiveProject: setActiveProject, getActiveProjectId: () => app.projectId });
    } else if (app.view === 'pult') {
      const ecoBox = box();
      const pultBox = box();
      if (app.economy) renderEconomy(ecoBox, app.economy, { onNotice: notify });
      if (app.settings) renderPult(pultBox, app.settings, { onNotice: notify });
    }
  } catch (error) {
    report('view', error, app.view);
  }
}

async function handleSend(text) {
  if (app.view !== 'chat') showView('chat');
  if (!app.chat) { notify('Сначала настрой ключ и проект', 'error'); return; }
  const input = $('promptInput');
  try {
    if (window.DFUI && window.DFUI.setBusy) window.DFUI.setBusy(true);
    const res = await app.chat.send(text);
    if (input) { input.value = ''; input.dispatchEvent(new Event('input')); }
    const usage = res.usage || {};
    app.session.tokens += (usage.prompt_tokens || 0) + (usage.completion_tokens || 0);
    app.session.rub += Number(res.costRub) || 0;
    if (window.DFUI && window.DFUI.setMeter) window.DFUI.setMeter(app.session.tokens, app.session.rub);
    notify(res.files.length ? 'Готово: файлов ' + res.files.length : 'Ответ получен');
  } catch (error) {
    report('chat', error, 'send');
  } finally {
    if (window.DFUI && window.DFUI.setBusy) window.DFUI.setBusy(false);
    renderCurrentView();
  }
}

function handleRoom(room) {
  if (!app.chat) return;
  if (app.view !== 'chat') showView('chat');
  app.chat.setRoom(CHANNELS.includes(room) ? room : 'theorist');
  renderCurrentView();
}

function handleDirect(on) {
  if (!app.chat) return;
  app.direct = Boolean(on);
  app.chat.setRoom(app.direct ? 'direct' : 'theorist');
  notify(app.direct ? 'Прямой режим: ' + CHANNEL_META.direct.hint : 'Комнаты Теоретика и Техника');
  renderCurrentView();
}

async function openAttachDialog() {
  if (!app.chat) return;
  const body = '<label class="pult-row__label">Пути файлов в репозитории</label>'
    + '<input id="dfAttachPaths" type="text" spellcheck="false" placeholder="js/app.js, index.html">'
    + '<p class="modal-text">Можно несколько путей через запятую. Файлы уйдут в текущее сообщение поверх памяти комнаты.</p>';
  window.DFUI.openModal('Прикрепить файлы', body, [{
    label: 'Прикрепить', primary: true, close: false,
    onClick: async () => {
      const input = document.getElementById('dfAttachPaths');
      const paths = String(input ? input.value : '').split(',').map((item) => item.trim()).filter(Boolean);
      try {
        const added = await app.chat.attach(paths);
        notify('Прикреплено: ' + added.length);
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
      if (!app.modals) throw new Error('Память недоступна: нет GitHub-доступа');
      await app.modals.openMemory();
    } else if (action === 'pages') {
      const owner = app.project ? app.project.repoOwner : '';
      const repo = app.project ? app.project.repoName : '';
      const url = (app.project && app.project.pagesUrl) || (owner && repo ? 'https://' + owner + '.github.io/' + repo + '/' : '');
      const body = url
        ? '<p class="modal-text">Живая ссылка проекта:</p><pre>' + url + '</pre>'
        : '<p class="modal-text">GitHub Pages ещё не настроен: привяжи репозиторий в разделе «Проекты».</p>';
      window.DFUI.openModal('GitHub Pages', body, [{ label: 'Закрыть', close: true }]);
    } else if (action === 'compact') {
      if (!app.chat) return;
      const res = await app.chat.compact();
      notify(res.compacted ? 'История сжата: убрано ' + res.removed : 'Сжимать нечего');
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
    if (target === 'pult') showView('pult');
    else if (target === 'snapshots') {
      if (!app.modals) throw new Error('История версий недоступна');
      await app.modals.openSnapshots((snapshotId) => app.chat && app.chat.rollback(snapshotId));
    } else if (target === 'about') {
      window.DFUI.openModal('О сборке', '<p class="modal-text">DualForge AI · v' + APP_VERSION
        + '<br>Модульная сборка: db, net, github, ai, parser, doctor, economy, settings-ui, chat-ui, modals, onboarding, app.'
        + '<br>APK собирается через GitHub Actions (assembleDebug).</p>', [{ label: 'Закрыть', close: true }]);
    } else showView(target);
  } catch (error) {
    report('drawer', error, String(target));
  }
}

export function bindUi() {
  const events = [
    ['df:send', (event) => handleSend(event.detail && event.detail.text)],
    ['df:stop', () => { if (app.chat) app.chat.stop(); }],
    ['df:room', (event) => handleRoom(event.detail && event.detail.room)],
    ['df:direct', (event) => handleDirect(event.detail && event.detail.direct)],
    ['df:tariff', (event) => { if (app.chat) app.chat.setTariff(event.detail && event.detail.tariff); }],
    ['df:action', (event) => handleAction(event.detail && event.detail.action)],
    ['df:files', () => openAttachDialog()],
    ['df:drawer', (event) => handleDrawer(event.detail && event.detail.target)]
  ];
  for (const [name, handler] of events) {
    document.addEventListener(name, (event) => {
      try {
        const out = handler(event);
        if (out && typeof out.catch === 'function') out.catch((error) => report(name, error, 'handler'));
      } catch (error) {
        report(name, error, 'handler');
      }
    });
  }
  document.addEventListener('df:navigate', (event) => {
    const view = event.detail && event.detail.view;
    if (view && view !== app.view) showView(view);
  });

  const fallback = !window.DFUI;
  if (fallback) {
    document.querySelectorAll('.tab').forEach((tab) => {
      tab.addEventListener('click', () => showView(tab.getAttribute('data-view')));
    });
    document.querySelectorAll('.drawer__item').forEach((item) => {
      item.addEventListener('click', () => handleDrawer(item.getAttribute('data-drawer')));
    });
  }

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && app.view !== 'chat' && !$('modalRoot') ? true : false) showView('chat');
  });

  window.DF_APP_READY = true;
  app.ready = true;
  return app;
}

export async function hydrate() {
  const active = readActive();
  try { await openDB(); } catch (error) { report('db', error, 'openDB'); }

  let gateways = [];
  let projects = [];
  try { gateways = await listGateways(); } catch (error) { report('db', error, 'listGateways'); }
  try { projects = await listProjects(); } catch (error) { report('db', error, 'listProjects'); }

  const gateway = gateways.find((item) => item.id === active.gatewayId) || gateways[0] || null;
  const project = projects.find((item) => item.id === active.projectId) || projects[0] || null;
  app.gatewayId = gateway ? gateway.id : null;
  app.projectId = project ? project.id : null;
  writeActive({ gatewayId: app.gatewayId, projectId: app.projectId });

  await reloadContext().catch((error) => report('context', error, 'reload'));

  if (!gateway) {
    showView('keys');
    notify('Начни с раздела «Ключи»: добавь AI-шлюз и GitHub-токен');
  } else if (!project) {
    showView('projects');
    notify('Остался один шаг: создай проект под свой репозиторий');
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
  ensureHost();
  hydrate().catch((error) => report('boot', error, 'hydrate'));
  return app;
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => boot(), { once: true });
} else {
  boot();
}

export default app;
